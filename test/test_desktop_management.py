"""Domain parity and reliability through the real Qt-blocked desktop process."""
import json
from pathlib import Path
import pytest
import tempfile
import unittest
import uuid

from test_desktop_service import ServiceClient, QA_ROOT


def test_tool_connection_owns_its_services_and_keeps_credentials_private(tmp_path):
    client = ServiceClient(tmp_path)
    token = "fixture-" + uuid.uuid4().hex
    tool = "tencent-docs"
    try:
        call = client.call
        with pytest.raises(RuntimeError, match="连接配置"):
            call("skills.enable", name=tool, enabled=True)
        with pytest.raises(RuntimeError, match="请填写"):
            call("skills.configure", name=tool, values={"token": ""}, enable=True)
        call("skills.configure", name=tool, values={"token": token}, enable=True)
        detail = call("skills.get", name=tool)
        owned = {item["id"] for item in detail["managed"]}
        assert detail["enabled"] and len(owned) == 5
        assert "token" in detail["configured_fields"] and "token" not in detail["values"]
        inventory = call("skills.inventory", tools=True)
        assert sum(item.get("name") == tool for item in inventory) == 1
        assert not any(item.get("id") in owned for item in inventory)
        picker = call("skills.list", picker=True)
        assert any(item["name"] == tool and item["enabled"] for item in picker)
        assert not any(item["name"].startswith("mcp-server-") for item in picker)
        child = next(iter(owned))
        for method, payload in [("enable", dict(id=child, enabled=False)), ("delete", dict(id=child)),
                                ("save", dict(value={"id": child, "name": "冒名", "command": "unused"}))]:
            with pytest.raises(RuntimeError, match="对应工具"):
                call("mcp." + method, **payload)
        call("skills.enable", name=tool, enabled=False)
        endpoint = {"name": "独立服务", "url": "https://tools.example.test/mcp", "enabled": False}
        call("mcp.save", value={**endpoint, "headers": {"Authorization": token}})
        servers = call("mcp.list")
        assert not any(item["enabled"] for item in servers if item["id"] in owned)
        assert token not in json.dumps([detail, inventory, servers, picker])
        config = Path(call("settings.get")["data_dir"]) / "config.json"
        assert token not in config.read_text(encoding="utf-8")
        client.close()
        client = ServiceClient(tmp_path)
        call = client.call
        assert not call("skills.get", name=tool)["enabled"]
        call("skills.enable", name=tool, enabled=True)
        services = call("mcp.list")
        assert {item["id"] for item in services if item["enabled"]} >= owned
        endpoint["id"] = next(item["id"] for item in services if item["name"] == endpoint["name"])
        with pytest.raises(RuntimeError, match="重新填写"):
            call("mcp.save", value={**endpoint, "url": "https://other.example.test/mcp"})
        call("mcp.save", value=endpoint)
        remote = next(item for item in call("mcp.list") if item["name"] == endpoint["name"])
        assert remote["protected_fields"] == ["headers"] and not remote.get("headers")
        call("skills.configure", name=tool, disconnect=True)
        assert not call("skills.get", name=tool)["configured_fields"]
        assert not any(item["id"] in owned for item in call("mcp.list"))
        assert token not in config.read_text(encoding="utf-8")
    finally:
        client.close()


