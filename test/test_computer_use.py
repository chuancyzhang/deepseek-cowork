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
from core.computer_use_native import DesktopDriver, _mac_nodes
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
        self.api.mac = False
        self.driver = self.enterContext(patch.object(backend, "DesktopDriver", return_value=self.api))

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
        with patch("core.platform_capabilities.is_windows", return_value=False), patch("sys.platform", "linux"):
            self.assertFalse(self.config.is_skill_enabled("computer-use"))
            self.assertEqual(self.call("windows")["status"], "unsupported_platform")
            with self.assertRaises(ValueError):
                self.config.set_skill_enabled("computer-use", True)

    def test_mac_requires_arm64_and_supported_os(self):
        with patch("core.platform_capabilities.is_windows", return_value=False), patch("sys.platform", "darwin"):
            for cpu, version, expected in (("arm64", "14.0", True), ("arm64", "13.6", False), ("x86_64", "15.0", False)):
                with self.subTest(cpu=cpu, version=version), patch("platform.machine", return_value=cpu), \
                        patch("platform.mac_ver", return_value=(version, (), cpu)):
                    self.assertEqual(self.config.is_skill_enabled("computer-use"), expected)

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

    def test_filtered_field_survives_auto_refresh_beyond_first_page(self):
        rows = [{"type":"Text","name":str(i),"selector":str(i)} for i in range(120)]
        rows.append(dict(type="Edit",name="部门",value="旧值",selector="dept"))
        self.api.inspect.side_effect = lambda w: [n.copy() for n in rows]
        self.api.act.side_effect = lambda *args: rows[-1].update(value="新值")
        wid = self.call("windows")["windows"][0]["window_id"]
        state = self.call("observe", {"window_id":wid,"query":"部门"})
        result = self.call("action", dict(window_id=wid, observation_id=state["observation_id"],
                           action="set_value", element_id=state["elements"][0]["element_id"], text="新值"))
        self.assertEqual(result["view"],"changes")
        self.assertEqual([n["value"] for n in result["elements"]],["新值"])
        self.assertTrue(result["elements"][0]["target"])

    def test_user_input_invalidates_action_before_dispatch(self):
        args = self.target()
        self.api.check_activity.side_effect = DesktopError("user_active","用户输入")
        self.assertEqual(self.call("action", args)["error"]["code"], "user_active")
        self.api.check_activity.side_effect = None
        self.assertEqual(self.call("action", args)["error"]["code"], "stale_observation")
        self.api.act.assert_not_called()

    def test_wait_promotes_result_without_skipping_paginated_controls(self):
        rows = [dict(type="Text", name=str(i), selector=str(i)) for i in range(102)]
        self.api.inspect.side_effect = lambda w: [n.copy() for n in rows]
        wid = self.call("windows")["windows"][0]["window_id"]
        first = self.call("observe", dict(window_id=wid, wait_for=dict(text="101")))
        self.assertEqual(first["elements"][0]["name"], "101")
        second = self.call("observe", dict(window_id=wid, offset=first["next_offset"]))
        self.assertEqual({n["name"] for n in first["elements"] + second["elements"]},
                         {n["name"] for n in rows})

    def test_wait_timeout_keeps_receipt_even_after_new_observation(self):
        args = self.target()
        self.api.act.side_effect = lambda *_: setattr(self.api, "dispatched", True)
        result = self.call("action", {**args,"wait_for":{"text":"已完成","timeout_ms":100}})
        self.assertEqual(result["status"],"unknown")
        receipt = result["unresolved"]["receipt_id"]
        self.assertEqual(self.call("action",self.target())["error"]["code"],"unresolved")
        self.api.act.assert_called_once()
        self.node["name"] = "提交已完成，编号 7834"
        state = self.target()
        rejected = self.call("observe",dict(window_id=state["window_id"],receipt_id=receipt,
                             resolution="applied",evidence="提交"))
        self.assertFalse(rejected["ok"])
        self.assertEqual(rejected["unresolved"]["receipt_id"], receipt)
        state = self.target()
        result = self.call("observe",dict(window_id=state["window_id"],receipt_id=receipt,
                           resolution="applied",evidence="编号 7834"))
        self.assertEqual(result["resolved_receipt"],receipt)
        self.api.act.assert_called_once()

    def test_fill_stops_on_field_change_and_reports_verified_prefix(self):
        rows = [dict(type="Edit",name=k,value="",selector=k) for k in ("dept","region")]
        self.api.inspect.side_effect = lambda w: [n.copy() for n in rows]
        def fill(*_):
            rows[0]["value"] = "支持"
            rows[1]["value"] = "他人填写"
        self.api.act.side_effect = fill
        args = self.target()
        del args["element_id"]
        result = self.call("action",dict(args,action="fill",fields=[
            {"element_id":"e1","text":"支持"},{"element_id":"e2","text":"华北"}]))
        self.assertEqual(result["verified_fields"],[dict(input_id="e1",name="dept",value="支持",exact_match=True)])
        self.assertEqual(result["error"]["code"],"stale_target")
        self.api.act.assert_called_once()
        self.assertEqual(rows[1]["value"],"他人填写")

    def test_application_grant_is_explicit_scoped_and_excludes_clicks(self):
        self.window["instance"] = ("test.exe",110)
        ctx = self.make_context("grant",False)
        with patch("core.interaction.interaction_service.create_request",
                   return_value={"approved":True,"selected_options":["allow_app_for_run"],"status":"completed"}) as ask:
            args = self.target(ctx)
            self.assertEqual(ask.call_count,2)
            self.assertEqual(ask.call_args.kwargs["metadata"]["desktop_app"],"Example")
            state = self.call("observe",{"window_id":args["window_id"]},ctx)
            self.assertEqual(ask.call_count,2)
            self.call("action",dict(args,observation_id=state["observation_id"]),ctx)
            self.assertEqual(ask.call_count,3)
            self.target(self.make_context("another",False))
            self.assertEqual(ask.call_count,5)

    def test_app_grant_only_covers_text_fields_and_key_rechecks_focus(self):
        self.window["instance"] = ("test.exe",110)
        auth = self.context["execution_authorization"]
        args = dict(self.target(), action="set_value", text="value")
        self.assertIsNone(backend.app_scope(auth, "computer_action", args))
        self.node.update(type="Edit", isEditable=True)
        args = dict(self.target(), action="set_value", text="value")
        self.assertIsNotNone(backend.app_scope(auth, "computer_action", args))
        self.api.focused.return_value = dict(self.node, isPassword=True)
        args.pop("text")
        args.pop("element_id")
        result = self.call("action", dict(args, action="key", key="enter"))
        self.assertEqual(result["error"]["code"], "focus_changed")
        self.api.act.assert_not_called()

    def test_catalog_launch_consumes_the_discovered_id(self):
        self.api.find_apps.return_value = [dict(displayName="Fixture",id="F",isRunning=False)]
        self.api.launch.return_value = True
        catalog = self.call("windows",dict(scope="apps",query="Fixture"))
        token = catalog["observation_id"]
        self.assertFalse(self.call("action",dict(action="launch",app_id="F",observation_id=token))["ok"])
        args = dict(action="launch",app_id=catalog["apps"][0]["app_id"],observation_id=token)
        self.assertTrue(self.call("action",args)["executed"])
        self.assertFalse(self.call("action",args)["ok"])
        self.api.launch.assert_called_once()

    def test_window_image_downscales_and_click_is_mapped_back(self):
        self.context.update(model_supports_vision=True,model_api_protocol="chat_completions")
        raw = BytesIO()
        Image.new("RGB",(3200,1200),"red").save(raw,"PNG")
        self.api.capture.return_value = ((10,20,3200,1200),raw.getvalue())
        self.api.verify_points.return_value = [(1611,621)]
        wid = self.call("windows")["windows"][0]["window_id"]
        state = self.call("observe",dict(window_id=wid,include_screenshot=True))
        self.assertEqual(state["screenshot_size"],[1600,600])
        args = dict(window_id=wid, observation_id=state["observation_id"], action="click_at", x=800,y=300)
        result = self.call("action",args)
        self.assertTrue(result["ok"])
        self.assertEqual(self.api.verify_points.call_args.args[-1],[(1601,601)])
        self.assertTrue(self.api.act.call_args.kwargs["background"])
        args.update(input_mode="system",observation_id=result["observation_id"])
        self.assertEqual(self.call("action",args)["error"]["code"],"input_disabled")
        self.api.act.assert_called_once()

    def test_apple_accessibility_secure_fields_are_not_projected(self):
        nodes = _mac_nodes(dict(tree='- [1] AXTextField subrole=AXSecureTextField focused',
                                elements=[dict(elementId="1",role="AXTextField",value="secret",valueWritable=True)]))
        self.assertTrue(nodes[0]["isPassword"])
        self.assertNotIn("secret", str(backend._preview(nodes[0])))

    def test_mac_keeps_read_only_results_in_tree_order_without_action_ids(self):
        nodes = _mac_nodes(dict(
            tree='- AXStaticText selectionWritable=false = "查询结果 830921"\n'
                 '  - [0] AXButton "再查一次"\n'
                 '  - AXTextField subrole=AXSecureTextField = "hidden"',
            elements=[dict(elementId="0", role="AXButton", title="再查一次", actions=["AXPress"])]))
        self.assertEqual([n["name"] for n in nodes], ["查询结果 830921", "再查一次"])
        self.assertNotIn("selector", nodes[0])
        self.assertEqual(nodes[1]["selector"], "0")

    def test_mac_controls_use_current_snapshot_and_background_input_checks_window(self):
        driver = DesktopDriver.__new__(DesktopDriver)
        driver.mac, driver.bound, driver.client = True, {}, Mock(closed=False)
        self.driver.return_value = driver
        snapshot = dict(windowId="36", snapshotId="s1", focusedWindowId="36",
                        tree='- AXStaticText "部门"\n- [0] AXTextField focused valueWritable=true',
                        elements=[dict(elementId="0", role="AXTextField", valueWritable=True, value="")])
        writes = []
        def native(method, **params):
            if method in {"setValue", "typeText"}:
                writes.append((method, params))
                snapshot["elements"][0]["value"] = params.get("value", params.get("text"))
                return {"dispatched": True}
            return {"listApps":[dict(pid=25,name="Example")], "getApp":dict(appHandle="app1"),
                    "listWindows":[dict(windowId="36", title="查询", bounds={})],
                    "takeWindowActivity":[], "getState":snapshot}[method]
        driver.client.request.side_effect = native
        wid = self.call("windows")["windows"][0]["window_id"]
        state = self.call("observe", dict(window_id=wid))
        field = state["elements"][1]["element_id"]
        snapshot["snapshotId"] = "s2"
        updated = self.call("action", dict(action="set_value", window_id=wid, element_id=field,
                            observation_id=state["observation_id"], text="支持"))
        self.assertTrue(updated["ok"])
        self.assertEqual(writes, [("setValue",dict(appHandle="app1", windowId="36", snapshotId="s2",
                                                  elementId="0", value="支持"))])
        snapshot["focusedWindowId"] = "37"
        result = self.call("action", dict(action="type", window_id=wid, element_id=updated["elements"][0]["element_id"],
                           observation_id=updated["observation_id"], text="二组"))
        self.assertEqual(result["error"]["code"], "focus_changed")
        self.assertEqual(len(writes), 1)

    def test_wrong_archive_does_not_replace_component(self):
        root = Path(self.root)
        binary = root / "winapp.exe"
        binary.write_bytes(b"old")
        archive = root / "test.tgz"
        archive.write_bytes(b"bad")
        with self.assertRaises(ValueError):
            _unpack(archive,root)
        self.assertEqual(binary.read_bytes(),b"old")
