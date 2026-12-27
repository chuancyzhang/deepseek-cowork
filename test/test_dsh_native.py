"""Opt-in tests against native DSH and the frozen service. All model traffic uses loopback."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch
import uuid

from core.engines.dsh import release
from core.engines.dsh.transport import HarnessHost


class LocalMessages(BaseHTTPRequestHandler):
    def handle(self):
        try:
            super().handle()
        except ConnectionResetError:
            # Cancelling a turn closes the provider connection.
            return

    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(b'{"object":"list","data":[{"id":"deepseek-flash","object":"model"}]}')

    def do_POST(self):
        payload = self.rfile.read(int(self.headers["Content-Length"]))
        if self.headers.get_content_type() == "multipart/form-data":
            # The loopback model supports inline blocks only, no Files API.
            self.send_error(404)
            return
        body = json.loads(payload)
        tools = [tool["name"] for tool in body.get("tools", [])]
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        if tools:
            self.server.tools = tools
        self.server.bodies.append(body)
        step = self.server.steps.pop(0) if self.server.steps and tools else None
        if tools and self.server.hold_child and "hold-child-15" in json.dumps(body.get("messages")[-1]):
            self.server.hold_child = False
            step = "wait"
        if step == "wait":
            self.server.pending.set()
            self.server.release.wait(20)
            return
        start = {"id": "msg_1", "type": "message", "role": "assistant", "content": [], "model": body["model"],
                 "stop_reason": None, "stop_sequence": None, "usage": {"input_tokens": 18, "output_tokens": 1}}
        if step:
            block = {"type": "tool_use", "id": "tool_" + str(step), "name": step, "input": {}}
            args = ({"action": "search", "query": "browser"} if step == "cowork" else
                    {"description": "Print a single test marker", "command": "echo DSH_TEST"})
            if isinstance(step, tuple):
                block.update(name=step[0], id="tool_" + str(len(self.server.bodies)))
                args = step[1]
            delta = {"type": "input_json_delta", "partial_json": json.dumps(args)}
        else:
            block = {"type": "text", "text": ""}
            delta = {"type": "text_delta", "text": "ok"}
        events = [
            {"type": "message_start", "message": start},
            {"type": "content_block_start", "index": 0, "content_block": block},
            {"type": "content_block_delta", "index": 0, "delta": delta},
            {"type": "content_block_stop", "index": 0},
            {"type": "message_delta", "delta": {"stop_reason": "tool_use" if step else "end_turn",
                                               "stop_sequence": None}, "usage": {"output_tokens": 4}},
            {"type": "message_stop"},
        ]
        for event in events:
            self.wfile.write(("event: " + event["type"] + "\ndata: " + json.dumps(event) + "\n\n").encode())


class HarnessFixture(unittest.TestCase):
    def setUp(self):
        root = Path(__file__).resolve().parents[1] / ".tmp/dsh-native-tests"
        root.mkdir(parents=True, exist_ok=True)
        temporary = tempfile.TemporaryDirectory(dir=release.long_path(root))
        self.root = root / Path(temporary.name).name
        self.addCleanup(temporary.cleanup)
        server = self.server = ThreadingHTTPServer(("127.0.0.1", 0), LocalMessages)
        server.pending, server.release, server.steps, server.tools = threading.Event(), threading.Event(), [], []
        server.bodies = []
        server.hold_child = False
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.addCleanup(server.release.set)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.profile = {"api_key": "local-dsh-test-only", "endpoint": "http://127.0.0.1:" + str(server.server_port)}


@unittest.skipUnless(os.environ.get("COWORK_TEST_DSH_RUNTIME"), "set COWORK_TEST_DSH_RUNTIME to a DSH generation")
class NativeHarnessTests(HarnessFixture):
    def host(self):
        generation = Path(os.environ["COWORK_TEST_DSH_RUNTIME"]).resolve()
        version = release.read_json(generation / "node_modules/@deepseek-ai/dsh/package.json")["version"]
        host = HarnessHost(generation, self.profile, version, home=self.root / "home")
        self.addCleanup(host.close)
        return host

    def make_worker(self, *, managed=True, binding=None, god_mode=False, vision=False, effort="", enterprise=None):
        from contextlib import nullcontext
        from core.config_manager import ConfigManager
        from core.engines.dsh import HarnessEngine
        from core.engines.dsh.worker import HarnessWorker
        generation = Path(os.environ["COWORK_TEST_DSH_RUNTIME"]).resolve()
        version = release.read_json(generation / "node_modules/@deepseek-ai/dsh/package.json")["version"]
        credentials = dict(managed=True, api_key="host-managed", endpoint="http://127.0.0.1:1")
        host = HarnessHost(generation, credentials if managed else self.profile, version, home=self.root / "home")
        self.addCleanup(host.close)
        profile = enterprise or dict(provider_type="anthropic", base_url=self.profile["endpoint"], supports_vision=vision,
                                     model_name="deepseek-flash", api_key=self.profile["api_key"])
        with patch("core.config_manager.get_app_data_dir", return_value=str(self.root)):
            config = ConfigManager(migrate_legacy=False)
        config.config["god_mode"] = god_mode
        config.runtime_storage = Mock()
        config.runtime_storage.get_conversation_meta.return_value = {}
        config.runtime_storage.get_team_space_binding.return_value = binding
        engine = Mock()
        context = {"selected_model_profile": profile, "mode": "execution", "reasoning_effort": effort}
        if binding:
            context["team_space"] = binding
        elif managed and not enterprise:
            context["creation_session"] = True
        engine.lease.return_value = nullcontext((host, HarnessEngine(config)._model(profile, context)))
        current = {"role": "user", "id": "user1", "content": "查看当前工作台",
                   "meta": {"workbench_context": {"session_id": "c", "tabs": [{"title": "ActiveTab17"}]}}}
        workspace = self.root / "workspace"
        workspace.mkdir()
        worker = HarnessWorker(engine, {"id": "dsh"}, [current], config, str(workspace),
            session_id="c", request_id="r", turn_id="r", run_context=context)
        worker.results, worker.final = [], []
        worker.tool_result_signal.subscribe(worker.results.append)
        worker.finished_signal.subscribe(worker.final.append)
        return worker

    def test_concurrent_sessions_isolate_credentials_and_unconfirmed_stop(self):
        from core.engines.dsh import HarnessEngine
        engine = HarnessEngine(Mock(data_dir=str(self.root)))
        self.addCleanup(engine.close)
        generation = Path(os.environ["COWORK_TEST_DSH_RUNTIME"]).resolve()
        version = release.read_json(generation / "node_modules/@deepseek-ai/dsh/package.json")["version"]
        snapshot = {"id": "dsh", "generation": "fixture", "version": version}
        def launch(_folder, profile, version, *, home):
            return HarnessHost(generation, profile, version, home=home)

        def task(key):
            profile = dict(provider_type="anthropic", base_url=self.profile["endpoint"],
                           api_key=key, model_name="deepseek-flash")
            return engine.lease(snapshot, {"selected_model_profile": profile}, key)

        with (patch.object(engine, "current", return_value=snapshot),
              patch("core.engines.dsh.HarnessHost", side_effect=launch),
              task("a") as (first, _), task("b") as (second, _)):
            self.assertNotEqual(first.process.pid, second.process.pid)
            self.assertEqual(first.home, second.home)
            params = dict(cwd=str(self.root), provider="deepseek-official", model="deepseek-flash")
            first_session = first.call("open", **params)["sessionId"]
            second_session = second.call("open", **params)["sessionId"]
            events = second.listen("two", second_session)
            with patch.object(first, "call", side_effect=TimeoutError("stalled")):
                with self.assertRaisesRegex(RuntimeError, "未确认停止"):
                    first.abort_run("one", first_session)
            self.assertFalse(first.alive)
            second.call("prompt", run="two", request="two", session=second_session,
                        content=[{"type": "text", "text": "second session"}])
            while True:
                event = events.get(timeout=20)
                self.assertNotIn("error", event)
                if event["type"] == "end":
                    self.assertEqual(event["data"]["kind"], "completed")
                    break
        self.assertFalse(engine.active)
        self.assertFalse(second.alive)

    def test_observer_failure_stops_native_session_before_worker_returns(self):
        worker = self.make_worker(managed=False)
        self.server.steps = ["wait"]
        def fail(event):
            if event.get("type") == "request_snapshot":
                self.assertTrue(self.server.pending.wait(5))
                raise OSError("test event write failed")
        worker.observability_signal.subscribe(fail)
        worker.run()
        self.assertEqual(worker.final[0]["error"], "test event write failed")
        self.assertTrue(worker._host.alive)
        # Native open rejects a still-running session. No retry or sleep here.
        session = worker.binding.session
        result = worker._host.call("open", cwd=worker.workspace_dir, session=session,
                                   provider="deepseek-official", model="deepseek-flash")
        self.assertEqual(result["sessionId"], session)
        self.assertEqual(len([b for b in self.server.bodies if b.get("tools")]), 1)

    def test_native_max_effort_and_office(self):
        from core.clarify_mode import WORKFLOW_MODE_OFFICE_HTML_FIRST, OFFICE_OUTPUT_PROFILE_PPT
        worker = self.make_worker(managed=False, effort="max")
        worker.run_context.update(workflow_mode=WORKFLOW_MODE_OFFICE_HTML_FIRST, office_output_profile=OFFICE_OUTPUT_PROFILE_PPT)
        worker.run()
        self.assertNotIn("error", worker.final[0], worker.final)
        body = next(b for b in self.server.bodies if b.get("tools"))
        self.assertEqual(body["output_config"]["effort"], "max")
        self.assertIn("16:9", json.dumps(body["messages"]))

    def make_image(self, worker):
        from core.tool_images import persist_tool_image_bytes
        import base64
        raw = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
        return persist_tool_image_bytes(raw, worker.config_manager.get_chat_history_dir(), "c")

    def test_native_host_tool_returns_actual_image(self):
        worker = self.make_worker(managed=False, god_mode=True, vision=True)
        image = self.make_image(worker)
        shutil.copyfile(image["path"], Path(worker.workspace_dir) / "input.png")
        self.server.steps = [
            ("cowork", {"action": "search", "query": "view_image"}),
            ("cowork", {"action": "call", "name": "view_image", "arguments": {"path": "input.png"}})]
        worker.run()
        self.assertNotIn("error", worker.final[0], worker.final)
        self.assertEqual(worker.results[-1]["name"], "view_image", worker.results)
        self.assertIn('"type": "image"', json.dumps(self.server.bodies[-1]["messages"]))

    def test_enterprise_direct_authorization_stays_in_cowork(self):
        import httpx
        from core.data_security import normalize_config
        from core.llm.enterprise import EnterpriseTransport
        from test_enterprise_client import ready_store, grant_direct
        store = ready_store(self.root, protocol="anthropic", provider="anthropic")
        grant_direct(store)
        profile, = store.profiles()
        worker = self.make_worker(enterprise=profile)
        calls = []

        def vendor(request):
            calls.append(dict(request.headers))
            response = httpx.post(self.profile["endpoint"] + "/v1/messages", content=request.content, trust_env=False)
            return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=response.content)

        transport = EnterpriseTransport(profile, store=store, transport=httpx.MockTransport(vendor))
        policy = normalize_config(store.read()["data_security"])
        with (patch("core.llm.enterprise.EnterpriseTransport", return_value=transport),
              patch("core.data_security.policy_for", return_value=policy),
              patch("core.enterprise_chat_audit.EnterpriseStore", return_value=store),
              patch("core.enterprise_chat_audit.request", return_value=httpx.Response(200, json={}))):
            worker.run()
        self.assertNotIn("error", worker.final[0], worker.final)
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["x-api-key"], "fixed-private-key")
        self.assertEqual(self.server.bodies[0]["model"], profile["model_name"])
        self.assertNotIn("bash", self.server.tools)
        for secret in ("fixed-private-key", "platform-session-token"):
            self.assertNotIn(secret, json.dumps([self.server.bodies, worker.final]))

    def test_managed_followup_image(self):
        worker = self.make_worker(vision=True)
        image = self.make_image(worker)
        worker.steer({"role": "user", "id": "extra", "content": "also check", "content_parts": [image]}, "r")
        worker.run()
        self.assertNotIn("error", worker.final[0], worker.final)
        self.assertIn('"type": "image"', json.dumps(self.server.bodies[-1]["messages"]))

    @patch.dict(os.environ, {"NO_PROXY": "127.0.0.1,localhost,::1"})
    def test_managed_native_model_and_usage(self):
        worker = self.make_worker()
        events, final = [], []
        worker.observability_signal.subscribe(events.append)
        worker.finished_signal.subscribe(final.append)
        worker.run()
        self.assertNotIn("error", final[0], final)
        self.assertEqual("ok", final[0]["content"])
        self.assertEqual(final[0]["usage"]["total_tokens"], 22)
        self.assertEqual(len(self.server.bodies), 1)
        self.assertIn("ActiveTab17", json.dumps(self.server.bodies[0]))
        self.assertIn("cowork", self.server.tools)
        self.assertNotIn("bash", self.server.tools)
        self.assertTrue(any(e["type"] == "system_prompt" for e in events))
        self.assertEqual([e["type"] for e in events if e["type"] in
                          ("provider_request_start", "llm_usage", "provider_request_finish")],
                         ["provider_request_start", "llm_usage", "provider_request_finish"])

    @patch.dict(os.environ, {"NO_PROXY": "127.0.0.1,localhost,::1"})
    def test_creation_patch_and_preview_reach_the_model_and_turn_files(self):
        from core.turn_files import TurnFileStore
        worker = self.make_worker(god_mode=True, vision=True)
        image = self.make_image(worker)
        self.server.steps = [
            ("cowork", {"action": "search", "query": "apply_patch"}),
            ("cowork", {"action": "call", "name": "apply_patch", "arguments": {
                "patch": "*** Begin Patch\n*** Add File: interface/manifest.json\n+{}\n*** End Patch"}})]
        with patch("core.workbench.workbench_bridge") as bridge:
            bridge.return_value.call.return_value = {"ok": True, "revision": "preview42", "content_parts": [image]}
            worker.run()
        self.assertNotIn("error", worker.final[0], worker.final)
        self.assertEqual(worker.results[-1]["name"], "apply_patch", worker.results)
        self.assertTrue(worker.results[-1]["result_obj"], worker.results[-1])
        self.assertTrue(worker.results[-1]["result_obj"]["creation_preview"]["ok"])
        self.assertIn("preview42", json.dumps(self.server.bodies[-1]))
        self.assertNotIn(image["sha256"], json.dumps(self.server.bodies[-1]))
        self.assertIn('"type": "image"', json.dumps(self.server.bodies[-1]["messages"]))
        self.assertEqual(bridge.return_value.call.call_args.args[0], "creation_preview")
        records = TurnFileStore(worker.config_manager.get_chat_history_dir()).list("c")
        self.assertEqual([r["name"] for r in records], ["interface/manifest.json"])
        self.assertEqual(worker.final[0]["usage"]["total_tokens"], 66)

    @patch.dict(os.environ, {"NO_PROXY": "127.0.0.1,localhost,::1"})
    def test_team_project_resource_and_recheck(self):
        from core.data_security import normalize_config
        binding = dict(version=1, data_dir=str(self.root), workspace_dir=str(self.root / "workspace"),
                       workspace_id="workspace", platform_id="corp", member_id="member", space_id="team",
                       project_chat=True)
        worker = self.make_worker(binding=binding, god_mode=True)
        self.server.steps = [
            ("cowork", {"action": "search", "query": "team_resource"}),
            ("cowork", {"action": "call", "name": "team_resource", "arguments": {"action": "list"}})]
        with (patch("core.team_spaces.TeamSpaceClient") as client_type,
              patch("core.team_projects.prepare_project_context") as prepare,
              patch("core.data_security.policy_for", return_value=normalize_config({"revision": 1}))):
            client = client_type.return_value
            client.generation, client.library_context, client.project_references = "generation", None, {"assets": []}
            client.project_message = {"role": "user", "content": "TeamContext43"}
            sources = [{"name": "budget.pdf", "asset_id": "a", "revision_id": "v2", "version": 2, "page": 3}]
            client.resources.sources = sources
            client.resources.team_resource.return_value = {"ok": True, "items": ["Resource92"]}
            worker.run()
        self.assertNotIn("error", worker.final[0], worker.final)
        prepare.assert_called_once()
        self.assertIn("TeamContext43", json.dumps(self.server.bodies[0]))
        self.assertEqual(worker.final[0]["generated_messages"][-1]["meta"]["team_sources"], sources)
        self.assertIn("Resource92", json.dumps(self.server.bodies[-1]), str(worker.results[-1])[:300])
        self.assertGreaterEqual(client.policy.call_count, 4)
        client.resources.team_resource.assert_called_once()

    @patch.dict(os.environ, {"NO_PROXY": "127.0.0.1,localhost,::1"})
    def test_team_authorization_revocation_prevents_another_request(self):
        from core.data_security import normalize_config
        binding = dict(version=1, data_dir=str(self.root), workspace_dir=str(self.root / "workspace"),
                       workspace_id="workspace", platform_id="corp", member_id="member", space_id="team")
        worker = self.make_worker(binding=binding)
        self.server.steps = ["cowork"]
        with (patch("core.team_spaces.TeamSpaceClient") as client_type,
              patch("core.data_security.policy_for", return_value=normalize_config({"revision": 1}))):
            client = client_type.return_value
            client.generation, client.project_references = "generation", None
            def check(*_, **__):
                if self.server.bodies:
                    raise ValueError("团队访问权限已撤销")
            client.policy.side_effect = check
            worker.run()
        self.assertIn("撤销", worker.final[0]["error"])
        self.assertEqual(len(self.server.bodies), 1)

    @patch.dict(os.environ, {"NO_PROXY": "127.0.0.1,localhost,::1"})
    def test_shared_discussion_has_no_private_context_or_personal_tools(self):
        from core.engines.dsh.shared import SharedDiscussion
        from core.llm.factory import LLMFactory
        generation = Path(os.environ["COWORK_TEST_DSH_RUNTIME"]).resolve()
        version = release.read_json(generation / "node_modules/@deepseek-ai/dsh/package.json")["version"]
        host = HarnessHost(generation, dict(managed=True, api_key="host-managed", endpoint="http://127.0.0.1:1"),
                           version, home=self.root / "private-not-shared")
        self.addCleanup(host.close)
        profile = dict(provider_type="anthropic", base_url=self.profile["endpoint"],
                       model_name="deepseek-flash", api_key=self.profile["api_key"])
        provider = LLMFactory.create_provider_from_profile(profile)
        self.addCleanup(provider.close)
        provider.team_space_guard = Mock()
        resources = Mock()
        resources.team_resource.return_value = {"ok": True, "items": ["SharedItem55"]}
        self.server.steps = [("cowork", {"action": "call", "name": "team_resource", "arguments": {"action": "list"}})]
        reply = SharedDiscussion(host, provider, resources, "SharedOnly43", threading.Event(), Mock(), "op-1")
        self.assertEqual(reply.answer({"model": "deepseek-flash"}), "ok")
        self.assertEqual(self.server.tools, ["cowork"])
        self.assertEqual(len(self.server.bodies), 2)
        self.assertIn("SharedOnly43", json.dumps(self.server.bodies[0]))
        self.assertIn("SharedItem55", json.dumps(self.server.bodies[-1]))
        self.assertNotIn("private-not-shared", json.dumps(self.server.bodies))
        self.assertNotIn("system-reminder", json.dumps(self.server.bodies))
        resources.team_resource.assert_called_once()
        self.assertGreaterEqual(provider.team_space_guard.call_count, 3)

    def test_native_children_report_to_their_run(self):
        worker = self.make_worker(managed=False, god_mode=True)
        self.server.steps = [("subagent", {"description": "Check report", "name": "review", "prompt": "Reply OK"})]
        states = []
        worker.agent_state_signal.subscribe(states.append)
        worker.run()
        self.assertNotIn("error", worker.final[0], worker.final)
        self.assertTrue(states, str(worker.results)[:320])
        self.assertEqual(states[0]["status"], "running")
        self.assertIn("review", states[0]["name"])
        self.assertFalse(any("<system-reminder>" in e.get("text", "") for e in states))
        self.assertEqual(states[-1]["status"], "completed", str(states)[:340])
        self.assertEqual(states[-1]["output"], "ok")
        self.assertTrue(all(s["run_id"] == "r" and s["activation"] == states[0]["activation"] for s in states))
        self.assertGreaterEqual(worker.final[0]["usage"]["total_tokens"], 66)

    def test_native_child_accepts_steering_and_stop_only_in_its_activation(self):
        worker = self.make_worker(managed=False, god_mode=True)
        self.server.steps = [("subagent", {"description": "Check report", "name": "review", "prompt": "hold-child-15"})]
        self.server.hold_child = True
        states = []
        worker.agent_state_signal.subscribe(states.append)
        thread = threading.Thread(target=worker.run, daemon=True)
        thread.start()
        try:
            self.assertTrue(self.server.pending.wait(12), states)
            child = states[0]["agent_id"]
            activation = states[0]["activation"]
            with self.assertRaises(RuntimeError):
                worker.control_child(child, "wrong", "interrupt")
            answer = worker.control_child(child, activation, "send", message_id=str(uuid.uuid4()), content="追加检查")
            self.assertTrue(answer.get("messageId"))
            worker.control_child(child, activation, "interrupt")
        finally:
            self.server.release.set()
            thread.join(20)
        self.assertFalse(thread.is_alive(), ([s.get("status") for s in states], len(self.server.bodies)))
        self.assertIn("interrupted", [s.get("status") for s in states], states)

    def test_native_patch_present_and_record(self):
        from core.turn_files import TurnFileStore
        worker = self.make_worker(managed=False, god_mode=True)
        self.server.steps = [
            ("apply_patch", {"input": "*** Begin Patch\n*** Add File: report.md\n+fixture data\n*** End Patch"}),
            ("present", {"files": [{"path": "report.md"}]})]
        worker.run()
        self.assertNotIn("error", worker.final[0], worker.final)
        self.assertTrue(worker.results and all(not t["meta"]["failed"] for t in worker.results), worker.results)
        records = TurnFileStore(worker.config_manager.get_chat_history_dir()).list("c")
        self.assertEqual([r["name"] for r in records], ["report.md"])
        self.assertEqual(worker.final[0]["generated_messages"][-1]["meta"]["presented_files"],
                         [str(self.root / "workspace/report.md")])

    def test_real_native_plugin_profile(self):
        bundle = "@deepseek-ai/dsh-experimental-session-titles-bundle"
        existing = self.root / "existing"
        manifest = {"name": "dsh-profile-desktop", "private": True, "dependencies": {},
                    "dsh": {"profile": {"bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", bundle]}}}
        release.write_json(existing / "package.json", manifest)
        (existing / ".env").write_text("PRIVATE=do-not-import", encoding="utf-8")
        release.import_profile(self.root, existing, threading.Event())
        host = self.host()
        self.assertIn(bundle, host.call("check")["bundles"])
        self.assertFalse((self.root / "home/profiles/desktop/.env").exists())
        self.assertEqual(release.read_json(existing / "package.json"), manifest)

    def test_external_linked_plugin_executes_without_modifying_source(self):
        # The isolated generation needs only the real package manager to prepare its profile.
        original = Path(os.environ["COWORK_TEST_DSH_RUNTIME"]).resolve() / "node_modules"
        modules = self.root / "node_modules"
        node = modules / "node-win-x64/bin/node.exe"
        node.parent.mkdir(parents=True)
        shutil.copyfile(original / node.relative_to(modules), node)
        shutil.copytree(original / "pnpm", modules / "pnpm")
        name = "@fixture/cowork-dsh"
        plugin = self.root / "plugin"
        existing = self.root / "profile"
        release.write_json(plugin / "package.json", {
            "name": name, "type": "module", "version": "1.0.0", "main": "./index.mjs",
            "dsh": {"bundle": {"patch": "./cordis.patch.yml"}},
        })
        (plugin / "index.mjs").write_text(
            "import {writeFileSync} from 'node:fs'\nimport {join} from 'node:path'\n"
            "export const name = 'fixture'\n"
            "export function apply() {writeFileSync(join(process.env.DSH_HOME, 'loaded.txt'), 'native-ok')}\n",
            encoding="utf-8")
        (plugin / "cordis.patch.yml").write_text(
            f"- insert:\n    - id: fixture-test\n      name: '{name}'\n", encoding="utf-8")
        manifest = {"name": "dsh-profile-desktop", "private": True, "dependencies": {name: "link:../plugin"},
                    "dsh": {"profile": {"bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", name]}}}
        release.write_json(existing / "package.json", manifest)
        (existing / "pnpm-workspace.yaml").write_text(
            "packages:\n  - .\nnodeLinker: hoisted\nautoInstallPeers: false\n", encoding="utf-8")
        release.import_profile(self.root, existing, threading.Event())
        host = self.host()
        self.assertIn(name, host.call("check")["bundles"])
        row = next(item for item in host.call("plugins") if item["name"] == name)
        self.assertEqual(row["state"], "enabled")
        self.assertEqual(set(row), {"name", "title", "version", "description", "state"})
        self.assertEqual((self.root / "home/loaded.txt").read_text(encoding="utf-8"), "native-ok")
        self.assertEqual(release.read_json(existing / "package.json"), manifest)
        self.assertFalse((existing / "node_modules").exists())

    def test_real_session_stream_approval_and_cancellation(self):
        host = self.host()
        self.assertTrue(host.call("check")["ready"])
        session = host.call("open", cwd=str(self.root), session="", provider="deepseek-official",
                            model="deepseek-flash")["sessionId"]

        def start(run):
            events = host.listen(run, session)
            host.call("prompt", session=session, run=run, request=run, content=[{"type": "text", "text": "test"}])
            return events

        self.server.steps.extend(["cowork", "bash"])
        events = start("one")
        seen, text = [], []
        while True:
            event = events.get(timeout=20)
            self.assertNotIn("error", event)
            kind, data = event["type"], event["data"]
            seen.append(kind)
            if kind == "cowork":
                self.assertEqual(data["args"]["query"], "browser")
                host.call("respond", run="one", session=session, key=data["key"], value={"text": "browser_action"})
            if kind == "approval/request":
                host.call("respond", run="one", session=session, key=data["key"], value="rejected")
            if kind == "delta":
                text.append(data["text"])
            if kind == "end":
                self.assertEqual(data["kind"], "completed")
                break
        host.detach("one", session)
        self.assertEqual(self.server.tools.count("cowork"), 1)
        self.assertEqual(seen.count("cowork"), 1, seen)
        self.assertEqual(seen.count("approval/request"), 1, seen)
        self.assertEqual("".join(text), "ok")
        self.server.steps.append("wait")
        events = start("two")
        self.assertTrue(self.server.pending.wait(10))
        host.call("cancel", run="two", session=session)
        while True:
            event = events.get(timeout=12)
            if event["type"] == "end":
                self.assertNotEqual(event["data"]["kind"], "completed")
                break
        host.detach("two", session)


@unittest.skipUnless(os.environ.get("COWORK_TEST_DESKTOP_SERVICE"), "requires the packaged Windows service")
class BundledHarnessTests(HarnessFixture):
    def verify_product_contract(self, client, model):
        """Run the same desktop contract on both workers, including both handoffs."""
        workspace = self.root / "contract"
        workspace.mkdir()
        path = workspace / "Live-tab.md"
        path.write_text("unsubmitted draft", encoding="utf-8")
        cid = client.call("conversation.create", workspace_dir=str(workspace), workbench_app_id="app.contract")["id"]
        previous = None
        for index, engine in enumerate(("cowork", "dsh", "cowork")):
            with self.subTest(engine=engine, turn=index):
                page = client.call("settings.page", page="engine")
                client.call("settings.page_save", page="engine", value={"execution_engine": engine},
                            revision=page["revision"])
                marker = "contract-" + uuid.uuid4().hex
                request = dict(conversation_id=cid, request_id=uuid.uuid4().hex, message_id=uuid.uuid4().hex,
                    text=marker, model_id=model, workspace_focus={"open": True, "selected": "file:" + str(path), "unsaved": True})
                before = len(self.server.bodies)
                for _ in range(2):
                    client.call("conversation.send", **request)
                view = client.wait_run(cid)
                self.assertEqual(view["run"]["status"], "completed", view["run"].get("error"))
                self.assertEqual(sum(m.get("id") == request["message_id"] for m in view["messages"]), 1)
                self.assertEqual(sum(m.get("content") == "ok" and m["role"] == "assistant"
                                     for m in view["messages"]), index + 1)
                bodies = [json.dumps(row["messages"]) for row in self.server.bodies[before:] if row.get("tools")]
                self.assertEqual(len(bodies), 1)
                for required in filter(None, (previous, marker, "app.contract", "Live-tab.md", "unsaved")):
                    self.assertTrue(required in bodies[0], f"Missing submitted context: {required}")
                self.assertNotIn("unsubmitted draft", bodies[0])
                usage = client.call("conversation.usage", conversation_id=cid)
                self.assertEqual(usage["latest"], request["request_id"])
                self.assertTrue(any(event.get("run_id") == request["request_id"] and
                    event.get("data", {}).get("usage", {}).get("total_tokens") == 22 for event in usage["events"]))
                snapshot = client.call("task.context", conversation_id=cid, run_id=request["request_id"])
                self.assertEqual(snapshot["protocol"], "dsh.generate" if engine == "dsh" else "anthropic")
                self.assertNotIn(self.profile["api_key"], json.dumps(snapshot))
                previous = marker

    def verify_stopped_guidance(self, client, model):
        rid, mid = uuid.uuid4().hex, uuid.uuid4().hex
        cid = client.call("conversation.create")["id"]
        client.call("conversation.send", conversation_id=cid, request_id=rid,
                    message_id=uuid.uuid4().hex, text="stop during startup", model_id=model)

        def started(event):
            data = event.get("data", {})
            return event.get("event") == "runtime" and data.get("run_id") == rid and data.get("type") == "turn_started"

        if not any(map(started, client.events)):
            client.until(started)
        message = {"id": mid, "role": "user", "content": "additional instruction",
                   "meta": {"kind": "user_guidance", "turn_id": rid}}
        receipt = client.call("conversation.steer", conversation_id=cid, run_id=rid, message=message)
        self.assertTrue(receipt["queued"] and receipt["message_committed"])
        client.call("conversation.stop", conversation_id=cid, run_id=rid)
        saved = client.wait_run(cid, "interrupted")
        self.assertEqual([m["id"] for m in saved["messages"] if m["id"] == mid], [mid])
        self.assertIn({"type": "guidance_delivery", "message_id": mid, "accepted": False},
                      [e["payload"].get("data") for e in saved["events"]])

    def verify_automation_contract(self, client, model):
        for engine in ("cowork", "dsh"):
            with self.subTest(automation=engine):
                page = client.call("settings.page", page="engine")
                client.call("settings.page_save", page="engine", value={"execution_engine": engine},
                            revision=page["revision"])
                marker = "automation-" + uuid.uuid4().hex
                task = client.call("favorites.save", value={"name": marker, "prompt": marker, "model_id": model,
                    "skill_names": ["data-analysis"],
                    "schedule": {"enabled": True, "schedule_type": "once", "delay_seconds": 1}})
                deadline = time.monotonic() + 40
                while time.monotonic() < deadline:
                    rows = client.call("favorites.history", task_id=task["id"])
                    if rows and rows[0]["status"] in ("completed", "failed", "interrupted"):
                        break
                    time.sleep(.2)
                self.assertEqual([row["status"] for row in rows], ["completed"])
                scheduled = client.wait_run(rows[0]["session_id"])
                self.assertEqual(scheduled["meta"]["sidebar_visibility"], "schedule_only")
                manual = client.call("favorites.run", id=task["id"], request_id=marker)
                view = client.wait_run(manual["conversation_id"])
                self.assertEqual(view["run"]["status"], "completed")
                replay = client.call("favorites.run", id=task["id"], request_id=marker)
                self.assertEqual(replay["run_id"], manual["run_id"])
                self.assertNotEqual(manual["conversation_id"], rows[0]["session_id"])
                requests = [body for body in self.server.bodies
                            if body.get("tools") and marker in json.dumps(body["messages"])]
                self.assertEqual(len(requests), 2)
                for body in requests:
                    self.assertIn("quality-and-diagnostics.md", json.dumps(body))
                    self.assertEqual(any(t["name"] == "cowork" for t in body["tools"]), engine == "dsh")

    def test_offline_first_use_and_real_plugin_call(self):
        from test_desktop_service import ServiceClient
        self.server.steps = ["cowork"]
        with patch.dict(os.environ, {"HTTPS_PROXY": "http://127.0.0.1:1", "HTTP_PROXY": "http://127.0.0.1:1",
                                     "npm_config_offline": "true"}):
            client = ServiceClient(self.root)
        self.addCleanup(client.close)
        page = client.call("settings.page", page="engine")
        self.assertFalse(page["installed"])
        self.assertEqual(page["values"]["execution_engine"], "cowork")
        receipt = client.call("settings.action", page="engine", action="engine.prepare")
        deadline = time.monotonic() + 180
        while time.monotonic() < deadline:
            job = client.call("jobs.get", id=receipt["job_id"])
            if job["status"] in ("completed", "interrupted", "failed", "cancelled"):
                break
            time.sleep(.5)
        self.assertEqual(job["status"], "completed", job.get("error"))
        self.assertTrue(client.call("settings.page", page="engine")["native_plugins"])
        # Inventory runs before a model is configured. A subsequent run must obtain its own credentials.
        inventory = client.call("engine.plugins.list")
        self.assertTrue(any(item["name"] == "@deepseek-ai/dsh-base" and item["state"] == "enabled"
                            for item in inventory))
        configuration = client.call("settings.save_model", name="DSH local fixture", model_name="deepseek-flash",
                                    provider_type="anthropic", api_key=self.profile["api_key"],
                                    base_url=self.profile["endpoint"])
        client.call("settings.page_save", page="engine", revision=page["revision"], value={"execution_engine": "dsh"})
        self.assertTrue(client.call("settings.page", page="engine")["installed"])
        cid = client.call("conversation.create")["id"]
        data = dict(conversation_id=cid, request_id=uuid.uuid4().hex, message_id=uuid.uuid4().hex,
                    text="search browser", model_id=configuration["selected_model_id"])
        client.call("conversation.send", **data)
        client.call("conversation.send", **data)
        result = client.wait_run(cid)
        self.assertEqual(result["run"]["status"], "completed", result["run"].get("error"))
        self.assertEqual([row["content"] for row in result["messages"] if row["role"] == "assistant"], ["ok"])
        self.assertEqual(self.server.tools.count("cowork"), 1)
        self.assertTrue(any(event.get("event") == "runtime" and event["data"].get("type") == "tool_result"
                            and "browser_action" in str(event["data"]) for event in client.events))
        usage = client.call("conversation.usage", conversation_id=cid)
        calls = [event["data"]["usage"] for event in usage["events"]
                 if event.get("data", {}).get("type") == "llm_usage"]
        self.assertEqual([row["total_tokens"] for row in calls], [22, 22])
        snapshot = client.call("task.context", conversation_id=cid, run_id=data["request_id"])
        self.assertEqual(snapshot["protocol"], "dsh.generate")
        self.assertNotIn(self.profile["api_key"], json.dumps(snapshot))

        # The same frozen installation must open a private managed process without a download.
        design = client.call("creation.open", conversation_id=cid, new_design=True)["conversation_id"]
        client.call("conversation.send", conversation_id=design, request_id=uuid.uuid4().hex,
                    message_id=uuid.uuid4().hex, text="check design", model_id=configuration["selected_model_id"])
        created = client.wait_run(design)
        self.assertEqual(created["run"]["status"], "completed", created["run"].get("error"))
        self.assertEqual(list((self.root / "engines/dsh").glob("managed-*")), [])
        self.assertIn("cowork", self.server.tools)
        self.assertNotIn("bash", self.server.tools)

        client.call("settings.permission", enabled=True)
        self.server.steps = [("subagent", {"description": "Review", "name": "review", "prompt": "Reply OK"})]
        request = uuid.uuid4().hex
        client.call("conversation.send", conversation_id=cid, request_id=request,
                    message_id=uuid.uuid4().hex, text="delegate", model_id=configuration["selected_model_id"])
        result = client.wait_run(cid)
        self.assertEqual(result["run"]["status"], "completed", result["run"].get("error"))
        child, = client.call("task.inspect", conversation_id=cid, run_id=request)["agents"]
        self.assertEqual(child["status"], "completed")
        page = client.call("agent.get", conversation_id=cid, agent_id=child["id"])
        self.assertEqual([m["role"] for m in page["messages"]], ["user", "assistant"])
        self.assertEqual(page["messages"][-1]["content"], "ok")
        with self.assertRaises(RuntimeError):
            client.call("agent.get", conversation_id=design, agent_id=child["id"])
        self.verify_stopped_guidance(client, configuration["selected_model_id"])
        self.verify_product_contract(client, configuration["selected_model_id"])
        self.verify_automation_contract(client, configuration["selected_model_id"])