class ManagementTests(unittest.TestCase):
    def test_external_file_preview_preserves_creation_and_session_boundaries(self):
        c = self.client
        cid = c.call('conversation.create')['id']
        other = c.call('conversation.create')['id']
        path = self.data / ('outside-' + uuid.uuid4().hex + '.md')
        path.write_text('工作目录外的正文', encoding='utf-8')
        opened = c.call('file.open', conversation_id=cid, path=str(path))
        self.assertEqual(opened['payload']['content'], '工作目录外的正文')
        self.assertTrue(c.call('file.describe', conversation_id=cid, path=str(path))['fingerprint'])
        with self.assertRaisesRegex(RuntimeError, '工作目录'):
            c.call('workspace.create', conversation_id=cid, name=str(self.data / 'forbidden.md'))
        with self.assertRaisesRegex(RuntimeError, '编辑会话'):
            c.call('file.save', conversation_id=other, id=opened['id'], payload='wrong conversation')
        path.unlink()
        with self.assertRaisesRegex(RuntimeError, '不存在|移动'):
            c.call('file.open', conversation_id=cid, path=str(path))

    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(dir=QA_ROOT)
        cls.client = ServiceClient(cls.temp.name)
        cls.data = Path(cls.client.call("settings.get")["data_dir"])

    @classmethod
    def tearDownClass(cls):
        cls.client.close()
        cls.temp.cleanup()

    def test_theme_preview_does_not_change_active_theme(self):
        c = self.client
        before = c.call("themes.list")
        preview = c.call("themes.resolve", id="builtin_paper", dark=True)
        self.assertEqual(preview["id"], "builtin_paper")
        self.assertEqual(c.call("themes.list")["active"], before["active"])
        c.call("themes.appearance", value={"mode": "system", "reading": {"font_scale": 1.2, "density": "compact"}})
        self.assertEqual(c.call("settings.get")["theme"], "system")
        c.call("themes.activate", id="builtin_mist")
        self.assertEqual(c.call("themes.resolve")["id"], "builtin_mist")

    def test_appearance_patches_preserve_other_writers_and_clear_font(self):
        c = self.client
        original = c.call("themes.list")["appearance"]
        try:
            c.call("themes.appearance", value={"mode": "light", "reading": {}})
            c.call("settings.theme", theme="dark")
            c.call("themes.appearance", patch={"reading": {"font_scale": 1.1, "font_family": "Consolas"}})
            c.call("themes.appearance", patch={"reading": {"font_family": None}})
            self.assertEqual(c.call("themes.list")["appearance"], {"mode": "dark", "reading": {"font_scale": 1.1}})
            c.call("settings.theme", theme="light")
            self.assertEqual(c.call("themes.list")["appearance"]["reading"]["font_scale"], 1.1)
        finally:
            c.call("themes.appearance", value=original)

    def test_message_files_restore_existing_references_without_mutating_history(self):
        from core.chat_storage import ChatStorage
        c = self.client
        conversation = c.call("conversation.create")
        cid = conversation["id"]
        workspace = Path(conversation["meta"]["workspace_dir"])
        folder = workspace / "公众号文章 AI安全"
        folder.mkdir()
        document = folder / "公众号文章.docx"
        document.write_bytes(b"fixture")
        outside = self.data / "other.txt"
        outside.write_text("another conversation", encoding="utf-8")
        storage = ChatStorage(str(self.data / "chat_history" / "chat_history.sqlite"))
        storage.replace_messages(cid, [
            {"id":"user", "role":"user", "content":"整理文章"},
            {"id":"answer", "role":"assistant", "content":f"[文件](<{document.as_uri()}>)\n\n`{document}`\n\n[不存在](missing.docx)\n\n{outside}"},
        ])
        before = storage.get_messages(cid)
        value = c.call("conversation.get", conversation_id=cid)
        files = value["render_messages"][1]["file_references"]
        self.assertEqual(len(files), 1)
        self.assertEqual(Path(files[0]["path"]), document)
        self.assertEqual(files[0]["name"], "公众号文章 AI安全/公众号文章.docx")
        self.assertEqual(files[0]["label"], "DOCX")
        self.assertIn(str(document), files[0]["references"])
        self.assertEqual(value["messages"], before)
        self.assertEqual(storage.get_messages(cid), before)
        document.unlink()
        self.assertEqual(c.call("conversation.get", conversation_id=cid)["render_messages"][1]["file_references"], files)
        with self.assertRaisesRegex(RuntimeError, '不存在或已被移动'):
            c.call('file.open', conversation_id=cid, path=str(document))

    def test_visualization_state_is_bound_to_conversation_and_file_hash(self):
        import hashlib
        from core.chat_storage import ChatStorage
        c = self.client
        cid = c.call("conversation.create")["id"]
        other = c.call("conversation.create")["id"]
        source = Path(self.temp.name) / "chart.html"
        source.write_text('<div id="chart">交互图表</div>', encoding="utf-8")
        digest = hashlib.sha256(source.read_bytes()).hexdigest()
        storage = ChatStorage(str(self.data / "chat_history" / "chat_history.sqlite"))
        storage.register_inline_visualization(cid, {"file":"chart.html", "path":str(source), "sha256":digest, "title":"图表", "origins":[]})
        theme_css = ":root{--background:#202020;--foreground:#eeeeee}"
        loaded = c.call("visualization.get", conversation_id=cid, file="chart.html", theme_css=theme_css)
        self.assertIn(theme_css, loaded["html"])
        self.assertLess(loaded["html"].index(theme_css), loaded["html"].index('<div id="chart">'))
        from html import unescape
        self.assertIn("connect-src 'none'", unescape(loaded["html"]))
        self.assertNotIn("QWebChannel", loaded["html"])
        self.assertFalse(loaded["read_only"])
        with self.assertRaisesRegex(RuntimeError, "缺少会话上下文"):
            c.call("visualization.get", file="chart.html")
        c.call("visualization.state", conversation_id=cid, file="chart.html", sha256=digest, state={"selected":3})
        self.assertEqual(storage.get_inline_visualization_state(cid, "chart.html", digest), {"selected":3})

        with self.assertRaisesRegex(RuntimeError, "不属于"):
            c.call("visualization.get", conversation_id=other, file="chart.html")
        with self.assertRaisesRegex(RuntimeError, "版本"):
            c.call("visualization.state", conversation_id=cid, file="chart.html", sha256="outdated", state={"selected":4})
        with self.assertRaisesRegex(RuntimeError, "内置"):
            c.call("skills.enable", name="visualize", enabled=False)
        self.assertFalse(c.call("visualization.get", conversation_id=cid, file="chart.html")["read_only"])
        source.write_text('<div id="chart">外部修改</div>', encoding="utf-8")
        with self.assertRaisesRegex(RuntimeError, "已变化"):
            c.call("visualization.get", conversation_id=cid, file="chart.html")
        self.assertEqual(storage.get_inline_visualization_state(cid, "chart.html", digest), {"selected":3})

    def test_pasted_image_and_tool_snapshot_preview_preserve_integrity(self):
        import base64
        from io import BytesIO
        from PIL import Image
        from core.tool_images import persist_tool_image
        from core.desktop_submission import user_payload
        cid = self.client.call("conversation.create")["id"]
        other = self.client.call("conversation.create")["id"]
        buffer = BytesIO()
        Image.new("RGB", (24, 16), "blue").save(buffer, format="PNG")
        encoded = base64.b64encode(buffer.getvalue()).decode()
        attachment = self.client.call("workspace.attach_data", conversation_id=cid, name="粘贴图片.png", base64=encoded)
        self.assertEqual(Path(attachment["path"]).read_bytes(), buffer.getvalue())
        root = Path(attachment["path"]).parent.parent
        payload = user_payload("看这张图", [attachment["path"]], workspace=root, supports_vision=True)
        self.assertEqual(payload["content_parts"][1]["type"], "input_image")
        with self.assertRaisesRegex(ValueError, "图片已保留"):
            user_payload("看这张图", [attachment["path"]], workspace=root)
        for name, data in (("../escape.png", encoded), ("broken.png", "not base64")):
            with self.assertRaises(RuntimeError):
                self.client.call("workspace.attach_data", conversation_id=cid, name=name, base64=data)
        snapshot = persist_tool_image(attachment["path"], str(self.data / "chat_history"), cid)
        Path(attachment["path"]).unlink()
        preview = self.client.call("file.open", conversation_id=cid, path=snapshot["path"])
        self.assertTrue(preview["payload"]["read_only"])
        self.assertEqual(preview["payload"]["preview_kind"], "image")
        self.assertTrue(self.client.call("file.open", conversation_id=other, path=snapshot["path"])["payload"]["read_only"])
        Path(snapshot["path"]).write_bytes(b"changed")
        with self.assertRaisesRegex(RuntimeError, "快照"):
            self.client.call("file.open", conversation_id=cid, path=snapshot["path"])
        with self.assertRaisesRegex(RuntimeError, "快照"):
            self.client.call("file.open", conversation_id=other, path=snapshot["path"])

    def test_skills_experts_and_mcp_inventory(self):
        c = self.client
        skills = c.call("skills.inventory")
        self.assertTrue(skills)
        detail = c.call("skills.get", name=skills[0]["name"])
        self.assertIn("files", detail)
        c.call("experts.save", value={"name": "测试专家", "system_prompt": "核对用户提供的资料", "skill_names": []})
        expert = next(item for item in c.call("experts.list") if item["name"] == "测试专家")
        c.call("experts.delete", id=expert["id"])
        c.call("mcp.save", value={"name": "本机测试连接", "command": "unused-fixture-command", "enabled": False})
        server = next(item for item in c.call("mcp.list") if item["name"] == "本机测试连接")
        self.assertFalse(server["enabled"])
        c.call("mcp.delete", id=server["id"])

    def test_builtin_html_expert_is_listed_without_persisting_or_overwriting_it(self):
        c = self.client
        config_file = self.data / "config.json"
        stored = json.loads(config_file.read_text(encoding="utf-8"))["agent_profiles"]
        builtin = next(item for item in c.call("experts.list") if item["id"] == "builtin-html-creator")
        self.assertTrue(builtin["builtin"])
        self.assertTrue(builtin["enabled"])
        self.assertEqual(json.loads(config_file.read_text(encoding="utf-8"))["agent_profiles"], stored)
        with self.assertRaisesRegex(RuntimeError, "内置专家不能修改或删除"):
            c.call("experts.save", value={**builtin, "system_prompt": "changed"})
        with self.assertRaisesRegex(RuntimeError, "内置专家不能修改或删除"):
            c.call("experts.delete", id=builtin["id"])
        copy_id = uuid.uuid4().hex
        try:
            c.call("experts.save", value={**builtin, "id": copy_id, "name": "HTML创作"})
            profiles = c.call("experts.list")
            original = next(item for item in profiles if item["id"] == builtin["id"])
            copied = next(item for item in profiles if item["id"] == copy_id)
            self.assertEqual(original["name"], "HTML创作（内置）")
            self.assertEqual(original["system_prompt"], builtin["system_prompt"])
            self.assertFalse(copied.get("builtin"))
            persisted = json.loads(config_file.read_text(encoding="utf-8"))["agent_profiles"]
            self.assertNotIn(builtin["id"], [item["id"] for item in persisted])
        finally:
            c.call("experts.delete", id=copy_id)
        self.assertEqual(c.call("experts.list")[-1], builtin)

    def test_mcp_json_parse_normalizes_imports_without_saving_or_connecting(self):
        c = self.client
        before = c.call("mcp.list")
        parsed = c.call("mcp.parse", value='\ufeff' + json.dumps({"mcpServers": {
            "local": {"command": "npx", "args": ["-y", "fixture-package", "C:/sample folder"], "env": {"TOKEN": "fixture-token"}, "enabled": False},
            "remote": {"url": "https://example.invalid/mcp", "headers": {"Authorization": "fixture-header"}},
        }}))
        self.assertEqual([server["name"] for server in parsed], ["local", "remote"])
        self.assertEqual([server["transport"] for server in parsed], ["stdio", "streamable_http"])
        self.assertEqual(parsed[0]["args"][-1], "C:/sample folder")
        self.assertEqual(parsed[0]["env"], {"TOKEN": "fixture-token"})
        self.assertFalse(parsed[0]["enabled"])
        self.assertEqual(parsed[1]["headers"], {"Authorization": "fixture-header"})
        for value in ({"name": "single", "url": "https://example.invalid/mcp"},
                      {"mcp_servers": [{"name": "array", "command": "fixture-command"}]},
                      [{"name": "list", "command": "fixture-command"}]):
            self.assertEqual(len(c.call("mcp.parse", value=value)), 1)
        for value in ('{"mcpServers":', {"mcpServers": {}}, [None], {"name": "incomplete"}):
            with self.assertRaisesRegex(RuntimeError, "MCP JSON 解析失败"):
                c.call("mcp.parse", value=value)
        self.assertEqual(c.call("mcp.list"), before)
        with self.assertRaisesRegex(RuntimeError, "目前支持 stdio 和 Streamable HTTP"):
            c.call("mcp.parse", value={"type": "sse", "url": "https://example.invalid/sse"})

    def test_theme_candidate_is_isolated_and_stale_apply_is_rejected(self):
        from core.theme_service import ThemeRepository
        from core.theme_tokens import default_design_tokens
        repository = ThemeRepository(str(self.data))
        before = self.client.call("themes.list")["active"]
        candidate = repository.write_preview(name="候选验收", overrides={"font_scale": 1.1}, default_tokens=default_design_tokens())
        preview = self.client.call("themes.preview")
        self.assertEqual(preview["resolved"]["font_scale"], 1.1)
        self.assertEqual(self.client.call("themes.list")["active"], before)
        with self.assertRaisesRegex(RuntimeError, "已更新"):
            self.client.call("themes.commit_preview", id=candidate["preview_id"], revision=0, name="过期候选")
        self.assertEqual(self.client.call("themes.list")["active"], before)
        self.client.call("themes.discard_preview", id=candidate["preview_id"], revision=candidate["revision"])
        self.assertIsNone(self.client.call("themes.preview")["preview"])
        self.assertEqual(self.client.call("themes.list")["active"], before)

    def test_sensitive_variables_are_not_returned_and_rejection_is_durable(self):
        c = self.client
        c.call("variables.save", value={"name": "management_test_secret", "kind": "secret", "value": "secret-fixture-1234"})
        self.assertNotIn("secret-fixture-1234", json.dumps(c.call("variables.list")))
        cid = c.call("conversation.create")["id"]
        identity = uuid.uuid4().hex
        with self.assertRaisesRegex(RuntimeError, "所选模型已不可用"):
            c.call("conversation.send", conversation_id=cid, request_id=identity, message_id=uuid.uuid4().hex, text="保留此输入", model_id="missing")
        receipt = c.call("conversation.receipt", conversation_id=cid, request_id=identity)
        self.assertTrue(receipt["rejected"])
        self.assertFalse(receipt["accepted"])
        self.assertEqual(c.call("conversation.get", conversation_id=cid)["messages"], [])

    def test_connection_status_does_not_require_gui_or_network(self):
        c = self.client
        self.assertIn("sources", c.call("library.status"))
        self.assertIsInstance(c.call("enterprise.status"), dict)
        self.assertEqual(c.call("jobs.list"), [])
        self.assertIn("chat_workspace_root", c.call("settings.general"))

    def test_settings_pages_preserve_conflicts_and_memory_scopes(self):
        c = self.client
        for name in ("preferences", "memory", "storage", "logs", "update", "im"):
            self.assertIn("sections", c.call("settings.page", page=name))
        page = c.call("settings.page", page="preferences")
        saved = c.call("settings.page_save", page="preferences", revision=page["revision"], value={"soul": "先给结论，再给证据。"})
        with self.assertRaisesRegex(RuntimeError, "已被其他操作修改"):
            c.call("settings.page_save", page="preferences", revision=page["revision"], value={"soul": "过期草稿"})
        c.call("settings.page_save", page="preferences", revision=saved["revision"], value={"soul": "第二次有效保存"})
        self.assertEqual(c.call("settings.page", page="preferences")["values"]["soul"].strip(), "第二次有效保存")
        memory = c.call("settings.page", page="memory")
        c.call("settings.page_save", page="memory", revision=memory["revision"], value={"summary": "全局事实"})
        with self.assertRaisesRegex(RuntimeError, "已有项目"):
            c.call("settings.page", page="memory", context="D:/unregistered-project")
        self.assertEqual(c.call("settings.page", page="memory")["values"]["summary"].strip(), "全局事实")

    def test_retired_controls_do_not_overwrite_settings_or_restore_speech(self):
        c = self.client
        c.call("settings.context", target_tokens=1000000)
        with self.assertRaisesRegex(RuntimeError, "设置页面不存在"):
            c.call("settings.page", page="experiments")
        with self.assertRaisesRegex(RuntimeError, "设置页面不存在"):
            c.call("settings.page_save", page="experiments", value={"context_target": 0})
        self.assertEqual(c.call("settings.get")["context_policy"]["target_tokens"], 1000000)
        with self.assertRaisesRegex(RuntimeError, "设置页面不存在"):
            c.call("settings.page", page="components")
        with self.assertRaisesRegex(RuntimeError, "设置页面不存在"):
            c.call("settings.page_save", page="components", value={"python_source": "pypi"})
        for key in ("download_sources", "skill_dependency_install_timeout_seconds"):
            self.assertNotIn(key, c.call("settings.general"))
            with self.assertRaisesRegex(RuntimeError, "不支持的设置项"):
                c.call("settings.general", value={key: 300})
        for action in ("source.python", "source.node", "node.install", "component.install:data-analysis", "component.remove:data-analysis", "component.install:speech", "component.install:finance"):
            with self.assertRaisesRegex(RuntimeError, "设置页面不存在"):
                c.call("settings.action", page="components", action=action)
        self.assertNotIn("speech-to-text", [item["name"] for item in c.call("skills.inventory")])
        with self.assertRaisesRegex(RuntimeError, "已下线"):
            c.call("skills.enable", name="speech-to-text", enabled=True)

    def test_external_browser_toggle_matches_saved_backend_after_restart(self):
        import sqlite3
        from contextlib import closing
        from core.platform_capabilities import is_windows
        if not is_windows():
            self.skipTest("External BrowserSkill is available on Windows only")
        with tempfile.TemporaryDirectory(dir=QA_ROOT) as directory:
            c = ServiceClient(directory)
            try:
                data = Path(c.call("settings.get")["data_dir"])
                self.assertFalse(next(item for item in c.call("skills.inventory") if item["name"] == "browser-automation")["enabled"])
                for external in (True, False, True, False):
                    c.call("skills.enable", name="browser-automation", enabled=external)
                    config = json.loads((data / "config.json").read_text(encoding="utf-8"))
                    self.assertNotIn("experimental_browser_automation", config)
                    self.assertEqual("browser-automation" in config["enabled_skills"], external)
                    inventory = c.call("skills.inventory")
                    self.assertEqual(next(item for item in inventory if item["name"] == "browser-automation")["enabled"], external)
                c.close()
                c = ServiceClient(directory)
                self.assertFalse(next(item for item in c.call("skills.inventory") if item["name"] == "browser-automation")["enabled"])
            finally:
                c.close()

    def test_settings_reject_invalid_changes_without_partial_save(self):
        c = self.client
        before = c.call("settings.page", page="storage")
        values = {**before["values"], "default_workspace": self.temp.name, "chat_workspace_root": str(Path(self.temp.name) / "missing")}
        with self.assertRaisesRegex(RuntimeError, "目录不存在"):
            c.call("settings.page_save", page="storage", revision=before["revision"], value=values)
        self.assertEqual(c.call("settings.page", page="storage")["values"], before["values"])
        with self.assertRaisesRegex(RuntimeError, "不存在"):
            c.call("settings.page", page="security")
        with self.assertRaisesRegex(RuntimeError, "不存在"):
            c.call("settings.page_save", page="security", value={"enabled": True})
        with self.assertRaisesRegex(RuntimeError, "不可用"):
            c.call("settings.action", page="preferences", action="component.remove:documents")

    def test_preview_files_are_read_only_across_workspaces(self):
        from PIL import Image
        from pypdf import PdfWriter
        c = self.client
        conversation = c.call("conversation.create")
        root = Path(conversation["meta"]["workspace_dir"])
        image = root / "图片.png"
        Image.new("RGB", (20, 20), "white").save(image)
        pdf = root / "资料.pdf"
        writer = PdfWriter(); writer.add_blank_page(width=100, height=100); writer.write(pdf)
        for path, kind in ((image, "image"), (pdf, "pdf")):
            file = c.call("file.open", conversation_id=conversation["id"], path=str(path))
            self.assertEqual(file["payload"]["preview_kind"], kind)
            self.assertTrue(file["payload"]["read_only"])
            self.assertEqual(c.call("file.describe", conversation_id=conversation["id"], path=str(path))["fingerprint"], file["fingerprint"])
            with self.assertRaisesRegex(RuntimeError, "编辑会话已失效"):
                c.call("file.save", conversation_id=conversation["id"], id=file["id"], payload="wrong")
        other = c.call("conversation.create")
        self.assertEqual(c.call("file.open", conversation_id=other["id"], path=str(image))["payload"]["preview_kind"], "image")

    def test_office_payload_roundtrip_and_external_conflict(self):
        from openpyxl import Workbook, load_workbook
        c = self.client
        conversation = c.call("conversation.create")
        root = Path(conversation["meta"]["workspace_dir"])
        path = root / "预算.xlsx"
        workbook = Workbook()
        workbook.active["A1"] = "原始内容"
        workbook.save(path)
        session = c.call("file.open", conversation_id=conversation["id"], path=str(path))
        snapshot = session["payload"]["snapshot"]
        sheet = snapshot["sheets"][snapshot["sheetOrder"][0]]
        sheet["cellData"]["0"]["0"]["v"] = "已更新"
        payload = {"kind": "sheet", "value": json.dumps(snapshot)}
        c.call("file.save", conversation_id=conversation["id"], id=session["id"], payload=payload)
        self.assertEqual(load_workbook(path).active["A1"].value, "已更新")
        workbook.active["A1"] = "外部修改"
        workbook.save(path)
        with self.assertRaisesRegex(RuntimeError, "其他程序"):
            c.call("file.save", conversation_id=conversation["id"], id=session["id"], payload=payload)
        self.assertEqual(load_workbook(path).active["A1"].value, "外部修改")
        recovered = c.call("file.save_copy", conversation_id=conversation["id"], id=session["id"], name="预算-恢复.xlsx", payload=payload)
        self.assertEqual(load_workbook(recovered["path"]).active["A1"].value, "已更新")
        self.assertEqual(load_workbook(path).active["A1"].value, "外部修改")
        with self.assertRaises(RuntimeError):
            c.call("file.save_copy", conversation_id=conversation["id"], id=session["id"], name="预算-恢复.xlsx", payload=payload)


