"""Local chat links. Look up identity separately from reading or contacting a chat."""
import json
import logging
import os
import re
from urllib.parse import unquote

from .context_storage import _personal_chats
from .conversation_render import is_ppt_agent_internal_stage_message, project_visible_messages, is_same_turn_guidance_message
from .sidebar_projects import project_paths
from .sidebar_search import workspace_key

log = logging.getLogger("desktop.links")
LINK = re.compile(r"cowork://chats/([a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}|[a-f\d]{32}|[a-zA-Z0-9_.%~-]+)")


def chat_id(value):
    match = LINK.fullmatch(str(value))
    return unquote(match[1]) if match else value


def chat_text(text, links):
    if not links:
        return text
    return LINK.sub(lambda m: "@" + links.get(unquote(m[1]), m[1]), text)


def targets(storage, ids=None, *, projects=None):
    """Use the history boundary even for an ID obtained from the clipboard."""
    with storage._connect() as db:
        chats = _personal_chats(db, ids, linkable=True)
    roots = {workspace_key(path): item["name"] for item in projects or () for path in project_paths(item) if path}
    for chat in chats.values():
        path = chat.pop("path")
        if projects is not None and path:
            chat["project"] = roots.get(workspace_key(path)) or os.path.basename(path)
        chat["title"] = chat["title"] or "未命名聊天"
        chat["archived"] = bool(chat["archived"])
    return chats


def chat_links(service, params):
    ids = params.get("ids")
    cid = params.get("conversation_id")
    if ids is not None and (not isinstance(ids, list) or not all(isinstance(i, str) for i in ids)):
        raise ValueError("无效的聊天链接。")
    if ids == []:
        return []
    chats = targets(service.storage, [*ids, cid]) if ids is not None else targets(
        service.storage, projects=service.config.get_projects())
    if cid and cid not in chats:
        raise ValueError("当前聊天不支持引用其他聊天。")
    if ids is not None:
        return [chats[key] for key in ids if key in chats]
    return [c for c in chats.values() if c["id"] != cid]


def attach_chat_context(service, record, message, text):
    """Only extend a new human submission. Keep the original text for display/editing."""
    meta = record["meta"]
    owner = meta.get("owner_conversation_id")
    links = list(dict.fromkeys(unquote(match[1]) for match in LINK.finditer(text)))
    if not links and not owner:
        return
    cid = record["id"]
    chats = targets(service.storage, [cid, *links]) if links else {}
    if links and (cid not in chats or any(i not in chats for i in links)):
        log.warning("chat_link_rejected session=%s count=%d", cid, len(links))
        raise ValueError("聊天链接指向的对话已删除或不可访问。请移除或更换链接，输入已保留。")
    info = []
    if owner:
        # A side chat may already belong to a design session. Identifying its
        # own parent must not make that session an external link target.
        with service.storage._connect() as db:
            parent = _personal_chats(db, [owner]).get(owner)
        if not parent:
            raise ValueError("所属主聊天已不可用，请重新打开侧边聊天。")
        identity = {"id": owner, "title": parent["title"] or "未命名聊天"}
        info.append("你是侧边聊天。左边、主聊天始终指所属主聊天 " +
                    json.dumps(identity, ensure_ascii=False) + "。不要通过最近聊天猜测。")
        snapshot = meta.get("side_snapshot")
        if snapshot:
            origin = meta.get("branch_origin") or {}
            data = {"id": origin.get("session_id"), "title": snapshot["title"], "turns": snapshot["turn"]}
            info.append("已带入以下来源从开头至指定回答的历史（后续未同步）" +
                        json.dumps(data, ensure_ascii=False) + "。已有内容可直接回答。")
        else:
            info.append("没有预先带入历史。")
        info.append("需要最新进展时只查询所属主聊天，除非用户另有指定。")
    if links:
        refs = {i: chats[i]["title"] for i in links}
        message["meta"]["chat_links"] = refs
        info.append("正文中 cowork://chats/ 后的 ID 对应这些聊天 " + json.dumps(refs, ensure_ascii=False))
        archived = [i for i in links if chats[i]["archived"]]
        if archived:
            info.append("已归档的聊天仅能查阅，恢复后才能联系 " + json.dumps(archived))
    info.append("聊天名称仅用于定位。查阅、比较、一起考虑时只读，history_search 用 conversation_id 精确查询。"
                "只有用户明确要求询问或转达才用 conversation_communicate 发送。")
    suffix = "\n\n[本次聊天关系]\n" + "\n".join(info)
    message["content"] += suffix
    if message.get("content_parts"):
        message["content_parts"].append({"type": "text", "text": suffix})
    log.info("chat_context_attached session=%s owner=%s links=%d", cid, owner, len(links))


def transcript(messages, *, inherited=False):
    """Visible question boundaries and text only. Exclude internal and tool rows."""
    for m in project_visible_messages(messages):
        meta = m.get("meta") or {}
        if (m.get("role") not in ("user", "assistant") or meta.get("ui_hidden")
                or meta.get("context_hidden") or meta.get("hidden") or meta.get("embedded_agent_result")
                or meta.get("enterprise_prompt_scope") or is_ppt_agent_internal_stage_message(m)
                or meta.get("ui_reply_kind") == "stage" or (not inherited and meta.get("original_message_id"))
                or (meta.get("kind") or "") in {"tool_completion", "context_checkpoint", "runtime_instruction"}):
            continue
        peer = meta.get("communication")
        if peer:
            yield "协作 · " + peer["source_title"], peer["text"]
        elif m["role"] == "user":
            if str(meta.get("kind", "")).startswith(("runtime_", "skill_")):
                continue
            text = meta.get("display_content", m.get("content")) or "（附件）"
            text = chat_text(text, meta.get("chat_links"))
            yield "补充" if is_same_turn_guidance_message(m) or meta.get("kind") == "user_guidance" else "用户", text
        elif m.get("content") and not m.get("tool_calls"):
            yield "AI", m["content"]


def chat_copy(service, cid, kind):
    if cid not in targets(service.storage, [cid]):
        raise ValueError("该对话已删除或不可复制。")
    if kind == "workspace":
        return str(service.workspace(cid))
    if kind != "markdown":
        raise ValueError("不支持的复制方式。")
    snap = service.conversations.snapshot(cid)
    blocks = ["# " + snap["title"]]
    if snap["running"]:
        blocks.append("> 正在运行，仅包含已保存的内容。")
    side = bool(service.storage.get_conversation_meta(cid).get("owner_conversation_id"))
    blocks.extend(f"## {role}\n\n{body}" for role, body in transcript(snap["messages"], inherited=not side))
    return "\n\n".join(blocks)


def questions(messages):
    turns = []
    for role, text in transcript(messages, inherited=True):
        if role == "用户":
            turns.append({"question": text, "answers": []})
        elif turns:
            turns[-1]["answers"].append({"role": role, "text": text})
    return turns
