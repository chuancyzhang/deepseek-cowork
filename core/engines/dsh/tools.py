"""An allowlisted view of the current Cowork skill catalog for one DSH run."""
from __future__ import annotations

import json
import queue
import threading

from core.capabilities.execution_authorization import bind_authorization
from core.capabilities.tool_tasks import ToolTaskManager
from core.tool_images import build_messages_tool_output, tool_image_content_parts


class CoworkTools:
    def __init__(self, worker, catalog, coordinator):
        self.worker = worker
        self.catalog = catalog
        self.coordinator = coordinator
        self._manager = None
        self.discovered = set()
        self.lock = threading.RLock()
        self.lease = None
        self.results = {}
        journal = getattr(worker.config_manager, "runtime_journal", None)
        self.tasks = ToolTaskManager(worker.session_id, worker.request_id,
            persist=lambda identity, data: journal.record_tool(worker.session_id, identity, data) if journal else None,
            abort_check=worker._stop.is_set)

    @property
    def manager(self):
        with self.lock:
            if self._manager is None:
                w = self.worker
                from core.browser_backend import bind_run
                w.run_context["browser_backend"] = bind_run(w.config_manager, w.execution_authorization, worker=True)
                if self.catalog is None:
                    from core.capabilities.skill_manager import SkillManager
                    self._manager = SkillManager(w.workspace_dir, w.config_manager, load_mcp_tools=False)
                else:
                    self._manager = self.catalog.snapshot().runtime(w.workspace_dir, config_manager=w.config_manager,
                                                                    dependency_coordinator=self.coordinator)
                media = getattr(w.config_manager, "multimedia_host", None)
                if media:
                    self.lease = media.bind_run()
                self._manager.browser_run_context = w.run_context
                from core.long_context import desktop_history_enabled, register_history_tools
                if desktop_history_enabled(w.run_context):
                    register_history_tools(self._manager)
            return self._manager

    def search(self, query):
        ctx = self.worker.run_context
        definitions = self.manager.get_tool_definitions(run_mode=ctx.get("mode"), include_deferred=True, run_context=ctx)
        definitions = list(definitions)
        if self.worker._uses_team_tool("team_resource"):
            from core.team_resources import resource_tool
            definitions.append(resource_tool())
        if self.worker._uses_communication("conversation_communicate"):
            definitions.append(self.worker.communication.definition)
        terms = str(query or "").casefold().split()
        hits = []
        for item in definitions:
            fn = item.get("function") or {}
            name = fn.get("name")
            if not name or name in ("tool_search", "request_user_input", "wait_tool", "terminate_tool"):
                continue
            info = (name + " " + str(fn.get("description", "")) + " " +
                    str(self.manager.get_skill_of_tool(name) or "")).casefold()
            rank = sum(5 if word in name.casefold() else 1 for word in terms if word in info)
            if rank or not terms:
                hits.append((-rank, name, fn))
        result = [item[2] for item in sorted(hits, key=lambda hit: hit[:2])[:8]]
        with self.lock:
            self.discovered.update(item["name"] for item in result)
        return result

    def execute(self, request):
        w = self.worker
        args = request["args"]
        w.execution_authorization.check()
        if args.get("action") == "search":
            return self.search(args.get("query", ""))
        name = str(args.get("name", ""))
        params = args.get("arguments") or {}
        if args.get("action") != "call" or name not in self.discovered or not isinstance(params, dict):
            raise ValueError("请先搜索本轮可用的 Cowork 工具，再按返回的参数格式调用。")
        if not (w._uses_team_tool(name) or w._uses_communication(name)):
            access = self.manager.validate_tool_run_access(name, run_context=w.run_context,
                                                            discovered_tool_names=self.discovered)
            if not access["ok"]:
                raise ValueError(access["error"])
        call = request["callId"]
        identity = "dsh-" + request["key"]
        policy = w._tool_execution_policy(name, params)
        context = w._tool_context(name, params, call, identity, policy, w.messages, w.provider)
        if request.get("isSubagent"):
            context["is_subagent"] = True
        def invoke():
            with bind_authorization(w.execution_authorization):
                return w._call_run_tool(name, params, context)
        with self.lock:
            task, _ = self.tasks.submit(identity, name, params, call, invoke, read_only=policy["read_only"])
        while not task.done.wait(.2):
            w.execution_authorization.check()
        if task.error:
            raise task.error
        return task.result

    def drain(self):
        while True:
            try:
                signal, args = self.tasks.events.get_nowait()
            except queue.Empty:
                return
            if signal != "tool_task_started":
                getattr(self.worker, signal).emit(*args)

    def take_result(self, call_id):
        with self.lock:
            return self.results.pop(call_id, None)

    def _output(self, result, call):
        parts = tool_image_content_parts(result)
        if not parts:
            return {"text": result if isinstance(result, str) else json.dumps(result, ensure_ascii=False)}
        # The host retains local paths. Pass only authenticated image bytes to
        # the native attachment store, and correlate managed images per call.
        payload = {k: v for k, v in result.items() if k != "content_parts"}
        blocks = build_messages_tool_output(payload, parts,
            supports_vision=bool(self.worker.provider.supports_vision), tool_call_id=call)
        originals = iter(part for part in parts if part["type"] == "input_image")
        images, text = [], []
        for block in blocks:
            if block["type"] == "text":
                text.append(block["text"])
                continue
            source, part = block["source"], next(originals)
            name = self.worker.model_bridge.register_image(part, call) if self.worker.managed else part.get("name")
            images.append({"type": "image", "data": source["data"], "mediaType": source["media_type"],
                           **({"name": name} if name else {})})
        return {"text": "\n".join(text), "images": images}

    def answer(self, request):
        try:
            result = self.execute(request)
            if isinstance(result, dict):
                with self.lock:
                    self.results[request["callId"]] = result
            value = self._output(result, request["callId"])
        except Exception as exc:
            value = {"error": str(exc)[:600]}
        if not self.worker._closed.is_set():
            try:
                self.worker._call("respond", key=request["key"], value=value)
                self.tasks.mark_delivered("dsh-" + request["key"], request["callId"])
            except (RuntimeError, OSError):
                self.worker.output_signal.emit("DSH 未确认收到宿主工具结果，请检查已完成的操作。")
                self.worker.stop()

    def close(self):
        self.tasks.close()
        self.drain()
        if self.lease is not None:
            self.lease.close()
            self.lease = None
