"""Cowork engine ownership and opt-in conformance against the real DSH release."""
from contextlib import nullcontext
from importlib import import_module
import json
import os
from pathlib import Path
import queue
import shutil
import tempfile
import threading
import unittest
import zipfile
from unittest.mock import Mock, patch

from core.desktop_settings import DesktopSettings
from core.engines import EngineRegistry
from core.engines.base import EngineCapabilities, EngineWorker, subscribe_engine_events
from core.engines.dsh import connection, release
from core.engines.dsh.handoff import Binding, transcript
from core.engines.dsh.model import ModelBridge, request_messages
from core.engines.dsh.transport import HarnessHost
from core.engines.dsh.worker import HarnessWorker
from core.runtime.coordinator import RuntimeCoordinator
from core.message_persistence import filter_persistable_messages, project_provider_messages

PROFILE = {"base_url": "https://api.deepseek.com/v1", "model_name": "deepseek-flash", "api_key": "test-only"}
USER = {"id": "m1", "role": "user", "content": "本轮问题"}
ANSWER = {"id": "m2", "role": "assistant", "content": "已完成", "reasoning_content": "private"}


class Config(dict):
    def get_model_profile(self, model_id=None):
        return self.get("profile")

    def set(self, name, value):
        self[name] = value

    def get_god_mode(self):
        return False

    def batch_save(self):
        return nullcontext()

    def get_chat_history_dir(self):
        return self.data_dir


