"""Desktop contracts: durable binding, account isolation and fail-closed calls."""
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch

import httpx

from core.chat_storage import ChatStorage
from core.clarify_mode import normalize_run_context
from core.enterprise_client import EnterpriseStore
from core.llm.factory import LLMFactory
from core.team_space_storage import TeamSpaceError, TeamSpacePaused, TeamSpaceStore
from core.team_spaces import TeamSpaceClient, bind_space_provider, resolve_run_binding, task_context_message


class Protector:
    def protect(self, data):
        return data
    def unprotect(self, data):
        return data


class TeamSpaceClientTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.identity = {"platform_id": "company", "member_id": "member"}
        self.enterprise = EnterpriseStore(self.root, protector=Protector())
        self.state = {"connection": {"platform_id": "company", "platform_url": "http://localhost", "platform_name": "企业"},
            "data_security": {"enabled": False, "revision": 0},
            "member": {"id": "member"}, "generation": "generation", "client_id": "client01234567890",
            "expires_at": time.time() + 3600, "models": []}
        self.enterprise.write(self.state, "session-token")
        self.local = TeamSpaceStore(self.root)
        self.storage = ChatStorage(str(self.root / "history" / "chat_history.sqlite"))
        self.binding = self.local.bind_workspace(self.identity, "space", self.root / "work")
        self.storage.upsert_conversation("conversation", title="空间任务", meta={"workspace_dir": self.binding["workspace_dir"]})
        self.storage.bind_team_space("conversation", self.binding)
        self.requests, self.offline, self.denied = [], False, False
        def center(request):
            self.requests.append(request)
            if self.offline:
                raise httpx.ConnectError("offline", request=request)
            if request.url.path.endswith("platform-info"):
                return httpx.Response(200, json={"platform_id": "company", "team_spaces": {"version": 1}})
            if request.url.path.endswith("model-policy"):
                return httpx.Response(403, json={"error": {"code": "space_model_forbidden", "message": "空间已撤权"}}) if self.denied else httpx.Response(200, json={"allowed": True})
            return httpx.Response(200, json={"items": []})
        self.client = TeamSpaceClient(self.enterprise, self.local, transport=httpx.MockTransport(center))

    def test_project_context_keeps_private_input_local_and_revalidates_versions(self):
        from core.team_projects import prepare_project_context, project_key
        source = {"name": "读书会", "description": "活动筹备", "revision": 1, "role": "viewer",
                  "assets": [], "discussions": [{"title": "活动计划", "body": "周五下午"}],
                  "shares": [{"title": "邀请文案", "kind": "skill", "body": "先写主题",
                              "share_id": "invite", "snapshot_id": "v1"}]}
        history = [{"role": "user", "content": "私人草稿，给我一段邀请文案"}]
        with patch.object(self.client, "request", return_value=source) as request:
            prepare_project_context(self.client, self.binding, history, "first")
            request.assert_called_once_with("GET", "/team-spaces/space/context")
        context = self.client.project_message
        self.assertTrue(context["meta"]["hidden"])
        self.assertIn("周五下午", context["content"])
        self.assertNotIn("私人草稿", context["content"])
        self.client.project_message = None
        with patch.object(self.client, "request", return_value=source):
            prepare_project_context(self.client, self.binding, history + [context], "handoff", replay_context=False)
        self.assertIn("周五下午", self.client.project_message["content"])
        self.assertEqual(self.client.project_references["snapshots"], [{"share_id": "invite", "snapshot_id": "v1"}])
        self.assertEqual(len(self.storage.list_team_space_conversations("company", "member")), 1)
        self.assertFalse(self.storage.list_team_space_conversations("company", "other"))
        self.assertFalse(self.storage.list_conversation_summaries(sidebar_only=True))
        self.assertNotEqual(project_key(self.identity, "space"), project_key({**self.identity, "member_id": "other"}, "space"))
        source["shares"][0]["snapshot_id"] = "v2"
        with patch.object(self.client, "request", return_value=source):
            prepare_project_context(self.client, self.binding, history + [context], "next")
        self.assertEqual({s["snapshot_id"] for s in self.client.project_references["snapshots"]}, {"v1", "v2"})

    def test_mention_uses_only_shared_inputs_and_retries_the_reply_not_the_question(self):
        from core.team_projects import answer_thread
        source = {"name": "读书会", "description": "活动筹备", "revision": 1, "role": "member",
                  "assets": [], "discussions": [], "shares": []}
        from core.engines import EngineRegistry
        service = Mock()
        service.state.engines = EngineRegistry({})
        self.addCleanup(service.state.engines.close)
        service.config.get_projects.return_value = []
        service.config.get_model_profile.return_value = {"id": "model", "api_key": "private-key"}
        service.config.get_selected_model_id.return_value = "model"
        client = Mock(identity=self.identity, local_store=self.local)
        client.object.return_value = {"thread_id": "welcome", "author_id": "member", "sequence": 2, "body": "@Cowork 写邀请"}
        client.request.side_effect = [{"state": "unknown"}, source, {"state": "confirmed", "result": {"id": "answer"}}]
        client.collection.return_value = {"items": [{"sequence": 1, "author_name": "同事", "body": "周五三点"}]}
        client.execute.return_value = {"id": "answer"}
        provider = Mock()
        provider.chat_stream.return_value = iter([{"type": "content", "content": "欢迎参加！"}])
        args = client, service, "space", {"thread_id": "welcome", "message_id": "question"}, threading.Event(), Mock()
        with patch.object(LLMFactory, "create_provider_from_profile", return_value=provider), \
                patch("core.team_spaces.bind_space_provider"), patch("core.data_security.close_provider_run"):
            self.assertEqual(answer_thread(*args), answer_thread(*args))
        provider.chat_stream.assert_called_once()
        self.assertIn("周五三点", provider.chat_stream.call_args.args[0][0]["content"])
        self.assertEqual([t["function"]["name"] for t in provider.chat_stream.call_args.kwargs["tools"]], ["team_resource"])
        client.execute.assert_called_once_with("space", "message.send",
            {"thread_id": "welcome", "body": "欢迎参加！", "reply_to": "question"}, operation_id="answer-question")

    def test_project_reader_uses_pinned_revision_and_finds_log_tail_in_both_chats(self):
        from core.team_resources import TeamResources, READ_SIZE
        from core.team_projects import _run_shared
        from test_agent_bootstrap import ProviderStub, tool_call
        asset, rev = "a"*32, "b"*32
        client = self.client
        client.project_references = {"assets": [], "snapshots": []}
        ref = {"asset_id": asset, "revision_id": rev}
        item = {"id": asset, "state": "active", "name": "会议.log", "revisions": [
            {"id": "c"*32, "number": 2}, {"id": rev, "number": 1, "sha256": "test"}]}
        def download(space, revision, path, cancel):
            self.assertEqual((space, revision), ("space", rev))
            path.write_text("行"*READ_SIZE+"\n最后一行", encoding="utf-8")
            return {"sha256": "test"}
        with patch.object(client, "object", return_value=item), patch.object(client, "download", side_effect=download):
            reader = TeamResources(client, "space", [ref])
            args = {"action": "read", "asset_id": asset}
            head = reader.team_resource(args)
            self.assertEqual(head["source"]["version"], 1)
            self.assertIn("最后一行", reader.team_resource({**args, "offset": head["next_offset"]})["text"])
            self.assertEqual(reader.team_resource({**args, "action": "search", "query": "最后"})["matches"][0]["line"], 2)
            with patch.object(client, "collection", return_value={"items": [item], "has_more": True}) as directory:
                hits = reader.team_resource({"action": "search", "query": "最后"})
                self.assertEqual(hits["files"][0]["matches"][0]["line"], 2)
                self.assertEqual(hits["next_offset"], 1)
                directory.assert_called_once_with("space", "assets", state="active", limit=4, offset=0)
            self.assertEqual(client.project_references["assets"], [ref])
            self.assertEqual(reader.team_resource({**args, "action": "mcp_call"})["status"], "error")
            shared = TeamResources(client, "space", [ref], shared=True)
            provider = ProviderStub([[tool_call("team_resource", arguments=json.dumps({**args, "line": 2}))],
                                     [{"type": "content", "content": "收到"}]])
            self.assertEqual(_run_shared(provider, shared, "查阅", threading.Event(), Mock(), "run"), "收到")
            self.assertIn("最后一行", provider.requests[1]["messages"][-1]["content"])
            self.assertEqual(shared.sources[0]["revision_id"], rev)
            with self.assertRaises(TeamSpaceError):
                _run_shared(ProviderStub([[tool_call("read_file")]]), shared, "查阅", threading.Event(), Mock(), "run")
            item["state"] = "withdrawn"
            self.assertEqual(reader.team_resource(args)["status"], "error")

    def test_team_project_starts_with_project_reader_even_for_minimal_bootstrap_profile(self):
        from bootstrap_plugins.session import BootstrapSession
        from test_agent_bootstrap import ConfigStub, TASK
        config = ConfigStub(str(self.root))
        run = {"mode": "execution", "team_space": {**self.binding, "project_chat": True}}
        start = BootstrapSession.create(config, run, [TASK], self.binding["workspace_dir"])
        self.assertFalse(start.active)
        self.assertEqual(start.reason, "dedicated_workflow")

    def test_team_worker_executes_read_with_standard_permission_and_cites_real_source(self):
        from core.agent import LLMWorker
        from core.execution_authorization import ExecutionAuthorization
        from test_agent_bootstrap import ConfigStub, SkillStub, ProviderStub, tool_call
        asset, rev = "c"*32, "d"*32
        ref = {"asset_id": asset, "revision_id": rev, "version": 1, "name": "读书会.log"}
        item = {"id": asset, "state": "active", "name": ref["name"], "revisions": [
            {"id": rev, "number": 1, "sha256": "digest"}]}
        source = {"name": "读书会", "description": "筹备", "revision": 1, "role": "viewer",
                  "assets": [ref], "discussions": [], "shares": []}
        def download(space, revision, path, cancel):
            path.write_text("书架编号 752", encoding="utf-8")
            return {"sha256": "digest"}
        provider = ProviderStub([[tool_call("team_resource", arguments=json.dumps({"action":"read", "asset_id":asset}))],
                                 [{"type":"content", "content":"已查阅资料。"}]])
        provider.client = Mock()
        binding = {**self.binding, "project_chat": True}
        profile = {"provider_type":"openai", "api_key":"test", "model_name":"test"}
        messages = [{"id":"input", "role":"user", "content":"查看资料", "meta":{"team_assets":[ref]}}]
        results = []
        with (
            patch("core.agent.SkillManager", return_value=SkillStub()),
            patch("core.agent.LLMFactory.create_provider", return_value=provider),
            patch("core.team_spaces.resolve_run_binding", return_value=binding),
            patch("core.team_spaces.TeamSpaceClient", return_value=self.client),
            patch.object(self.client, "request", return_value=source),
            patch.object(self.client, "object", return_value=item),
            patch.object(self.client, "download", side_effect=download),
            patch.object(self.client, "policy"),
            patch.object(LLMWorker, "_bind_agent_manager"),
            patch.object(LLMWorker, "_build_stable_system_prompt", return_value="稳定前缀"),
            patch.object(LLMWorker, "_build_runtime_context_prompt", return_value="当前环境"),
            patch("core.agent.get_runtime_snapshot", return_value={}),
        ):
            worker = LLMWorker(messages, ConfigStub(str(self.root / "history"), profile),
                workspace_dir=self.binding["workspace_dir"], session_id="conversation", request_id="run", turn_id="turn",
                run_context={"team_space":binding}, execution_authorization=ExecutionAuthorization("conversation","run",False,""))
            worker.finished_signal.subscribe(results.append)
            worker.run()
        self.assertNotIn("error", results[0], results[0].get("error"))
        self.assertEqual(provider.requests[0]["tools"][-1]["function"]["name"], "team_resource")
        self.assertIn("书架编号 752", str(provider.requests[1]["messages"]))
        self.assertTrue(any((m.get("meta") or {}).get("team_sources") == [ref] for m in results[0]["generated_messages"]))

    def test_bindings_survive_normal_save_and_meta_updates(self):
        self.storage.upsert_conversation("conversation", title="已改标题", meta={"selected_model_id": "personal"})
        self.storage.update_conversation_meta("conversation", {"pinned": True})
        self.assertEqual(self.storage.get_team_space_binding("conversation"), self.binding)
        with self.assertRaises(TeamSpaceError):
            self.storage.update_conversation_meta("conversation", {"team_space_required": None})
        with self.assertRaises(TeamSpaceError):
            self.storage.bind_team_space("conversation", {**self.binding, "space_id": "other"})

    def test_missing_or_corrupt_binding_never_becomes_personal(self):
        with self.storage._connect() as db:
            db.execute("DELETE FROM conversation_team_spaces WHERE conversation_id='conversation'")
        with self.assertRaises(TeamSpaceError):
            resolve_run_binding(self.storage, "conversation", {})
        self.storage.upsert_conversation("ordinary", meta={})
        self.assertIsNone(resolve_run_binding(self.storage, "ordinary", {}))
        self.storage.upsert_conversation("damaged", meta={"workspace_source": "team_space"})
        with self.assertRaises(TeamSpaceError):
            resolve_run_binding(self.storage, "damaged", {})
        with self.assertRaises(TeamSpaceError):
            resolve_run_binding(self.storage, "ordinary", {"team_space": self.binding})
        with self.assertRaises(TeamSpaceError):
            resolve_run_binding(self.storage, "ordinary", normalize_run_context({"team_space": "damaged"}))

    def test_existing_conversation_cannot_be_imported(self):
        self.storage.upsert_conversation("old", meta={})
        self.storage.replace_messages("old", [{"role": "user", "content": "旧消息"}])
        with self.assertRaises(TeamSpaceError):
            self.storage.bind_team_space("old", self.binding)

    def test_corrupt_binding_finishes_worker_and_preserves_saved_input(self):
        from core.agent import LLMWorker
        from core.execution_authorization import ExecutionAuthorization
        from test_agent_bootstrap import ConfigStub, SkillStub
        messages = [{"id": "input", "role": "user", "content": "保留这次任务输入"}]
        self.storage.replace_messages("conversation", messages)
        with self.storage._connect() as db:
            db.execute("DELETE FROM conversation_team_spaces WHERE conversation_id='conversation'")
        results = []
        profile = {"provider": "openai", "api_key": "test", "model_name": "test"}
        with patch("core.agent.SkillManager", return_value=SkillStub()), \
             patch("core.agent.LLMFactory.create_provider") as factory, \
             patch.object(LLMWorker, "_bind_agent_manager"), \
             patch.object(LLMWorker, "_build_stable_system_prompt", return_value="Stable prompt"), \
             patch("core.agent.get_runtime_snapshot", return_value={}):
            worker = LLMWorker(messages, ConfigStub(str(self.root / "history"), profile),
                workspace_dir=self.binding["workspace_dir"], session_id="conversation", turn_id="turn", request_id="run",
                run_context={"team_space": {"version": 0}},
                execution_authorization=ExecutionAuthorization("conversation", "run", True, ""))
            worker.finished_signal.subscribe(results.append)
            worker.run()
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["error_type"], "TeamSpaceError")
        factory.assert_not_called()
        self.assertEqual(self.storage.get_messages("conversation")[0]["content"], "保留这次任务输入")

    def test_workspaces_reject_projects_nested_paths_and_other_accounts(self):
        project = self.root / "project"
        project.mkdir()
        for directory in (project, project / "child", self.root):
            with self.assertRaises(TeamSpaceError):
                self.local.bind_workspace(self.identity, "another", directory, [project])
        with self.assertRaises(TeamSpaceError):
            self.local.bind_workspace({**self.identity, "member_id": "other"}, "space", self.root / "work")
        self.assertEqual(self.local.bind_workspace(self.identity, "space", self.root / "work"), self.binding)

    def test_nonempty_directory_is_not_silently_imported(self):
        directory = self.root / "existing"
        directory.mkdir()
        (directory / "AGENTS.md").write_text("existing", encoding="utf-8")
        with self.assertRaises(TeamSpaceError):
            self.local.bind_workspace(self.identity, "other", directory)
        self.assertEqual((directory / "AGENTS.md").read_text(), "existing")

    def test_drafts_and_operations_are_account_scoped(self):
        other = {**self.identity, "member_id": "other"}
        self.local.draft(self.identity, "space", "plan", {"title": "private draft"})
        self.assertIsNone(self.local.draft(other, "space", "plan"))
        self.local.stage_operation(self.identity, "operation", "plan.create", "space", {"title": "one"})
        with self.assertRaises(TeamSpaceError):
            self.local.stage_operation(self.identity, "operation", "plan.create", "space", {"title": "two"})
        self.local.stage_operation(other, "operation", "plan.create", "space", {"title": "two"})

    def test_logout_relogin_same_account_requires_new_explicit_run(self):
        self.client.policy("space", {"id": "personal"})
        self.enterprise.write({**self.state, "generation": "new-generation"}, "new-token")
        with self.assertRaises(TeamSpacePaused):
            self.client.policy("space", {"id": "personal"})
        resumed = TeamSpaceClient(self.enterprise, self.local, transport=self.client.transport)
        self.assertTrue(resumed.policy("space", {"id": "personal"})["allowed"])

    def test_late_response_after_account_switch_is_rejected(self):
        def change_account(request):
            self.enterprise.write({**self.state, "member": {"id": "other"}}, "other-token")
            return httpx.Response(200, json={"items": [{"private": "old identity"}]})
        client = TeamSpaceClient(self.enterprise, self.local, transport=httpx.MockTransport(change_account))
        with self.assertRaises(TeamSpacePaused):
            client.request("GET", "/team-spaces")

    def test_space_personal_model_projects_before_supplier_request(self):
        from core.data_security import close_provider_run
        self.enterprise.write({**self.state, "data_security": {"revision": 3, "enabled": True,
            "tokenize": True, "categories": {"email": True}}}, "session-token")
        profile = {"api_key": "private-key", "base_url": "https://supplier.invalid/v1", "model_name": "model"}
        provider = LLMFactory.create_provider_from_profile(profile)
        self.addCleanup(provider.client.close)
        bind_space_provider(provider, self.binding, profile, client=self.client)
        self.addCleanup(close_provider_run, provider)
        with patch.object(provider, "_create_chat_completion_stream", return_value=iter([])) as call:
            list(provider.chat_stream([{"role": "user", "content": "alice@example.org"}]))
        self.assertEqual(json.loads(self.requests[-1].content)["data_security_revision"], 3)
        payload = call.call_args.args[0]["messages"]
        self.assertIn("[[CW:", str(payload))
        self.assertNotIn("alice@example.org", str(payload))

    def test_openai_protocols_check_center_before_supplier_call(self):
        for protocol, provider in (("chat_completions", "openai"), ("responses", "openai")):
            with self.subTest(protocol=protocol):
                profile = {"provider": provider, "api_key": "private-key", "base_url": "https://supplier.invalid/v1",
                           "model_name": "test-model", "api_protocol": protocol}
                instance = LLMFactory.create_provider_from_profile(profile)
                original_client = instance.client
                instance.client = Mock()
                sdk_mock = instance.client
                bind_space_provider(instance, self.binding, profile, client=self.client)
                sdk_mock.with_options.assert_called_once_with(max_retries=0)
                self.offline = True
                before = len(self.requests)
                result = list(instance.chat_stream([{"role": "user", "content": "private input"}]))
                self.assertTrue(any(c.get("error_type") == "TeamSpacePaused" for c in result), result)
                self.assertEqual(instance.client.mock_calls, [])
                self.assertEqual(len(self.requests) - before, 1, "center outage must not auto-retry")
                original_client.close()
                self.offline = False

    def test_upgrade_refreshes_before_space_preflight(self):
        old = dict(self.state)
        del old["data_security"]
        self.enterprise.write(old, "session-token")
        with patch("core.data_security.refresh", return_value={"revision": 5}) as sync:
            self.client.policy("space", {"id": "personal"})
        sync.assert_called_once()
        self.assertEqual(json.loads(self.requests[-1].content)["data_security_revision"], 5)

    def test_policy_checks_send_only_authorization_metadata(self):
        self.client.policy("space", {"id": "personal", "api_key": "private-secret"})
        content = json.loads(self.requests[-1].content)
        self.assertEqual(content, {"source": "personal", "model_id": "", "data_security_revision": 0})
        self.denied = True
        with self.assertRaises(TeamSpaceError):
            self.client.policy("space", {"id": "personal"})

    def test_context_is_append_only_task_input_and_not_question_collection(self):
        binding = {**self.binding, "task_context": {"description_revision": 2, "description": "共享背景"}}
        original = [{"role": "system", "content": "stable"}, {"role": "user", "content": "用户问题"}]
        message = task_context_message(binding, original)
        self.assertEqual(message["role"], "user")
        self.assertTrue(message["meta"]["exclude_from_enterprise_questions"])
        self.assertNotIn("enterprise_submission", message["meta"])
        self.assertIsNone(task_context_message(binding, original + [message]))
        self.assertEqual(original[0]["content"], "stable")



if __name__ == "__main__":
    unittest.main()