def test_config_save_failure_preserves_disk_and_memory(tmp_path, monkeypatch):
    from core.desktop_config import DesktopConfigManager
    monkeypatch.setenv("COWORK_APP_DATA_DIR", str(tmp_path))
    config = DesktopConfigManager(migrate_legacy=False)
    config.set("fixture", "original")
    before = Path(config.config_path).read_bytes()
    monkeypatch.setattr(config, "_write_config_or_raise", lambda: (_ for _ in ()).throw(OSError("disk fixture")))
    try:
        config.set("fixture", "changed")
        raise AssertionError("save failure must propagate")
    except OSError:
        pass
    assert config.get("fixture") == "original"
    assert Path(config.config_path).read_bytes() == before


def test_channel_delete_confirms_impact_and_keeps_an_explicit_empty_default(tmp_path):
    client = ServiceClient(tmp_path)
    base = "https://apihub.agnes-ai.com/v1"
    try:
        selected = client.call("settings.save_model", channel_id="media-chat", name="Agnes", model_name="chat",
                               base_url=base, api_key="delete-channel-secret")["selected_model_id"]
        stale_editor = next(item for item in client.call("settings.channels") if item["channel_id"] == "media-chat")
        fallback = client.call("settings.save_model", channel_id="fallback", name="Other", model_name="chat",
                               base_url="https://other.example/v1", api_key="other-key")["selected_model_id"]
        client.call("settings.select_model", model_id=selected)
        media = client.call("media.config")
        saved = client.call("media.save", revision=media["revision"], enabled=True, bindings={
            "image_generate": {"channel_id": "media-chat", "model": "agnes-image-2.5-flash", "adapter": "agnes"},
            "video_understand": {"channel_id": "fallback", "model": "understand", "adapter": "openai"},
        })
        conversation = client.call("conversation.create")
        cid = conversation["id"]
        before = client.call("conversation.get", conversation_id=cid)
        preview = client.call("settings.channel_delete_preview", channel_id="media-chat")
        assert preview["removes_default"] and not preview["disable_media"]
        assert preview["media"] == ["图片生成"]
        assert [item["id"] for item in preview["replacements"]] == [fallback]
        assert "delete-channel-secret" not in json.dumps(preview)
        with pytest.raises(RuntimeError, match="新的默认模型"):
            client.call("settings.channel_delete", channel_id="media-chat", revision=preview["revision"])
        client.call("settings.select_model", model_id=fallback)
        with pytest.raises(RuntimeError, match="已有变化"):
            client.call("settings.channel_delete", channel_id="media-chat", revision=preview["revision"], replacement_model_id=fallback)
        client.call("settings.select_model", model_id=selected)
        result = client.call("settings.channel_delete", channel_id="media-chat", revision=preview["revision"], replacement_model_id=fallback)
        assert result["selected_model_id"] == fallback
        assert all(item["channel_id"] != "media-chat" for item in client.call("settings.channels"))
        with pytest.raises(RuntimeError, match="服务已删除"):
            client.call("settings.channel_save", value=stale_editor, existing=True)
        remaining = client.call("media.config")
        assert remaining["enabled"] and remaining["bindings"] == {"video_understand": saved["bindings"]["video_understand"]}
        with pytest.raises(RuntimeError, match="所选模型已不可用"):
            client.call("conversation.send", conversation_id=cid, model_id=selected,
                        request_id=uuid.uuid4().hex, message_id=uuid.uuid4().hex, text="不要换到其他服务发送")
        after = client.call("conversation.get", conversation_id=cid)
        assert after["messages"] == before["messages"] and after["meta"] == before["meta"]
        assert "delete-channel-secret" not in (tmp_path / "config.json").read_text(encoding="utf-8")
        preview = client.call("settings.channel_delete_preview", channel_id="fallback")
        assert preview["removes_default"] and not preview["replacements"] and preview["disable_media"]
        result = client.call("settings.channel_delete", channel_id="fallback", revision=preview["revision"])
        assert not result["selected_model_id"] and not result["multimedia_enabled"]
        assert not client.call("media.config")["bindings"]
    finally:
        client.close()
    client = ServiceClient(tmp_path)
    try:
        assert not client.call("settings.get")["selected_model_id"]
        assert not client.call("media.config")["enabled"]
        assert [item["channel_id"] for item in client.call("settings.channels")] == ["deepseek-official-channel"]
    finally:
        client.close()


