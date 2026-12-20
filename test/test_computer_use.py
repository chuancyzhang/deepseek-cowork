"""Desktop lifetime, selection, authorization and failure boundaries."""
from io import BytesIO
import os
from pathlib import Path
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from PIL import Image

from core import computer_use_backend as backend
from core.computer_use_component import _unpack
from core.computer_use_driver import WinApp, DesktopError
from core.config_manager import ConfigManager
from core.desktop_management import Management
from core.execution_authorization import ExecutionAuthorization
from core.skill_manager import SkillManager


TOOLS = {"computer_windows", "computer_observe", "computer_action"}


class ComputerTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = directory.name
        self.enterContext(patch.dict(os.environ, COWORK_APP_DATA_DIR=self.root, LOCALAPPDATA=self.root))
        self.enterContext(patch("core.platform_capabilities.is_windows", return_value=True))
        self.config = ConfigManager(migrate_legacy=False)
        self.config.config.update(enabled_skills=["computer-use"])
        self.manager = SkillManager(config_manager=self.config, auto_load=False, load_mcp_tools=False, prepare_dependencies=False)
        self.manager._skill_roots_in_load_order = lambda: [str(Path(__file__).resolve().parents[1] / "ai_skills")]
        self.manager.load_skills()
        self.context = self.make_context("run")
        self.api = Mock(dispatched=False)
        self.window = {"processName":"Example", "title":"查询", "hwnd":36, "processId":25, "isForeground":True}
        self.node = {"type":"Button", "name":"提交", "selector":"Submit", "x":10, "y":25, "width":90, "height":22}
        self.api.windows.return_value = [self.window]
        self.api.verify.return_value = self.window
        self.api.inspect.side_effect = lambda w: [self.node.copy()]
        self.api.focused.return_value = None
        self.driver = self.enterContext(patch.object(backend, "WinApp", return_value=self.api))

    def make_context(self, run, full=True):
        auth = ExecutionAuthorization("chat", run, full, self.root)
        self.addCleanup(backend.finish_run, auth)
        return dict(config_manager=self.config, session_id="chat", run_id=run, execution_authorization=auth)

    def call(self, name, args=None, context=None):
        return self.manager.call_tool("computer_" + name, args or {}, context or self.context)

    def target(self, context=None):
        wid = self.call("windows", {"query":"example"}, context)["windows"][0]["window_id"]
        state = self.call("observe", {"window_id":wid}, context)
        return dict(window_id=wid, observation_id=state["observation_id"],
                    element_id=state["elements"][0]["element_id"], action="invoke")

    def test_disabled_is_absent_and_enabled_is_deferred_and_searchable(self):
        def exposed(discovered=()):
            return [t["function"]["name"] for t in self.manager.get_tool_definitions(
                run_mode="execution", discovered_tool_names=set(discovered))]
        self.config.config.update(enabled_skills=[])
        self.manager.load_skills()
        default = exposed()
        self.assertFalse(self.config.is_skill_enabled("computer-use"))
        self.assertFalse(TOOLS.intersection(exposed(TOOLS)))
        self.assertFalse(TOOLS.intersection(self.manager._tool_search("电脑操作")["discovered_tools"]))
        self.config.config.update(enabled_skills=["computer-use"])
        self.manager.load_skills()
        self.assertEqual(default, exposed())
        found = self.manager._tool_search("电脑操作")["discovered_tools"]
        self.assertEqual(TOOLS, TOOLS.intersection(exposed(found)))
        for name in TOOLS:
            self.assertFalse(self.manager.get_tool_record(name)["read_only"])
        with patch("core.platform_capabilities.is_windows", return_value=False):
            self.assertFalse(self.config.is_skill_enabled("computer-use"))
            self.assertEqual(self.call("windows")["status"], "unsupported_platform")
            with self.assertRaises(ValueError):
                self.config.set_skill_enabled("computer-use", True)

    def test_action_refreshes_snapshot_and_cannot_be_replayed_or_cross_runs(self):
        args = self.target()
        other = self.make_context("other")
        self.assertFalse(self.call("action", args, other)["executed"])
        result = self.call("action", args)
        self.assertTrue(result["executed"])
        self.assertNotEqual(result["observation_id"], args["observation_id"])
        self.assertFalse(self.call("action", args)["executed"])
        self.api.act.assert_called_once_with(self.window, ["invoke","Submit","--action","invoke"], None)

    def test_desktop_exclusion_survives_model_turns_until_run_finishes(self):
        self.assertTrue(self.call("action", self.target())["executed"])
        other = self.make_context("other")
        blocked = self.call("action", self.target(other), other)
        self.assertEqual(blocked["error"]["code"], "desktop_busy")
        backend.finish_run(self.context["execution_authorization"])
        self.assertTrue(self.call("action", self.target(other), other)["executed"])

    def test_stale_element_and_unknown_outcome_never_redispatched(self):
        args = self.target()
        self.node["name"] = "删除"
        self.assertEqual(self.call("action", args)["error"]["code"], "stale_target")
        self.api.act.assert_not_called()
        def sent(*_):
            self.api.dispatched = True
            self.api.inspect.side_effect = DesktopError("timeout", "验证超时")
        self.api.act.side_effect = sent
        self.assertEqual(self.call("action", self.target())["status"], "unknown")
        self.api.act.assert_called_once()

    def test_new_document_or_lost_foreground_cannot_receive_old_input(self):
        args = self.target()
        self.api.verify.return_value = {**self.window, "title":"另一份合同"}
        self.assertEqual(self.call("observe", {"window_id":args["window_id"]})["error"]["code"], "stale_window")
        self.api.verify.return_value = self.window
        args = self.target()
        self.api.verify.return_value = {**self.window, "isForeground":False}
        self.assertEqual(self.call("action", args)["error"]["code"], "focus_changed")
        self.api.act.assert_not_called()

    def test_malformed_or_ungrounded_actions_do_not_even_activate_the_target(self):
        for change in ({"element_id":""}, {"action":"key","key":"ctrl+a enter"},
                       {"action":"click_at","x":False,"y":10}, {"action":"click_at","x":2,"y":10}):
            args = self.target()
            if change.get("action") == "click_at":
                del args["element_id"]
            self.assertFalse(self.call("action", {**args, **change})["executed"])
        self.api.act.assert_not_called()

    def test_running_command_is_cancelled_and_its_input_is_not_replayed(self):
        driver = WinApp.__new__(WinApp)
        driver.context = self.context
        driver.exe = Path(self.root) / "winapp.exe"
        driver.check = Mock(side_effect=[None, DesktopError("cancelled","已停止")])
        task = Mock()
        task.poll.return_value = None
        with patch("core.computer_use_driver.popen_external_program",return_value=task) as launch, \
                patch("core.computer_use_driver.stop_tool_process",return_value={"status":"cancelled"}) as stop:
            with self.assertRaises(DesktopError):
                driver.call("set-value","field","--help",hwnd=24,write=True)
            self.assertEqual(launch.call_args.args[0][-3:], ["--","field","--help"])
            self.assertTrue(driver.dispatched)
            launch.assert_called_once()
            stop.assert_called_once_with(task,self.context)

    def test_user_handoff_and_cancel_invalidate_old_actions(self):
        args = self.target()
        auth = self.context["execution_authorization"]
        worker = Mock(is_stopped=False, execution_authorization=auth)
        service = SimpleNamespace(state=SimpleNamespace(lock=threading.RLock(), active_workers={
            "chat":{"run_id":"run", "worker":worker}}))
        owner = SimpleNamespace(s=service)
        def control(command, run="run"):
            return Management.computer_control(owner, dict(conversation_id="chat", run_id=run, command=command))
        with self.assertRaises(ValueError):
            control("take","unrelated")
        self.assertTrue(control("take")["human"])
        self.assertFalse(self.call("action",args)["executed"])
        self.assertFalse(control("return")["human"])
        self.assertEqual(self.call("action",args)["error"]["code"], "stale_observation")
        worker.pause.assert_called_once()
        worker.resume.assert_called_once()
        self.config.config["enabled_skills"] = []
        self.assertEqual(self.call("windows")["error"]["code"], "disabled")
        auth.cancel()
        self.assertEqual(self.call("windows")["status"], "cancelled")
        self.api.act.assert_not_called()

    def test_approval_identifies_live_window_and_exact_target(self):
        ctx = self.make_context("approval", False)
        with patch("core.interaction.interaction_service.create_request", return_value={"approved":True,"status":"completed"}) as ask:
            args = self.target(ctx)
            ask.return_value = {"approved":False, "status":"completed"}
            self.assertEqual(self.call("action", args, ctx)["status"], "denied")
            self.assertIn("提交",ask.call_args.args[2])
            self.assertIn("Example",ask.call_args.args[2])
        self.api.act.assert_not_called()

    def test_control_changed_during_approval_invalidates_grant(self):
        ctx = self.make_context("approval", False)
        approved = {"approved":True,"status":"completed"}
        with patch("core.interaction.interaction_service.create_request", return_value=approved) as ask:
            args = self.target(ctx)
            def handoff(*_args, **_kwargs):
                session = backend.get_session(ctx["execution_authorization"])
                session.transfer(True)
                session.transfer(False)
                return approved
            ask.side_effect = handoff
            self.assertFalse(self.call("action",args,ctx)["executed"])
        self.api.act.assert_not_called()

    def test_text_only_model_never_captures_and_input_requires_live_focus(self):
        args = self.target()
        result = self.call("observe", {"window_id":args["window_id"],"include_screenshot":True})
        self.assertEqual(result["error"]["code"], "vision_not_supported")
        self.api.capture.assert_not_called()
        args = self.target()
        result = self.call("action", {**args, "action":"type", "text":"hello"})
        self.assertEqual(result["error"]["code"], "focus_changed")
        self.api.act.assert_not_called()

    def test_coordinates_are_window_relative_and_require_unchanged_pixels(self):
        def frame(color):
            buffer = BytesIO()
            Image.new("RGB",(80,60),color).save(buffer,"PNG")
            return ((-130,220,80,60),buffer.getvalue())
        driver = WinApp.__new__(WinApp)
        image = frame("red")
        driver.capture = Mock(return_value=image)
        self.assertEqual(driver.verify_points(self.window,image,[(20,10)]),[(-110,230)])
        with self.assertRaises(DesktopError):
            driver.verify_points(self.window,image,[(80,20)])
        driver.capture.return_value = frame("blue")
        with self.assertRaises(DesktopError):
            driver.verify_points(self.window,image,[(20,10)])

    def test_wrong_archive_does_not_replace_component(self):
        root = Path(self.root)
        binary = root / "winapp.exe"
        binary.write_bytes(b"old")
        archive = root / "test.tgz"
        archive.write_bytes(b"bad")
        with self.assertRaises(ValueError):
            _unpack(archive,root)
        self.assertEqual(binary.read_bytes(),b"old")
