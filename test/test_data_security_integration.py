import copy
import json
import tempfile
import unittest
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import MagicMock, patch

from core.data_security import begin_run, normalize_config
from core.llm.providers import AnthropicProvider
from core.conversation_render import project_visible_messages


def enabled():
    return normalize_config({"enabled": True, "tokenize": True, "categories": {"email": True, "phone": True}})


class DataSecurityIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        patcher = patch("bundled_plugins.data_security.events.append")
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_restored_reply_save_queue_and_unacknowledged_restart_recovery(self):
        from core.chat_storage import ChatStorage
        from core.chat_save_queue import ChatSaveRequest, ChatSaveWorker
        from core.chat_recovery_journal import ChatRecoveryJournal
        from core.conversation_render import project_visible_messages
        token = "[[CW:111111111111:email:1111111111111111]]"
        path = str(Path(self.temp.name) / "queue-history.sqlite")
        messages = [{"id": "u-queue", "role": "user", "content": "alice@example.org"},
                    {"id": "a-queue", "role": "assistant", "content": token,
                     "meta": {"security_display_content": "alice@example.org", "data_security_tokens": True}}]
        request = ChatSaveRequest("queue-session", messages, "test", "completed", {}, 0, revision=1)
        journal = ChatRecoveryJournal(self.temp.name)
        journal.record(request)
        worker = ChatSaveWorker(path, debounce_ms=0)
        worker.start()
        try:
            self.assertTrue(worker.enqueue(request))
            self.assertTrue(worker.wait_for_revision("queue-session", 1, timeout_ms=3000))
        finally:
            self.assertTrue(worker.stop_worker())
        storage = ChatStorage(path)
        # Simulate restart before the UI received the successful write ack.
        _, errors = ChatRecoveryJournal(self.temp.name).recover_into(storage)
        self.assertFalse(errors)
        reopened = storage.get_messages("queue-session")
        self.assertEqual(len(reopened), 2)
        self.assertEqual(reopened[-1]["content"], token)
        self.assertEqual(project_visible_messages(reopened)[-1]["content"], "alice@example.org")


    def test_chat_and_responses_hook_after_attachment_expansion(self):
        from test_deepseek_provider import TestOpenAIProviderDeepSeek
        helper = TestOpenAIProviderDeepSeek()
        self.addCleanup(helper.doCleanups)
        attachment = Path(self.temp.name) / "input.txt"
        attachment.write_text("alice@example.org", encoding="utf-8")
        for protocol in ("chat_completions", "responses"):
            with self.subTest(protocol=protocol):
                provider, client = helper._build_provider(base_url="https://example.test/v1", model_name="model", api_protocol=protocol)
                provider.prompt_cache_key_param = "prompt_cache_key"
                provider.data_security_run = begin_run(policy=enabled(), scope=protocol, data_dir=self.temp.name)
                client.chat.completions.create.return_value = [SimpleNamespace(
                    choices=[SimpleNamespace(delta=SimpleNamespace(content="done", reasoning_content=None, tool_calls=[]), finish_reason="stop")], usage=None)]
                client.responses.create.return_value = [SimpleNamespace(type="response.completed", response=SimpleNamespace(
                    id="resp", status="completed", output=[], usage=None))]
                messages = [{"role": "system", "content": "alice@example.org"},
                            {"role": "user", "content": "13800138000", "content_parts": [{"type": "input_file", "path": str(attachment)}]}]
                original = copy.deepcopy(messages)
                list(provider.chat_stream(messages, prompt_cache_key="stable"))
                self.assertEqual(messages, original)
                call = client.chat.completions.create if protocol == "chat_completions" else client.responses.create
                self.assertEqual(call.call_count, 1)
                payload = call.call_args.kwargs
                items = payload["messages" if protocol == "chat_completions" else "input"]
                self.assertIn("alice@example.org", str(items[0]))
                self.assertNotIn("alice@example.org", str(items[1]))
                self.assertNotIn("13800138000", str(items[1]))
                self.assertEqual(payload.get("prompt_cache_key"), "stable")

    def test_anthropic_sdk_receives_projected_user_and_original_auth_system(self):
        module = ModuleType("anthropic")
        client = MagicMock()
        module.Anthropic = MagicMock(return_value=client)
        with patch.dict("sys.modules", {"anthropic": module}):
            provider = AnthropicProvider("real-auth-test", "https://example.test", "model")
        provider.data_security_run = begin_run(policy=enabled(), scope="anthropic", data_dir=self.temp.name)
        client.messages.stream.return_value.__enter__.return_value = iter([SimpleNamespace(type="message_stop")])
        list(provider.chat_stream([{"role": "system", "content": "alice@example.org"}, {"role": "user", "content": "alice@example.org"}]))
        params = client.messages.stream.call_args.kwargs
        self.assertIn("alice@example.org", str(params["system"]))
        self.assertNotIn("alice@example.org", str(params["messages"]))
        self.assertEqual(module.Anthropic.call_args.kwargs["api_key"], "real-auth-test")

    def test_worker_defers_entire_batch_and_regenerates_once_before_execution(self):
        import test_agent_bootstrap as bootstrap
        worker_ref = {}

        def ready(worker):
            worker.data_security_run.policy = enabled()
            worker.data_security_run.data_dir = worker.workspace_dir
            worker._security_compat = True
            worker_ref["worker"] = worker

        def opaque_round():
            run = worker_ref["worker"].data_security_run
            token = run.project_request({"messages": [{"role": "user", "content": "alice@example.org"}]}, "chat_completions")["messages"][0]["content"]
            yield {"type": "reasoning", "content": "read"}
            yield bootstrap.tool_call("read_file", "opaque", json.dumps({"path": token}))
            yield {**bootstrap.tool_call("read_file", "other", '{"path":"other.txt"}'), "index": 1}

        requests, result, events, calls, _, _ = bootstrap.TestAgentBootstrap().run_worker(
            [opaque_round, [bootstrap.tool_call("read_file", "real", '{"path":"alice@example.org"}')],
             [{"type": "content", "content": "done"}]],
            history=[{"role": "user", "content": "read alice@example.org"}],
            profile={**bootstrap.PROFILE, "bootstrap_plugin": ""}, on_worker_ready=ready)
        self.assertNotIn("error", result)
        self.assertEqual(calls, [("read_file", {"path": "alice@example.org"})])
        self.assertEqual(len(requests), 3)
        skipped = [m for m in result["generated_messages"] if m.get("role") == "tool" and "not_executed_protected_data" in m.get("content", "")]
        self.assertEqual(len(skipped), 2)
        first_feedback = json.loads(skipped[0]["content"])
        self.assertNotIn("alice@example.org", str(first_feedback))
        self.assertEqual(sum(e.get("event") == "arguments" for e in events), 1)
        self.assertTrue(worker_ref["worker"].data_security_run.closed)

    def test_unresolved_second_round_is_saved_as_display_only_without_execution(self):
        import test_agent_bootstrap as bootstrap
        from core.message_persistence import project_provider_messages
        def ready(worker):
            worker.data_security_run.policy = enabled()
            worker.data_security_run.data_dir = worker.workspace_dir
            worker._security_compat = True
        _, result, _, calls, _, _ = bootstrap.TestAgentBootstrap().run_worker(
            [[bootstrap.tool_call("read_file", "unknown-1", '{"path":"[[CW:unknown]]"}')],
             [bootstrap.tool_call("read_file", "unknown-2", '{"path":"[[CW:unknown]]"}')]],
            history=[{"role": "user", "content": "read"}], profile={**bootstrap.PROFILE, "bootstrap_plugin": ""},
            on_worker_ready=ready)
        self.assertEqual(calls, [])
        saved = result["generated_messages"][-1]
        self.assertEqual(saved["content"], result["content"])
        self.assertTrue(saved["meta"]["ui_display_anchor_only"])
        projected, _ = project_provider_messages(result["generated_messages"])
        self.assertNotIn(saved["id"], [m["id"] for m in projected])

    def test_display_projection_joins_stream_fragments_without_mutating_native_history(self):
        token = "[[CW:111111111111:email:1111111111111111]]"
        messages = [{"id": "u", "role": "user", "content": "start"},
                    {"id": "fragment", "role": "assistant", "content": "alice@example.org",
                     "meta": {"ui_visible_fragment": True, "ui_source_message_id": "a"}},
                    {"id": "a", "role": "assistant", "content": token,
                     "meta": {"security_display_content": "alice@example.org", "data_security_tokens": True}}]
        original = copy.deepcopy(messages)
        projected = project_visible_messages(messages)
        self.assertEqual(messages, original)
        assistants = [m for m in projected if m.get("role") == "assistant"]
        self.assertEqual(len(assistants), 1)
        self.assertEqual(assistants[0]["content"], "alice@example.org")

    def test_disabled_security_still_rejects_invalid_tool_arguments_without_execution(self):
        import test_agent_bootstrap as bootstrap
        requests, result, _, calls, _, _ = bootstrap.TestAgentBootstrap().run_worker(
            [[bootstrap.tool_call("read_file", "invalid", '{invalid')], [{"type": "content", "content": "done"}]],
            history=[{"role": "user", "content": "read"}], profile={**bootstrap.PROFILE, "bootstrap_plugin": ""})
        self.assertNotIn("error", result)
        self.assertEqual(calls, [])
        self.assertEqual(len(requests), 2)
        tool_result = next(message for message in result["generated_messages"] if message.get("role") == "tool")
        self.assertEqual(tool_result["result_obj"]["status"], "invalid_tool_call")

    def test_subagent_inherits_frozen_policy_and_conversation_scope(self):
        import test_agent_bootstrap as bootstrap
        def ready(worker):
            worker.data_security_run.policy = enabled()
            with patch("core.agent.LLMWorker") as child:
                worker._create_subagent_worker([], worker.config_manager, worker.workspace_dir, "child", worker.conversation_id)
            self.assertEqual(child.call_args.kwargs["data_security_policy"], enabled())
            self.assertEqual(child.call_args.kwargs["conversation_id"], worker.conversation_id)
        bootstrap.TestAgentBootstrap().run_worker([[{"type": "content", "content": "done"}]],
            history=[{"role": "user", "content": "read"}], profile={**bootstrap.PROFILE, "bootstrap_plugin": ""}, on_worker_ready=ready)

    def test_enterprise_generation_uses_gateway_once_without_restoring_code(self):
        from core.skill_generator import SkillGenerator
        config = MagicMock()
        config.get.side_effect = {"selected_model_id": "enterprise:model"}.get
        provider = MagicMock()
        provider.chat_stream.return_value = [{"type": "content", "content": '{"code":"[[CW:unknown]]"}'}]
        with patch("core.llm.factory.LLMFactory.create_provider", return_value=provider) as factory, \
                patch("core.skill_generator.OpenAI") as personal:
            result = SkillGenerator(config).refactor_code("print(1)")
        factory.assert_called_once_with(config, "enterprise:model")
        personal.assert_not_called()
        provider.chat_stream.assert_called_once()
        self.assertIn("占位符", result["error"])

    def test_personal_generation_ignores_legacy_config_and_never_resends(self):
        from core.skill_generator import SkillGenerator
        config = {"api_key": "test", "data_security": enabled()}
        generator = SkillGenerator(config)
        client = MagicMock()
        token_reply = json.dumps({"code": "print('[[CW:unknown]]')"})
        client.chat.completions.create.side_effect = [SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=token_reply))]),
                                                     SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content='{"code":"print(1)"}'))])]
        with patch("core.skill_generator.OpenAI", return_value=client), patch("core.env_utils.get_app_data_dir", return_value=self.temp.name):
            result = generator.refactor_code("# alice@example.org\nprint(1)")
        self.assertIn("占位符", result["error"])
        client.chat.completions.create.assert_called_once()
        self.assertIn("alice@example.org", str(client.chat.completions.create.call_args.kwargs))


if __name__ == "__main__":
    unittest.main()
