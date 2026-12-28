import copy
import os
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from bootstrap_plugins import resolve
from bootstrap_plugins.deepseek_flash_minimal import DeepSeekFlashMinimalBootstrap
from core.agent import LLMWorker
from core.execution_authorization import ExecutionAuthorization
from core.llm.providers import retry_model_api_stream


PROFILE = {
    "provider_type": "openai", "model_name": "deepseek-flash",
    "base_url": "https://api.deepseek.com", "api_key": "test-key",
    "bootstrap_plugin": "deepseek_flash_minimal",
}
TASK = {
    "id": "user-1", "role": "user", "content": "Inspect the code and finish the task.",
    "content_parts": [{"type": "text", "text": "Inspect the code and finish the task."}],
}


def tool_call(name, call_id="call-1", arguments=None):
    return {
        "type": "tool_call", "id": call_id, "index": 0,
        "function": {"name": name, "arguments": arguments or '{}'},
    }


class ConfigStub:
    def __init__(self, path, profile=None):
        self.path = path
        self.profile = dict(PROFILE if profile is None else profile)

    def get(self, key, default=None):
        return {"api_key": "test-key"}.get(key, default)

    def get_chat_history_dir(self):
        return self.path

    def get_model_profile(self, _model_id=None):
        return self.profile


class SkillStub:
    def select_builtin_skill_prompts(self, *_args):
        return []

    def builtin_skill_catalog(self, *_args):
        return []

    def builtin_skill_catalog_prompt(self, *_args):
        return ""

    def __init__(self):
        self.calls = []

    def get_tool_definitions(self, **_kwargs):
        return [{
            "type": "function", "function": {
                "name": "read_file", "description": "Normal Cowork tool",
                "parameters": {"type": "object", "properties": {}},
            },
        }]

    def get_tools_for_skill(self, _name):
        return []

    def get_skill_of_tool(self, _name):
        return ""

    def get_full_skill_prompt(self, name):
        return f"Selected skill instructions: {name}"

    def get_tool_record(self, _name):
        return {"source_kind": "core_builtin", "read_only": True}

    def call_tool(self, name, args, context=None):
        self.calls.append((name, args))
        return {"status": "success", "content": "normal tool result"}

    def is_tool_allowed(self, name, run_mode):
        return True

    def is_tool_visible(self, name, run_mode, discovered_tool_names=None, run_context=None):
        return True


class ProviderStub:
    provider_name = "OpenAI"
    model_name = "deepseek-flash"
    base_url = "https://api.deepseek.com"
    api_protocol = "chat_completions"
    thinking_enabled = True

    def __init__(self, rounds, protocol="chat_completions"):
        self.rounds = rounds
        self.requests = []
        self.api_protocol = protocol
        self.requires_responses_replay = protocol == "responses"
        self.requires_deepseek_responses_replay = protocol == "responses"

    def chat_stream(self, messages, tools=None, prompt_cache_key=None, request_context=None):
        index = len(self.requests)
        self.requests.append(copy.deepcopy({"messages": messages, "tools": tools}))
        if index >= len(self.rounds):
            raise AssertionError("Unexpected additional model request")
        response = self.rounds[index]
        if callable(response):
            yield from response()
        else:
            if any(chunk.get("type") == "tool_call" for chunk in response):
                yield {"type": "reasoning", "content": "Inspect the task with the available tool."}
            yield from response


