"""Native DSH chooses messages and calls. Cowork owns the authorized provider transport."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import logging
import threading
import uuid

from .metrics import count

log = logging.getLogger("runtime.dsh.model")


def request_messages(data, *, shared_prompt=None, resolve_image=None):
    messages, instructions = [], []
    if shared_prompt is not None:
        # Shared discussions contain the server-authorized question and shared
        # history only. Never forward native system prompts, local paths or skills.
        messages.append({"role": "user", "content": shared_prompt})
    elif data.get("system"):
        instructions.append(data["system"])
    for row in data["messages"]:
        role = row["role"]
        if shared_prompt is not None and role not in {"assistant", "tool"}:
            continue
        text, calls, reasoning, parts = [], [], [], []
        for block in row.get("content") or []:
            kind = block["type"]
            if kind == "text":
                text.append(block["text"])
            elif kind == "tool-call":
                calls.append({"type": "function", "id": block["id"], "function": {
                    "name": block["name"], "arguments": block["arguments"]}})
            elif kind == "reasoning":
                reasoning.append(block["text"])
            elif kind == "image":
                name = (block.get("attachment") or {}).get("name")
                image = resolve_image(name, role, row.get("toolCallId")) if resolve_image and shared_prompt is None else None
                if not image:
                    raise ValueError("无法确认该图片属于本次授权，请重新附加。")
                parts.append(image)
            elif kind not in ("tool-addition", "tool-removal"):
                raise ValueError("当前模型通道暂不支持此 DSH 消息类型。")
        content = "\n".join(text)
        if role in ("system", "developer"):
            if not messages:
                instructions.append(content)
                continue
            role = "user"
        msg = {"role": role, "content": content}
        if parts:
            msg["content_parts"] = parts
        if calls:
            msg["tool_calls"] = calls
        if reasoning:
            msg["reasoning_content"] = "".join(reasoning)
        if role == "tool":
            msg["tool_call_id"] = row["toolCallId"]
        messages.append(msg)
    if shared_prompt is not None:
        return messages
    instructions.append("本轮由 Cowork 管理授权。只可使用本次请求实际提供的工具。宿主技能通过 cowork 搜索并调用，"
                        "包括读写文件、浏览器与团队资料。不能直接调用 DSH 文件、命令或插件工具。"
                        "工作区中找不到用户指定的资料时，向用户说明缺少的内容，不要搜索无关目录。")
    messages.insert(0, {"role": "system", "content": "\n\n".join(instructions)})
    return messages


def native_usage(value):
    incoming, outgoing = count(value.get("input_tokens")), count(value.get("output_tokens"))
    if incoming is None or outgoing is None:
        return None
    read = count(value.get("cached_input_tokens"))
    write = count(value.get("cache_write_input_tokens"))
    plain = incoming - (read or 0) - (write or 0)
    if plain < 0:
        return None
    return {"inputTokens": plain, "outputTokens": outgoing, "totalTokens": incoming + outgoing,
            **({"cacheReadTokens": read} if read is not None else {}),
            **({"cacheWriteTokens": write} if write is not None else {})}


def native_chunks(events):
    """Close blocks in order and assemble fragmented tool arguments before dispatch."""
    index, active, pieces, calls, usage, terminal = 0, "", [], {}, None, None
    for event in events:
        kind = event["type"]
        if kind == "error":
            raise RuntimeError(event["content"])
        if kind in ("content", "reasoning"):
            block = "text" if kind == "content" else "reasoning"
            if active != block:
                if active:
                    yield {"type": "block-end", "index": index, "block": {"type": active, "text": "".join(pieces)}}
                    index += 1
                active, pieces = block, []
                yield {"type": "block-start", "index": index, "blockType": block}
            pieces.append(event["content"])
            yield {"type": block + "-delta", "index": index, "text": event["content"]}
        elif kind == "tool_call":
            call = calls.setdefault(event.get("index", 0), {"type": "tool-call", "name": "", "arguments": ""})
            fn = event.get("function") or {}
            if event.get("id"):
                call["id"] = event["id"]
            call["name"] += fn.get("name") or ""
            call["arguments"] += fn.get("arguments") or ""
        elif kind == "usage":
            usage = native_usage(event["usage"])
        elif kind == "provider_terminal":
            terminal = event
    if active:
        yield {"type": "block-end", "index": index, "block": {"type": active, "text": "".join(pieces)}}
        index += 1
    if not terminal or terminal.get("status") != "completed":
        raise RuntimeError("模型请求未完整结束，已保留收到的内容。")
    for call in calls.values():
        if not call.get("id") or not call["name"]:
            raise RuntimeError("工具请求不完整，未执行。")
        yield {"type": "block-start", "index": index, "blockType": "tool-call"}
        yield {"type": "tool-call-delta", "index": index, "id": call["id"],
               "name": call["name"], "argumentsDelta": call["arguments"]}
        yield {"type": "block-end", "index": index, "block": call}
        index += 1
    if usage:
        yield {"type": "usage", "usage": usage}
    yield {"type": "finish", "reason": {"kind": "tool-calls" if calls else "stop"}}


class ModelBridge:
    def __init__(self, worker, *, prepare=None):
        self.worker = worker
        self.prepare = prepare or self._prepare
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="dsh-model")
        self.lock = threading.RLock()
        self.active = {}
        self.error = None
        self.images = {}

    def register_image(self, part, call_id=None):
        # DSH may normalize the pixels. Bind its opaque display name to the
        # original authorized Cowork attachment, never to a model-supplied path.
        name = uuid.uuid4().hex
        with self.lock:
            self.images[name] = (call_id, dict(part))
        return name

    def _image(self, name, role, call_id):
        with self.lock:
            item = self.images.get(name)
        if item and item[0] == call_id and role == ("tool" if call_id else "user"):
            return item[1]

    def submit(self, data):
        with self.lock:
            if data["key"] in self.active:
                raise RuntimeError("重复的模型请求。")
            self.active[data["key"]] = None
            self.pool.submit(self._execute, data)

    def cancel(self, key):
        with self.lock:
            stream = self.active.pop(key, None)
        if stream is not None:
            try:
                stream.close()
            except Exception as exc:
                log.warning("model_cancel_failed cause=%s", type(exc).__name__)

    def stop(self):
        with self.lock:
            keys = list(self.active)
        for key in keys:
            self.cancel(key)

    def close(self):
        self.stop()
        self.pool.shutdown(wait=True, cancel_futures=True)

    def _prepare(self, data):
        w, key = self.worker, data["key"]
        messages = request_messages(data, resolve_image=self._image)
        tools = [{"type": "function", "function": {k: item[k] for k in ("name", "description", "parameters")}}
                 for item in data["tools"] if item["name"] in {"cowork", "ask_user_question"}]
        context = {
            "enterprise_questions": list(w._enterprise_questions),
            "enterprise_accepted": lambda ids: w._enterprise_questions.__setitem__(
                slice(None), [q for q in w._enterprise_questions if q["id"] not in ids]),
            "chat_audit_version": int(w._enterprise_chat_audit.enterprise_negotiated),
            "client_request_id": key, "run_id": w.request_id, "turn_id": w.turn_id,
            "capture_request": lambda protocol, params: w._capture_request_snapshot(protocol, params, key),
        }
        return messages, tools, context

    def _execute(self, data):
        w, key = self.worker, data["key"]
        def cancelled():
            with self.lock:
                return w.is_stopped or key not in self.active

        def register(stream):
            with self.lock:
                if cancelled():
                    return False
                self.active[key] = stream
                return True

        def release(stream):
            with self.lock:
                if self.active.get(key) is stream:
                    self.active[key] = None

        try:
            if cancelled():
                return
            if not w.managed or self.error is not None:
                raise RuntimeError("本轮没有可用的受控模型授权。")
            messages, tools, context = self.prepare(data)
            context.update(abort_check=cancelled, register_stream=register, release_stream=release)
            log.info("managed_request_start run=%s request=%s", w.request_id, key)
            events = w.provider.chat_stream(messages, tools=tools, request_context=context)
            try:
                for chunk in native_chunks(events):
                    if cancelled():
                        return
                    w._call("model/frame", key=key, chunk=chunk)
            finally:
                # Release provider context variables on the thread that owns
                # the stream, including when an error chunk interrupts it.
                if callable(getattr(events, "close", None)):
                    events.close()
            log.info("managed_request_complete run=%s request=%s", w.request_id, key)
        except Exception as exc:
            if not cancelled():
                self.error = exc
                log.warning("managed_request_failed run=%s request=%s cause=%s", w.request_id, key, type(exc).__name__)
                try:
                    w._call("model/frame", key=key, error="Cowork 模型请求未能完成。")
                except Exception:
                    w.stop()
        finally:
            self.cancel(key)