def test_channel_delete_rolls_back_when_config_write_fails(tmp_path, monkeypatch):
    from core.desktop_config import DesktopConfigManager
    from core.desktop_management import Management
    from core.desktop_media import DesktopMedia
    from types import SimpleNamespace

    monkeypatch.setenv("COWORK_APP_DATA_DIR", str(tmp_path))
    config = DesktopConfigManager(migrate_legacy=False)
    channel = config.get_model_channels()[0]
    channel["api_key"] = "local-fixture"
    config.set_model_channels([channel], channel["models"][0]["id"])
    config.set_skill_config("multimedia", {"bindings": json.dumps({
        "video_generate": {"channel_id":channel["channel_id"], "model":"video", "adapter":"openai"},
    })})
    config.set_skill_enabled("multimedia", True)
    events = []
    service = SimpleNamespace(config=config, publish=events.append)
    service.media = DesktopMedia(service)
    management = Management(service)
    preview = management.dispatch("settings.channel_delete_preview", {"channel_id":channel["channel_id"]})
    before = Path(config.config_path).read_bytes()
    monkeypatch.setattr(config, "_write_config_or_raise", lambda: (_ for _ in ()).throw(OSError("disk fixture")))
    with pytest.raises(OSError, match="disk fixture"):
        management.dispatch("settings.channel_delete", {"channel_id":channel["channel_id"], "revision":preview["revision"]})
    assert Path(config.config_path).read_bytes() == before
    assert management.dispatch("settings.channel_delete_preview", {"channel_id": channel["channel_id"]}) == preview
    assert not events


