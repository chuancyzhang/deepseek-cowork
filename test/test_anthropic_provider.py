import os
import sys
import unittest
import copy
from types import ModuleType, SimpleNamespace
from unittest.mock import MagicMock, patch


sys.path.append(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from core.llm.providers import AnthropicProvider


class TestAnthropicProviderMessages(unittest.TestCase):
    def test_malformed_historical_arguments_are_reported_without_rewriting_history(self):
        for raw in ('{"broken":', '[1]', 'true'):
            with self.subTest(raw=raw):
                messages = [{"id": "damaged-message", "role": "assistant", "content": "",
                    "tool_calls": [{"id": "bad-call", "type": "function",
                                    "function": {"name": "write_file", "arguments": raw}}]}]
                original = copy.deepcopy(messages)
                with self.assertRaisesRegex(ValueError, "bad-call"):
                    self._build_provider()._prepare_messages(messages)
                self.assertEqual(messages, original)

    def test_checkpoint_requires_real_stop_and_preserves_limit_reason(self):
        provider = self._build_provider()
        provider.model_name, provider.base_url = "model", "https://example.test"
        provider.client = MagicMock()
        for reason, stopped, expected in (("end_turn", True, "completed"),
                                           ("max_tokens", True, "incomplete"),
                                           ("end_turn", False, None)):
            with self.subTest(reason=reason, stopped=stopped):
                events = [SimpleNamespace(type="message_start", message=SimpleNamespace(id="r")),
                          SimpleNamespace(type="message_delta", delta=SimpleNamespace(stop_reason=reason))]
                if stopped:
                    events.append(SimpleNamespace(type="message_stop"))
                provider.client.messages.stream.return_value.__enter__.return_value = events
                if expected is None:
                    with self.assertRaisesRegex(RuntimeError, "without a message_stop"):
                        list(provider._anthropic_stream([{"role": "user", "content": "summarize"}],
                                                       request_context={"tools_disabled": True}))
                else:
                    terminal = list(provider._anthropic_stream([{"role": "user", "content": "summarize"}],
                        request_context={"tools_disabled": True}))[-1]
                    self.assertEqual(terminal["status"], expected)
                    self.assertEqual(terminal["finish_reason"], reason)
                    self.assertEqual(terminal["event_type"], "message_stop")
                    self.assertEqual(terminal["response_id"], "r")

    def _build_provider(self):
        provider = AnthropicProvider.__new__(AnthropicProvider)
        provider.supports_vision = False
        return provider

    def test_text_survives_empty_attachment_projection_and_workbench_context(self):
        for parts in ([], [{"type": "text", "text": "question"}]):
            _, messages = self._build_provider()._prepare_messages([
                {"role": "user", "content": "question", "content_parts": parts},
                {"role": "user", "content": "active tab"},
            ])
            self.assertEqual([m["content"] for m in messages], ["question", "active tab"])

    def test_anthropic_stream_read_timeout_is_sixty_seconds(self):
        module = ModuleType("anthropic")
        module.Anthropic = MagicMock()
        with patch.dict(sys.modules, {"anthropic": module}):
            AnthropicProvider("key", "https://example.test", "model")
        self.assertEqual(module.Anthropic.call_args.kwargs["timeout"].read, 60.0)

    @staticmethod
    def _tool_call(call_id, name):
        return {
            "id": call_id,
            "type": "function",
            "function": {"name": name, "arguments": "{}"},
        }

    def test_merges_multiple_tool_results_into_one_user_message(self):
        provider = self._build_provider()

        _system, prepared = provider._prepare_messages([
            {
                "role": "assistant",
                "content": "",
                "tool_calls": [
                    self._tool_call("call-1", "glob"),
                    self._tool_call("call-2", "run_python_code"),
                ],
            },
            {"role": "tool", "tool_call_id": "call-1", "content": "files"},
            {"role": "tool", "tool_call_id": "call-2", "content": "ok"},
        ])

        self.assertEqual(len(prepared), 2)
        self.assertEqual(prepared[1], {
            "role": "user",
            "content": [
                {"type": "tool_result", "tool_use_id": "call-1", "content": "files"},
                {"type": "tool_result", "tool_use_id": "call-2", "content": "ok"},
            ],
        })

    def test_keeps_separate_tool_rounds_separate(self):
        provider = self._build_provider()

        _system, prepared = provider._prepare_messages([
            {
                "role": "assistant",
                "content": "",
                "tool_calls": [self._tool_call("call-1", "glob")],
            },
            {"role": "tool", "tool_call_id": "call-1", "content": "files"},
            {"role": "assistant", "content": "finished"},
            {"role": "user", "content": "check again"},
            {
                "role": "assistant",
                "content": "",
                "tool_calls": [self._tool_call("call-2", "run_python_code")],
            },
            {"role": "tool", "tool_call_id": "call-2", "content": "ok"},
        ])

        result_messages = [
            message for message in prepared
            if isinstance(message.get("content"), list)
            and message["content"]
            and message["content"][0].get("type") == "tool_result"
        ]
        self.assertEqual(len(result_messages), 2)
        self.assertEqual(result_messages[0]["content"][0]["tool_use_id"], "call-1")
        self.assertEqual(result_messages[1]["content"][0]["tool_use_id"], "call-2")

    def test_rejects_tool_result_without_call_id(self):
        provider = self._build_provider()

        with self.assertRaisesRegex(ValueError, "missing tool_call_id"):
            provider._prepare_messages([
                {"role": "tool", "content": "orphan result"},
            ])


if __name__ == "__main__":
    unittest.main()
