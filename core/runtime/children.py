"""Project engine-owned child activations from the parent journal, without
enrolling them in the Cowork engine's resumable agent pool."""
from __future__ import annotations

from urllib.parse import quote, unquote

PREFIX = "engine-child/"


def children(run, events):
    if not run:
        return {}
    run_id = run["id"]
    result = {}
    for record in events:
        event = record.get("payload") or record
        if event.get("type") != "agent_state":
            continue
        data = event.get("data") or {}
        if data.get("event_type") != "engine_child" or data.get("run_id") != run_id:
            continue
        activation, child = data.get("activation"), data.get("agent_id")
        if not child or not activation:
            continue
        identity = PREFIX + quote(run_id, safe="") + "/" + quote(activation, safe="")
        page = result.setdefault(identity, {
            "summary": {"id": identity, "name": data.get("name") or child, "status": "running",
                        "run_id": run_id, "started_at": data["timestamp"], "read_only": not data.get("local"),
                        "meta": {"engine": data["engine"], "child": child, "activation": activation}},
            "messages": [], "activity": [], "inbox": [], "has_more": False})
        summary, messages = page["summary"], page["messages"]
        if summary["meta"]["child"] != child:
            continue
        role, text = data.get("role"), data.get("text")
        if data.get("output") and (not messages or messages[-1]["content"] != data["output"]):
            role, text = "assistant", data["output"]
        if role in ("user", "assistant") and text:
            messages.append({"id": identity + "/" + str(data.get("message_seq", "end")),
                             "role": role, "content": text, "meta": {"turn_id": run_id}})
        if data.get("status") and data["status"] != "running":
            summary.update(status=data["status"], read_only=True, finished_at=data["timestamp"],
                           duration=max(0.0, data["timestamp"] - summary["started_at"]))
    if run["status"] not in {"queued", "running", "stopping"}:
        for page in result.values():
            summary = page["summary"]
            if summary["status"] == "running":
                summary.update(status="interrupted", read_only=True, last_error="主任务已结束，未收到子任务的完成回执。")
    return result


def control(service, cid, operation, agent_id, *, run_id=None, message_id=None, content=None, **_):
    parent = unquote(agent_id[len(PREFIX):].split("/", 1)[0])
    run = service.store.get_run(parent)
    if not run or run["conversation_id"] != cid or (run_id and run_id != parent):
        raise ValueError("子任务不属于当前会话或任务。")
    state = service.state
    page = children(run, state.runtime_journal.read_events(cid, parent)).get(agent_id)
    if page is None:
        raise ValueError("未找到该子任务的运行记录。")
    if operation == "history":
        return page
    if operation not in {"send", "interrupt"} or page["summary"]["read_only"]:
        raise ValueError("这个子任务只能查看。请在主对话中继续。")
    with state.lock:
        entry = state.active_workers.get(cid) or {}
        worker = entry.get("worker")
        if entry.get("run_id") != parent or not callable(getattr(worker, "control_child", None)):
            raise ValueError("主任务已结束，补充内容未送达。")
    meta = page["summary"]["meta"]
    return worker.control_child(meta["child"], meta["activation"], operation, message_id=message_id, content=content)