class TestAgentBootstrap(unittest.TestCase):
    def run_worker(self, rounds, *, profile=None, context=None, history=None, shell_result=None, prepare_error=None, prompt_error=None, protocol="chat_completions", authorization=None, on_worker_ready=None):
        provider = ProviderStub(rounds, protocol)
        skills = SkillStub()
        events, finished = [], []
        with (
            tempfile.TemporaryDirectory() as temp_dir,
            patch("core.agent.SkillManager", return_value=skills),
            patch("core.agent.LLMFactory.create_provider", return_value=provider),
            patch.object(LLMWorker, "_bind_agent_manager"),
            patch.object(LLMWorker, "_build_stable_system_prompt", return_value="NORMAL COWORK", side_effect=prompt_error),
            patch.object(LLMWorker, "_build_runtime_context_prompt", return_value="NORMAL RUNTIME"),
            patch("core.agent.get_runtime_snapshot", return_value={}) as snapshot,
            patch.object(DeepSeekFlashMinimalBootstrap, "prepare", side_effect=prepare_error),
            patch.object(DeepSeekFlashMinimalBootstrap, "call_tool", return_value=shell_result or {
                "status": "success", "content": "bootstrap command result",
            }) as shell,
        ):
            worker = LLMWorker(
                copy.deepcopy(history if history is not None else [TASK]),
                ConfigStub(temp_dir, profile), workspace_dir=temp_dir,
                session_id="session-1", turn_id="turn-1", request_id="request-1",
                run_context=context,
                execution_authorization=authorization or ExecutionAuthorization(
                    "bootstrap-test", "run", True, ""),
            )
            worker.observability_signal.subscribe(events.append)
            worker.finished_signal.subscribe(finished.append)
            if on_worker_ready is not None:
                on_worker_ready(worker)
            worker.run()
            self.assertEqual(len(finished), 1)
            return provider.requests, finished[0], events, skills.calls, shell.call_count, snapshot.call_count

    def test_closed_bootstrap_denial_does_not_start_shell_or_change_tool_schema(self):
        rounds = [[tool_call("pwsh", arguments='{"command":"Get-ChildItem"}')],
                  [{"type": "content", "content": "done"}]]
        full_requests, _, _, _, full_calls, _ = self.run_worker(rounds)
        auth = ExecutionAuthorization("session-1", "request-1", False, "artifacts")
        with patch("core.interaction.interaction_service.create_request", return_value={"status": "completed", "approved": False}):
            requests, result, events, _, calls, _ = self.run_worker(rounds, authorization=auth)
        self.assertEqual(full_calls, 1)
        self.assertEqual(calls, 0)
        self.assertEqual(requests[0], full_requests[0])
        self.assertTrue(any(event.get("status") == "denied" for event in events))
        self.assertFalse(result.get("error"), result)

    def test_scope_and_explicit_normal_contexts(self):
        for model_name in ("deepseek-flash", "deepseek-v4-pro", "deepseek-pro",
                           "deepseek-v4-flash", "deepseek-v4-flash-vision-exp", "future-official-model"):
            with self.subTest(model_name=model_name):
                profile = {**PROFILE, "model_name": model_name}
                profile.pop("bootstrap_plugin")
                self.assertIsNotNone(resolve(profile, model_name))
                requests, result, events, _, _, _ = self.run_worker(
                    [[{"type": "content", "content": "done"}]], profile=profile,
                )
                self.assertNotIn("error", result)
                self.assertEqual(requests[0]["messages"][0]["content"], "You are a helpful software engineer assistant.")
                self.assertEqual([e["phase"] for e in events if e["type"] == "bootstrap_phase_changed"], ["BOOTSTRAP", "COMPLETED"])
        for base_url in (
            "https://api.deepseek.com.evil.test", "https://proxy.test/api.deepseek.com",
            "http://api.deepseek.com", "https://api.deepseek.com:8443", "https://api.deepseek.com/custom",
            "https://api.deepseek.com:not-a-port", "https://api.deepseek.com:99999",
            "https://user@api.deepseek.com", "https://api.deepseek.com/?proxy=1",
            "https://api.deepseek.com/#fragment",
        ):
            with self.subTest(base_url=base_url):
                self.assertIsNone(resolve({**PROFILE, "base_url": base_url}, "deepseek-flash"))
        normal_cases = [
            {"profile": {**PROFILE, "bootstrap_plugin": ""}},
            {"profile": {**PROFILE, "model_name": ""}},
            {"profile": {**PROFILE, "provider_type": "anthropic"}},
            {"profile": {**PROFILE, "base_url": "https://proxy.test/v1"}},
            {"context": {"workflow_mode": "office_html_first"}},
            {"context": {"knowledge_context": {"refs": [{"knowledge_id": "document-1"}]}}},
        ]
        for options in normal_cases:
            with self.subTest(options=options):
                requests, result, events, _, shell_calls, _ = self.run_worker(
                    [[{"type": "content", "content": "done"}]], **options,
                )
                self.assertNotIn("error", result)
                self.assertEqual(requests[0]["messages"][0]["content"], "NORMAL COWORK")
                self.assertFalse(any(e.get("phase") == "BOOTSTRAP" for e in events))
                self.assertEqual(shell_calls, 0)

    def test_minimal_request_transitions_once_and_history_resumes_normal(self):
        requests, result, events, calls, shell_calls, snapshot_calls = self.run_worker([
            [tool_call("pwsh", arguments='{"command":"Get-ChildItem"}')],
            [tool_call("read_file", "call-2")],
            [{"type": "content", "content": "done"}],
        ])
        self.assertNotIn("error", result)
        self.assertEqual(len(requests), 3)
        self.assertEqual(requests[0]["messages"], [
            {"role": "system", "content": "You are a helpful software engineer assistant."}, TASK,
        ])
        self.assertEqual([t["function"]["name"] for t in requests[0]["tools"]], ["pwsh", "wait_tool"])
        self.assertEqual(requests[1]["messages"][0]["content"], "NORMAL COWORK")
        self.assertEqual([t["function"]["name"] for t in requests[1]["tools"]], ["read_file", "wait_tool"])
        self.assertTrue(any("bootstrap command result" in str(m.get("content")) for m in requests[1]["messages"]))
        self.assertEqual(calls, [("read_file", {})])
        self.assertEqual((shell_calls, snapshot_calls), (1, 1))
        phases = [e["phase"] for e in events if e["type"] == "bootstrap_phase_changed"]
        self.assertEqual(phases, ["BOOTSTRAP", "NORMAL"])
        self.assertTrue(all(e["ok"] for e in events if e["type"] == "conversation_prefix_check"))
        history = [TASK] + result["generated_messages"] + [{"role": "user", "content": "Continue"}]
        resumed, final, _, _, shell_calls, _ = self.run_worker(
            [[{"type": "content", "content": "continued"}]], history=history,
        )
        self.assertNotIn("error", final)
        self.assertEqual(resumed[0]["messages"][0]["content"], "NORMAL COWORK")
        self.assertEqual(shell_calls, 0)

    def test_tool_failure_and_advanced_capability_continue_normal(self):
        for first, shell_result in (
            ([tool_call("pwsh", arguments='{"command":"bad-command"}')], {"status": "error", "error": "command failed"}),
            ([tool_call("read_file")], None),
        ):
            with self.subTest(first=first):
                requests, result, _, calls, shell_calls, _ = self.run_worker(
                    [first, [{"type": "content", "content": "done"}]], shell_result=shell_result,
                )
                self.assertNotIn("error", result)
                self.assertEqual(len(requests), 2)
                self.assertEqual(requests[1]["messages"][0]["content"], "NORMAL COWORK")
                self.assertLessEqual(shell_calls, 1)
                self.assertEqual(calls, [])
                self.assertFalse(any((m.get("meta") or {}).get("runtime_repair_only") for m in result["generated_messages"]))

    def test_completed_first_answer_finishes_once_with_or_without_attachments(self):
        answer = "这是截图中的对话内容。"
        for protocol in ("chat_completions", "responses"):
            for part in (
                None,
                {"type": "input_file", "path": "D:/workspace/report.txt"},
                {"type": "input_image", "path": "D:/workspace/image.png"},
            ):
                with self.subTest(protocol=protocol, part=part):
                    task = copy.deepcopy(TASK)
                    if part:
                        task["content_parts"].append(part)
                    response = [
                        {"type": "reasoning", "content": "Read the user's question."},
                        {"type": "content", "content": answer},
                        {"type": "provider_terminal", "status": "completed", "finish_reason": "stop"},
                    ]
                    replay_items = [{
                        "id": "msg_1", "type": "message", "role": "assistant", "status": "completed",
                        "content": [{"type": "output_text", "text": answer, "annotations": []}],
                    }]
                    if protocol == "responses":
                        response.append({"type": "response_items", "items": replay_items})
                    requests, result, events, calls, shell_calls, snapshots = self.run_worker(
                        [response], history=[task], protocol=protocol,
                        profile={**PROFILE, "supports_vision": True},
                        prompt_error=AssertionError("Completed answer must not prepare a normal request"),
                    )
                    self.assertNotIn("error", result)
                    self.assertEqual(len(requests), 1)
                    self.assertEqual(result["content"], answer)
                    self.assertEqual(result["reasoning"], "Read the user's question.")
                    self.assertEqual((calls, shell_calls, snapshots), ([], 0, 0))
                    self.assertEqual(len(result["generated_messages"]), 1)
                    saved = result["generated_messages"][0]
                    self.assertEqual((saved["role"], saved["content"]), ("assistant", answer))
                    if protocol == "responses":
                        self.assertEqual(saved["meta"]["deepseek_responses_replay_items"], replay_items)
                    phases = [e for e in events if e["type"] == "bootstrap_phase_changed"]
                    self.assertEqual([e["phase"] for e in phases], ["BOOTSTRAP", "COMPLETED"])
                    self.assertEqual(phases[-1]["reason"], "answered")

    def test_user_guidance_during_first_answer_still_continues_in_normal_mode(self):
        workers = []
        guidance = {"id": "user-2", "role": "user", "content": "再补充解释一下。"}

        def first_response():
            yield {"type": "content", "content": "首轮回答。"}
            self.assertTrue(workers[0].steer(guidance, expected_turn_id="turn-1")["accepted"])

        requests, result, events, _, shell_calls, _ = self.run_worker(
            [first_response, [{"type": "content", "content": "补充回答。"}]],
            on_worker_ready=workers.append,
        )
        self.assertNotIn("error", result)
        self.assertEqual(len(requests), 2)
        self.assertEqual(result["content"], "补充回答。")
        self.assertEqual(shell_calls, 0)
        self.assertEqual(requests[1]["messages"][0]["content"], "NORMAL COWORK")
        self.assertEqual(len([m for m in requests[1]["messages"] if m.get("id") == "user-2"]), 1)
        self.assertEqual(
            [m["content"] for m in result["generated_messages"] if m["role"] == "assistant"],
            ["首轮回答。", "补充回答。"],
        )
        self.assertEqual(
            [e["phase"] for e in events if e["type"] == "bootstrap_phase_changed"],
            ["BOOTSTRAP", "NORMAL"],
        )
        self.assertEqual(workers[0].steer(guidance)["error"], "turn_not_active")

    def test_attachments_survive_bootstrap_and_normal_handoff(self):
        for protocol in ("chat_completions", "responses"):
            for part in (
                {"type": "input_file", "path": "D:/workspace/report.txt", "name": "report.txt"},
                {"type": "input_image", "path": "D:/workspace/image.png"},
            ):
                with self.subTest(protocol=protocol, part=part):
                    task = copy.deepcopy(TASK)
                    task["content_parts"].append(part)
                    task["meta"] = {"user_added_files": [part["path"]]}
                    args = '{"command":"Get-ChildItem"}'
                    rounds = [
                        [tool_call("pwsh", arguments=args)],
                        [{"type": "content", "content": "done"}],
                    ]
                    if protocol == "responses":
                        rounds[0].append({"type": "response_items", "items": [
                            {"id": "rs_1", "type": "reasoning", "summary": [],
                             "content": [{"type": "reasoning_text", "text": "Inspect the task with the available tool."}]},
                            {"id": "fc_1", "type": "function_call", "call_id": "call-1", "name": "pwsh", "arguments": args},
                        ]})
                        rounds[1].append({"type": "response_items", "items": [
                            {"id": "msg_2", "type": "message", "role": "assistant", "status": "completed",
                             "content": [{"type": "output_text", "text": "done", "annotations": []}]},
                        ]})
                    requests, result, events, _, shell_calls, _ = self.run_worker(
                        rounds, history=[task], protocol=protocol, profile={**PROFILE, "supports_vision": True},
                    )
                    self.assertNotIn("error", result)
                    self.assertEqual(shell_calls, 1)
                    self.assertEqual(len(requests), 2)
                    self.assertEqual(requests[0]["messages"][0]["content"], "You are a helpful software engineer assistant.")
                    self.assertEqual(requests[1]["messages"][0]["content"], "NORMAL COWORK")
                    # Local display metadata is intentionally omitted from provider requests.
                    expected_task = {key: value for key, value in task.items() if key != "meta"}
                    for request in requests:
                        self.assertEqual(next(m for m in request["messages"] if m.get("id") == task["id"]), expected_task)
                    self.assertEqual(
                        [e["phase"] for e in events if e["type"] == "bootstrap_phase_changed"],
                        ["BOOTSTRAP", "NORMAL"],
                    )

    def test_shell_selection_preserves_prefix_and_only_fails_when_all_shells_missing(self):
        plugin = DeepSeekFlashMinimalBootstrap()
        prefix = (plugin.system_prompt(), plugin.tool_definitions(), plugin.tools())
        for executables, expected in (
            ({"pwsh": "pwsh.exe", "powershell": "powershell.exe"}, "pwsh.exe"),
            ({"powershell": "powershell.exe"}, "powershell.exe"),
        ):
            with self.subTest(executables=executables), patch(
                "bootstrap_plugins.deepseek_flash_minimal.shutil.which", side_effect=executables.get,
            ):
                plugin.prepare()
                self.assertEqual(plugin.executable, expected)
                self.assertEqual((plugin.system_prompt(), plugin.tool_definitions(), plugin.tools()), prefix)
        with patch("bootstrap_plugins.deepseek_flash_minimal.shutil.which", return_value=None), patch(
            "bootstrap_plugins.deepseek_flash_minimal.os.path.isfile", return_value=False,
        ):
            with self.assertRaises(FileNotFoundError):
                plugin.prepare()
        self.assertEqual(plugin.executable, "")

    @unittest.skipUnless(os.name == "nt", "Windows system PowerShell path")
    def test_windows_powershell_can_be_found_without_path(self):
        plugin = DeepSeekFlashMinimalBootstrap()
        expected = os.path.join("C:/Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
        with patch("bootstrap_plugins.deepseek_flash_minimal.shutil.which", return_value=None), patch.dict(
            os.environ, {"SystemRoot": "C:/Windows"},
        ), patch("bootstrap_plugins.deepseek_flash_minimal.os.path.isfile", side_effect=lambda path: path == expected):
            plugin.prepare()
        self.assertEqual(plugin.executable, expected)

    def test_provider_error_keeps_partial_output_and_falls_back_only_once(self):
        for second in (
            [{"type": "content", "content": "recovered"}],
            [{"type": "error", "content": "normal failed"}],
        ):
            with self.subTest(second=second):
                requests, result, events, _, shell_calls, _ = self.run_worker([
                    [{"type": "content", "content": "Partial observation"},
                     tool_call("pwsh", arguments='{"command":"partial'),
                     {"type": "error", "content": "bootstrap failed"}],
                    second,
                ])
                self.assertEqual(len(requests), 2)
                self.assertEqual(shell_calls, 0)
                partials = [m for m in requests[1]["messages"] if m.get("content") == "Partial observation"]
                self.assertEqual(len(partials), 1)
                self.assertNotIn("tool_calls", partials[0])
                self.assertEqual(len([e for e in events if e["type"] == "bootstrap_phase_changed"]), 2)
                self.assertEqual("error" in result, second[0]["type"] == "error")

    def test_bootstrap_provider_retry_immediately_hands_off_and_missing_shell_skips(self):
        attempts = []

        def fail(attempt):
            attempts.append(attempt)
            raise ConnectionError("connection reset")
            yield

        with patch("core.llm.providers._wait_before_model_retry") as wait:
            requests, result, _, _, _, _ = self.run_worker([
                lambda: retry_model_api_stream(fail), [{"type": "content", "content": "done"}],
            ])
            self.assertNotIn("error", result)
            self.assertEqual(len(requests), 2)
            self.assertEqual(attempts, [0])
            wait.assert_not_called()
        requests, result, events, _, _, _ = self.run_worker(
            [[{"type": "content", "content": "done"}]], prepare_error=FileNotFoundError("No PowerShell available"),
        )
        self.assertNotIn("error", result)
        self.assertEqual(requests[0]["messages"][0]["content"], "NORMAL COWORK")
        self.assertEqual(next(e for e in events if e["type"] == "bootstrap_phase_changed")["reason"], "initialization_failed")

    def test_available_powershell_unicode_exit_code_and_pre_execution_stop(self):
        plugin = DeepSeekFlashMinimalBootstrap()
        try:
            plugin.prepare()
        except FileNotFoundError:
            self.skipTest("Neither PowerShell 7 nor Windows PowerShell is available")
        # A real local shell smoke; replace only the environment provisioning layer.
        def launch(args, **kwargs):
            return subprocess.Popen(
                args, cwd=kwargs["cwd"], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, encoding="utf-8", creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )

        with tempfile.TemporaryDirectory() as workspace, patch(
            "bootstrap_plugins.deepseek_flash_minimal.run_in_sandbox", side_effect=launch,
        ) as launch_mock:
            for command, code, content in (("Write-Output '启动正常'", 0, "启动正常"), ("Write-Output 'retained'; exit 7", 7, "retained")):
                result = plugin.call_tool("pwsh", {"command": command}, {"workspace_dir": workspace})
                self.assertEqual(result["exit_code"], code)
                self.assertIn(content, result["content"])
                self.assertEqual("error" in result, code != 0)
            result = plugin.call_tool("pwsh", {"command": "Write-Output 'skip'"}, {"workspace_dir": workspace, "abort_check": lambda: True})
            self.assertEqual(result["status"], "denied")
            self.assertEqual(launch_mock.call_count, 2)

    def test_normal_prompt_failure_preserves_completed_bootstrap_result(self):
        requests, result, _, _, shell_calls, _ = self.run_worker(
            [[tool_call("pwsh", arguments='{"command":"Get-ChildItem"}')]],
            prompt_error=PermissionError("workspace instructions unreadable"),
        )
        self.assertEqual(len(requests), 1)
        self.assertEqual(shell_calls, 1)
        self.assertIn("error", result)
        self.assertTrue(any(
            message.get("role") == "tool" and "bootstrap command result" in message["content"]
            for message in result["generated_messages"]
        ))

    def test_explicit_mcp_bypasses_the_minimal_first_turn(self):
        ready = []
        def configure(worker):
            worker.skill_manager.selected_mcp = lambda ctx: ctx["selected_skill_names"]
            worker.skill_manager.prepare_selected_mcp = lambda ctx: ready.extend(ctx["selected_skill_names"])

        requests, result, _, _, shell_calls, _ = self.run_worker(
            [[{"type": "content", "content": "done"}]], context={"selected_skill_names": ["mcp-server-demo"]},
            on_worker_ready=configure)
        self.assertNotIn("error", result)
        self.assertEqual(ready, ["mcp-server-demo"])
        self.assertEqual(shell_calls, 0)
        self.assertEqual(requests[0]["messages"][0]["content"], "NORMAL COWORK")
        self.assertIn("read_file", [tool["function"]["name"] for tool in requests[0]["tools"]])

    def test_responses_desktop_text_with_selected_skills_restores_full_context(self):
        args = '{"command":"Get-ChildItem"}'
        first_replay = [
            {"id": "rs_1", "type": "reasoning", "summary": [],
             "content": [{"type": "reasoning_text", "text": "Inspect the task with the available tool."}]},
            {"id": "fc_1", "type": "function_call", "call_id": "call-1", "name": "pwsh", "arguments": args},
        ]
        requests, result, _, _, shell_calls, _ = self.run_worker([
            [tool_call("pwsh", arguments=args), {"type": "response_items", "items": first_replay}],
            [{"type": "content", "content": "done"}, {"type": "response_items", "items": [
                {"id": "msg_2", "type": "message", "role": "assistant", "status": "completed",
                 "content": [{"type": "output_text", "text": "done", "annotations": []}]},
            ]}],
        ], protocol="responses", context={
            "selected_skill_names": ["web"],
            "knowledge_context": {"connection_id": "connected", "refs": [], "session_id": "session-1"},
        })
        self.assertNotIn("error", result)
        self.assertEqual(shell_calls, 1)
        self.assertEqual(len(requests[0]["messages"]), 2)
        self.assertEqual([tool["function"]["name"] for tool in requests[0]["tools"]], ["pwsh", "wait_tool"])
        self.assertTrue(any("Selected skill instructions: web" in str(m.get("content")) for m in requests[1]["messages"]))
        self.assertTrue(any("本次任务资料库上下文" in str(m.get("content")) for m in requests[1]["messages"]))
        replayed = next(m for m in requests[1]["messages"] if m.get("tool_calls"))
        self.assertEqual(replayed["_deepseek_responses_replay_items"], first_replay)


if __name__ == "__main__":
    unittest.main()
