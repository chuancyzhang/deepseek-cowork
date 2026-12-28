import importlib.util
import json
import os
import shutil
import sys
import tempfile
import types
import unittest
import zipfile
from unittest.mock import MagicMock, patch

sys.path.append(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from core.skill_manager import SkillManager
from core.execution_authorization import ExecutionAuthorization


class TestSkillSystemV2(unittest.TestCase):
    def _builtin_manager(self):
        root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "skills"))
        manager = SkillManager(workspace_dir=self.temp_dir, auto_load=False, load_mcp_tools=False, prepare_dependencies=False)
        manager.skills_dirs = [root]
        manager.skill_root_kinds = {root: "core_builtin"}
        manager.load_skills()
        return manager

    def test_builtin_catalog_and_knowledge_selection_precede_tool_owner_choice(self):
        manager = self._builtin_manager()
        context = {"mode": "execution"}
        tools = [item["function"]["name"] for item in manager.get_tool_definitions(run_context=context)]
        catalog = manager.builtin_skill_catalog_prompt(tools, context)
        for name in ("task-automation", "template-creator", "capability-manager", "data-analysis", "skill_builder"):
            self.assertIn("`" + name + "`", catalog)
        self.assertNotIn("favorites-manager", catalog)
        self.assertNotIn("launch_favorite", tools)
        self.assertIn("run_automation", tools)
        self.assertIn("template-creator", manager.select_builtin_skill_prompts("把这份 PPT 保存为可复用模板 Skill", tools, context))
        self.assertIn("data-analysis", manager.select_builtin_skill_prompts("分析销售数据下降原因，核对指标口径", tools, context))
        self.assertIn("task-automation", manager.select_builtin_skill_prompts("每天九点检查网页并生成日报", tools, context))
        self.assertEqual(catalog, manager.builtin_skill_catalog_prompt(list(reversed(tools)), context))

    def test_presentations_selection_and_native_roundtrip(self):
        from pptx import Presentation
        from pptx.util import Inches

        manager = self._builtin_manager()
        tools = list(manager.tools)
        for task in ("截图做成可编辑的汇报页", "一页 slide", "Word 转成 PPT", "从 Excel 生成 PPTX", "把 PDF 做成幻灯片"):
            self.assertIn("presentations", manager.select_builtin_skill_prompts(task, tools), task)
        for task in ("做一个可编辑的 Word 文件", "制作一份 Excel 表格", "制作一份 PDF 文件", "冲洗胶片"):
            self.assertNotIn("presentations", manager.select_builtin_skill_prompts(task, tools), task)

        context = {"execution_authorization": self.authorization, "skill_manager": manager}
        result = manager.call_tool("run_python_code", {"code": """
from pptx import Presentation
from pptx.util import Inches as I
from PIL import Image
from cowork_pptx import set_east_asian_font, add_connector, fit_image
Image.new('RGB', (100, 50)).save('sample.png')
p = Presentation()
s = p.slides.add_slide(p.slide_layouts[6])
pic = fit_image(s, 'sample.png', 0, 0, I(2), I(2))
run = s.shapes.add_textbox(0, 0, I(2), I(1)).text_frame.paragraphs[0].add_run()
run.text = '示例标题'
set_east_asian_font(run, 'Microsoft YaHei')
arrow = add_connector(s, (I(3), I(2)), (I(1), I(2)))
s.shapes.add_group_shape(list(s.shapes))
p.save('diagram.pptx')
print('saved')
"""}, context=context)
        self.assertIn("saved", str(result))
        shapes = Presentation(os.path.join(self.temp_dir, "diagram.pptx")).slides[0].shapes[0].shapes
        self.assertEqual((shapes[0].height, shapes[0].top), (Inches(1), Inches(.5)))
        self.assertIn('<a:ea typeface="Microsoft YaHei"', shapes[1].element.xml)
        self.assertIn('<a:tailEnd type="triangle"', shapes[2].element.xml)
        args = {"skill_name": "presentations", "script_name": "validate_pptx",
                "args": ["--input", "diagram.pptx", "--require-editable", "--require-text", "示例标题"]}
        result = json.loads(manager.call_tool("run_skill_script", args, context=context))
        self.assertTrue(result["ok"], result)
        self.assertEqual(json.loads(result["stdout"])["slides"][0]["texts"], 1)
        args["args"].extend(["--expected-slides", "2"])
        result = json.loads(manager.call_tool("run_skill_script", args, context=context))
        self.assertFalse(result["ok"])
        self.assertIn("预期 2 页", json.loads(result["stdout"])["errors"][0])

    def test_builtin_catalog_never_advertises_blocked_skills(self):
        manager = self._builtin_manager()
        context = {"mode": "execution", "allowed_skill_names": ["data-analysis"]}
        tools = [item["function"]["name"] for item in manager.get_tool_definitions(run_context=context)]
        catalog = manager.builtin_skill_catalog_prompt(tools, context)
        self.assertIn("`data-analysis`", catalog)
        self.assertNotIn("`task-automation`", catalog)
        self.assertNotIn("`template-creator`", catalog)
        self.assertEqual(manager.select_builtin_skill_prompts("每天九点运行任务", tools, context), [])
        self.assertFalse(manager._is_skill_allowed_by_scope("data-analysis", {"allowed_skill_names": ["no-longer-installed"]}))
        library_context = {**context, "knowledge_context": {"refs": [{"id": "fixture"}]}}
        declared = manager.get_tools_for_skill("data-analysis")
        self.assertTrue(declared)
        self.assertTrue(all(manager._is_tool_allowed_by_skill_scope(name, library_context) for name in declared))
        self.assertFalse(manager._is_tool_allowed_by_skill_scope("run_automation", library_context))

    def test_builtin_load_failure_is_not_advertised_as_available(self):
        manager = self._builtin_manager()
        tools = list(manager.tools)
        manager.skill_records["template-creator"]["load_error"] = "fixture failure"
        self.assertNotIn("`template-creator`", manager.builtin_skill_catalog_prompt(tools))

    def setUp(self):
        self.temp_dir = tempfile.mkdtemp()
        self.authorization = ExecutionAuthorization("skill-test", "run", True, self.temp_dir)
        self.skills_dir = os.path.join(self.temp_dir, "skills")
        self.ai_skills_dir = os.path.join(self.temp_dir, "ai_skills")
        os.makedirs(self.skills_dir, exist_ok=True)
        os.makedirs(self.ai_skills_dir, exist_ok=True)

    def tearDown(self):
        shutil.rmtree(self.temp_dir, ignore_errors=True)

    def _build_manager(self):
        sm = SkillManager(workspace_dir=self.temp_dir)
        sm.skills_dirs = [self.skills_dir, self.ai_skills_dir]
        sm.load_skills()
        return sm

    def _build_manager_with_enabled(self, enabled):
        class ConfigStub:
            def __init__(self, names):
                self.names = set(names)

            def is_skill_enabled(self, skill_name, default_enabled=True):
                if skill_name in self.names:
                    return True
                return default_enabled

            def get_mcp_servers(self):
                return []

            def get(self, _key, default=None):
                return default

        sm = SkillManager(workspace_dir=self.temp_dir, config_manager=ConfigStub(enabled))
        sm.skills_dirs = [self.skills_dir, self.ai_skills_dir]
        sm.load_skills()
        return sm

    def _build_light_manager(self):
        sm = SkillManager(workspace_dir=self.temp_dir, auto_load=False, load_mcp_tools=False)
        sm.skills_dirs = [self.skills_dir, self.ai_skills_dir]
        sm.load_skills = lambda: None
        return sm

    def _copy_repo_skill(self, skill_name):
        repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        source_dir = os.path.join(repo_root, "skills", skill_name)
        target_dir = os.path.join(self.skills_dir, skill_name)
        shutil.copytree(source_dir, target_dir)
        return target_dir

    def _copy_repo_ai_skill(self, skill_name):
        repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        source_dir = os.path.join(repo_root, "ai_skills", skill_name)
        target_dir = os.path.join(self.ai_skills_dir, skill_name)
        shutil.copytree(source_dir, target_dir)
        return target_dir

    def test_promoted_builtin_skills_ignore_old_disable_flags_and_shadow_old_copies(self):
        names = ("visualize", "documents", "presentations", "data-analysis", "view-image", "workbench")
        class ConfigStub:
            def is_skill_enabled(self, name, default_enabled=True):
                return False
            def get_mcp_servers(self):
                return []
            def get(self, key, default=None):
                return default
        manager = SkillManager(workspace_dir=self.temp_dir, config_manager=ConfigStub(), auto_load=False)
        manager.skills_dirs = []
        manager.skill_root_kinds = {}
        manager._register_skill_root(self.ai_skills_dir, "optional")
        manager._register_skill_root(self.skills_dir, "core_builtin")
        for name in names:
            target = self._copy_repo_skill(name)
            shutil.copytree(target, os.path.join(self.ai_skills_dir, name))
        manager.load_skills()
        inventory = [item for item in manager.get_all_skills() if item["name"] in names]
        self.assertEqual(len(inventory), len(names))
        self.assertTrue(all(item["enabled"] and item["source_kind"] == "core_builtin" for item in inventory))
        for name in names:
            with self.subTest(skill=name):
                self.assertEqual(manager.skill_records[name]["source_kind"], "core_builtin")
                self.assertEqual(manager.loaded_skill_sources[name], os.path.join(self.skills_dir, name))
                self.assertFalse(manager.is_skill_editable(name))
        for name, tools in {
            "visualize": {"run_visualization_python", "finalize_inline_visualization"},
            "documents": {"document_read", "document_render", "document_copy"}, "view-image": {"view_image"},
            "workbench": {"browser_tabs", "browser_open", "browser_close", "terminal_read", "terminal_input", "terminal_resize", "terminal_interrupt", "browser_observe", "browser_navigate", "browser_action", "browser_read", "browser_wait", "browser_file"},
        }.items():
            self.assertEqual(set(manager.get_tools_for_skill(name)), tools)
        definitions = manager.get_tool_definitions()
        tool_names = [item["function"]["name"] for item in definitions]
        self.assertEqual(len(tool_names), len(set(tool_names)))

    def test_web_search_plugin_loads_provider_config_and_registration_metadata(self):
        self._copy_repo_ai_skill("web-search")
        disabled_manager = self._build_manager()
        self.assertNotIn("web-search", disabled_manager.skill_records)

        manager = self._build_manager_with_enabled({"web-search"})
        self.assertIn("web-search", manager.skill_records)
        fields = {
            field["name"]: field
            for field in manager.get_skill_config_fields("web-search")
        }
        self.assertEqual(fields["SEARCH_PROVIDER"]["default"], "anysearch")
        self.assertEqual(
            fields["TAVILY_API_KEY"]["action_url"],
            "https://www.tavily.com/",
        )
        self.assertEqual(
            set(manager.get_tools_for_skill("web-search")),
            {
                "search_web",
                "read_web_article",
                "read_article",
                "batch_search_web",
                "get_web_search_sub_domains",
                "register_anysearch_api_key",
            },
        )
        registration = manager.tool_records["register_anysearch_api_key"]
        self.assertTrue(registration["requires_user_interaction"])
        self.assertTrue(registration["destructive"])

    def test_knowledge_skill_is_discoverable_without_registering_new_tools(self):
        skill_dir = os.path.join(self.skills_dir, "http-guide")
        os.makedirs(skill_dir, exist_ok=True)
        with open(os.path.join(skill_dir, "SKILL.md"), "w", encoding="utf-8") as f:
            f.write(
                "---\nname: http-guide\ndescription: HTTP API interface notes\nkind: knowledge\n---\n"
                "# Skill Purpose\nUse this skill for API headers and retries.\n"
            )
        with open(os.path.join(skill_dir, "skill.json"), "w", encoding="utf-8") as f:
            json.dump(
                {
                    "version": 2,
                    "name": "http-guide",
                    "kind": "knowledge",
                    "description": "HTTP API interface notes",
                    "tags": ["http", "api", "headers"],
                    "triggers": ["api retry", "authorization header"],
                    "tool_refs": ["bash"],
                    "workflow": ["Read the API notes before using lightweight tools."],
                },
                f,
                ensure_ascii=False,
                indent=2,
            )
        sm = self._build_manager()
        self.assertEqual(sm.get_tool_definitions(), [])
        prompts = sm.get_system_prompts("Need API retry and authorization header guidance")
        self.assertIn("HTTP API interface notes", prompts)
        self.assertEqual(sm.get_tools_for_skill("http-guide"), ["bash"])

    def test_skill_config_fields_are_normalized_and_report_status(self):
        skill_dir = os.path.join(self.skills_dir, "doc-skill")
        os.makedirs(skill_dir, exist_ok=True)
        with open(os.path.join(skill_dir, "SKILL.md"), "w", encoding="utf-8") as f:
            f.write("---\nname: doc-skill\ndescription: Docs\nkind: knowledge\n---\n# Docs\n")
        with open(os.path.join(skill_dir, "skill.json"), "w", encoding="utf-8") as f:
            json.dump(
                {
                    "version": 2,
                    "name": "doc-skill",
                    "kind": "knowledge",
                    "description": "Docs",
                    "config_fields": [
                        {"name": "app_id", "label": "App ID", "required": True, "env": "DOC_APP_ID"},
                        {
                            "name": "secret",
                            "kind": "secret",
                            "required": True,
                            "env": "DOC_SECRET",
                            "action_label": "Get key",
                            "action_url": "https://example.com/keys",
                        },
                    ],
                },
                f,
            )

        class ConfigStub:
            def is_skill_enabled(self, _skill_name, default_enabled=True):
                return default_enabled

            def get_mcp_servers(self):
                return []

            def get_skill_config(self, skill_name):
                return {"app_id": "cli_x"} if skill_name == "doc-skill" else {}

        sm = SkillManager(workspace_dir=self.temp_dir, config_manager=ConfigStub())
        sm.skills_dirs = [self.skills_dir, self.ai_skills_dir]
        sm.load_skills()

        fields = sm.get_skill_config_fields("doc-skill")
        self.assertEqual(fields[0]["env"], "DOC_APP_ID")
        self.assertEqual(fields[1]["action_label"], "Get key")
        self.assertEqual(fields[1]["action_url"], "https://example.com/keys")
        status = sm.get_skill_config_status("doc-skill")
        self.assertFalse(status["complete"])
        self.assertEqual(status["missing_required"], ["secret"])

    def test_build_skill_config_env_requires_required_fields(self):
        skill_dir = os.path.join(self.skills_dir, "doc-skill")
        os.makedirs(skill_dir, exist_ok=True)
        with open(os.path.join(skill_dir, "SKILL.md"), "w", encoding="utf-8") as f:
            f.write("---\nname: doc-skill\ndescription: Docs\nkind: knowledge\n---\n# Docs\n")
        with open(os.path.join(skill_dir, "skill.json"), "w", encoding="utf-8") as f:
            json.dump(
                {
                    "version": 2,
                    "name": "doc-skill",
                    "kind": "knowledge",
                    "description": "Docs",
                    "config_fields": [
                        {"name": "app_id", "required": True, "env": "DOC_APP_ID"},
                        {"name": "secret", "kind": "secret", "required": True, "env": "DOC_SECRET"},
                    ],
                },
                f,
            )

        class ConfigStub:
            def __init__(self, values):
                self.values = values

            def is_skill_enabled(self, _skill_name, default_enabled=True):
                return default_enabled

            def get_mcp_servers(self):
                return []

            def get_skill_config(self, _skill_name):
                return self.values

        sm = SkillManager(workspace_dir=self.temp_dir, config_manager=ConfigStub({"app_id": "cli_x"}))
        sm.skills_dirs = [self.skills_dir, self.ai_skills_dir]
        sm.load_skills()

        with self.assertRaises(ValueError):
            sm.build_skill_config_env("doc-skill")

        sm.config_manager = ConfigStub({"app_id": "cli_x", "secret": "shh"})
        self.assertEqual(
            sm.build_skill_config_env("doc-skill"),
            {"DOC_APP_ID": "cli_x", "DOC_SECRET": "shh"},
        )

    def test_bundled_document_skills_have_runtime_script_entries(self):
        for skill_name in ("tencent-docs", "feishu-docs", "dingtalk-docs"):
            self._copy_repo_ai_skill(skill_name)

        sm = self._build_manager()
        skills = {item["name"]: item for item in sm.get_all_skills()}

        for skill_name in ("tencent-docs", "feishu-docs", "dingtalk-docs"):
            with self.subTest(skill_name=skill_name):
                self.assertIn(skill_name, skills)
                self.assertFalse(skills[skill_name]["enabled"])
                self.assertTrue(skills[skill_name]["config_fields"])
                self.assertTrue(skills[skill_name]["script_entries"])
                self.assertEqual(skills[skill_name]["source_type"], "bundled_plugin")
                self.assertEqual(skills[skill_name]["source_format"], "agent_skill")

    def test_bundled_knowledge_mcp_skills_are_default_off(self):
        for skill_name in ("weknora", "showdoc-mcp", "airflow", "superset-mcp"):
            self._copy_repo_ai_skill(skill_name)

        sm = self._build_manager()
        skills = {item["name"]: item for item in sm.get_all_skills()}

        for skill_name in ("weknora", "showdoc-mcp", "airflow", "superset-mcp"):
            with self.subTest(skill_name=skill_name):
                self.assertIn(skill_name, skills)
                self.assertFalse(skills[skill_name]["enabled"])
                self.assertEqual(skills[skill_name]["source_type"], "bundled_plugin")
                self.assertEqual(skills[skill_name]["source_format"], "agent_skill")
                self.assertTrue(skills[skill_name]["config_fields"])

        superset_presets = sm.get_skill_mcp_server_presets("superset-mcp")
        self.assertEqual(superset_presets[0]["transport"], "streamable_http")
        self.assertEqual(superset_presets[0]["url"], "{{SUPERSET_MCP_URL}}")
        self.assertEqual(superset_presets[0]["auth"]["type"], "superset_password")
        self.assertEqual(superset_presets[0].get("command"), "")

        weknora_presets = sm.get_skill_mcp_server_presets("weknora")
        self.assertEqual(weknora_presets[0]["transport"], "streamable_http")
        self.assertEqual(weknora_presets[0]["url"], "{{WEKNORA_MCP_URL}}")
        self.assertFalse(skills["weknora"]["script_entries"])

        airflow_info = skills["airflow"]
        self.assertTrue(any(entry.get("name") == "run_af" for entry in airflow_info["script_entries"]))
        self.assertTrue(any("af" in item.lower() for item in airflow_info["tags"]))
        self.assertIn("AF_READ_ONLY", json.dumps(airflow_info, ensure_ascii=False))

    def test_skill_mcp_presets_materialize_from_config(self):
        for skill_name in ("showdoc-mcp", "airflow", "superset-mcp", "weknora"):
            self._copy_repo_ai_skill(skill_name)

        class ConfigStub:
            def __init__(self, values):
                self.values = values

            def is_skill_enabled(self, _skill_name, default_enabled=True):
                return default_enabled

            def get_mcp_servers(self):
                return []

            def get(self, _key, default=None):
                return default

            def get_skill_config(self, skill_name):
                return self.values.get(skill_name, {})

        sm = SkillManager(
            workspace_dir=self.temp_dir,
            config_manager=ConfigStub(
                {
                    "showdoc-mcp": {
                        "SHOWDOC_HOST": "https://showdoc.example",
                        "SHOWDOC_LOGIN_SECRET_KEY": "secret",
                        "SHOWDOC_PROJECT_NAME": "Backend",
                    },
                    "airflow": {
                        "AIRFLOW_API_URL": "https://airflow.example",
                        "AIRFLOW_AUTH_TOKEN": "token",
                        "AF_READ_ONLY": "true",
                    },
                    "superset-mcp": {
                        "SUPERSET_BASE_URL": "https://superset.example",
                        "SUPERSET_MCP_URL": "http://localhost:5008/mcp",
                        "SUPERSET_USERNAME": "admin",
                        "SUPERSET_PASSWORD": "secret",
                        "SUPERSET_PROVIDER": "db",
                        "SUPERSET_MCP_TIMEOUT_SECONDS": "45",
                    },
                    "weknora": {
                        "WEKNORA_MCP_URL": "https://weknora.example/mcp/endpoint-id",
                        "WEKNORA_MCP_TOKEN": "endpoint-token",
                    },
                }
            ),
        )
        sm.skills_dirs = [self.skills_dir, self.ai_skills_dir]
        sm.load_skills()

        showdoc = sm.build_skill_mcp_server_configs("showdoc-mcp")
        self.assertTrue(showdoc["ok"], showdoc.get("error"))
        self.assertEqual(showdoc["servers"][0]["id"], "showdoc")
        self.assertEqual(showdoc["servers"][0]["command"], "npx")
        self.assertIn("Backend", showdoc["servers"][0]["args"])
        self.assertNotIn("SHOWDOC_USERNAME", showdoc["servers"][0]["env"])
        sm.config_manager.values["showdoc-mcp"]["SHOWDOC_USERNAME"] = "custom-user"
        self.assertEqual(sm.build_skill_mcp_server_configs("showdoc-mcp")["servers"][0]["env"]["SHOWDOC_USERNAME"], "custom-user")

        with patch.object(sm, "_prepare_skill_dependencies", return_value={"ok": True, "message": "ready"}), \
             patch("core.skill_manager.get_runtime_executable", return_value=r"C:\Cowork\python.exe"):
            airflow = sm.build_skill_mcp_server_configs("airflow")
            weknora = sm.build_skill_mcp_server_configs("weknora")
        self.assertTrue(airflow["ok"], airflow.get("error"))
        self.assertEqual(airflow["servers"][0]["command"], r"C:\Cowork\python.exe")
        self.assertTrue(airflow["servers"][0]["enabled"])
        self.assertEqual(airflow["servers"][0]["source_skill"], "airflow")
        self.assertTrue(airflow["servers"][0]["managed_by_skill"])
        self.assertEqual(airflow["servers"][0]["runtime_skill"], "airflow")
        self.assertEqual(airflow["servers"][0]["args"][-2:], ["--transport", "stdio"])
        self.assertEqual(airflow["servers"][0]["env"]["AF_READ_ONLY"], "true")

        self.assertTrue(weknora["ok"], weknora.get("error"))
        self.assertEqual(weknora["servers"][0]["transport"], "streamable_http")
        self.assertEqual(weknora["servers"][0]["headers"]["Authorization"], "Bearer endpoint-token")
        self.assertEqual(weknora["servers"][0]["url"], "https://weknora.example/mcp/endpoint-id")
        self.assertFalse(weknora["servers"][0]["runtime_skill"])
        sm.config_manager.values["weknora"] = {"WEKNORA_BASE_URL": "https://old/api/v1", "WEKNORA_API_KEY": "old-key"}
        self.assertFalse(sm.build_skill_mcp_server_configs("weknora")["ok"])

        superset = sm.build_skill_mcp_server_configs("superset-mcp")
        self.assertTrue(superset["ok"], superset.get("error"))
        self.assertEqual(superset["servers"][0]["transport"], "streamable_http")
        self.assertEqual(superset["servers"][0]["url"], "http://localhost:5008/mcp")
        self.assertEqual(superset["servers"][0]["headers"], {})
        self.assertEqual(superset["servers"][0]["auth"]["type"], "superset_password")
        self.assertEqual(superset["servers"][0]["timeout_seconds"], 45)
        self.assertTrue(superset["servers"][0]["enabled"])
        self.assertEqual(superset["servers"][0]["source_skill"], "superset-mcp")

    def test_selected_parent_skill_can_discover_managed_mcp_tools(self):
        self._copy_repo_ai_skill("superset-mcp")

        class ConfigStub:
            def is_skill_enabled(self, skill_name, default_enabled=True):
                return skill_name == "superset-mcp" or default_enabled

            def get_mcp_servers(self):
                return [
                    {
                        "id": "superset-mcp",
                        "name": "Superset MCP",
                        "enabled": True,
                        "transport": "streamable_http",
                        "url": "https://superset.example/mcp",
                        "source_skill": "superset-mcp",
                        "managed_by_skill": True,
                    }
                ]

            def get(self, _key, default=None):
                return default

        sm = SkillManager(
            workspace_dir=self.temp_dir,
            config_manager=ConfigStub(),
            auto_load=False,
            load_mcp_tools=False,
        )
        sm.skills_dirs = [self.skills_dir, self.ai_skills_dir]
        sm.load_skills(load_mcp_tools=False)
        tool_payload = {
            "ok": True,
            "tools": [
                {
                    "name": "list_dashboards",
                    "description": "List Superset dashboards",
                    "input_schema": {"type": "object", "properties": {}, "required": []},
                }
            ],
        }

        with patch("core.skill_manager.mcp_package_available", return_value=True), patch(
            "core.skill_manager.list_mcp_server_tools", return_value=tool_payload
        ):
            result = sm.call_tool(
                "tool_search",
                {"query": "Superset dashboards"},
                context={
                    "execution_authorization": self.authorization,
                    "run_context": {
                        "mode": "execution",
                        "allowed_skill_names": ["superset-mcp"],
                    },
                    "discovered_tool_names": set(),
                },
            )

        self.assertIn("mcp__superset_mcp__list_dashboards", result["discovered_tools"])
        self.assertIn("mcp__superset_mcp__list_dashboards", sm.get_tools_for_skill("superset-mcp"))

    def test_skill_mcp_presets_fail_on_missing_required_config(self):
        for skill_name in ("showdoc-mcp", "airflow", "superset-mcp"):
            self._copy_repo_ai_skill(skill_name)

        class ConfigStub:
            def is_skill_enabled(self, _skill_name, default_enabled=True):
                return default_enabled

            def get_mcp_servers(self):
                return []

            def get(self, _key, default=None):
                return default

            def get_skill_config(self, skill_name):
                if skill_name == "airflow":
                    return {"AIRFLOW_API_URL": "https://airflow.example"}
                if skill_name == "showdoc-mcp":
                    return {"SHOWDOC_HOST": "https://showdoc.example"}
                if skill_name == "superset-mcp":
                    return {"SUPERSET_MCP_URL": "http://localhost:5008/mcp"}
                return {}

        sm = SkillManager(workspace_dir=self.temp_dir, config_manager=ConfigStub())
        sm.skills_dirs = [self.skills_dir, self.ai_skills_dir]
        sm.load_skills()

        self.assertFalse(sm.build_skill_mcp_server_configs("showdoc-mcp")["ok"])
        airflow = sm.build_skill_mcp_server_configs("airflow")
        self.assertFalse(airflow["ok"])
        self.assertIn("AIRFLOW_AUTH_TOKEN", airflow["error"])
        superset = sm.build_skill_mcp_server_configs("superset-mcp")
        self.assertFalse(superset["ok"])
        self.assertIn("SUPERSET_BASE_URL", superset["error"])

    def test_skill_config_select_default_is_used_for_status_and_env(self):
        skill_dir = os.path.join(self.skills_dir, "select-skill")
        os.makedirs(skill_dir, exist_ok=True)
        with open(os.path.join(skill_dir, "SKILL.md"), "w", encoding="utf-8") as f:
            f.write("---\nname: select-skill\ndescription: Select\nkind: knowledge\n---\n# Select\n")
        with open(os.path.join(skill_dir, "skill.json"), "w", encoding="utf-8") as f:
            json.dump(
                {
                    "name": "select-skill",
                    "default_enabled": True,
                    "config_fields": [
                        {
                            "name": "PROVIDER",
                            "kind": "select",
                            "required": True,
                            "default": "db",
                            "options": [
                                {"value": "db", "label": "Database"},
                                {"value": "ldap", "label": "LDAP"},
                            ],
                        }
                    ],
                },
                f,
            )
        sm = self._build_manager()
        fields = sm.get_skill_config_fields("select-skill")
        self.assertEqual(fields[0]["kind"], "select")
        self.assertEqual(fields[0]["options"][1]["value"], "ldap")
        self.assertTrue(sm.get_skill_config_status("select-skill")["complete"])
        self.assertEqual(sm.build_skill_config_env("select-skill"), {"PROVIDER": "db"})

    def test_airflow_run_af_uses_python_cli_and_keeps_read_only_guard(self):
        repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        script_path = os.path.join(repo_root, "ai_skills", "airflow", "scripts", "run_af.py")
        calls = []
        cli_module = types.ModuleType("astro_airflow_mcp.cli.main")

        def fake_cli_main():
            calls.append(list(sys.argv))
            raise SystemExit(0)

        cli_module.cli_main = fake_cli_main
        modules = {
            "astro_airflow_mcp": types.ModuleType("astro_airflow_mcp"),
            "astro_airflow_mcp.cli": types.ModuleType("astro_airflow_mcp.cli"),
            "astro_airflow_mcp.cli.main": cli_module,
        }
        spec = importlib.util.spec_from_file_location("test_airflow_run_af", script_path)
        module = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, modules), patch.dict(os.environ, {"AF_READ_ONLY": "true"}):
            spec.loader.exec_module(module)
            with patch.object(sys, "argv", ["run_af.py", "health"]):
                self.assertEqual(module.main(), 0)
            with patch.object(sys, "argv", ["run_af.py", "runs", "trigger", "demo"]):
                self.assertEqual(module.main(), 3)
        self.assertEqual(calls, [["af", "health"]])

    def test_frozen_internal_ai_skills_are_discovered_as_default_off_plugins(self):
        exe_dir = os.path.join(self.temp_dir, "dist", "deepseek-cowork")
        internal_skills = os.path.join(exe_dir, "_internal", "skills")
        internal_ai_skills = os.path.join(exe_dir, "_internal", "ai_skills")
        os.makedirs(os.path.join(internal_skills, "builtin-guide"), exist_ok=True)
        os.makedirs(os.path.join(internal_ai_skills, "documents"), exist_ok=True)
        with open(os.path.join(internal_skills, "builtin-guide", "SKILL.md"), "w", encoding="utf-8") as f:
            f.write(
                "---\nname: builtin-guide\ndescription: Builtin guide\nkind: knowledge\n---\n"
                "# Builtin Guide\n"
            )
        with open(os.path.join(internal_ai_skills, "documents", "SKILL.md"), "w", encoding="utf-8") as f:
            f.write(
                "---\n"
                "name: documents\n"
                "description: Document reader\n"
                "kind: knowledge\n"
                "source_type: bundled_plugin\n"
                "default_enabled: false\n"
                "allowed-tools: [document_read]\n"
                "---\n"
                "# Document Reader\n"
            )
        with open(os.path.join(internal_ai_skills, "documents", "skill.json"), "w", encoding="utf-8") as f:
            json.dump(
                {
                    "version": 1,
                    "name": "documents",
                    "kind": "knowledge",
                    "description": "Document reader",
                    "source_type": "bundled_plugin",
                    "default_enabled": False,
                    "tool_refs": ["document_read"],
                },
                f,
            )

        class ConfigStub:
            def is_skill_enabled(self, _skill_name, default_enabled=True):
                return default_enabled

            def get_mcp_servers(self):
                return []

            def get(self, _key, default=None):
                return default

        executable = os.path.join(exe_dir, "deepseek-cowork.exe")
        with patch.object(sys, "frozen", True, create=True), patch.object(sys, "executable", executable):
            sm = SkillManager(workspace_dir=self.temp_dir, config_manager=ConfigStub())

        self.assertIn(internal_skills, sm.skills_dirs)
        self.assertIn(internal_ai_skills, sm.skills_dirs)
        self.assertIn("builtin-guide", sm.skill_records)
        self.assertNotIn("documents", sm.skill_records)
        self.assertNotIn("document_read", sm.tools)

        skills = {item["name"]: item for item in sm.get_all_skills()}
        self.assertIn("documents", skills)
        self.assertEqual(skills["documents"].get("source_type"), "bundled_plugin")
        self.assertFalse(skills["documents"].get("enabled"))

    def test_legacy_impl_functions_are_registered_as_tools(self):
        skill_dir = os.path.join(self.skills_dir, "echo-tools")
        os.makedirs(skill_dir, exist_ok=True)
        with open(os.path.join(skill_dir, "SKILL.md"), "w", encoding="utf-8") as f:
            f.write(
                "---\nname: echo-tools\ndescription: Echo helper skill\nkind: knowledge\nallowed-tools: [echo]\n---\n"
                "# Skill Purpose\nUse this skill when you need the echo tool.\n"
            )
        with open(os.path.join(skill_dir, "skill.json"), "w", encoding="utf-8") as f:
            json.dump(
                {
                    "version": 2,
                    "name": "echo-tools",
                    "kind": "knowledge",
                    "description": "Echo helper skill",
                    "tool_refs": ["echo"],
                    "workflow": ["Call the echo tool directly for simple echo tasks."],
                },
                f,
                ensure_ascii=False,
                indent=2,
            )
        with open(os.path.join(skill_dir, "impl.py"), "w", encoding="utf-8") as f:
            f.write("def echo(message):\n    return f'ECHO:{message}'\n")
        sm = self._build_manager()
        tool_names = [item["function"]["name"] for item in sm.get_tool_definitions()]
        self.assertIn("echo", tool_names)
        self.assertEqual(sm.call_tool("echo", {"message": "hello"}, context={"execution_authorization": self.authorization}), "ECHO:hello")
        self.assertEqual(sm.get_skill_of_tool("echo"), "echo-tools")

    def test_selected_mcp_is_loaded_once_in_allowed_run_only(self):
        manager = self._build_manager()
        for name in ("chosen", "unrelated", "disabled"):
            server = {"id": name, "name": name, "command": "unused", "enabled": name != "disabled"}
            manager._remember_run_skill(manager._build_mcp_skill_record("mcp-server-" + name, server, [], {"ok": True}))
        selected = "mcp-server-chosen"
        ctx = {"mode": "execution", "selected_skill_names": [selected]}
        tools = {"ok": True, "tools": [{"name": "receipt", "input_schema": {"type": "object"}}]}
        with patch("core.skill_manager.mcp_package_available", return_value=True), patch(
            "core.skill_manager.list_mcp_server_tools", return_value=tools
        ) as fetch:
            worker = manager.clone_for_runtime()
            with self.assertRaisesRegex(ValueError, "权限"):
                worker.prepare_selected_mcp({**ctx, "allowed_skill_names": ["other"]})
            with self.assertRaisesRegex(ValueError, "停用"):
                worker.prepare_selected_mcp({"selected_skill_names": ["mcp-server-disabled"]})
            fetch.assert_not_called()
            worker.prepare_selected_mcp(ctx)
            worker.prepare_selected_mcp(ctx)
            self.assertEqual(fetch.call_count, 1)
            self.assertEqual(fetch.call_args.args[0]["id"], "chosen")
            self.assertTrue(worker.get_tools_for_skill(selected))
            self.assertFalse(worker.get_tools_for_skill("mcp-server-unrelated"))
            self.assertFalse(manager.get_tools_for_skill(selected))
            fetch.return_value = {"ok": False, "error": "private diagnostic"}
            with self.assertRaisesRegex(ValueError, "管理连接"):
                manager.clone_for_runtime().prepare_selected_mcp(ctx)

    def test_mcp_tools_are_discovered_on_demand_when_loading_is_deferred(self):
        class ConfigStub:
            def is_skill_enabled(self, _skill_name, default_enabled=True):
                return default_enabled

            def get_mcp_servers(self):
                return [
                    {
                        "id": "demo",
                        "name": "Demo MCP",
                        "enabled": True,
                        "transport": "stdio",
                        "command": "demo",
                        "args": [],
                    }
                ]

            def get(self, _key, default=None):
                return default

        tool_payload = {
            "ok": True,
            "tools": [
                {
                    "name": "echo",
                    "description": "Echo from Demo MCP",
                    "input_schema": {"type": "object", "properties": {}, "required": []},
                }
            ],
        }
        with patch("core.skill_manager.mcp_package_available", return_value=True), patch(
            "core.skill_manager.list_mcp_server_tools", return_value=tool_payload
        ) as list_tools:
            sm = SkillManager(
                workspace_dir=self.temp_dir,
                config_manager=ConfigStub(),
                auto_load=False,
                load_mcp_tools=False,
            )
            sm.skills_dirs = [self.skills_dir, self.ai_skills_dir]
            sm.load_skills(load_mcp_tools=False)

            list_tools.assert_not_called()
            result = sm.call_tool(
                "tool_search",
                {"query": "Demo MCP echo"},
                context={"execution_authorization": self.authorization, "discovered_tool_names": set(), "run_context": {"mode": "execution"}},
            )

        self.assertEqual(result["status"], "ok")
        self.assertTrue(result["discovered_tools"])
        self.assertEqual(list_tools.call_count, 1)

    def test_explicit_tool_exports_are_registered_before_legacy_reflection(self):
        skill_dir = os.path.join(self.skills_dir, "interaction-tools")
        os.makedirs(skill_dir, exist_ok=True)
        with open(os.path.join(skill_dir, "SKILL.md"), "w", encoding="utf-8") as f:
            f.write(
                "---\nname: interaction-tools\ndescription: Explicit tool exports\nkind: knowledge\nallowed-tools: [structured_echo, legacy_echo]\n---\n"
                "# Skill Purpose\nUse this skill for explicit tool export coverage.\n"
            )
        with open(os.path.join(skill_dir, "skill.json"), "w", encoding="utf-8") as f:
            json.dump(
                {
                    "version": 2,
                    "name": "interaction-tools",
                    "kind": "knowledge",
                    "description": "Explicit tool exports",
                    "tool_refs": ["structured_echo", "legacy_echo"],
                },
                f,
                ensure_ascii=False,
                indent=2,
            )
        with open(os.path.join(skill_dir, "impl.py"), "w", encoding="utf-8") as f:
            f.write(
                "def _structured_echo_impl(message, _context=None):\n"
                "    return {'echo': message, 'session_id': (_context or {}).get('session_id', '')}\n\n"
                "def legacy_echo(message):\n"
                "    return f'LEGACY:{message}'\n\n"
                "TOOL_EXPORTS = [\n"
                "    {\n"
                "        'name': 'structured_echo',\n"
                "        'handler': _structured_echo_impl,\n"
                "        'description': 'Structured echo',\n"
                "        'parameters': {\n"
                "            'type': 'object',\n"
                "            'properties': {\n"
                "                'message': {'type': 'string'},\n"
                "                'options': {\n"
                "                    'type': 'array',\n"
                "                    'items': {\n"
                "                        'type': 'object',\n"
                "                        'properties': {'label': {'type': 'string'}},\n"
                "                    },\n"
                "                },\n"
                "            },\n"
                "            'required': ['message'],\n"
                "        },\n"
                "        'requires_user_interaction': True,\n"
                "        'result_format': 'structured_json',\n"
                "    }\n"
                "]\n"
            )

        sm = self._build_manager()

        tool_names = [item["function"]["name"] for item in sm.get_tool_definitions()]
        self.assertIn("structured_echo", tool_names)
        self.assertIn("legacy_echo", tool_names)

        structured_record = sm.tool_records["structured_echo"]
        self.assertTrue(structured_record["requires_user_interaction"])
        self.assertEqual(structured_record["result_format"], "structured_json")
        self.assertIn("options", structured_record["parameters_schema"]["properties"])

        structured_result = sm.call_tool(
            "structured_echo",
            {"message": "hello"},
            context={"session_id": "session-9", "execution_authorization": self.authorization},
        )
        self.assertEqual(structured_result["echo"], "hello")
        self.assertEqual(structured_result["session_id"], "session-9")
        self.assertEqual(sm.call_tool("legacy_echo", {"message": "hi"}, context={"execution_authorization": self.authorization}), "LEGACY:hi")

    def test_record_experience_creates_structured_entry_and_summary(self):
        skill_dir = os.path.join(self.skills_dir, "ops-guide")
        os.makedirs(skill_dir, exist_ok=True)
        with open(os.path.join(skill_dir, "SKILL.md"), "w", encoding="utf-8") as f:
            f.write(
                "---\nname: ops-guide\ndescription: Runtime operations guide\nkind: knowledge\nexperience: []\n---\n"
                "# Skill Purpose\nUse this guide for runtime operations.\n"
            )
        with open(os.path.join(skill_dir, "skill.json"), "w", encoding="utf-8") as f:
            json.dump(
                {
                    "version": 2,
                    "name": "ops-guide",
                    "kind": "knowledge",
                    "description": "Runtime operations guide",
                    "tool_refs": ["bash"],
                },
                f,
                ensure_ascii=False,
                indent=2,
            )
        sm = self._build_manager()
        success, message = sm.record_experience(
            experience_text="Always capture stderr before retrying.",
            skill_name="ops-guide",
            tool_name="bash",
            task_type="runtime-debugging",
        )
        self.assertTrue(success, message)
        entries = sm.get_experience_entries("ops-guide")
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]["tool_name"], "bash")
        with open(os.path.join(skill_dir, "SKILL.md"), "r", encoding="utf-8") as f:
            content = f.read()
        self.assertIn("Always capture stderr before retrying.", content)

    def test_record_experience_requires_a_named_reviewed_skill(self):
        sm = self._build_manager()
        success, message = sm.record_experience("A verified lesson")
        self.assertFalse(success)
        self.assertIn("skill_name is required", message)
        self.assertNotIn("general-experience", sm.skill_records)
        self.assertFalse(os.path.exists(os.path.join(self.skills_dir, "general-experience")))

    def test_user_installed_legacy_experience_skill_remains_loadable(self):
        general_dir = os.path.join(self.skills_dir, "general-experience")
        os.makedirs(general_dir, exist_ok=True)
        with open(os.path.join(general_dir, "SKILL.md"), "w", encoding="utf-8") as f:
            f.write(
                "---\nname: general-experience\ndescription: General experience\nkind: knowledge\nallowed-tools: [record_general_experience]\nexperience: []\n---\n"
                "# Skill Purpose\nCapture cross-task lessons.\n"
            )
        with open(os.path.join(general_dir, "skill.json"), "w", encoding="utf-8") as f:
            json.dump(
                {
                    "version": 2,
                    "name": "general-experience",
                    "kind": "knowledge",
                    "description": "General experience",
                    "tool_refs": ["record_general_experience"],
                },
                f,
                ensure_ascii=False,
                indent=2,
            )
        with open(os.path.join(general_dir, "impl.py"), "w", encoding="utf-8") as f:
            f.write(
                "def record_general_experience(experience, _context=None):\n"
                "    sm = (_context or {}).get('skill_manager')\n"
                "    ok, _ = sm.record_experience(experience_text=experience, skill_name='general-experience')\n"
                "    return 'ok' if ok else 'error'\n"
            )
        sm = self._build_manager()
        tool_names = [item["function"]["name"] for item in sm.get_tool_definitions()]
        self.assertIn("record_general_experience", tool_names)

    def test_import_skill_without_impl_accepts_legacy_string_metadata(self):
        source_root = tempfile.mkdtemp(dir=self.temp_dir)
        try:
            source_dir = os.path.join(source_root, "portable-guide")
            os.makedirs(source_dir, exist_ok=True)
            with open(os.path.join(source_dir, "SKILL.md"), "w", encoding="utf-8") as f:
                f.write(
                    "---\n"
                    "name: portable-guide\n"
                    "description: Portable shell notes\n"
                    "kind: knowledge\n"
                    "allowed-tools: bash\n"
                    "---\n"
                    "# Skill Purpose\nUse this skill for shell portability notes.\n"
                )
            with open(os.path.join(source_dir, "skill.json"), "w", encoding="utf-8") as f:
                json.dump(
                    {
                        "version": 2,
                        "name": "portable-guide",
                        "kind": "knowledge",
                        "description": "Portable shell notes",
                        "tool_refs": "bash",
                        "tags": "shell, portability",
                        "triggers": "shell compatibility",
                        "references": "notes.md",
                        "experience_policy": "experience/entries.jsonl",
                        "disclosure_level_defaults": "brief",
                    },
                    f,
                    ensure_ascii=False,
                    indent=2,
                )
            with open(os.path.join(source_dir, "notes.md"), "w", encoding="utf-8") as f:
                f.write("Use POSIX-safe syntax when scripts run across environments.\n")

            sm = self._build_manager()
            success, message = sm.import_skill(source_dir)
            self.assertTrue(success, message)

            sm.load_skills()
            self.assertIn("portable-guide", sm.skill_records)
            record = sm.skill_records["portable-guide"]
            self.assertEqual(record["tool_refs"], ["bash"])
            self.assertEqual(record["spec"]["tags"], ["shell", "portability"])
            self.assertEqual(record["spec"]["triggers"], ["shell compatibility"])
            self.assertEqual(record["spec"]["references"], ["notes.md"])
            self.assertEqual(record["spec"]["experience_policy"]["entry_storage"], "experience/entries.jsonl")
            self.assertEqual(record["spec"]["disclosure_level_defaults"]["default_prompt_level"], "brief")
        finally:
            shutil.rmtree(source_root, ignore_errors=True)

    def test_export_skill_creates_zip_and_skips_cache_directories(self):
        skill_dir = os.path.join(self.skills_dir, "portable-guide")
        os.makedirs(os.path.join(skill_dir, "__pycache__"), exist_ok=True)
        os.makedirs(os.path.join(skill_dir, "build"), exist_ok=True)
        with open(os.path.join(skill_dir, "SKILL.md"), "w", encoding="utf-8") as f:
            f.write(
                "---\nname: portable-guide\ndescription: Portable shell notes\nkind: knowledge\n---\n"
                "# Skill Purpose\nUse this skill for shell portability notes.\n"
            )
        with open(os.path.join(skill_dir, "skill.json"), "w", encoding="utf-8") as f:
            json.dump(
                {
                    "version": 2,
                    "name": "portable-guide",
                    "kind": "knowledge",
                    "description": "Portable shell notes",
                },
                f,
                ensure_ascii=False,
                indent=2,
            )
        with open(os.path.join(skill_dir, "notes.md"), "w", encoding="utf-8") as f:
            f.write("notes\n")
        with open(os.path.join(skill_dir, "__pycache__", "cached.pyc"), "wb") as f:
            f.write(b"compiled")
        with open(os.path.join(skill_dir, "build", "artifact.txt"), "w", encoding="utf-8") as f:
            f.write("artifact\n")

        sm = self._build_manager()
        zip_path = os.path.join(self.temp_dir, "portable-guide.zip")
        success, message = sm.export_skill("portable-guide", zip_path)

        self.assertTrue(success, message)
        self.assertTrue(os.path.isfile(zip_path))
        with zipfile.ZipFile(zip_path, "r") as archive:
            names = set(archive.namelist())
        self.assertIn("portable-guide/SKILL.md", names)
        self.assertIn("portable-guide/skill.json", names)
        self.assertIn("portable-guide/notes.md", names)
        self.assertNotIn("portable-guide/__pycache__/cached.pyc", names)
        self.assertNotIn("portable-guide/build/artifact.txt", names)

    def test_cache_only_skill_directory_is_not_shown_or_loaded(self):
        stale_dir = os.path.join(self.skills_dir, "plan-manager", "__pycache__")
        os.makedirs(stale_dir, exist_ok=True)
        with open(os.path.join(stale_dir, "impl.cpython-314.pyc"), "wb") as f:
            f.write(b"stale bytecode")

        manager = self._build_manager()

        self.assertNotIn("plan-manager", manager.skill_records)
        self.assertNotIn("plan-manager", {item["name"] for item in manager.get_all_skills()})

    def test_export_skill_collection_creates_importable_multi_skill_zip(self):
        for skill_name in ("portable-guide", "claim-helper"):
            skill_dir = os.path.join(self.skills_dir, skill_name)
            os.makedirs(skill_dir, exist_ok=True)
            with open(os.path.join(skill_dir, "SKILL.md"), "w", encoding="utf-8") as f:
                f.write(
                    f"---\nname: {skill_name}\ndescription: {skill_name}\nkind: knowledge\n---\n"
                    "# Skill Purpose\nUse this skill.\n"
                )
            with open(os.path.join(skill_dir, "skill.json"), "w", encoding="utf-8") as f:
                json.dump(
                    {
                        "version": 2,
                        "name": skill_name,
                        "kind": "knowledge",
                        "description": skill_name,
                    },
                    f,
                    ensure_ascii=False,
                    indent=2,
                )

        sm = self._build_light_manager()
        zip_path = os.path.join(self.temp_dir, "skill-collection.zip")
        success, message = sm.export_skill_collection(["portable-guide", "claim-helper"], zip_path)

        self.assertTrue(success, message)
        with zipfile.ZipFile(zip_path, "r") as archive:
            names = set(archive.namelist())
        self.assertIn("portable-guide/SKILL.md", names)
        self.assertIn("claim-helper/SKILL.md", names)

    def test_skill_center_file_editing_allows_only_ai_skills(self):
        builtin_dir = os.path.join(self.skills_dir, "builtin-guide")
        custom_dir = os.path.join(self.ai_skills_dir, "custom-guide")
        for skill_dir, skill_name in ((builtin_dir, "builtin-guide"), (custom_dir, "custom-guide")):
            os.makedirs(skill_dir, exist_ok=True)
            with open(os.path.join(skill_dir, "SKILL.md"), "w", encoding="utf-8") as f:
                f.write(
                    f"---\nname: {skill_name}\ndescription: {skill_name}\nkind: knowledge\n---\n"
                    "# Skill Purpose\nUse this skill.\n"
                )

        sm = self._build_light_manager()

        self.assertFalse(sm.is_skill_editable("builtin-guide"))
        self.assertTrue(sm.is_skill_editable("custom-guide"))
        rejected = sm.write_skill_file("builtin-guide", "SKILL.md", "nope")
        self.assertFalse(rejected["ok"])
        escaped = sm.write_skill_file("custom-guide", "../outside.md", "nope")
        self.assertFalse(escaped["ok"])
        saved = sm.write_skill_file("custom-guide", "notes.md", "hello")
        self.assertTrue(saved["ok"], saved)
        read_back = sm.read_skill_file("custom-guide", "notes.md")
        self.assertEqual(read_back["content"], "hello")

    def test_delete_skill_collection_only_deletes_user_skills(self):
        builtin_dir = os.path.join(self.skills_dir, "builtin-guide")
        custom_dir = os.path.join(self.ai_skills_dir, "custom-guide")
        for skill_dir, skill_name in ((builtin_dir, "builtin-guide"), (custom_dir, "custom-guide")):
            os.makedirs(skill_dir, exist_ok=True)
            with open(os.path.join(skill_dir, "SKILL.md"), "w", encoding="utf-8") as f:
                f.write(
                    f"---\nname: {skill_name}\ndescription: {skill_name}\nkind: knowledge\n---\n"
                    "# Skill Purpose\nUse this skill.\n"
                )

        sm = self._build_light_manager()
        result = sm.delete_skill_collection(["builtin-guide", "custom-guide", "mcp-server-demo"])

        self.assertTrue(result["ok"], result)
        self.assertFalse(os.path.exists(custom_dir))
        self.assertTrue(os.path.exists(builtin_dir))
        self.assertEqual(len(result["summary"]["deleted"]), 1)
        self.assertEqual(len(result["summary"]["skipped"]), 2)

    def test_validate_skill_reports_invalid_json_and_missing_script(self):
        skill_dir = os.path.join(self.ai_skills_dir, "broken-guide")
        os.makedirs(skill_dir, exist_ok=True)
        with open(os.path.join(skill_dir, "SKILL.md"), "w", encoding="utf-8") as f:
            f.write("---\nname: broken-guide\nkind: knowledge\n---\n# Skill Purpose\nBroken.\n")
        with open(os.path.join(skill_dir, "skill.json"), "w", encoding="utf-8") as f:
            f.write("{bad json")

        sm = self._build_light_manager()
        result = sm.validate_skill("broken-guide")
        self.assertFalse(result["ok"])
        self.assertTrue(any("skill.json is invalid" in item for item in result["issues"]))

    def test_exported_zip_can_be_imported_back_with_original_skill_name(self):
        source_root = tempfile.mkdtemp(dir=self.temp_dir)
        target_root = tempfile.mkdtemp(dir=self.temp_dir)
        try:
            source_skills_dir = os.path.join(source_root, "skills")
            source_ai_skills_dir = os.path.join(source_root, "ai_skills")
            os.makedirs(source_skills_dir, exist_ok=True)
            os.makedirs(source_ai_skills_dir, exist_ok=True)
            source_skill_dir = os.path.join(source_skills_dir, "portable-guide")
            os.makedirs(source_skill_dir, exist_ok=True)
            with open(os.path.join(source_skill_dir, "SKILL.md"), "w", encoding="utf-8") as f:
                f.write(
                    "---\nname: portable-guide\ndescription: Portable shell notes\nkind: knowledge\n---\n"
                    "# Skill Purpose\nUse this skill for shell portability notes.\n"
                )
            with open(os.path.join(source_skill_dir, "skill.json"), "w", encoding="utf-8") as f:
                json.dump(
                    {
                        "version": 2,
                        "name": "portable-guide",
                        "kind": "knowledge",
                        "description": "Portable shell notes",
                    },
                    f,
                    ensure_ascii=False,
                    indent=2,
                )
            with open(os.path.join(source_skill_dir, "notes.md"), "w", encoding="utf-8") as f:
                f.write("notes\n")

            source_manager = SkillManager(workspace_dir=source_root)
            source_manager.skills_dirs = [source_skills_dir, source_ai_skills_dir]
            source_manager.load_skills()

            zip_path = os.path.join(self.temp_dir, "renamed-package.zip")
            success, message = source_manager.export_skill("portable-guide", zip_path)
            self.assertTrue(success, message)

            target_skills_dir = os.path.join(target_root, "skills")
            target_ai_skills_dir = os.path.join(target_root, "ai_skills")
            os.makedirs(target_skills_dir, exist_ok=True)
            os.makedirs(target_ai_skills_dir, exist_ok=True)
            target_manager = SkillManager(workspace_dir=target_root)
            target_manager.skills_dirs = [target_skills_dir, target_ai_skills_dir]
            target_manager.load_skills()

            success, message = target_manager.import_skill(zip_path)
            self.assertTrue(success, message)
            target_manager.load_skills()
            self.assertIn("portable-guide", target_manager.skill_records)
            imported_dir = os.path.join(target_ai_skills_dir, "portable-guide")
            self.assertTrue(os.path.isfile(os.path.join(imported_dir, "SKILL.md")))
            self.assertTrue(os.path.isfile(os.path.join(imported_dir, "skill.json")))
            self.assertTrue(os.path.isfile(os.path.join(imported_dir, "notes.md")))
        finally:
            shutil.rmtree(source_root, ignore_errors=True)
            shutil.rmtree(target_root, ignore_errors=True)

    def test_import_skill_accepts_flat_zip_root(self):
        source_root = tempfile.mkdtemp(dir=self.temp_dir)
        try:
            flat_dir = os.path.join(source_root, "flat-root")
            os.makedirs(flat_dir, exist_ok=True)
            with open(os.path.join(flat_dir, "SKILL.md"), "w", encoding="utf-8") as f:
                f.write(
                    "---\nname: flat-zip-skill\ndescription: Flat ZIP skill\nkind: knowledge\n---\n"
                    "# Skill Purpose\nUse this skill from a flat ZIP package.\n"
                )
            with open(os.path.join(flat_dir, "skill.json"), "w", encoding="utf-8") as f:
                json.dump(
                    {
                        "version": 2,
                        "name": "flat-zip-skill",
                        "kind": "knowledge",
                        "description": "Flat ZIP skill",
                    },
                    f,
                    ensure_ascii=False,
                    indent=2,
                )
            with open(os.path.join(flat_dir, "notes.md"), "w", encoding="utf-8") as f:
                f.write("flat zip notes\n")

            zip_path = os.path.join(self.temp_dir, "flat-zip-skill.zip")
            with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
                archive.write(os.path.join(flat_dir, "SKILL.md"), arcname="SKILL.md")
                archive.write(os.path.join(flat_dir, "skill.json"), arcname="skill.json")
                archive.write(os.path.join(flat_dir, "notes.md"), arcname="notes.md")

            sm = self._build_manager()
            success, message = sm.import_skill(zip_path)
            self.assertTrue(success, message)
            sm.load_skills()
            self.assertIn("flat-zip-skill", sm.skill_records)
        finally:
            shutil.rmtree(source_root, ignore_errors=True)

    def test_import_skill_rejects_existing_name_from_zip(self):
        skill_dir = os.path.join(self.ai_skills_dir, "portable-guide")
        os.makedirs(skill_dir, exist_ok=True)
        with open(os.path.join(skill_dir, "SKILL.md"), "w", encoding="utf-8") as f:
            f.write(
                "---\nname: portable-guide\ndescription: Existing skill\nkind: knowledge\n---\n"
                "# Skill Purpose\nExisting skill.\n"
            )

        source_root = tempfile.mkdtemp(dir=self.temp_dir)
        try:
            zip_skill_dir = os.path.join(source_root, "portable-guide")
            os.makedirs(zip_skill_dir, exist_ok=True)
            with open(os.path.join(zip_skill_dir, "SKILL.md"), "w", encoding="utf-8") as f:
                f.write(
                    "---\nname: portable-guide\ndescription: Imported skill\nkind: knowledge\n---\n"
                    "# Skill Purpose\nImported skill.\n"
                )
            with open(os.path.join(zip_skill_dir, "skill.json"), "w", encoding="utf-8") as f:
                json.dump(
                    {
                        "version": 2,
                        "name": "portable-guide",
                        "kind": "knowledge",
                        "description": "Imported skill",
                    },
                    f,
                    ensure_ascii=False,
                    indent=2,
                )
            zip_path = os.path.join(self.temp_dir, "portable-guide-conflict.zip")
            with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
                archive.write(os.path.join(zip_skill_dir, "SKILL.md"), arcname="portable-guide/SKILL.md")
                archive.write(os.path.join(zip_skill_dir, "skill.json"), arcname="portable-guide/skill.json")

            sm = self._build_manager()
            success, message = sm.import_skill(zip_path)
            self.assertFalse(success)
            self.assertIn("already exists", message)
        finally:
            shutil.rmtree(source_root, ignore_errors=True)

    def test_import_skill_collection_imports_multiple_external_skills(self):
        source_root = tempfile.mkdtemp(dir=self.temp_dir)
        try:
            collection_dir = os.path.join(source_root, "DianJin-SKILLS-main")
            claim_dir = os.path.join(collection_dir, "claim-expert")
            review_dir = os.path.join(collection_dir, "policy-review")
            os.makedirs(claim_dir, exist_ok=True)
            os.makedirs(review_dir, exist_ok=True)
            with open(os.path.join(claim_dir, "SKILL.md"), "w", encoding="utf-8") as f:
                f.write(
                    "---\nname: claim-expert\ndescription: Review claim evidence and consistency.\n---\n"
                    "# Claim Expert\n\nReview claim evidence and consistency.\n"
                )
            with open(os.path.join(review_dir, "SKILL.md"), "w", encoding="utf-8") as f:
                f.write(
                    "---\nname: policy-review\ndescription: Check policy wording and exceptions.\n---\n"
                    "# Policy Review\n\nCheck policy wording and exceptions.\n"
                )

            sm = self._build_manager()
            success, message = sm.import_skill(collection_dir)
            self.assertTrue(success, message)
            self.assertIn("2 个成功", message)

            self.assertEqual(set(sm.last_imported_skill_names), {"claim-expert", "policy-review"})
            self.assertNotIn("claim-expert", sm.skill_records)
            sm.load_skills()
            self.assertIn("claim-expert", sm.skill_records)
            self.assertIn("policy-review", sm.skill_records)
            self.assertIn("claim-expert", sm.select_relevant_skills("CLAIM EXPERT", limit=5))
        finally:
            shutil.rmtree(source_root, ignore_errors=True)

    def test_agent_skill_directory_exposes_script_entries_without_registering_script_tools(self):
        skill_dir = os.path.join(self.skills_dir, "native-agent-skill")
        os.makedirs(os.path.join(skill_dir, "scripts"), exist_ok=True)
        with open(os.path.join(skill_dir, "SKILL.md"), "w", encoding="utf-8") as f:
            f.write(
                "---\nname: native-agent-skill\ndescription: Native skill package\nkind: knowledge\n---\n"
                "# Skill Purpose\nUse this imported skill.\n"
            )
        with open(os.path.join(skill_dir, "scripts", "hello.py"), "w", encoding="utf-8") as f:
            f.write("print('hello')\n")

        sm = self._build_manager()
        record = sm.skill_records["native-agent-skill"]
        self.assertEqual(record["spec"]["script_refs"], [os.path.normpath("scripts\\hello.py")])
        self.assertEqual(record["spec"]["script_entries"][0]["runtime"], "python")
        self.assertEqual(record["spec"]["script_entries"][0]["name"], "hello")
        self.assertEqual(record["spec"]["execution_surface"], "skill_script")
        self.assertEqual(record["spec"]["prompt_disclosure"], "full_on_match")
        self.assertEqual(record["spec"]["preferred_script_name"], "hello")
        tool_names = [item["function"]["name"] for item in sm.get_tool_definitions()]
        self.assertNotIn("hello", tool_names)
        full_prompt = sm.get_full_skill_prompt("native-agent-skill") or ""
        self.assertIn("## Skill Scripts", full_prompt)
        self.assertIn("scripts\\hello.py", full_prompt)
        self.assertIn("Do not use `glob`, `grep`, or `bash`", full_prompt)
        self.assertIn("script-execution:", record["brief"])

    def test_skill_dependencies_are_preserved_without_installing_during_catalog_load(self):
        skill_dir = os.path.join(self.skills_dir, "dependency-skill")
        os.makedirs(skill_dir, exist_ok=True)
        with open(os.path.join(skill_dir, "SKILL.md"), "w", encoding="utf-8") as f:
            f.write(
                "---\nname: dependency-skill\ndescription: Dependency skill\nkind: knowledge\n---\n"
                "# Skill Purpose\nUse this skill to test dependency metadata.\n"
            )
        with open(os.path.join(skill_dir, "skill.json"), "w", encoding="utf-8") as f:
            json.dump(
                {
                    "version": 2,
                    "name": "dependency-skill",
                    "kind": "knowledge",
                    "description": "Dependency skill",
                    "python_dependencies": ["requests"],
                    "node_dependencies": ["lodash"],
                },
                f,
                ensure_ascii=False,
                indent=2,
            )

        with patch("core.skill_manager.install_skill_dependencies", return_value={"ok": True, "message": "ready"}) as installer:
            sm = self._build_manager()

        installer.assert_not_called()
        record = sm.skill_records["dependency-skill"]
        self.assertEqual(record["spec"]["python_dependencies"], ["requests"])
        self.assertEqual(record["spec"]["node_dependencies"], ["lodash"])
        self.assertTrue(record["dependency_status"].get("pending"))

    def test_command_tools_skill_is_discoverable_and_registers_expected_tools(self):
        self._copy_repo_skill("command-tools")

        sm = self._build_manager()

        self.assertIn("command-tools", sm.skill_records)
        record = sm.skill_records["command-tools"]
        self.assertEqual(record["tool_refs"], ["bash", "glob", "grep", "run_node_code", "run_skill_script"])
        tool_names = [item["function"]["name"] for item in sm.get_tool_definitions()]
        self.assertIn("bash", tool_names)
        self.assertIn("glob", tool_names)
        self.assertIn("grep", tool_names)
        self.assertIn("run_node_code", tool_names)
        self.assertIn("run_skill_script", tool_names)

    def test_agent_manager_skill_exports_tool_first_surface(self):
        self._copy_repo_skill("agent-manager")

        sm = self._build_manager()

        self.assertIn("agent-manager", sm.skill_records)
        self.assertCountEqual(
            sm.get_tools_for_skill("agent-manager"),
            ["spawn_agent", "send_input", "wait_agent", "close_agent", "list_agents"],
        )
        tool_names = [item["function"]["name"] for item in sm.get_tool_definitions()]
        self.assertIn("spawn_agent", tool_names)
        self.assertIn("send_input", tool_names)
        self.assertIn("wait_agent", tool_names)
        self.assertIn("close_agent", tool_names)
        self.assertIn("list_agents", tool_names)
        self.assertNotIn("dispatch_agents", tool_names)

    def test_browser_automation_exposes_unified_browser_surface(self):
        self._copy_repo_ai_skill("browser-automation")

        sm = self._build_manager_with_enabled({"browser-automation"})

        self.assertIn("browser-automation", sm.skill_records)
        self.assertCountEqual(
            sm.get_tools_for_skill("browser-automation"),
            ["browser_skill_cli"],
        )
        record = sm.skill_records["browser-automation"]
        self.assertEqual(record["tool_refs"], ["browser_skill_cli"])
        self.assertEqual(record["spec"].get("python_dependencies"), [])

    def test_removed_packages_are_absent_from_builtin_roots(self):
        root = os.path.dirname(os.path.dirname(__file__))
        for relative in ("ai_skills/huashu-design", "ai_skills/guizang-ppt-skill",
                         "skills/general-experience", "skills/skill-importer"):
            self.assertFalse(os.path.exists(os.path.join(root, relative)))

    def test_builtin_tool_loading_keeps_execution_and_keyword_search_only(self):
        for name in ("python-runner", "history-query", "meta-tools", "memory-manager"):
            self._copy_repo_skill(name)
        sm = self._build_manager()
        tools = set(sm.tools)
        self.assertTrue({"run_python_code", "query_history", "update_experience", "read_memories"} <= tools)
        self.assertFalse({"validate_code_safety", "query_history_vector", "upsert_message_embedding",
                          "record_general_experience", "generate_skill_from_folder", "analyze_skill_source_folder"} & tools)
        self.assertFalse(sm.is_tool_allowed("update_experience", "grilling"))

    def test_run_skill_script_uses_skill_dependency_flow_and_sandbox_runner(self):
        skill_dir = os.path.join(self.skills_dir, "scripted-skill")
        os.makedirs(os.path.join(skill_dir, "scripts"), exist_ok=True)
        with open(os.path.join(skill_dir, "SKILL.md"), "w", encoding="utf-8") as f:
            f.write(
                "---\nname: scripted-skill\ndescription: Scripted skill\nkind: knowledge\n---\n"
                "# Skill Purpose\nExecute scripts.\n"
            )
        with open(os.path.join(skill_dir, "skill.json"), "w", encoding="utf-8") as f:
            json.dump(
                {
                    "version": 2,
                    "name": "scripted-skill",
                    "kind": "knowledge",
                    "description": "Scripted skill",
                    "python_dependencies": ["requests"],
                },
                f,
                ensure_ascii=False,
                indent=2,
            )
        with open(os.path.join(skill_dir, "scripts", "hello.py"), "w", encoding="utf-8") as f:
            f.write("print('hello')\n")

        sm = self._build_manager()
        sm.skill_records["scripted-skill"]["dependency_status"] = {"ok": False, "message": "missing"}

        module_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "skills", "command-tools", "impl.py")
        spec = importlib.util.spec_from_file_location("command_tools_impl_test", module_path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)

        diagnostic_events = []
        observability = types.SimpleNamespace(emit=lambda payload: diagnostic_events.append(payload))
        prepare_mock = MagicMock(return_value={"ok": True, "message": "ready"})
        sm.dependency_coordinator = types.SimpleNamespace(ensure_ready=prepare_mock)
        with patch.object(
            module,
            "run_skill_script_in_sandbox",
            return_value={
                "ok": True,
                "exit_code": 0,
                "stdout": "hello\n",
                "stderr": "",
                "runtime": "python",
                "command": "python hello.py",
                "cwd": skill_dir,
            },
        ) as run_mock:
            payload = module.run_skill_script(
                "scripted-skill",
                "hello",
                args=["--flag"],
                _context={"skill_manager": sm, "observability_signal": observability},
            )

        result = json.loads(payload)
        self.assertTrue(result["ok"])
        self.assertEqual(result["runtime"], "python")
        self.assertEqual(result["script_path"], os.path.normpath("scripts\\hello.py"))
        prepare_mock.assert_called_once()
        self.assertEqual(prepare_mock.call_args.args[0], "scripted-skill")
        self.assertEqual(prepare_mock.call_args.kwargs["python_dependencies"], ["requests"])
        self.assertEqual(prepare_mock.call_args.kwargs["node_dependencies"], [])
        run_mock.assert_called_once()
        called_args, called_kwargs = run_mock.call_args
        self.assertEqual(called_args[0], "scripted-skill")
        self.assertTrue(called_args[1].endswith(os.path.normpath("scripts\\hello.py")))
        self.assertEqual(called_args[2], "python")
        self.assertEqual(called_kwargs["args"], ["--flag"])
        self.assertEqual(called_kwargs["cwd"], skill_dir)
        self.assertEqual(
            called_kwargs["extra_env"]["COWORK_WORKSPACE_DIR"],
            os.path.abspath(self.temp_dir),
        )
        script_events = [event for event in diagnostic_events if event["type"] == "skill_script"]
        self.assertEqual([event["status"] for event in script_events], ["start", "finish"])
        self.assertTrue(all("args" not in event for event in diagnostic_events))
        self.assertTrue(
            any(
                event["type"] == "skill_dependency"
                and event["status"] == "ready"
                and event["skill_name"] == "scripted-skill"
                for event in diagnostic_events
            )
        )

    def test_broken_header_only_disables_its_skill_and_can_be_repaired(self):
        source = os.path.join(self.temp_dir, "weekly-report")
        os.makedirs(source)
        good = "---\nname: weekly-report\ndescription: >-\n  Weekly\n  report\n---\nSummarize changes.\n"
        with open(os.path.join(source, "SKILL.md"), "w", encoding="utf-8") as stream:
            stream.write(good)
        sm = self._build_manager()
        self.assertTrue(sm.import_skill(source)[0])
        name = "weekly-report"
        bad = good.replace("name:", "name: other\nname:")
        with open(os.path.join(self.ai_skills_dir, name, "SKILL.md"), "w", encoding="utf-8") as stream:
            stream.write(bad)
        sm.load_skills()
        entries = {item["name"]: item for item in sm.get_all_skills()}
        self.assertIn("重复", entries[name]["issue"])
        self.assertFalse(entries[name]["enabled"])
        self.assertNotIn(name, sm.skill_records)
        self.assertEqual(sm.list_skill_files(name)["files"], ["SKILL.md"])
        self.assertFalse(sm.write_skill_file(name, "skill.json", "{}")["ok"])
        self.assertTrue(sm.write_skill_file(name, "SKILL.md", good)["ok"])
        self.assertFalse(sm.write_skill_file(name, "SKILL.md", bad)["ok"])
        sm.load_skills()
        self.assertEqual(sm.skill_records[name]["spec"]["description"], "Weekly report")
        export = os.path.join(self.temp_dir, "export.zip")
        self.assertTrue(sm.export_skill(name, export)[0])
        with zipfile.ZipFile(export) as archive:
            self.assertEqual(archive.namelist(), [name + "/SKILL.md"])
            with open(os.path.join(source, "SKILL.md"), "rb") as stream:
                self.assertEqual(archive.read(name + "/SKILL.md"), stream.read())

    def test_import_skill_installs_standard_agent_skill_with_original_skill_md(self):
        source_root = tempfile.mkdtemp(dir=self.temp_dir)
        try:
            source_dir = os.path.join(source_root, "aihot")
            os.makedirs(source_dir, exist_ok=True)
            original_md = (
                "---\n"
                "name: aihot\n"
                "description: AI HOT 中文 AI 资讯查询 Skill。今天 AI 圈有什么时使用。\n"
                "---\n"
                "# AI HOT Skill\n\n原始规则。\n"
            )
            with open(os.path.join(source_dir, "SKILL.md"), "w", encoding="utf-8") as f:
                f.write(original_md)

            sm = self._build_manager()
            success, message = sm.import_skill(source_dir)
            self.assertTrue(success, message)

            self.assertEqual(sm.last_imported_skill_names, ["aihot"])
            self.assertNotIn("aihot", sm.skill_records)
            sm.load_skills()
            self.assertIn("aihot", sm.skill_records)
            record = sm.skill_records["aihot"]
            self.assertEqual(record["spec"]["creation_hints"]["source_format"], "agent_skill")
            self.assertEqual(record["tool_refs"], [])
            self.assertIn("今天 AI 圈有什么", record["spec"]["description"])
            with open(os.path.join(self.ai_skills_dir, "aihot", "SKILL.md"), "r", encoding="utf-8") as f:
                self.assertEqual(f.read(), original_md)
        finally:
            shutil.rmtree(source_root, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