class EngineTests(unittest.TestCase):
    def setUp(self):
        root = Path(__file__).resolve().parents[1] / ".tmp/dsh-engine-tests"
        root.mkdir(parents=True, exist_ok=True)
        data = tempfile.TemporaryDirectory(dir=root)
        self.addCleanup(data.cleanup)
        self.home = Path(data.name)
        self.config = Config()
        self.config.data_dir = data.name
        self.cowork = Mock()
        self.engines = EngineRegistry(self.config, self.cowork)
        self.engine = self.engines.get("dsh")
        self.addCleanup(self.engines.close)

    def install(self):
        path = self.engine.root / "versions/v1/node_modules"
        for component in ("node-win-x64/bin/node.exe", "@deepseek-ai/dsh/lib/profile-boot.js"):
            (path / component).parent.mkdir(parents=True)
            (path / component).touch()
        release.write_json(self.engine.pointer, {"version": release.VERSION, "generation": "v1"})

    @patch("core.engines.dsh.release.verify_session")
    @patch("core.engines.dsh.HarnessHost")
    def test_rollback_is_reversible_and_switches_only_after_validation(self, host, verify):
        self.install()
        versions = self.engine.root / "versions"
        manifest = "node_modules/@deepseek-ai/dsh/package.json"
        release.write_json(versions / "v1" / manifest, {"version": release.VERSION})
        shutil.copytree(versions / "v1", versions / "v2")
        release.write_json(versions / "v2" / manifest, {"version": "1.0.0"})
        active = {"generation": "v2", "version": "1.0.0", "previous": "v1"}
        release.write_json(self.engine.pointer, active)
        host.return_value.call.return_value = {"enabled": []}
        def restore(generation):
            self.engine.prepare(threading.Event(), Mock(), rollback=generation)

        with self.assertRaisesRegex(ValueError, "已变化"):
            restore("stale")
        self.engine.active.add("running")
        with self.assertRaisesRegex(RuntimeError, "正在运行"):
            restore("v1")
        self.engine.active.clear()
        verify.assert_not_called()
        verify.side_effect = RuntimeError("session failed")
        with self.assertRaisesRegex(RuntimeError, "session failed"):
            restore("v1")
        self.assertEqual(self.engine.current(), active)
        self.assertTrue(self.engine.ready())
        verify.side_effect = None
        restore("v1")
        self.assertEqual(self.engine.current(), {"generation": "v1", "version": release.VERSION, "previous": "v2"})
        restore("v2")
        self.assertEqual(self.engine.current(), active)

    def test_unconfirmed_stop_retires_the_unresponsive_host(self):
        host = HarnessHost.__new__(HarnessHost)
        host.dead, host.process = threading.Event(), Mock()
        host.process.poll.return_value = None
        host.call = Mock(side_effect=RuntimeError("timeout"))
        with self.assertRaisesRegex(RuntimeError, "未确认停止"):
            host.abort_run("r", "s")
        self.assertTrue(host.dead.is_set())
        host.process.kill.assert_called_once()
        host.process.wait.assert_called_once()

    def test_managed_image_is_scoped_to_this_turn_role_and_tool_call(self):
        bridge = ModelBridge(Mock())
        self.addCleanup(bridge.close)
        image = {"type": "image", "path": "original"}
        token = bridge.register_image(image, "call1")
        block = {"type": "image", "attachment": {"name": token}}
        row = {"role": "tool", "toolCallId": "call1", "content": [block]}
        def project(message, owner=bridge):
            return request_messages({"messages": [message]}, resolve_image=owner._image)[-1]

        self.assertEqual(project(row)["content_parts"], [image])
        for change in ({"role": "user"}, {"toolCallId": "call2"}):
            with self.assertRaisesRegex(ValueError, "本次授权"):
                project({**row, **change})
        other = ModelBridge(Mock())
        self.addCleanup(other.close)
        with self.assertRaisesRegex(ValueError, "本次授权"):
            project(row, other)

    def test_legacy_imports_share_registries_and_storage(self):
        for old, current in (
            ("agent", "engines.cowork.agent"), ("agent_manager", "engines.cowork.agent_manager"),
            ("desktop_service", "host.service"), ("runtime_coordinator", "runtime.coordinator"),
            ("runtime_tasks", "runtime.tasks"), ("tool_registry", "capabilities.tool_registry"),
            ("interaction", "capabilities.interaction"), ("chat_storage", "storage.chat"),
        ):
            with self.subTest(module=old):
                self.assertIs(import_module("core." + old), import_module("core." + current))

    def test_registered_engine_uses_the_same_admission_and_pinned_dispatch(self):
        engine = Mock(capabilities=EngineCapabilities("record", "回放", modes=("normal",)))
        self.engines.register("record", lambda: engine)
        settings = DesktopSettings(Mock(config=self.config, state=Mock(engines=self.engines)))
        page = settings.page("engine")
        self.assertIn({"value": "record", "label": "回放"}, page["sections"][0]["fields"][0]["options"])
        settings.save("engine", {"revision": page["revision"], "value": {"execution_engine": "record"}})
        with self.assertRaises(ValueError):
            self.engines.snapshot({}, {"mode": "execution"})
        engine.snapshot.assert_not_called()
        engine.snapshot.return_value = {"id": "cowork"}
        with self.assertRaisesRegex(ValueError, "不一致"):
            self.engines.snapshot({}, {"mode": "normal"})
        engine.snapshot.return_value = {"id": "record"}
        pinned = self.engines.snapshot({}, {"mode": "normal"})
        self.config["execution_engine"] = "cowork"
        self.engines.worker(pinned)
        engine.worker.assert_called_once_with(pinned)
        self.cowork.assert_not_called()
        self.engines.close()
        self.engines.close()
        engine.close.assert_called_once_with()

    def test_worker_events_order_and_private_boundaries(self):
        worker = EngineWorker()
        public, private, finished = [], [], []
        subscribe_engine_events(worker, public.append, context_request=private.append, finish=finished.append)
        worker.thinking_signal.emit("思考")
        worker.content_signal.emit("初稿")
        worker.content_snapshot_signal.emit("修订")
        worker.observability_signal.emit({"type": "context_storage_request", "id": "private"})
        worker.tool_call_signal.emit({"id": "call1"})
        worker.tool_result_signal.emit({"id": "call1"})
        worker.observability_signal.emit({"type": "usage"})
        worker.finished_signal.emit({"status": "completed"})
        self.assertEqual(public, [
            {"type": "thinking", "delta": "思考"}, {"type": "content", "delta": "初稿"},
            {"type": "content_snapshot", "content": "修订"}, {"type": "tool_call", "data": {"id": "call1"}},
            {"type": "tool_result", "data": {"id": "call1"}},
            {"type": "observability", "data": {"type": "usage"}},
        ])
        self.assertEqual(private, [{"type": "context_storage_request", "id": "private"}])
        self.assertEqual(finished, [{"status": "completed"}])
        other = EngineWorker()
        failing = Mock(side_effect=OSError("write failed"))
        subscribe_engine_events(other, failing, context_request=private.append, finish=finished.append)
        with self.assertLogs("core.runtime_tasks", level="ERROR"), self.assertRaisesRegex(OSError, "write failed"):
            other.content_signal.emit("隔离")
        self.assertEqual(len(public), 6)

    @patch("core.engines.dsh.release.verify_session")
    @patch("core.engines.dsh.HarnessHost")
    def test_import_after_setup_preserves_sessions_and_can_restore_previous_profile(self, host, verify):
        self.install()
        versions = self.engine.root / "versions"
        base = versions / "v1"
        release.write_json(base / "node_modules/@deepseek-ai/dsh/package.json", {"version": release.VERSION})
        binding = "home/cowork-bindings/chat.json"
        release.write_json(base / binding, {"id": "chat"})
        manifest = "home/profiles/desktop/package.json"
        release.write_json(base / manifest, {"name": "old"})
        source = self.home / "external/profiles/web"
        new = {"dsh": {"profile": {"bundles": ["demo"]}}}
        release.write_json(source / "package.json", new)
        settings = DesktopSettings(Mock(config=self.config, state=Mock(engines=self.engines)))
        with patch.dict(os.environ, {"DSH_HOME": str(self.home / "external")}):
            self.assertIn("engine.import", [a["id"] for a in settings.page("engine")["sections"][0]["actions"]])
        host.return_value.call.return_value = {"bundles": []}
        with self.assertRaisesRegex(RuntimeError, "demo"):
            self.engine.prepare(threading.Event(), Mock(), source=source)
        self.assertEqual(self.engine.current()["generation"], "v1")
        host.return_value.call.return_value = {"bundles": ["demo"], "enabled": ["demo"]}
        self.engine.prepare(threading.Event(), Mock(), source=source)
        current = versions / self.engine.current()["generation"]
        self.assertEqual(release.read_json(current / manifest), new)
        self.assertEqual(release.read_json(current / binding), {"id": "chat"})
        self.assertEqual(release.read_json(source / "package.json"), new)
        self.engine.prepare(threading.Event(), Mock(), rollback="v1")
        self.assertEqual(self.engine.current()["generation"], "v1")
        self.assertEqual(release.read_json(base / manifest), {"name": "old"})

    def test_switch_preflights_the_default_model_without_changing_it(self):
        self.install()
        settings = DesktopSettings(Mock(config=self.config, state=Mock(engines=self.engines)))
        for invalid in ({"provider_type": "openai", "base_url": "https://other.example/v1"},
                        {"reasoning_effort": "medium"}):
            self.config["profile"] = {**PROFILE, **invalid}
            page = settings.page("engine")
            self.assertTrue(page["model_issue"])
            self.assertNotIn(PROFILE["api_key"], json.dumps(page))
            change = {"revision": page["revision"], "value": {"execution_engine": "dsh"}}
            with self.assertRaisesRegex(ValueError, "DSH"):
                settings.save("engine", change)
            self.assertEqual(settings.page("engine")["values"]["execution_engine"], "cowork")
        options = self.engine.model_options({**PROFILE, "reasoning_effort": "medium"})
        self.assertNotIn("medium", options["engine_efforts"])
        self.assertFalse(options["engine_issue"])  # Chat can override the default effort.
        self.assertEqual(self.engine.model_options({**PROFILE, "enterprise": {"id": "org"}}), {})
        self.config["profile"] = PROFILE
        self.assertEqual(settings.save("engine", change)["values"]["execution_engine"], "dsh")

    def test_plugin_inventory_does_not_require_model_or_expose_client_auth(self):
        settings = DesktopSettings(Mock(config=self.config, state=Mock(engines=self.engines)))
        self.assertFalse(settings.page("engine")["native_plugins"])
        self.install()
        self.assertTrue(settings.page("engine")["native_plugins"])
        with patch("core.engines.dsh.HarnessHost") as host:
            host.return_value.call.return_value = [{"name": "demo", "state": "enabled"}]
            self.assertEqual(settings.dispatch("engine.plugins.list", {}), [{"name": "demo", "state": "enabled"}])
            self.assertIsNone(host.call_args.args[1])
            host.return_value.call.assert_called_once_with("plugins")

    def test_settings_pin_at_submission_and_reject_stale_writes(self):
        settings = DesktopSettings(Mock(config=self.config, state=Mock(engines=self.engines)))
        page = settings.page("engine")
        self.assertEqual(page["values"], {"execution_engine": "cowork"})
        change = {"revision": page["revision"], "value": {"execution_engine": "dsh"}}
        with self.assertRaisesRegex(ValueError, "准备"):
            settings.save("engine", change)
        previous = self.engines.snapshot({}, {})
        self.install()
        saved = settings.save("engine", change)
        selected = self.engines.snapshot(PROFILE, {})
        self.assertNotIn("test-only", json.dumps(selected))
        self.assertEqual(selected["generation"], "v1")
        with self.assertRaisesRegex(ValueError, "刷新"):
            settings.save("engine", change)
        self.engines.worker(previous)
        self.cowork.assert_called_once_with()
        settings.save("engine", {"revision": saved["revision"], "value": {"execution_engine": "cowork"}})
        with patch.object(self.engine, "worker") as dsh:
            self.engines.worker(selected)
            dsh.assert_called_once_with(selected)
        with self.assertRaises(ValueError):
            self.engines.worker({"id": "unknown"})
        self.cowork.assert_called_once()

    def test_incompatible_endpoint_or_session_never_falls_back(self):
        self.install()
        self.config["execution_engine"] = "dsh"
        self.assertEqual(connection(PROFILE)["endpoint"], "https://api.deepseek.com/anthropic")
        with self.assertRaisesRegex(ValueError, "拷问模式"):
            self.engines.snapshot(PROFILE, {"mode": "grilling"})
        for profile, context in [({**PROFILE, "base_url": "https://other.example/v1"}, {}),
                                 ({**PROFILE, "api_key": ""}, {}), (PROFILE, {"mode": "clarify"}),
                                 (PROFILE, {"team_space": {"space": "org"}}),
                                 ({**PROFILE, "api_key": ""}, {"creation_session": True}),
                                 ({**PROFILE, "enterprise": True}, {})]:
            with self.assertRaises(ValueError) as error:
                self.engines.snapshot(profile, context)
            self.assertNotIn(PROFILE["api_key"], str(error.exception))
        self.cowork.assert_not_called()

    def test_creation_uses_a_managed_route_with_no_credentials_in_its_snapshot(self):
        self.install()
        self.config["execution_engine"] = "dsh"
        context = {"creation_session": True}
        snapshot = self.engines.snapshot(PROFILE, context)
        self.assertEqual(snapshot["id"], "dsh")
        self.assertTrue(snapshot["managed"])
        with self.assertRaisesRegex(RuntimeError, "原授权"):
            with self.engine.lease(snapshot, {"selected_model_profile": PROFILE}, "r"):
                self.fail("managed scope was lost")
        self.assertEqual(self.engine._model(PROFILE, context), {"managed": True, "model": "deepseek-flash"})
        self.assertNotIn(PROFILE["api_key"], json.dumps(snapshot))
        self.cowork.assert_not_called()

    def test_managed_home_removes_long_session_paths_without_exposing_device_paths_to_node(self):
        self.install()
        context = {"creation_session": True, "selected_model_profile": PROFILE}
        snapshot = self.engine.snapshot(PROFILE, context)
        with patch("core.engines.dsh.HarnessHost") as host:
            with self.engine.lease(snapshot, context, "long-run"):
                home = host.call_args.kwargs["home"]
                self.assertEqual(home.parent, self.engine.root)
                nested = Path(release.long_path(home / "sessions" / ("project-" + "x" * 150) / ("session-" + "a" * 48)))
                nested.mkdir(parents=True)
                (nested / "activity.jsonl").write_text("{}", encoding="utf-8")
            self.assertFalse(home.exists())
            host.return_value.close.assert_called_once()

    def test_oversize_answer_preserves_request_and_both_ends(self):
        complete = dict(ANSWER, content="a" * 94000)
        b = Binding(self.home, "c", str(self.home), [USER, complete], "e")
        self.assertIn(complete["content"], b.history())
        self.assertFalse(b.truncated)
        answer = dict(ANSWER, content="start" + '"\n' * 98000 + "finish")
        b = Binding(self.home, "c", str(self.home), [USER, answer], "e")
        history = b.history()
        self.assertTrue(b.truncated)
        for part in ("start", "finish", USER["content"]):
            self.assertIn(part, history)
        self.assertLess(len(history), 96100)
        self.assertTrue(json.loads(history.splitlines()[-1])["content"].endswith("finish"))

    def test_binding_reuses_only_committed_identical_prefix(self):
        def bind(rows, cid="conversation", endpoint="one"):
            return Binding(self.home, cid, self.home, rows, endpoint)
        history = [USER, {"role": "tool", "content": "private"}, ANSWER]
        self.assertNotIn("private", bind(history).history())
        session = bind([])
        session.pending("native", "r1")
        self.assertEqual(bind(history).session, "")
        session.commit(history, "r1")
        self.assertEqual(bind(history).history(), "")
        other = bind(history + [{**USER, "id": "m3", "content": "新的要求"}])
        self.assertEqual(other.session, "native")
        self.assertIn("新的要求", other.history())
        self.assertNotIn(USER["content"], other.history())
        for branch in (bind([USER]), bind([dict(USER, content="不同"), ANSWER]),
                       bind(history, "other"), bind(history, endpoint="two")):
            self.assertFalse(branch.session)
        other.pending("native", "r2")
        self.assertFalse(bind(history).session)

    @patch("core.engines.dsh.release.upstream_version", return_value="1.0.0")
    @patch("core.engines.dsh.release.install", side_effect=lambda dest, *_: dest.mkdir(parents=True))
    @patch("core.engines.dsh.HarnessHost")
    def test_failed_upgrade_leaves_active_profile_unchanged(self, host, install, upstream):
        self.install()
        old = self.engine.current()
        flag = self.engine.root / "versions/v1/home/native"
        flag.parent.mkdir()
        flag.write_text("session", encoding="utf-8")
        host.return_value.call.side_effect = RuntimeError("plugin incompatible")
        with self.assertRaisesRegex(RuntimeError, "plugin incompatible"):
            self.engine.prepare(threading.Event(), Mock(), update=True)
        host.return_value.close.assert_called_once()
        self.assertEqual(self.engine.current(), old)
        self.assertEqual(flag.read_text(encoding="utf-8"), "session")
        self.assertEqual(list(flag.parents[2].iterdir()), [flag.parents[1]])
        self.engine.inflight = lambda name: name == "dsh"
        with self.assertRaisesRegex(RuntimeError, "正在运行"):
            self.engine.prepare(threading.Event(), Mock(), update=True)
        self.assertEqual(self.engine.current(), old)
        self.assertFalse(self.engine.updating)

    def test_release_order_and_rejection_of_nonversions(self):
        versions = ["0.2.3-alpha.3", "0.2.3-alpha.11", "0.2.3-rc.4", "0.2.3", "0.3.0-alpha.1"]
        self.assertEqual(sorted(reversed(versions), key=release.version_key), versions)
        with self.assertRaises(ValueError):
            release.version_key("file:./dsh")

    def test_offline_archive_rejects_damaged_or_escaping_files(self):
        package = self.home / "dsh-runtime.zip"
        with zipfile.ZipFile(package, "w") as bundle:
            bundle.writestr("node_modules/../../escape", "unexpected")
        release.write_json(self.home / "dsh-runtime.json", {"version": release.VERSION,
            "lock": release.checksum(release.HERE / "package-lock.json"), "sha256": release.checksum(package)})
        with self.assertRaisesRegex(ValueError, "路径"):
            release.unpack_bundle(self.home, self.home / "new", threading.Event(), Mock())
        self.assertFalse((self.home / "escape").exists())
        package.write_bytes(b"corrupt")
        with self.assertRaisesRegex(RuntimeError, "校验"):
            release.unpack_bundle(self.home, self.home / "other", threading.Event(), Mock())
        self.assertFalse((self.home / "other").exists())

    def worker(self, context=None):
        worker = HarnessWorker(self.engine, {"id": "dsh"}, [USER], self.config, str(self.home),
                               session_id="c", request_id="run", turn_id="turn", run_context=context or {})
        self.addCleanup(worker.tools.close)
        return worker

    def test_usage_deduplicates_replayed_events_and_separates_children(self):
        worker, events = self.worker(), []
        worker.observability_signal.subscribe(events.append)
        worker._event("request/start", {"attempt": "first"})
        value = {"seq": 2, "usage": {"inputTokens": 10, "cacheReadTokens": 30, "cacheWriteTokens": 5,
                                     "outputTokens": 7, "totalTokens": 52}}
        worker._event("assistant/message", value)
        worker._event("assistant/message", value)
        worker._event("request/start", {"attempt": "second"})
        worker._event("assistant/message", {"seq": 3, "usage": {"inputTokens": 8, "outputTokens": 2}})
        for _ in range(2):
            worker._event("child/usage", {**value, "child": "research"})
        rows = [e["usage"] for e in events if e["type"] == "llm_usage"]
        self.assertEqual([r["input_tokens"] for r in rows], [45, 8, 45])
        self.assertEqual(len({r["request_id"] for r in rows}), 3)
        self.assertEqual(rows[-1]["agent_id"], "research")
        self.assertNotIn("cached_input_tokens", rows[1])
        self.assertEqual(worker.metrics.totals["total_tokens"], 114)
        self.assertEqual(worker.metrics.totals["cached_input_tokens"], 60)

    def test_handoff_excludes_hidden_workspace_and_keeps_presented_files(self):
        rows = transcript([USER, {"role": "user", "content": "stale tab", "meta": {"hidden": True}},
                           {**ANSWER, "meta": {"presented_files": ["report.md"]}}])
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[-1]["files"], ["report.md"])

    def test_submission_focus_is_checked_and_does_not_copy_credentials_or_drafts(self):
        from core.workbench_context import submission_snapshot
        runtime = Mock()
        runtime.store.conversation_view.return_value = {"value": {}}
        runtime.storage.get_conversation_meta.return_value = {}
        runtime.conversations.service.workbench.snapshot.return_value = {"tabs": [
            {"id": "tab", "kind": "browser", "url": "https://user:secret@example.test/report?key=secret#id"}]}
        path = self.home / "report.md"
        path.write_text("secret", encoding="utf8")
        runtime.checked_file.return_value = path
        view = submission_snapshot(runtime, "one", {"open": True, "selected": "file:" + str(path), "unsaved": True})
        runtime.checked_file.assert_called_once_with("one", str(path))
        self.assertTrue(view["tabs"][0]["unsaved"])
        self.assertEqual(view["visible_tab_id"], "file:" + str(path))
        self.assertEqual(view["tabs"][1]["url"], "https://example.test/report")
        self.assertNotIn("secret", json.dumps(view))
        runtime.checked_file.side_effect = ValueError("wrong session")
        other = submission_snapshot(runtime, "two", {"open": True, "selected": "file:" + str(path)})
        self.assertNotIn(str(path), str(other))
        self.assertFalse(other["visible_tab_id"])

    def test_interrupted_output_remains_visible_without_becoming_provider_history(self):
        worker = self.worker()
        host = Mock(generation=self.home)
        host.call.return_value = {"sessionId": "s"}
        events = queue.Queue()
        host.listen.return_value = events
        fragment = {"type": "delta", "data": {"attempt": "a", "index": 0, "kind": "text-delta", "text": "中途"}}
        for event in [fragment, fragment, {"error": "lost connection"}]:
            events.put(event)
        received, finished = [], []
        worker.content_signal.subscribe(received.append)
        worker.finished_signal.subscribe(finished.append)
        with patch.object(self.engine, "lease", return_value=nullcontext((host, connection(PROFILE)))):
            worker.run()
        self.assertEqual(received, ["中途"])
        host.detach.assert_called_once_with("run", "s")
        self.assertEqual(len(finished), 1)
        result = finished[0]
        self.assertIn("error", result)
        persisted = filter_persistable_messages(result["generated_messages"])
        self.assertEqual(persisted[0]["content"], "中途")
        self.assertFalse(project_provider_messages(persisted)[0])
        self.assertFalse(transcript(persisted))
        self.assertEqual(release.read_json(worker.binding.path)["status"], "pending")

    def test_guidance_is_fifo_and_stop_rejects_late_messages(self):
        worker = self.worker()
        with patch.object(worker, "_call", return_value={"accepted": True}) as send:
            self.assertFalse(worker.steer(USER, "other")["accepted"])
            for key in ("first", "second"):
                self.assertTrue(worker.steer(dict(USER, id=key), "turn")["queued"])
            worker._flush_guidance()
            self.assertEqual([call.kwargs["request"] for call in send.call_args_list], ["first", "second"])
            with patch.object(worker, "_cancel"):
                worker.stop()
            self.assertFalse(worker.steer(USER, "turn")["accepted"])

    def test_queued_guidance_receipt_matches_native_delivery_even_after_replay(self):
        worker = self.worker()
        state = RuntimeCoordinator.__new__(RuntimeCoordinator)
        state.lock, state.command_locks = threading.RLock(), {}
        state.active_workers = {"c": {"worker": worker, "turn_id": "turn", "writer_owner": "daemon"}}
        run, saved = {"run_id": "turn"}, []
        state.runtime_journal = Mock()
        state.runtime_journal.get_run.return_value = run
        state.runtime_journal.session_lock.return_value = nullcontext()
        state.runtime_journal.update_run.side_effect = lambda cid, rid, patch: run.update(patch)
        state.get_session_messages = Mock(return_value=saved)
        state.chat_storage = Mock()
        state.chat_storage.normalize_messages.side_effect = lambda rows, **kw: rows
        state.save_session = Mock(return_value=True)
        worker.observability_signal.subscribe(lambda event: state.settle_guidance("c", "turn", event))
        def submit(key):
            return state.steer_session("c", "turn", dict(USER, id=key))

        with patch.object(worker, "_call", side_effect=[{"accepted": True}, {"accepted": False}]) as send:
            for key in ("a", "b"):
                self.assertTrue(submit(key)["queued"])
            worker._flush_guidance()
            self.assertTrue(submit("a")["accepted"])
            self.assertFalse(submit("a")["queued"])
            refused = submit("b")
            self.assertFalse(refused["accepted"])
            self.assertFalse(refused["queued"])
            self.assertTrue(refused["message_committed"])
            self.assertEqual(refused["error"], "delivery_unconfirmed")
            self.assertEqual(send.call_count, 2)
            self.assertEqual([row["id"] for row in saved], ["a", "b"])
            self.assertFalse(worker._handoff_valid)

    def test_knowledge_context_excludes_connection_secrets(self):
        worker = self.worker({"knowledge_context": {
            "default_source": "library",
            "sources": {"library": {"token": "not-for-the-model", "refs": [{"title": "选中文档"}]}}}})
        worker.binding = Binding(self.home, "c", self.home, [], "url")
        context = worker._context()
        self.assertIn("选中文档", context)
        self.assertNotIn("not-for-the-model", context)

    def test_desktop_history_is_discoverable_only_for_primary_chat_reads(self):
        from core.desktop_store import DesktopChatStorage
        self.config.get_projects = lambda: []
        db = self.config.runtime_storage = DesktopChatStorage(str(self.home / "chat.sqlite"))
        db.save_conversation("c", [USER])
        db.save_conversation("prior", [ANSWER], title="上次讨论")
        worker = self.worker({"desktop_long_context": {"enabled": False}})
        worker._enterprise_chat_audit = Mock()
        tools = worker.tools
        names = {tool["name"] for tool in tools.search("history")}
        self.assertTrue({"history_search", "history_read"} <= names)
        self.assertNotIn("query_history", names)
        req = {"args": {"action": "call", "name": "history_read",
                         "arguments": {"conversation_id": "prior", "message_id": "m2"}}}
        result = tools.execute({**req, "key": "a", "callId": "call1"})
        self.assertEqual(result["history_source"]["title"], "上次讨论")
        self.assertNotIn("private", str(result))
        blocked = tools.execute({**req, "key": "b", "callId": "call2", "isSubagent": True})
        self.assertEqual(blocked["status"], "denied")

    def test_cowork_tool_requires_discovery_and_checks_permissions(self):
        tools = self.worker().tools
        tools._manager = Mock()
        tools._manager.get_tool_definitions.return_value = [{"function": {"name": "browser_action"}}]
        req = {"args": {"action": "call", "name": "browser_action"}}
        with self.assertRaisesRegex(ValueError, "搜索"):
            tools.execute(req)
        self.assertEqual(tools.search("browser")[0]["name"], "browser_action")
        tools._manager.validate_tool_run_access.return_value = {"ok": False, "error": "denied"}
        with self.assertRaisesRegex(ValueError, "denied"):
            tools.execute(req)
        tools._manager.call_tool.assert_not_called()