def test_local_library_aggregates_projects_and_keeps_file_scope(tmp_path):
    import threading
    from types import SimpleNamespace
    from unittest.mock import Mock
    import pytest
    from core.local_library import LocalLibrary
    from core.desktop_jobs import JobCancelled
    first, second = tmp_path / 'one', tmp_path / 'two'
    first.mkdir(); second.mkdir()
    (first / 'notes.md').write_text('# first', encoding='utf-8')
    (second / 'notes.md').write_text('# second', encoding='utf-8')
    (first / 'node_modules').mkdir()
    (first / 'node_modules' / 'hidden.md').write_text('excluded')
    nested = first / 'folder'; nested.mkdir()
    (nested / 'detail.txt').write_text('detail')
    service = SimpleNamespace(config=SimpleNamespace(get_projects=lambda:[{'path':str(first),'name':'项目一'},{'path':str(second),'name':'项目二'}]),storage=SimpleNamespace(list_conversations_by_workspace=lambda:{}))
    library = LocalLibrary(service)
    progress, cancelled = Mock(), threading.Event()
    items = library.files({}, cancelled, progress)['items']
    assert {item['title'] for item in items} == {'notes.md','detail.txt'}
    assert len(items) == 3
    projects = library.projects()
    pid = projects[0]['id']
    result = library.files({'collection':pid},cancelled,progress)
    assert any(item['is_folder'] and item['title']=='folder' for item in result['items'])
    branch = library.files({'collection':pid, 'folders_only':True},cancelled,progress)
    assert [item['title'] for item in branch['items']] == ['folder']
    assert library.read({'collection':pid,'item':str(first/'notes.md')})['text']=='# first'
    assert library.files({'query':'detail'},cancelled,progress)['total']==1
    with pytest.raises(ValueError,match='不属于'):
        library.read({'collection':pid,'item':str(second/'notes.md')})
    (first/'notes.md').unlink()
    with pytest.raises(ValueError,match='暂时不可用'):
        library.read({'collection':pid,'item':str(first/'notes.md')})
    cancelled.set()
    with pytest.raises(JobCancelled):
        library.files({},cancelled,progress)
    assert (second/'notes.md').read_text()=='# second'

    # A project derived from chat history must not reappear after archival,
    # even when its directory is unavailable. Restoring it reuses its identity.
    service.config.get_projects = lambda: [{'path':str(first),'name':'项目一','archived':True,'previous_paths':[str(second)]}]
    service.storage.list_conversations_by_workspace = lambda: {
        str(folder):[{'workspace_dir':str(folder)}] for folder in (first, second)
    }
    assert library.projects() == []
    with pytest.raises(ValueError, match='不在资料库'):
        library.checked(pid)
    service.config.get_projects = lambda: [{'path':str(first),'name':'项目一','archived':False}]
    assert library.projects()[0]['id'] == pid


