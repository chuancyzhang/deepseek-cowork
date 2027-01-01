"""Product services shared by native engines. The model loop remains engine-owned."""
from __future__ import annotations

import json
import logging
import os
import threading
import time

from core.clarify_mode import (
    OFFICE_OUTPUT_PROFILE_DESIGN, OFFICE_OUTPUT_PROFILE_DOCX, OFFICE_OUTPUT_PROFILE_PPT,
    RUN_MODE_EXECUTION, RUN_MODE_GRILLING, WORKFLOW_MODE_OFFICE_HTML_FIRST, json_copy,
)
from core.capabilities.tool_tasks import ToolEventSignal
from core.engines.base import EngineWorker
from core.llm.factory import LLMFactory
from core.long_context import HISTORY_TOOL_NAMES


class ProductWorker(EngineWorker):
    """Bind the current user, project, tools and request policy to exactly one run."""

    # Suppress duplicate context only if the model receives earlier hidden rows.
    replays_product_context = True

    def _reply_sources(self):
        resources = getattr(self._team_space_client, "resources", None)
        sources = getattr(resources, "sources", None)
        return {"team_sources": json_copy(sources, [])} if isinstance(sources, list) and sources else {}

    def _office_instructions(self):
        dynamic_state_lines = []
        workflow_mode = str(self.run_context.get("workflow_mode") or "").strip()
        if workflow_mode == WORKFLOW_MODE_OFFICE_HTML_FIRST:
            profile = str(self.run_context.get("office_output_profile") or "free").strip()
            profile_guidance = {
                OFFICE_OUTPUT_PROFILE_PPT: (
                    "当前类型: PPT。请把 HTML 组织成演示文稿形态: 默认 16:9 画布、按页/幻灯片拆分、"
                    "清晰的标题层级和演示节奏，方便用户预览后继续生成 PPTX。"
                ),
                OFFICE_OUTPUT_PROFILE_DESIGN: (
                    "当前类型: 设计稿。请把 HTML 组织成设计稿形态: 画板、组件、状态、间距、色彩和视觉层级清晰，"
                    "方便用户直接评审 UI/视觉方案。"
                ),
                OFFICE_OUTPUT_PROFILE_DOCX: (
                    "当前类型: DOCX。请把 HTML 组织成文档形态: 标题层级、段落、表格、引用和分页语义清晰，"
                    "方便用户预览后继续生成 DOCX。"
                ),
            }.get(
                profile,
                "当前类型: 自由。请按报告、方案、分析或页面型交付物自由组织 HTML，优先保证内容完整和预览体验。",
            )
            dynamic_state_lines.extend(
                [
                    "",
                    "策略 [办公稿生成]:",
                    "1. 你当前正在处理办公稿生成请求。对用户不要称为 HTML 模式，但内部应优先用 HTML 作为可预览、可迭代的工作稿。",
                    f"2. {profile_guidance}",
                    "3. 新建或修改交付物时，优先在当前项目工作区生成 HTML 文件，并在完成回复中明确给出项目内文件路径。",
                    "4. 用户继续修改时，围绕已有 HTML 预览稿迭代；除非用户明确要求重做，尽量维护同一个主交付物。",
                    "5. 用户要求 PPTX、DOCX 或 PDF 时，先以已确认的 HTML 作为源稿，再生成对应办公文件，并说明源 HTML 与输出文件路径。",
                    "6. 不要只给 Markdown 摘要或口头描述；需要形成可交付内容时应落盘为可预览文件。",
                ]
            )
        return dynamic_state_lines

    def _current_run_mode(self):
        return self.run_context.get("mode") or RUN_MODE_EXECUTION

    def _is_grilling_mode(self):
        return self._current_run_mode() == RUN_MODE_GRILLING

    def _uses_team_tool(self, name):
        return (name == "team_resource" and getattr(getattr(self, "_team_space_client", None), "resources", None) is not None
                and not self.bootstrap.active and not self.is_subagent
                and self._current_run_mode() in ("execution", "grilling"))

    def _uses_communication(self, name):
        return (name == "conversation_communicate" and getattr(self, "communication", None) is not None
                and not self.is_subagent and self._current_run_mode() == "execution")

    def _data_security_event(self, event):
        self.observability_signal.emit(event)
        self.step_signal.emit("数据安全：" + str(event.get("message") or ""))

    def _close_data_security(self):
        run = self.data_security_run
        if run is not None:
            run.close()

    def _document_review_provider(self):
        """A separate transport with the same selected model and authorization.

        Office image batches must not share the main dialogue's active stream,
        replay history, or request snapshot. No model is selected implicitly.
        """
        provider = LLMFactory.create_provider(self.config_manager,
            self.run_context.get('selected_model_id'),
            reasoning_effort=self.run_context.get('reasoning_effort') or None,
            model_profile=self.run_context.get('selected_model_profile'))
        provider.data_security_run = self.data_security_run.fork()
        from core.team_spaces import resolve_run_binding, bind_space_provider
        binding = resolve_run_binding(self.chat_storage, self.conversation_id, self.run_context)
        if binding:
            if os.path.normcase(os.path.realpath(self.workspace_dir or '')) != os.path.normcase(os.path.realpath(binding['workspace_dir'])):
                provider.client.close()
                raise RuntimeError('空间任务目录与原会话不一致，未启动审稿。')
            provider = bind_space_provider(provider, binding,
                self.run_context.get('selected_model_profile') or self.config_manager.get_model_profile(self.run_context.get('selected_model_id')),
                client=self._team_space_client)
        capability = self._enterprise_capability_runtime
        if capability is not None:
            provider.enterprise_capability_guard = capability.check
            provider.client = provider.client.with_options(max_retries=0)
            provider.enterprise_replay_scope = (getattr(provider, 'enterprise_replay_scope', '')
                + ':capabilities:' + self._enterprise_capability_scope)
        return provider

    def _record_provider_attempt(self, attempt_id, payload):
        if not self.runtime_journal or not self.session_id:
            return None
        try:
            return self.runtime_journal.record_attempt(
                self.session_id,
                attempt_id,
                payload,
            )
        except Exception as exc:
            self.observability_signal.emit({
                "type": "runtime_journal_error",
                "stage": "provider_attempt",
                "attempt_id": str(attempt_id or ""),
                "error": str(exc),
                "timestamp": time.time(),
            })
            raise RuntimeError(f"provider attempt journal write failed: {exc}") from exc

    def _capture_request_snapshot(self, protocol, params, attempt_id):
        audit = self._enterprise_chat_audit
        if audit is not None:
            try:
                audit.capture(protocol, params, attempt_id)
            except Exception as exc:
                logger = logging.getLogger("core.agent")
                logger.error("enterprise.chat_audit_capture_failed request=%s reason=%s", attempt_id, type(exc).__name__)
                self.observability_signal.emit({"type": "enterprise_chat_audit", "status": "failed",
                    "message": "企业聊天请求未能保存，当前任务继续运行。", "request_id": attempt_id})
        if self.is_subagent or not self.session_id:
            return
        from core.request_snapshot import RequestSnapshotStore
        event = {"type": "request_snapshot", "request_id": attempt_id,
                 "run_id": self.request_id, "session_id": self.session_id,
                 "timestamp": time.time(), "status": "completed"}
        try:
            store = RequestSnapshotStore(self.config_manager.get_chat_history_dir())
            event["captured_at"] = store.capture(
                self.session_id, self.request_id, attempt_id, protocol, params)
        except Exception as exc:
            event.update(status="failed", error_type=type(exc).__name__,
                         message="最近一次请求快照未能保存，暂时无法下载；对话继续运行。")
        self.observability_signal.emit(event)

    def _tool_execution_policy(self, name, args=None):
        if self._uses_communication(name):
            return {"read_only": (args or {}).get("action") in {"inspect", "list"},
                    "destructive": False, "idempotent": True, "safe_retry": False}
        if self._uses_team_tool(name):
            return {"read_only": True, "destructive": False, "idempotent": True, "safe_retry": False}
        if name == "wait_tool":
            return {"read_only": not (isinstance(args, dict) and args.get("terminate") is True),
                    "destructive": False, "idempotent": True, "safe_retry": False}
        if self.bootstrap.active and name not in HISTORY_TOOL_NAMES:
            return {"read_only": False, "destructive": True, "idempotent": False, "safe_retry": False}
        getter = getattr(self.skill_manager, "get_tool_record", None)
        record = getter(name) if callable(getter) else None
        record = record if isinstance(record, dict) else {}
        metadata = record.get("metadata") if isinstance(record.get("metadata"), dict) else {}
        read_only = bool(record.get("read_only")) and not bool(record.get("destructive"))
        idempotent = bool(
            metadata.get("idempotent")
            or metadata.get("supports_idempotency_key")
            or record.get("idempotent")
        )
        if not self.execution_authorization.god_mode:
            from core.capabilities.execution_authorization import trusted_kind
            handler = getattr(self.skill_manager, "tools", {}).get(name)
            read_only = trusted_kind(name, handler) == "read"
            idempotent = False
        return {
            "read_only": read_only,
            "destructive": bool(record.get("destructive")),
            "idempotent": idempotent,
            "safe_retry": bool(read_only or idempotent),
        }

    def _call_run_tool(self, name, args, context):
        from core.turn_files import capture_owner
        with capture_owner(self.config_manager, self.session_id, self.request_id or self.turn_id, self.workspace_dir):
            return self._invoke_run_tool(name, args, context)

    def _invoke_run_tool(self, name, args, context):
        guard = self._team_space_guard
        if guard is not None:
            guard()
        runtime = self._enterprise_capability_runtime
        if runtime is not None:
            runtime.check()
        from core.capabilities.execution_authorization import invoke
        if self._uses_communication(name):
            communicate = self.communication.conversation_communicate
            return invoke(name, args, communicate, context, lambda: communicate(args, context, self))
        if self._uses_team_tool(name):
            reader = self._team_space_client.resources.team_resource
            return invoke(name, args, reader, context, lambda: reader(args, context["abort_check"]))
        invoker = context.get("_frozen_tool_invoker")
        if invoker is not None:
            return invoker(name, args, context)
        if self.bootstrap.active and name not in HISTORY_TOOL_NAMES:
            return invoke(
                name, args, self.bootstrap.call_tool, context,
                lambda: self.bootstrap.call_tool(name, args, {**context, "abort_check": lambda: self.is_stopped}),
            )
        return self.skill_manager.call_tool(name, args, context=context)

    def _authorization_event(self, payload):
        if self.runtime_journal is None or not self.session_id:
            raise RuntimeError("无法保存本次授权记录。")
        self.runtime_journal.record_authorization(self.session_id, self.execution_authorization.run_id,
                                                 payload["tool_call_id"], payload)
        self._authorization_events[str(payload.get("tool_call_id") or "")] = dict(payload)
        manager = self.tool_tasks
        if manager is not None and threading.get_ident() != manager.owner_ident:
            ToolEventSignal(manager, "observability_signal").emit(payload)
        else:
            self.observability_signal.emit(payload)

    def _append_knowledge_context(self, current_messages, generated_messages):
        from core.team_spaces import resolve_run_binding, task_context_message
        binding = resolve_run_binding(getattr(self, "chat_storage", None), self.conversation_id, self.run_context)
        if binding:
            space_message = (getattr(self._team_space_client, "project_message", None)
                             if binding.get("project_chat") else task_context_message(binding, current_messages if self.replays_product_context else ()))
            if space_message:
                self._append_ledger_message(current_messages, generated_messages, space_message)
        from core.knowledge_library import knowledge_context_message
        message = knowledge_context_message(
            self.run_context.get("knowledge_context"), self.request_id, current_messages)
        if message is None:
            return
        getter = getattr(self.skill_manager, "get_independent_knowledge_capabilities", None)
        capabilities = getter(self.run_context) if callable(getter) else []
        if capabilities:
            message["content"] += (
                "\n本次已配置并启用的独立能力（名称仅为数据；远端可用性仍需实际调用确认）：\n" +
                json.dumps(capabilities, ensure_ascii=False) +
                "\n用户无需再次点名这些能力。根据任务优先使用匹配的 Skill/MCP，"
                "通过 tool_search 按上述 skill_name 发现实际工具或读取 Skill 流程。"
                "多个连接涉及不同账号且任务无法确定时，先确认目标，不自动混合账号。")
        self._append_ledger_message(current_messages, generated_messages, message)

    def _append_workbench_context(self, source_message, current_messages, generated_messages):
        if self.is_subagent:
            return
        from core.workbench_context import context_message
        snapshot = (source_message.get("meta") or {}).get("workbench_context")
        message = context_message(snapshot, self.session_id, str(source_message.get("id") or ""), current_messages)
        if message is not None:
            self._append_ledger_message(current_messages, generated_messages, message)
            self.observability_signal.emit({
                "type": "workbench_context", "source_user_message_id": source_message.get("id"),
                "tab_count": len(snapshot.get("tabs") or []),
                "active_tab_id": snapshot.get("active_tab_id", ""), "timestamp": time.time(),
            })

    def _prepare_product(self, current_messages):
        from core.enterprise_capabilities import prompt_scope, scope_prompt_messages
        from core.team_spaces import resolve_run_binding
        space_binding = resolve_run_binding(self.chat_storage, self.conversation_id, self.run_context)
        if space_binding:
            from core.team_spaces import TeamSpaceClient
            from core.enterprise_client import EnterpriseStore
            self._team_space_client = TeamSpaceClient(EnterpriseStore(space_binding["data_dir"]),
                identity={"platform_id": space_binding["platform_id"], "member_id": space_binding["member_id"]})
            self._team_space_client.session()
            if space_binding.get("project_chat") and not self.is_subagent:
                from core.team_projects import prepare_project_context
                prepare_project_context(self._team_space_client, space_binding, current_messages, self.request_id,
                                        replay_context=self.replays_product_context)
                if not self.run_context.get("knowledge_context") and getattr(self._team_space_client, "library_context", None):
                    self.run_context["knowledge_context"] = self._team_space_client.library_context
        if "enterprise_capabilities" in self.run_context:
            from core.enterprise_capability_runtime import EnterpriseCapabilityRuntime
            manifest = self.run_context["enterprise_capabilities"]
            self._enterprise_capability_scope = prompt_scope(manifest)
            self._enterprise_capability_runtime = EnterpriseCapabilityRuntime(manifest, self.config_manager)
            self._enterprise_capability_runtime.install(self.skill_manager)
            logging.getLogger("core.agent").info("enterprise.capability_run_ready session=%s run=%s count=%d",
                self.conversation_id, self.request_id, len(manifest["items"]))
        binding = (self.run_context.get("selected_model_profile") or {}).get("enterprise")
        if space_binding:
            self.data_security_run.bind({**space_binding, "generation": self._team_space_client.generation})
        if self._enterprise_capability_runtime:
            self.data_security_run.bind(self._enterprise_capability_runtime.binding)
        self.data_security_run.bind(self._inherited_security)
        self.data_security_run.bind(binding)
        self._prepare_selected_mcp()
        current_messages = scope_prompt_messages(current_messages, self._enterprise_capability_scope)
        return current_messages

    def _prepare_selected_mcp(self):
        if not self.run_context.get("selected_skill_names"):
            return
        prepare = getattr(self.skill_manager, "prepare_selected_mcp", None)
        if prepare is None:
            return
        endpoints = self.skill_manager.selected_mcp(self.run_context)
        if not endpoints:
            return
        logger = logging.getLogger("core.agent")
        logger.info("mcp_selection_start run=%s count=%d", self.request_id, len(endpoints))
        try:
            prepare(self.run_context)
        except Exception as exc:
            logger.warning("mcp_selection_failed run=%s reason=%s", self.request_id, type(exc).__name__)
            raise
        logger.info("mcp_selection_ready run=%s count=%d", self.request_id, len(endpoints))

    def _bind_product_provider(self, provider):
        from core.data_security import fingerprint
        self.data_security_run.bind(getattr(provider, "enterprise_audit_binding", None))
        provider.data_security_run = self.data_security_run
        provider.data_security_owned = False
        self._security_compat |= bool(fingerprint(self.data_security_run.policy))
        from core.team_spaces import resolve_run_binding, bind_space_provider
        space_binding = resolve_run_binding(self.chat_storage, self.conversation_id, self.run_context)
        if space_binding:
            if os.path.normcase(os.path.realpath(self.workspace_dir or "")) != os.path.normcase(os.path.realpath(space_binding["workspace_dir"])):
                raise RuntimeError("空间任务目录与原会话不一致，已阻止继续执行。")
            from core.team_spaces import TeamSpaceClient
            from core.enterprise_client import EnterpriseStore
            if not self._team_space_client:
                self._team_space_client = TeamSpaceClient(EnterpriseStore(space_binding["data_dir"]),
                    identity={"platform_id": space_binding["platform_id"], "member_id": space_binding["member_id"]})
            provider = bind_space_provider(provider, space_binding,
                self.run_context.get("selected_model_profile") or self.config_manager.get_model_profile(self.run_context.get("selected_model_id")),
                client=self._team_space_client)
            self._team_space_guard = provider.team_space_guard
        capability_runtime = self._enterprise_capability_runtime
        if capability_runtime is not None:
            provider.enterprise_capability_guard = capability_runtime.check
            # All retry attempts must pass through the scoped authorization guard.
            provider.client = provider.client.with_options(max_retries=0)
            provider.enterprise_replay_scope = (getattr(provider, "enterprise_replay_scope", "")
                + ":capabilities:" + self._enterprise_capability_scope)
        if self._enterprise_chat_audit is None:
            from core.enterprise_chat_audit import ChatAuditCapture
            self._enterprise_chat_audit = ChatAuditCapture(self, provider, space_binding)
        return provider

    def _tool_context(self, name, args, call_id, execution_id, execution_policy, current_messages, provider):
        current_snapshot = []
        for msg in current_messages:
            if not isinstance(msg, dict):
                continue
            if msg.get("role") == "system":
                continue
            current_snapshot.append(json_copy(msg, {}))
        tool_context = {
            "execution_authorization": self.execution_authorization,
            "authorization_event": self._authorization_event,
            "abort_check": lambda: self.is_stopped,
            "session_id": self.session_id,
            "conversation_id": self.conversation_id,
            "workspace_dir": self.workspace_dir,
            "memory_project_dir": self.memory_project_dir,
            "step_signal": self.step_signal,
            "config_manager": self.config_manager,
            "task_automation_service": getattr(self.config_manager, "task_automation_service", None),
            "skill_manager": self.skill_manager,
            "chat_storage": self.chat_storage,
            "team_space_client": self._team_space_client,
            "agent_manager": self.agent_manager,
            "file_state": self.file_state_cache,
            "agent_state_signal": self.agent_state_signal,
            "observability_signal": self.observability_signal,
            "tool_call_id": call_id,
            "logical_execution_id": execution_id,
            "idempotency_key": (
                execution_id if execution_policy.get("idempotent") else ""
            ),
            "abort_signal": self.abort_signal,
            "current_agent_id": self.agent_id or (self.parent_agent_id or ""),
            "parent_agent_id": self.parent_agent_id or "",
            "is_subagent": self.is_subagent,
            "current_messages_snapshot": current_snapshot,
            "run_context": json_copy(self.run_context, {}),
            "model_api_protocol": getattr(provider, "api_protocol", ""),
            "model_supports_vision": bool(getattr(provider, "supports_vision", False)),
            "document_review_provider": self._document_review_provider,
            "document_review_attempt": self._record_provider_attempt,
            "document_review_audit": self._enterprise_chat_audit.capture,
            "document_review_audit_version": 1 if self._enterprise_chat_audit.enterprise_negotiated else 0,
            "run_id": self.request_id or self.turn_id or self.session_id,
            "turn_id": self.turn_id,
            "discovered_tool_names": self.discovered_tool_names,
        }
        if name == "history_search" and hasattr(self, "chat_candidates"):
            tool_context["chat_candidates"] = self.chat_candidates
        if name == "apply_patch" and self._security_compat and "[[CW:" in str(args):
            tool_context["restore_security_text"] = self.data_security_run.restore_text
        return tool_context

    def _close_product(self):
        audit = self._enterprise_chat_audit
        if audit is not None:
            try:
                audit.finish()
            except Exception as exc:
                logging.getLogger("core.agent").error("enterprise.chat_audit_schedule_failed reason=%s", type(exc).__name__)
        self._close_tool_tasks()
        if not self.is_subagent and self.execution_authorization._computer_state:
            from core.computer_use_backend import finish_run as finish_computer_run
            try:
                finish_computer_run(self.execution_authorization)
            except OSError as exc:
                self.observability_signal.emit({"type": "computer_cleanup_error", "error": str(exc),
                                               "run_id": self.execution_authorization.run_id})
        runtime = self._enterprise_capability_runtime
        if runtime is not None:
            try:
                runtime.close()
            except OSError as exc:
                logging.getLogger("core.agent").warning("enterprise.capability_cleanup_failed run=%s reason=%s",
                    self.request_id, type(exc).__name__)
        self._close_data_security()
        try:
            from core.browser_backend import finish_run
            finish_run(self.execution_authorization)
        except Exception as exc:
            self.observability_signal.emit({"type": "browser_cleanup_error", "error": str(exc),
                                           "run_id": self.execution_authorization.run_id})
