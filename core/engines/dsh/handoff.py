"""Cowork owns visible history. Native reasoning, approvals and tool protocols stay private."""
import base64
import hashlib
import json
import mimetypes
import os
from pathlib import Path

from core.storage.messages import project_provider_messages

from .release import read_json, write_json


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, separators=(",", ":"),
                                     sort_keys=True).encode()).hexdigest()


def transcript(messages):
    visible, _ = project_provider_messages(messages)
    rows = []
    for item in visible:
        role = item.get("role")
        meta = item.get("meta") or {}
        if (role not in ("user", "assistant")
                or any(meta.get(k) for k in ("hidden", "context_hidden", "ui_hidden", "ui_visible_fragment"))
                or meta.get("kind") in ("skill_context", "skill_state_update", "skill_context_update")):
            continue
        content = meta.get("display_content", item.get("content", ""))
        if isinstance(content, list):
            content = "\n".join(str(part.get("text") or "") for part in content if isinstance(part, dict))
        files = meta.get("user_added_files") or meta.get("presented_files") or []
        if content or files:
            rows.append({"id": item.get("id"), "role": role, "content": content, "files": files})
    return rows


class Binding:
    def __init__(self, home, cid, workspace, messages, endpoint):
        self.path = home / "cowork-bindings" / (digest([cid, os.path.normcase(os.path.realpath(workspace)), endpoint]) + ".json")
        state = read_json(self.path)
        previous = transcript(messages)
        count = state.get("cursor", 0)
        valid = (state.get("status") == "completed" and 0 <= count <= len(previous)
                 and state.get("prefix") == digest(previous[:count]))
        self.session = state["session"] if valid else ""
        self.rows = previous[count:] if valid else previous
        self.truncated = False

    def pending(self, session, run):
        self.session = session
        write_json(self.path, {"status": "pending", "session": session, "run": run})

    def commit(self, messages, run):
        rows = transcript(messages)
        write_json(self.path, {"status": "completed", "session": self.session, "run": run,
                               "cursor": len(rows), "prefix": digest(rows)})

    def history(self):
        if not self.rows:
            return ""
        recent = []
        remaining = 96000
        # Reserve space for the request that produced an oversized final answer.
        # Keep complete recent rows whenever they fit, without splitting JSON.
        question = next((row for row in reversed(self.rows) if row["role"] == "user"), None)
        def encode(row):
            return json.dumps({k: v for k, v in row.items() if k != "id" and v}, ensure_ascii=False)

        reserve = min(12000, len(encode(question)) + 1) if question is not None else 0
        for row in reversed(self.rows):
            if row is question:
                reserve = 0
            text = encode(row)
            budget = remaining - reserve
            if len(text) > budget:
                self.truncated = True
                if budget < 200:
                    break
                # Slice encoded content (not the JSON envelope). Escape-heavy
                # inputs still respect the handoff limit.
                body = str(row["content"] or "")
                if row["files"]:
                    body += "\n" + json.dumps(row["files"], ensure_ascii=False)
                size = min(len(body) // 2, (budget - 100) // 2)
                while size:
                    text = json.dumps({"role": row["role"], "content":
                        body[:size] + "\n（此条消息中间部分已省略）\n" + body[-size:]}, ensure_ascii=False)
                    if len(text) <= budget:
                        break
                    size //= 2
                if not size:
                    break
            recent.append(text)
            remaining -= len(text) + 1
        if self.truncated or len(recent) < len(self.rows):
            self.truncated = True
            recent.append("（部分历史已省略，需要时向用户核对。）")
        return "来自此 Cowork 对话的历史记录，仅作上下文，已完成的操作不要重复执行。\n" + "\n".join(reversed(recent))


def parts(message, context="", *, register=None):
    result = []
    if context:
        result.append({"type": "text", "text": context + "\n\n本轮输入\n"})
    if message.get("content"):
        result.append({"type": "text", "text": str(message["content"])})
    for part in message.get("content_parts") or []:
        if part.get("type") != "input_image":
            continue
        path = Path(part["path"])
        mime = mimetypes.guess_type(path.name)[0]
        if mime not in {"image/jpeg", "image/png", "image/webp", "image/gif"}:
            raise ValueError("DSH 无法接收此图片格式，请转换为 PNG 或 JPEG。")
        name = register(part) if register else path.name
        result.append({"type": "image", "name": name, "mediaType": mime,
                       "data": base64.b64encode(path.read_bytes()).decode("ascii")})
    if not result:
        raise ValueError("没有可提交给 DSH 的消息。")
    return result