def test_background_jobs_keep_searchable_logs_and_recover_interrupted_work(tmp_path):
    import threading
    import time
    from types import SimpleNamespace
    from unittest.mock import Mock
    from core.desktop_store import DesktopStore, DesktopChatStorage
    from core.desktop_jobs import DesktopJobs, JobCancelled, LOG_LIMIT
    storage = DesktopChatStorage(str(tmp_path / "jobs.sqlite"))
    service = SimpleNamespace(storage=storage, store=DesktopStore(storage), publish=Mock())
    jobs = DesktopJobs(service)
    # A cancel click racing the completion event must not resurrect a finished job.
    service.publish.side_effect = lambda event: jobs.cancel(event["data"]["id"]) if event["data"]["status"] == "completed" else None
    release = threading.Event()
    def wait(identity):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            result = jobs.get(identity)
            if result["status"] in {"completed", "failed", "cancelled"}:
                return result
            time.sleep(.01)
        raise AssertionError("job did not finish")
    try:
        def complete(cancelled, progress):
            progress("读取说明文件", qr_data="private-qr")
            progress("读取说明文件", qr_data="another-qr")
            return {"private_result": "should-not-be-logged"}
        identity = jobs.submit("文档预览", complete)["job_id"]
        result = wait(identity)
        assert result["status"] == "completed"
        assert [entry["message"] for entry in result["logs"]] == ["等待处理", "正在处理…", "读取说明文件", "已完成"]
        assert "private" not in json.dumps(result["logs"])
        assert jobs.list(query="说明文件")[0]["id"] == identity
        assert jobs.list(status="failed") == []
        entered = threading.Event()
        def cancellable(cancelled, progress):
            progress("等待取消")
            entered.set(); release.wait(5)
            if cancelled.is_set():
                progress("正在结束处理")
                assert jobs.get(cancel_id)["status"] == "stopping"
                raise JobCancelled("已取消，原文件保留。")
        cancel_id = jobs.submit("取消示例", cancellable)["job_id"]
        assert entered.wait(2)
        jobs.cancel(cancel_id); release.set()
        result = wait(cancel_id)
        assert result["status"] == "cancelled"
        assert "stopping" in [entry["status"] for entry in result["logs"]]
        def fail(cancelled, progress):
            progress("正在转换")
            raise ValueError("无法读取模板")
        failed_id = jobs.submit("转换失败", fail)["job_id"]
        assert wait(failed_id)["logs"][-1]["message"] == "无法读取模板"
        assert jobs.list(query="模板", status="failed")[0]["id"] == failed_id
        for index in range(110):
            service.store.put_state("job:old-%03d" % index, {"id":"old-%03d" % index,"title":"历史记录" if index else "100% 特殊记录","status":"completed","created_at":1})
        assert jobs.list(query="100%")[0]["id"] == "old-000"
        first = jobs.list(limit=50)
        second = jobs.list(before=first[-1]["id"],limit=50)
        assert len(first) == len(second) == 50
        assert not {item["id"] for item in first} & {item["id"] for item in second}
        service.store.put_state("job:unfinished", {"id":"unfinished","title":"未完成操作","status":"running","created_at":1,"logs":[{"at":1,"status":"running","message":"已经完成的步骤"}]})
        for index in range(105):
            identity = "0-unfinished-%03d" % index
            service.store.put_state("job:" + identity, {"id":identity,"title":"较早未完成操作","status":"queued","created_at":1})
        service.store.put_state("job:bounded", {"id":"bounded","status":"running","logs":[{"at":i,"status":"running","message":str(i)} for i in range(LOG_LIMIT)]})
        jobs.save({"id":"bounded","status":"completed","message":"已完成"})
        assert jobs.get("bounded")["logs_omitted"] == 1
        assert len(jobs.get("bounded")["logs"]) == LOG_LIMIT
    finally:
        release.set();jobs.close()
    recovered = DesktopJobs(service)
    try:
        result = recovered.get("unfinished")
        assert result["status"] == "interrupted"
        assert result["logs"][0]["message"] == "已经完成的步骤"
        assert result["logs"][-1]["status"] == "interrupted"
        assert recovered.list(status="active") == []
        assert recovered.get("0-unfinished-000")["status"] == "interrupted"
        assert "logs" not in recovered.get("old-000")
    finally:
        recovered.close()


