"""Translate native Session publications to the existing durable Cowork stream."""
from __future__ import annotations

import json
import logging
import queue
import threading
import time
import uuid
from types import SimpleNamespace

from core.capabilities.execution_authorization import ExecutionAuthorization
from core.capabilities.interaction import interaction_service
from core.runtime.product import ProductWorker
from core.runtime.tasks import EventSource
from core.storage.memory import resolve_memory_project
from core.llm.factory import LLMFactory
from .artifacts import Artifacts
from .model import ModelBridge
from .handoff import Binding, parts
from .metrics import AttemptMetrics

log = logging.getLogger("runtime.dsh")


class HarnessWorker(ProductWorker):
    replays_product_context = False

    def __init__(self, engine, snapshot, messages, config_manager, workspace_dir, *, session_id,
                 run_context, turn_id, request_id, skill_catalog_service=None, dependency_coordinator=None):
        super().__init__()
        self.engine, self.snapshot = engine, snapshot
        self.messages, self.config_manager = list(messages), config_manager
        self.workspace_dir, self.run_context = workspace_dir, run_context
        self.session_id, self.turn_id, self.request_id = session_id, turn_id, request_id
        self.execution_authorization = ExecutionAuthorization.start(config_manager, session_id, request_id, workspace_dir)
        self.current_assistant_message_id = uuid.uuid4().hex
        from .tools import CoworkTools
        self._stop = threading.Event()
        self.tools = CoworkTools(self, skill_catalog_service, dependency_coordinator)
        self._ready = threading.Event()
        self._guidance_lock = threading.Lock()
        self._guidance = []
        self._closed = threading.Event()
        self._host = self.binding = None
        self._fragments, self._settled = [], []
        self._attempt = None
        self._index = self._seq = -1
        self._tools = {}
        self.metrics = AttemptMetrics(self)
        self.artifacts = Artifacts(self)
        self._withdrawn = set()
        self._interactions = threading.Lock()
        self._cancel_at = None
        self._handoff_valid = True
        self._abort_failed = False
        self.conversation_id = session_id
        self.is_subagent = False
        self.agent_id = self.parent_agent_id = ""
        self.agent_manager = self._team_space_client = self._team_space_guard = None
        self._enterprise_capability_runtime = self._enterprise_chat_audit = self._inherited_security = None
        self._enterprise_capability_scope = ""
        self._enterprise_questions = []
        self._authorization_events = {}
        self._security_compat = False
        self.bootstrap = SimpleNamespace(active=False)
        self.chat_storage = getattr(config_manager, "runtime_storage", None)
        self.runtime_journal = getattr(config_manager, "runtime_journal", None)
        self.step_signal, self.abort_signal = self.output_signal, EventSource()
        self.file_state_cache = {"reads": {}}
        self.tool_tasks = self.tools.tasks
        self.discovered_tool_names = self.tools.discovered
        self.memory_project_dir = resolve_memory_project(config_manager, workspace_dir, storage=self.chat_storage,
                                                         conversation_id=session_id, run_context=run_context)
        from core.data_security import begin_run
        self.data_security_run = begin_run(config_manager, scope=session_id, run_id=request_id,
            callback=self._data_security_event, abort_check=self._stop.is_set)
        self.provider = self.model_bridge = None
        self.managed = False

    @property
    def skill_manager(self):
        return self.tools.manager

    @property
    def is_stopped(self):
        return self._stop.is_set()

    def _close_tool_tasks(self):
        self.tools.close()

    def _append_ledger_message(self, current, generated, message):
        # DSH owns its provider transcript. These are submission observations, never visible messages.
        current.append(message)
        generated.append(message)

    def _prepare_run(self):
        self.messages = self._prepare_product(self.messages)
        from core.team_spaces import resolve_run_binding
        binding = resolve_run_binding(self.chat_storage, self.session_id, self.run_context)
        if binding:
            self.run_context["team_space"] = binding
        if self.data_security_run.binding:
            self.run_context["host_model_required"] = True
        meta = self.messages[-1].get("meta") or {}
        if meta.get("enterprise_submission"):
            self._enterprise_questions.append(meta["enterprise_submission"])

    def _bind_model(self, model):
        self.managed = bool(model.get("managed"))
        profile = self.run_context.get("selected_model_profile") or {}
        if self.managed:
            self.provider = LLMFactory.create_provider(self.config_manager, self.run_context.get("selected_model_id"),
                reasoning_effort=self.run_context.get("reasoning_effort") or None, model_profile=profile)
            self.model_bridge = ModelBridge(self)
        else:
            self.provider = SimpleNamespace(api_protocol="anthropic", supports_vision=profile.get("supports_vision"))
        self.provider = self._bind_product_provider(self.provider)
        if self._team_space_guard:
            self._team_space_guard()
        if self._enterprise_capability_runtime:
            self._enterprise_capability_runtime.check()

    def _call(self, action, **args):
        return self._host.call(action, run=self.request_id, session=self.binding.session, **args)

    def stop(self):
        if self._stop.is_set():
            return
        self._cancel_at = time.monotonic()
        self._stop.set()
        self.execution_authorization.cancel()
        if self.model_bridge:
            self.model_bridge.stop()
        if self._ready.is_set() and not self._closed.is_set():
            threading.Thread(target=self._cancel, daemon=True).start()

    def _cancel(self):
        try:
            self._call("cancel", timeout=8)
        except Exception as exc:
            log.warning("dsh_cancel_unconfirmed run=%s cause=%s", self.request_id, type(exc).__name__)

    def control_child(self, child, activation, operation, *, message_id=None, content=None):
        if self.managed or self._closed.is_set() or self._stop.is_set():
            raise ValueError("子任务已停止。")
        return self._call("child", child=child, activation=activation, operation=operation,
                          request=message_id, text=content)

    def _guidance_parts(self, message):
        observations = []
        self._append_workbench_context(message, list(self.messages), observations)
        submission = (message.get("meta") or {}).get("enterprise_submission")
        if submission and submission not in self._enterprise_questions:
            self._enterprise_questions.append(submission)
        return self._input_parts(message, "\n".join(m["content"] for m in observations))

    def _input_parts(self, message, context):
        return parts(message, context, register=self.model_bridge.register_image if self.managed else None)

    def steer(self, message, expected_turn_id=None):
        response = {"turn_id": self.turn_id, "accepted": False}
        if expected_turn_id != self.turn_id or self._closed.is_set() or self._stop.is_set():
            return {**response, "error": "turn_not_active"}
        with self._guidance_lock:
            if self._closed.is_set() or self._stop.is_set():
                return {**response, "error": "turn_not_active"}
            if not self._ready.is_set():
                # Keep messages ordered even while Node and its plugins start.
                self._guidance.append(message)
                return {**response, "accepted": True, "queued": True}
            try:
                outcome = self._call("steer", request=message["id"], content=self._guidance_parts(message))
                if not outcome.get("accepted"):
                    self._handoff_valid = False
                return {**response, **outcome}
            except Exception as exc:
                self._handoff_valid = False
                return {**response, "error": str(exc)}

    def _flush_guidance(self):
        deliveries = []
        with self._guidance_lock:
            self._ready.set()
            for message in self._guidance:
                accepted = False
                if not self._stop.is_set() and not self._closed.is_set():
                    try:
                        outcome = self._call("steer", request=message["id"], content=self._guidance_parts(message))
                        accepted = bool(outcome.get("accepted"))
                    except Exception as exc:
                        log.warning("dsh_steer_failed run=%s message=%s cause=%s",
                                    self.request_id, message["id"], type(exc).__name__)
                deliveries.append((message["id"], accepted))
                if not accepted:
                    self._handoff_valid = False
            self._guidance.clear()
        # The coordinator serializes receipts with new submissions. Release
        # this lock first so a concurrent steer can finish its submission.
        for identity, accepted in deliveries:
            self.observability_signal.emit({"type": "guidance_delivery", "message_id": identity,
                                            "accepted": accepted})

    def _interaction(self, kind, data):
        key = data["key"]
        def cancelled():
            return self._stop.is_set() or self._closed.is_set() or key in self._withdrawn

        try:
            with self._interactions:
                if cancelled():
                    return
                approval = kind == "approval/request"
                questions = data.get("questions") or []
                intent = (questions[0].get("intent") or {}) if len(questions) == 1 else {}
                decision = intent.get("kind") in {"approval", "plan-review"}
                details = [{**q, "question": "\n".join(filter(None, [q["question"], q.get("detail")]))} for q in questions]
                result = interaction_service.create_request(
                    self.session_id, "approval" if approval or decision else "questionnaire",
                    (details[0]["question"] if decision else data.get("reason") or data.get("tool") or "请回答以下问题"),
                    title="DSH 请求批准" if approval or decision else "DSH 提问",
                    source_tool=data.get("tool") or "ask_user_question",
                    metadata={"run_id": self.request_id, "tool_call_id": data.get("callId")},
                    questions=[] if decision else details, allow_free_text=not approval and not decision,
                    wait_for_submission=True, require_receiver=True, abort_check=cancelled)
                if cancelled():
                    return
                allowed = result.get("status") == "completed" and result.get("approved")
                if approval:
                    value = "allowed-once" if allowed else "rejected"
                elif decision:
                    choice = intent["approve"] if allowed else intent.get("reject") or next(
                        (o["label"] for o in questions[0]["options"] if o["label"] != intent["approve"]), "")
                    value = {"answers": [{"id": questions[0]["id"], "selected": [choice]}] if choice else []}
                else:
                    value = {"answers": [{"id": qid, "selected": item.get("selected_options") or [],
                                          **({"custom": item["text"]} if item.get("text") else {})}
                                         for qid, item in (result.get("answers") or {}).items()]}
                self._call("respond", key=key, value=value)
        except Exception as exc:
            if not cancelled():
                log.error("dsh_reply_error run=%s cause=%s", self.request_id, type(exc).__name__)
                self.output_signal.emit("未能提交 DSH 回答，已请求停止本轮。")
                self.stop()

    def _event(self, kind, data):
        if "seq" in data and not data.get("child"):
            if data["seq"] <= self._seq:
                return
            self._seq = data["seq"]
        if kind == "model":
            if not self.managed:
                raise RuntimeError("DSH 请求的模型通道与本任务不匹配。")
            self.model_bridge.submit(data)
        elif kind == "model/closed":
            self.model_bridge.cancel(data["key"])
        elif kind == "request/start":
            self.metrics.start(data["attempt"])
        elif kind == "request/abandoned":
            self.metrics.finish("interrupted")
        elif kind == "context":
            if not self.managed and data.get("snapshot"):
                self._capture_request_snapshot("dsh.generate", data["snapshot"], self.metrics.open or self.request_id)
            self.metrics.emit("system_prompt", context_usage=data["usage"], context_capacity=data.get("capacity"))
        elif kind == "child/usage":
            self.metrics.record(data)
        elif kind == "child/state":
            self.agent_state_signal.emit({**data, "event_type": "engine_child", "run_id": self.request_id,
                                          "timestamp": time.time(), "engine": self.snapshot["id"]})
        elif kind == "delta":
            self.metrics.start(data["attempt"])
            if data["attempt"] != self._attempt:
                self._attempt, self._index = data["attempt"], -1
            if data["index"] <= self._index:
                return
            self._index = data["index"]
            if data["kind"] == "reasoning-delta":
                self.thinking_signal.emit(data["text"])
            else:
                self._fragments.append(data["text"])
                self.content_signal.emit(data["text"])
        elif kind in ("assistant/message", "assistant/attempt"):
            observed = "".join(self._fragments)
            text = data.get("text") or observed
            if text != observed:
                if text.startswith(observed):
                    self.content_signal.emit(text[len(observed):])
                else:
                    self.content_snapshot_signal.emit("".join(self._settled) + text)
            self._settled.append(text)
            self._fragments.clear()
            self.metrics.record(data)
            self.metrics.finish("interrupted" if data.get("interrupted") or kind == "assistant/attempt" else "completed")
        elif kind == "files/begin":
            self.artifacts.begin(data)
        elif kind == "files/end":
            self.artifacts.finish(data["key"])
        elif kind == "tool/call":
            try:
                args = json.loads(data["args"])
            except (ValueError, TypeError):
                args = {"raw": data["args"]}
            name = data["name"]
            if name == "cowork" and isinstance(args, dict) and args.get("action") == "call" and args.get("name"):
                name, args = args["name"], args.get("arguments") or {}
            call = {"id": data["id"], "name": name, "args": args}
            self._tools[data["id"]] = call
            self.tool_call_signal.emit(call)
        elif kind == "tool/result":
            call = self._tools.pop(data["id"], {"id": data["id"], "name": "DSH"})
            if call["name"] == "present" and not data["failed"] and isinstance(call.get("args"), dict):
                self.artifacts.present(call["args"])
            result = self.tools.take_result(data["id"])
            self.tool_result_signal.emit({**call, "result": data["result"], "result_obj": result,
                                          "meta": {"failed": data["failed"] or bool(result and result.get("ok") is False)}})
        elif kind == "cowork":
            threading.Thread(target=self.tools.answer, args=(data,), daemon=True).start()
        elif kind in ("approval/request", "user-questions/request"):
            threading.Thread(target=self._interaction, args=(kind, data), daemon=True).start()
        elif kind == "withdraw":
            self._withdrawn.add(data["key"])
        elif kind == "llm/retry":
            self.output_signal.emit(f"DSH 正在重试，第 {data['retry']} 次。")
            self.metrics.emit("provider_retry", request_id=self.metrics.open or self.request_id, **data)

    def _context(self):
        from core.storage.memory import MemoryStore
        memory = MemoryStore(self.config_manager.get_chat_history_dir())
        ctx = self.run_context
        lines = [self.binding.history()]
        if self.binding.truncated:
            log.info("dsh_handoff_trimmed session=%s run=%s rows=%s", self.session_id, self.request_id, len(self.binding.rows))
            self.output_signal.emit("历史较长，本轮仅带入近期内容和长消息的首尾，完整记录仍可在聊天中查看。")
        lines.extend(self._office_instructions())
        for label, value in [("回答偏好", memory.read_soul()), ("长期记忆", memory.read_summary()),
                             ("项目记忆", memory.read_summary("workspace", self.memory_project_dir) if self.memory_project_dir else ""),
                             ("专家指引", ctx.get("agent_system_prompt")),
                             ("工作目录", ctx.get("workspace_roots"))]:
            if value:
                lines.append(label + "\n" + (value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)))
        observations = []
        current = list(self.messages)
        self._append_workbench_context(self.messages[-1], current, observations)
        self._append_knowledge_context(current, observations)
        lines.extend(message["content"] for message in observations)
        if self.managed or observations or ctx.get("selected_skill_names"):
            lines.append("Cowork 中的工具通过 cowork 调用。先用 action=search 搜索工具名或技能名，再用 action=call、name、arguments 执行。")
        if ctx.get("creation_session"):
            lines.append("本轮在 Cowork 创造模式中。用 cowork 搜索 text_file_read、apply_patch 等宿主工具，"
                         "通过宿主提交界面修改并检查预览回执。")
        if ctx.get("team_space"):
            lines.append("这是受控团队任务。需要团队资料时在 cowork 中搜索 team_resource，按实际读取的版本标注引用。")
        for name in ctx.get("selected_skill_names") or []:
            prompt = self.tools.manager.get_full_skill_prompt(name)
            if prompt:
                lines.append(prompt)
        return "\n\n".join(filter(None, lines))

    def _execute_native(self, host, model):
        self.model = model["model"]
        self._host = host
        self.tool_tasks.owner_ident = threading.get_ident()
        current = self.messages[-1]
        if current["role"] != "user":
            raise ValueError("未找到当前任务的用户输入。")
        self._bind_model(model)
        home = host.home if self.managed else host.generation / "home"
        self.binding = Binding(home, self.session_id, self.workspace_dir,
                               self.messages[:-1], model.get("endpoint", "managed"))
        content = self._input_parts(current, self._context())
        if self._stop.is_set():
            return
        opened = host.call("open", cwd=self.workspace_dir, session=self.binding.session,
                           provider="deepseek-official", model=model["model"], effort=model.get("effort"),
                           vision=bool(self.provider.supports_vision))
        self.binding.pending(opened["sessionId"], self.request_id)
        events = host.listen(self.request_id, self.binding.session)
        outstanding = False
        try:
            if self._stop.is_set():
                return
            # A pipe timeout after writing the prompt is ambiguous: cancel by run id.
            outstanding = True
            self._call("prompt", request=self.request_id, content=content, fullAccess=self.execution_authorization.god_mode)
            self._flush_guidance()
            if self._stop.is_set():
                self._cancel()
            while True:
                if self._cancel_at and time.monotonic() - self._cancel_at > 12:
                    raise RuntimeError("未能及时确认 DSH 已停止，请检查原生任务。")
                try:
                    self.tools.drain()
                    event = events.get(timeout=.2)
                except queue.Empty:
                    continue
                if event.get("error"):
                    raise RuntimeError(event["error"])
                kind, data = event["type"], event["data"]
                if kind == "end":
                    outstanding = False
                    if self.model_bridge and self.model_bridge.error:
                        raise self.model_bridge.error
                    if data["kind"] != "completed":
                        reason = (data.get("error") or {}).get("message") or data["kind"]
                        raise RuntimeError("DSH 任务未完成 · " + reason)
                    return
                self._event(kind, data)
        finally:
            self._closed.set()
            try:
                if outstanding:
                    self._handoff_valid = False
                    self.execution_authorization.cancel()
                    if self.model_bridge:
                        self.model_bridge.stop()
                    try:
                        host.abort_run(self.request_id, self.binding.session)
                    except Exception:
                        self._abort_failed = True
                        raise
            finally:
                host.detach(self.request_id, self.binding.session)
                self.artifacts.close()

    def run(self):
        result = {"turn_id": self.turn_id, "request_id": self.request_id, "engine": self.snapshot,
                  "message_id": self.current_assistant_message_id, "generated_messages": []}
        try:
            self._prepare_run()
            with self.engine.lease(self.snapshot, self.run_context, self.request_id) as (host, model):
                try:
                    self._execute_native(host, model)
                finally:
                    if self.model_bridge:
                        self.model_bridge.close()
                    if self.managed and self.provider is not None:
                        self.provider.close()
        except Exception as exc:
            result.update(error=str(exc), error_type=type(exc).__name__)
            log.warning("dsh_run_failed session=%s run=%s cause=%s",
                        self.session_id, self.request_id, type(exc).__name__)
        finally:
            self._closed.set()
            try:
                try:
                    if not self._ready.is_set():
                        self._flush_guidance()
                finally:
                    self._close_product()
            except Exception as exc:
                log.exception("dsh_cleanup_failed run=%s", self.request_id)
                result.setdefault("error", str(exc))
                result.setdefault("error_type", type(exc).__name__)
        if self.model_bridge and self.model_bridge.error:
            error = self.model_bridge.error
            result.update(error=str(error), error_type=type(error).__name__)
        elif self._stop.is_set() and not self._abort_failed:
            result.update(error="Run interrupted by user.", error_type="Interrupted")
        text = "".join(self._settled + self._fragments)
        result["content"] = text
        self.metrics.finish("interrupted" if "error" in result else "completed")
        result["usage"] = self.metrics.totals
        if text or self.artifacts.presented:
            result["generated_messages"].append({
                "role": "assistant", "id": self.current_assistant_message_id, "content": text,
                "meta": {**self._reply_sources(), "turn_id": self.turn_id, "request_id": self.request_id, "engine_id": "dsh",
                         "runtime_repair_only": bool(result.get("error")),
                         "presented_files": self.artifacts.presented,
                         "dsh_status": "interrupted" if result.get("error") else "completed"}})
        log.info("dsh_run_end session=%s run=%s success=%s", self.session_id, self.request_id, "error" not in result)
        self.finished_signal.emit(result)

    def committed(self, messages):
        with self._guidance_lock:
            if self.binding and self._handoff_valid and not self.managed:
                self.binding.commit(messages, self.request_id)