def test_library_preview_jobs_are_serializable_and_finish_on_bad_results(tmp_path):
    from types import SimpleNamespace
    from unittest.mock import Mock, patch
    from core.desktop_jobs import DesktopJobs
    from core.desktop_store import DesktopStore, DesktopChatStorage
    from core.desktop_connections import Connections
    from core.knowledge_library import KnowledgeService, KnowledgeStore
    from test_knowledge_library import TestProtector, WeKnoraFixture

    storage = DesktopChatStorage(str(tmp_path / "jobs.sqlite"))
    service = SimpleNamespace(storage=storage, store=DesktopStore(storage), publish=Mock(), config=SimpleNamespace(data_dir=tmp_path))
    service.jobs = DesktopJobs(service)
    wire = WeKnoraFixture()
    provider = KnowledgeService(KnowledgeStore(str(tmp_path), TestProtector()), wire)
    provider.login("http://fixture.test", "reader@example.test", "fixture")
    adapter = Connections.__new__(Connections)
    adapter.s = service
    adapter.library = SimpleNamespace(source="weknora", provider=lambda source: provider)
    wire.documents["doc-a"]["file_type"] = "html"
    try:
        good = adapter.dispatch("library.read", {"source":"weknora", "item":"doc-a"})
        bad = service.jobs.submit("Invalid binary result", lambda cancel, progress: {"html": b"bad"})
        service.jobs.executor.shutdown(wait=True)
        assert service.jobs.get(good["job_id"])["status"] == "completed"
        assert "Preview while indexing" in service.jobs.get(good["job_id"])["result"]["html"]
        failure = service.jobs.get(bad["job_id"])
        assert failure["status"] == "failed" and failure["result"] is None
        assert service.jobs.active == {}
        assert not any(call.args[0]["event"] == "service_error" for call in service.publish.call_args_list)
    finally:
        service.jobs.close()


def test_library_binary_preview_identity_and_content_types(tmp_path):
    import threading
    from types import SimpleNamespace
    from unittest.mock import Mock, patch
    from core.library_preview import weknora_preview, document_content
    from core.desktop_connections import Connections
    scope = {"source":"weknora", "connection_id":"a", "user_id":"u", "tenant_id":"t", "generation":1}
    provider = Mock()
    provider.snapshot.return_value = scope
    provider.request.return_value = {"data":{"title":"培训办法.pdf", "file_type":"pdf"}}
    provider.preview_html.return_value = b"%PDF-1.4\npreview"
    result = weknora_preview(provider, scope, "doc", tmp_path, threading.Event(), Mock())
    assert result["payload"]["preview_kind"] == "pdf"
    assert provider.preview_html.call_args.kwargs["preview_limit"] == 100 * 1024 * 1024
    assert Path(result["path"]).read_bytes().startswith(b"%PDF-")
    json.dumps(result)
    adapter = Connections.__new__(Connections)
    adapter.library = SimpleNamespace(source="weknora", provider=lambda source: provider)
    adapter.s = SimpleNamespace(jobs=SimpleNamespace(get=lambda _: {"status":"completed", "result":result}))
    assert adapter.dispatch("library.read_result", {"source":"weknora","job_id":"job"})["path"] == result["path"]
    provider.snapshot.return_value = {**scope,"user_id":"other"}
    import pytest
    with pytest.raises(ValueError, match="账号"):
        adapter.dispatch("library.read_result", {"source":"weknora","job_id":"job"})
    provider.snapshot.return_value = {**scope,"generation":2}
    with pytest.raises(ValueError, match="账号"):
        adapter.dispatch("library.read_result", {"source":"weknora","job_id":"job"})
    provider.request.return_value = {"data":{"title":"培训办法.docx", "file_type":"docx"}}
    from docx import Document
    from io import BytesIO
    buffer = BytesIO(); document = Document(); document.add_paragraph('原生资料预览'); document.save(buffer)
    provider.preview_html.return_value = buffer.getvalue()
    with patch("core.document_preview.render_office_pdf", return_value=(result["path"], "fingerprint")) as render:
        office = weknora_preview(provider, scope, "doc", tmp_path, threading.Event(), Mock())
        assert provider.preview_html.call_args.kwargs["preview_limit"] == 25 * 1024 * 1024
    assert office["payload"]["preview_kind"] == "office_native"
    render.assert_not_called()
    from core.native_office_preview import release_native_preview
    release_native_preview(office['payload']['native_lease'])
    assert document_content({"data":{"content":[{"type":"text", "text":"腾讯正文"}]}}) == "腾讯正文"
    assert document_content({"parsed_content":{"markdown":"乐享正文"}}) == "乐享正文"
    cancelled=threading.Event();cancelled.set()
    from core.desktop_jobs import JobCancelled
    with pytest.raises(JobCancelled):
        weknora_preview(provider, scope, "doc", tmp_path, cancelled, Mock())


def test_job_storage_failure_publishes_terminal_failure(tmp_path):
    from types import SimpleNamespace
    from unittest.mock import Mock
    from core.desktop_jobs import DesktopJobs
    from core.desktop_store import DesktopStore, DesktopChatStorage
    storage=DesktopChatStorage(str(tmp_path / "jobs.sqlite"))
    service=SimpleNamespace(storage=storage,store=DesktopStore(storage),publish=Mock())
    jobs=DesktopJobs(service)
    def operation(cancelled, progress):
        service.store.put_state=Mock(side_effect=OSError("disk unavailable"))
        return {"text":"result"}
    try:
        receipt=jobs.submit("storage failure",operation)
        jobs.executor.shutdown(wait=True)
        events=[call.args[0] for call in service.publish.call_args_list]
        assert any(event["event"]=="job" and event["data"]["id"]==receipt["job_id"] and event["data"]["status"]=="failed" for event in events)
        assert jobs.active == {}
    finally:
        jobs.close()


def test_public_library_import_conflicts_and_scope(tmp_path):
    import threading
    from types import SimpleNamespace
    from unittest.mock import Mock
    import pytest
    from core.local_library import LocalLibrary
    service = SimpleNamespace(config=SimpleNamespace(data_dir=str(tmp_path/'data'),get_projects=lambda:[]),storage=SimpleNamespace(list_conversations_by_workspace=lambda:{}))
    library=LocalLibrary(service); public=library.public(); root=Path(public['path'])
    source=tmp_path/'source.bin';source.write_bytes(b'public data')
    params={'collection':'public','paths':[str(source)]}
    result=library.import_files(params,threading.Event(),Mock())
    assert len(result['added'])==1 and not result['failed'] and source.read_bytes()==b'public data'
    assert library.read({'collection':'public','item':str(root/'source.bin')})['payload']['preview_kind']=='external'
    source.write_bytes(b'new content')
    result=library.import_files(params,threading.Event(),Mock())
    assert result['failed'] and (root/'source.bin').read_bytes()==b'public data'
    assert library.files({'collection':'public'},threading.Event(),Mock())['total']==1
    folder=library.mkdir({'collection':'public','name':'参考资料'})
    assert Path(folder['path']).is_dir()
    for item in ('../escape',str(tmp_path)):
        with pytest.raises(ValueError): library.folder({'collection':'public','parent':item})
    with pytest.raises(ValueError): library.mkdir({'collection':'public','name':'../escape'})
    library.mkdir({'collection':'public','name':'.参考资料'})
    entries = library.files({'collection':'public'}, threading.Event(), Mock())['items']
    assert any(entry['title'] == '.参考资料' for entry in entries)
    assert library.projects()==[]


def test_public_library_recycle_preserves_batches_across_restart(tmp_path):
    import threading
    from types import SimpleNamespace
    from unittest.mock import Mock
    import pytest
    from core.local_library import LocalLibrary

    service = SimpleNamespace(config=SimpleNamespace(data_dir=str(tmp_path)))
    library = LocalLibrary(service)
    public = library.public()
    root = Path(public["path"])
    folder = Path(library.mkdir({"collection": "public", "name": "资料"})["path"])
    (folder / "保留.md").write_text("child", encoding="utf-8")
    source = root / "old.log"
    source.write_text("source", encoding="utf-8")

    def reference(path):
        return {"item": str(path), "revision": library.row(public, path)["revision"]}

    moved = library.rename({"name": "说明.log", **reference(source)})
    file = Path(moved["path"])
    assert not source.exists() and file.read_text(encoding="utf-8") == "source"
    assert moved["editable"]
    with pytest.raises(ValueError, match="有效"):
        library.rename({"name": "CON.md", **reference(file)})
    with pytest.raises(ValueError, match="同名"):
        library.rename({"name": folder.name, **reference(file)})
    stale = reference(file)
    file.write_text("new contents", encoding="utf-8")
    with pytest.raises(ValueError, match="已变化"):
        library.trash({"items": [stale]}, threading.Event(), Mock())
    with pytest.raises(ValueError):
        library.trash({"items": [{"item": "..", "revision": "other"}]}, threading.Event(), Mock())

    result = library.trash({"items": [reference(file), reference(folder)]}, threading.Event(), Mock())
    assert result["moved"] == [str(file), str(folder)] and not result["failed"]
    assert not file.exists() and not folder.exists()
    restarted = LocalLibrary(service)
    batches = restarted.trash_list()
    assert [(batch["id"], len(batch["items"])) for batch in batches] == [(result["id"], 2)]
    file.write_text("another file", encoding="utf-8")
    with pytest.raises(ValueError, match="原位置已有"):
        restarted.restore({"id": result["id"]}, threading.Event(), Mock())
    assert not folder.exists() and file.read_text(encoding="utf-8") == "another file"
    file.rename(root / "another.log")
    restored = restarted.restore({"id": result["id"]}, threading.Event(), Mock())
    assert restored["restored"] == [str(file), str(folder)] and not restored["failed"]
    assert file.read_text(encoding="utf-8") == "new contents"
    assert (folder / "保留.md").read_text(encoding="utf-8") == "child"
    assert restarted.trash_list() == []


def test_public_library_rejects_redirected_library_root(tmp_path):
    import os
    import subprocess
    from types import SimpleNamespace
    from core.local_library import LocalLibrary

    data = tmp_path / "data"
    data.mkdir()
    outside = tmp_path / "external"
    outside.mkdir()
    link = data / "library"
    if os.name == "nt":
        subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(outside)], check=True, capture_output=True)
    else:
        link.symlink_to(outside, target_is_directory=True)
    try:
        service = SimpleNamespace(config=SimpleNamespace(data_dir=str(data)))
        library = LocalLibrary(service)
        with pytest.raises(ValueError, match="公共资料位置"):
            library.public()
        with pytest.raises(ValueError, match="回收站位置"):
            library.trash_list()
        assert not list(outside.iterdir())
    finally:
        if link.is_junction():
            link.rmdir()
        else:
            link.unlink()


def test_weknora_desktop_search_uses_document_identity_and_selected_base():
    import threading
    from types import SimpleNamespace
    from unittest.mock import Mock
    from core.desktop_connections import Connections

    provider = Mock()
    snapshot = {"source": "weknora"}
    provider.snapshot.return_value = snapshot
    provider.tool.return_value = {"results": [
        {"id": "chunk-a", "knowledge_base_id": "base", "knowledge_id": "file", "knowledge_title": "原文"},
        {"id": "chunk-b", "knowledge_base_id": "base", "knowledge_id": "file", "knowledge_title": "原文"},
    ]}
    provider.reference.side_effect = lambda scope, base, title, item: {
        "collection_id": base, "item_id": item, "title": title,
    }
    adapter = Connections.__new__(Connections)
    adapter.library = SimpleNamespace(provider=lambda _: provider)
    adapter.s = SimpleNamespace(jobs=SimpleNamespace(submit=lambda _, run: run(threading.Event(), Mock())))
    rows = adapter.dispatch("library.search", {"source": "weknora", "query": "词", "collection": "base"})
    assert rows == [{"collection_id": "base", "item_id": "file", "title": "原文", "id": "file"}]
    assert provider.tool.call_args.args == (snapshot, "search", {"query": "词", "kb_ids": ["base"]})
