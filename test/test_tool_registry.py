import json
import importlib.util
import os
import shutil
import sys
import tempfile
import threading
import unittest
from unittest.mock import MagicMock, patch

sys.path.append(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from core.clarify_mode import RUN_MODE_EXECUTION, RUN_MODE_GRILLING
from core.skill_manager import SkillManager
from core.tool_registry import (
    TOOL_SOURCE_CORE_BUILTIN,
    TOOL_SOURCE_OPTIONAL,
    ToolRegistry,
)


class TestToolRegistry(unittest.TestCase):
    def test_grilling_exposes_only_read_only_parallel_search_and_interaction_tools(self):
        registry = ToolRegistry()
        noop = lambda **_kwargs: None
        registry.register(
            "text_file_read",
            noop,
            "Read a workspace file",
            {"type": "object", "properties": {}},
            read_only=True,
        )
        registry.register(
            "apply_patch",
            noop,
            "Apply a workspace patch",
            {"type": "object", "properties": {}},
            read_only=False,
        )
        registry.register(
            "parallel_tools",
            noop,
            "Parallel reads",
            {"type": "object", "properties": {}},
            read_only=True,
            always_load=True,
        )
        registry.register(
            "tool_search",
            noop,
            "Search tools",
            {"type": "object", "properties": {}},
            read_only=True,
            always_load=True,
        )
        registry.register(
            "request_user_input",
            noop,
            "Ask user",
            {"type": "object", "properties": {}},
            always_load=True,
        )
        registry.register(
            "list_agents",
            noop,
            "List agents",
            {"type": "object", "properties": {}},
            read_only=True,
            always_load=True,
        )

        visible = {
            item["function"]["name"]
            for item in registry.definitions(
                RUN_MODE_GRILLING,
                discovered_tool_names={"text_file_read", "apply_patch"},
            )
        }
        self.assertTrue(
            {"text_file_read", "parallel_tools", "tool_search", "request_user_input"}.issubset(visible)
        )
        self.assertNotIn("apply_patch", visible)
        self.assertNotIn("list_agents", visible)
        self.assertNotIn(
            "apply_patch",
            {
                item["name"]
                for item in registry.search("apply patch", run_mode=RUN_MODE_GRILLING)
            },
        )
        self.assertEqual(
            registry.search("workspace file", run_mode=RUN_MODE_GRILLING)[0]["name"],
            "text_file_read",
        )

    def test_mode_filtering_and_deferred_discovery(self):
        registry = ToolRegistry()

        def text_file_read(path):
            return path

        def apply_patch(patch):
            return patch

        registry.register(
            "text_file_read",
            text_file_read,
            "Read a workspace file",
            {"type": "object", "properties": {}, "required": []},
        )
        registry.register(
            "apply_patch",
            apply_patch,
            "Apply a workspace patch",
            {"type": "object", "properties": {}, "required": []},
        )

        execution_initial = [
            item["function"]["name"]
            for item in registry.definitions(RUN_MODE_EXECUTION, discovered_tool_names=set())
        ]
        self.assertNotIn("text_file_read", execution_initial)
        self.assertNotIn("apply_patch", execution_initial)

        matches = registry.search("apply patch", run_mode=RUN_MODE_EXECUTION)
        self.assertEqual(matches[0]["name"], "apply_patch")
        execution_after_search = [
            item["function"]["name"]
            for item in registry.definitions(
                RUN_MODE_EXECUTION,
                discovered_tool_names={"apply_patch"},
            )
        ]
        self.assertIn("apply_patch", execution_after_search)
        legacy_matches = registry.search("apply patch", run_mode="clarifying")
        self.assertEqual(legacy_matches[0]["name"], "apply_patch")

    def test_alias_resolution(self):
        registry = ToolRegistry()

        def text_file_read(path):
            return path

        registry.register(
            "text_file_read",
            text_file_read,
            "Read a workspace file",
            {"type": "object", "properties": {}, "required": []},
            aliases=["open_file"],
        )

        self.assertEqual(registry.resolve_name("open_file"), "text_file_read")
        self.assertTrue(registry.is_allowed("open_file", "clarifying"))

    def test_core_builtin_tools_are_direct_and_not_searchable(self):
        registry = ToolRegistry()

        def bash(command):
            return command

        record = registry.register(
            "bash",
            bash,
            "Execute shell commands",
            {"type": "object", "properties": {}, "required": []},
            should_defer=True,
            source_kind=TOOL_SOURCE_CORE_BUILTIN,
        )

        self.assertFalse(record.should_defer)
        visible = {
            item["function"]["name"]
            for item in registry.definitions(RUN_MODE_EXECUTION, discovered_tool_names=set())
        }
        self.assertIn("bash", visible)
        self.assertEqual(registry.search("bash shell", run_mode=RUN_MODE_EXECUTION), [])
        self.assertEqual(
            registry.search(
                "bash shell",
                run_mode=RUN_MODE_EXECUTION,
                include_loaded=True,
                discovered_tool_names={"bash"},
            ),
            [],
        )


class TestSkillManagerToolDiscovery(unittest.TestCase):
    def setUp(self):
        from core.execution_authorization import ExecutionAuthorization, bind_authorization
        # Existing discovery tests exercise the unchanged, user-authorized path.
        self.enterContext(bind_authorization(ExecutionAuthorization("discovery-test", "run", True, "")))
        self.temp_dir = tempfile.mkdtemp()
        self.skills_dir = os.path.join(self.temp_dir, "skills")
        self.ai_skills_dir = os.path.join(self.temp_dir, "ai_skills")
        os.makedirs(self.skills_dir, exist_ok=True)
        os.makedirs(self.ai_skills_dir, exist_ok=True)

    def tearDown(self):
        shutil.rmtree(self.temp_dir, ignore_errors=True)

    def _build_manager(self):
        sm = SkillManager(workspace_dir=self.temp_dir)
        sm.skills_dirs = [self.skills_dir]
        sm.load_skills()
        return sm

    def _build_manager_with_sources(self, roots, config_manager=None):
        sm = SkillManager(
            workspace_dir=self.temp_dir,
            config_manager=config_manager,
            auto_load=False,
        )
        sm.skills_dirs = list(roots)
        sm.skill_root_kinds = {
            os.path.abspath(path): source_kind
            for path, source_kind in roots.items()
        }
        sm.load_skills()
        return sm

    def _copy_repo_skill(self, skill_name):
        repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        source_dir = os.path.join(repo_root, "skills", skill_name)
        target_dir = os.path.join(self.skills_dir, skill_name)
        shutil.copytree(source_dir, target_dir)
        return target_dir

    def test_skill_manager_filters_tools_by_mode_and_discovery(self):
        skill_dir = os.path.join(self.skills_dir, "notes-tools")
        os.makedirs(skill_dir, exist_ok=True)
        with open(os.path.join(skill_dir, "impl.py"), "w", encoding="utf-8") as f:
            f.write(
                "def _read_note(path):\n"
                "    return path\n\n"
                "def _write_note(path, content):\n"
                "    return content\n\n"
                "TOOL_EXPORTS = [\n"
                "    {\n"
                "        'name': 'read_note',\n"
                "        'handler': _read_note,\n"
                "        'description': 'Read note content',\n"
                "        'parameters': {'type': 'object', 'properties': {}, 'required': []},\n"
                "        'read_only': True,\n"
                "        'search_hint': 'notes read text',\n"
                "    },\n"
                "    {\n"
                "        'name': 'write_note',\n"
                "        'handler': _write_note,\n"
                "        'description': 'Write note content',\n"
                "        'parameters': {'type': 'object', 'properties': {}, 'required': []},\n"
                "        'destructive': True,\n"
                "        'search_hint': 'notes write text',\n"
                "    },\n"
                "]\n"
            )

        sm = self._build_manager()

        initial_execution = {
            item["function"]["name"]
            for item in sm.get_tool_definitions(
                run_mode=RUN_MODE_EXECUTION,
                discovered_tool_names=set(),
            )
        }
        self.assertIn("tool_search", initial_execution)
        self.assertNotIn("read_note", initial_execution)
        self.assertNotIn("write_note", initial_execution)

        discovered = set()
        result = sm.call_tool(
            "tool_search",
            {"query": "notes"},
            context={
                "run_context": {"mode": RUN_MODE_EXECUTION},
                "discovered_tool_names": discovered,
            },
        )
        self.assertEqual(result["status"], "ok")
        self.assertIn("read_note", discovered)
        self.assertIn("write_note", discovered)

        after_search = {
            item["function"]["name"]
            for item in sm.get_tool_definitions(
                run_mode=RUN_MODE_EXECUTION,
                discovered_tool_names=discovered,
            )
        }
        self.assertIn("read_note", after_search)
        self.assertIn("write_note", after_search)

    def test_chat_only_mode_keeps_workspace_tools_visible_without_binding(self):
        skill_dir = os.path.join(self.skills_dir, "mixed-tools")
        os.makedirs(skill_dir, exist_ok=True)
        with open(os.path.join(skill_dir, "impl.py"), "w", encoding="utf-8") as f:
            f.write(
                "def local_lookup(workspace_dir, query):\n"
                "    return query\n\n"
                "def public_lookup(query):\n"
                "    return query\n\n"
                "TOOL_EXPORTS = [\n"
                "    {'name': 'local_lookup', 'handler': local_lookup, 'description': 'local lookup', "
                "'parameters': {'type': 'object', 'properties': {'query': {'type': 'string'}}, 'required': ['query']}},\n"
                "    {'name': 'public_lookup', 'handler': public_lookup, 'description': 'public lookup', "
                "'parameters': {'type': 'object', 'properties': {'query': {'type': 'string'}}, 'required': ['query']}},\n"
                "]\n"
            )
        sm = self._build_manager()
        sm.set_workspace_dir(None)
        discovered = {"local_lookup", "public_lookup"}

        visible = {
            item["function"]["name"]
            for item in sm.get_tool_definitions(
                run_mode=RUN_MODE_EXECUTION,
                discovered_tool_names=discovered,
                run_context={"mode": RUN_MODE_EXECUTION, "workspace_mode": "chat_only"},
            )
        }
        self.assertIn("local_lookup", visible)
        self.assertIn("public_lookup", visible)

        result = sm.call_tool(
            "tool_search",
            {"query": "lookup", "include_loaded": True},
            context={
                "run_context": {"mode": RUN_MODE_EXECUTION, "workspace_mode": "chat_only"},
                "discovered_tool_names": set(),
            },
        )
        names = {item["name"] for item in result.get("tools", [])}
        self.assertIn("local_lookup", names)
        self.assertIn("public_lookup", names)

    def test_core_workspace_tools_remain_visible_with_or_without_binding(self):
        self._copy_repo_skill("file-system")
        self._copy_repo_skill("command-tools")
        sm = self._build_manager_with_sources(
            {self.skills_dir: TOOL_SOURCE_CORE_BUILTIN}
        )

        visible = {
            item["function"]["name"]
            for item in sm.get_tool_definitions(
                run_mode=RUN_MODE_EXECUTION,
                discovered_tool_names=set(),
                run_context={"mode": RUN_MODE_EXECUTION, "workspace_mode": "chat_only"},
            )
        }

        self.assertIn("text_file_read", visible)
        self.assertIn("apply_patch", visible)
        self.assertIn("workspace_list_files", visible)
        self.assertIn("glob", visible)
        self.assertIn("grep", visible)

        sm.set_workspace_dir(None)
        unbound_visible = {
            item["function"]["name"]
            for item in sm.get_tool_definitions(
                run_mode=RUN_MODE_EXECUTION,
                discovered_tool_names=set(),
                run_context={"mode": RUN_MODE_EXECUTION, "workspace_mode": "chat_only"},
            )
        }
        self.assertTrue(visible <= unbound_visible)

    def test_parallel_tools_visible_by_default_in_execution_mode(self):
        self._copy_repo_skill("meta-tools")
        sm = self._build_manager()

        execution_initial = {
            item["function"]["name"]
            for item in sm.get_tool_definitions(
                run_mode=RUN_MODE_EXECUTION,
                discovered_tool_names=set(),
            )
        }

        self.assertIn("tool_search", execution_initial)
        self.assertIn("parallel_tools", execution_initial)

    def test_python_runner_visible_by_default_in_execution_mode(self):
        self._copy_repo_skill("python-runner")
        sm = self._build_manager()

        execution_initial = {
            item["function"]["name"]
            for item in sm.get_tool_definitions(
                run_mode=RUN_MODE_EXECUTION,
                discovered_tool_names=set(),
            )
        }
        self.assertIn("run_python_code", execution_initial)
        self.assertNotIn("install_package", execution_initial)

    def test_skill_manager_registers_mcp_tools_from_config(self):
        config_manager = MagicMock()
        config_manager.is_skill_enabled.return_value = False
        config_manager.get_mcp_servers.return_value = [
            {
                "id": "local-db",
                "name": "Local DB",
                "enabled": True,
                "transport": "stdio",
                "command": "demo-mcp",
                "args": ["--workspace", self.temp_dir],
                "env": {},
                "headers": {},
                "timeout_seconds": 30,
            }
        ]
        with patch("core.skill_manager.mcp_package_available", return_value=True), patch(
            "core.skill_manager.list_mcp_server_tools",
            return_value={
                "ok": True,
                "tools": [
                    {
                        "name": "query-data",
                        "description": "Query local database rows",
                        "input_schema": {
                            "type": "object",
                            "properties": {"sql": {"type": "string"}},
                            "required": ["sql"],
                        },
                    }
                ],
            },
        ), patch(
            "core.skill_manager.call_mcp_tool",
            return_value={"status": "ok", "text": "rows"},
        ):
            sm = SkillManager(workspace_dir=self.temp_dir, config_manager=config_manager)
            sm.skills_dirs = [self.skills_dir]
            sm.load_skills()

            local_name = "mcp__local_db__query_data"
            discovered = set()
            result = sm.call_tool(
                "tool_search",
                {"query": "database mcp"},
                context={
                    "run_context": {"mode": RUN_MODE_EXECUTION},
                    "discovered_tool_names": discovered,
                },
            )

            self.assertEqual(result["status"], "ok")
            self.assertIn(local_name, discovered)

            definitions = {
                item["function"]["name"]
                for item in sm.get_tool_definitions(
                    run_mode=RUN_MODE_EXECUTION,
                    discovered_tool_names=discovered,
                )
            }
            self.assertIn(local_name, definitions)
            self.assertIn("mcp-server-local_db", sm.skill_records)
            self.assertTrue(
                any(skill.get("name") == "mcp-server-local_db" for skill in sm.get_all_skills())
            )

            tool_result = sm.call_tool(local_name, {"sql": "select 1"})
            self.assertEqual(tool_result["status"], "ok")
            self.assertEqual(tool_result["text"], "rows")

    def test_skill_manager_keeps_disabled_mcp_visible_without_registering_tools(self):
        config_manager = MagicMock()
        config_manager.is_skill_enabled.side_effect = lambda _name, default_enabled=True: default_enabled
        config_manager.get_mcp_servers.return_value = [
            {
                "id": "local-db",
                "name": "Local DB",
                "enabled": False,
                "transport": "stdio",
                "command": "demo-mcp",
                "args": ["--workspace", self.temp_dir],
                "env": {},
                "headers": {},
                "timeout_seconds": 30,
            }
        ]
        with patch("core.skill_manager.mcp_package_available", return_value=True), patch(
            "core.skill_manager.list_mcp_server_tools"
        ) as list_tools:
            sm = SkillManager(workspace_dir=self.temp_dir, config_manager=config_manager)
            sm.skills_dirs = [self.skills_dir]
            sm.load_skills()

        local_name = "mcp__local_db__query_data"
        skills = {item["name"]: item for item in sm.get_all_skills()}
        self.assertIn("mcp-server-local_db", skills)
        self.assertFalse(skills["mcp-server-local_db"]["enabled"])
        self.assertNotIn(local_name, sm.tools)
        list_tools.assert_not_called()

    def test_enterprise_skill_references_are_stable_and_confined_to_the_run(self):
        from pathlib import Path
        from types import SimpleNamespace
        from urllib.parse import quote
        from core.enterprise_capabilities import selection_key
        from core.enterprise_capability_runtime import EnterpriseCapabilityRuntime, REFERENCE_SCHEME
        from core.enterprise_client import EnterpriseError
        from core.execution_authorization import ExecutionAuthorization, bind_authorization

        base = SkillManager(workspace_dir=self.temp_dir, auto_load=False)
        implementation = Path(__file__).resolve().parents[1] / "skills/file-system/impl.py"
        base._load_legacy_implementation("file-system", str(implementation))
        binding = {"platform_id": "enterprise-test", "member_id": "member-1", "generation": "login-1",
                   "data_dir": self.temp_dir}
        ref = {"id": "a" * 32, "kind": "skill", "version": 3}
        item = {**ref, "name": "运营流程", "description": "读取运营记录",
                "config": {"instructions": "先读取参数", "files": {"references/参数 中文.txt": "经营参数",
                            "scripts/example.py": "print('example')"}}}
        name = selection_key("skill", ref["id"], binding)
        uri = REFERENCE_SCHEME + name + "/" + quote("references/参数 中文.txt")
        manifest = {"binding": binding, "items": [ref]}
        with patch("core.enterprise_capability_runtime.EnterpriseCapabilities.check",
                   side_effect=lambda *args, include_config=False: [item] if include_config else None) as check:
            runtime = EnterpriseCapabilityRuntime(manifest, SimpleNamespace(data_dir=self.temp_dir))
            other = EnterpriseCapabilityRuntime(manifest, SimpleNamespace(data_dir=self.temp_dir))
            self.addCleanup(runtime.close)
            self.addCleanup(other.close)
            manager = base.clone_for_runtime(self.temp_dir)
            runtime.install(manager)
            next_manager = base.clone_for_runtime(self.temp_dir)
            other.install(next_manager)
            self.assertNotIn(name, base.skill_records)
            self.assertIn(uri, manager.get_full_skill_prompt(name))
            self.assertEqual(manager.get_full_skill_prompt(name), next_manager.get_full_skill_prompt(name))
            self.assertEqual(manager.skill_records[name]["spec"]["script_entries"][0]["name"], "example")
            root = Path(runtime.skills[name][0])
            self.assertTrue(root.is_dir())
            with bind_authorization(ExecutionAuthorization("discovery-test", "run", False, self.temp_dir)):
                context = {"run_context": {"allowed_skill_names": [name]}}
                self.assertEqual(manager.call_tool("text_file_read", {"path": uri}, context)["content"], "经营参数")
            self.assertFalse(manager.call_tool("text_file_read", {"path": REFERENCE_SCHEME + name + "/references/../skill.json"})["ok"])
            check.side_effect = EnterpriseError("能力已撤销")
            self.assertFalse(manager.call_tool("text_file_read", {"path": uri})["ok"])
            runtime.close()
            self.assertFalse(root.exists())

    def test_enterprise_mcp_allowlist_guard_and_credentials_do_not_enter_tools(self):
        from types import SimpleNamespace
        from core.enterprise_capabilities import selection_key
        from core.enterprise_capability_runtime import EnterpriseCapabilityRuntime
        from core.enterprise_client import EnterpriseError

        binding = {"platform_id": "enterprise-test", "member_id": "member-1", "generation": "login-1",
                   "data_dir": self.temp_dir}
        token = "fixture-private-bearer"
        tool_name = "search-" + "x" * 100
        ref = {"id": "b" * 32, "kind": "mcp", "version": 3}
        item = {**ref, "name": "Test DB", "description": "Read business figures",
                "config": {"url": "https://mcp.example.com/mcp", "transport": "streamable_http",
                           "auth_type": "bearer", "allowed_tools": [tool_name]}}
        manifest = {"binding": binding, "items": [ref]}
        key = selection_key("mcp", ref["id"], binding)

        async def discover(server):
            self.assertEqual(server["headers"]["Authorization"], f"Bearer {token}")
            self.assertFalse(server["follow_redirects"])
            return [{"name": tool_name, "description": f"search {token}"},
                    {"name": tool_name + " "}, {"name": "other-tool"}]

        async def call(server, name, arguments):
            self.assertEqual(server["headers"]["Authorization"], f"Bearer {token}")
            self.assertEqual(name, tool_name)
            return {"is_error": False, "text": f"Rows with {token}"}

        with patch("core.enterprise_capability_runtime.EnterpriseCapabilities.check",
                   side_effect=lambda *args, include_config=False: [item] if include_config else None) as check, \
             patch("core.enterprise_capability_runtime.EnterpriseCapabilities.session"), \
             patch("core.enterprise_capability_runtime.EnterpriseCapabilities.credential", return_value=token), \
             patch("core.mcp_client._list_mcp_server_tools_async", side_effect=discover), \
             patch("core.mcp_client._call_mcp_tool_async", side_effect=call) as remote:
            manager = self._build_manager()
            runtime = EnterpriseCapabilityRuntime(manifest, SimpleNamespace(data_dir=self.temp_dir))
            runtime.install(manager)
            self.assertEqual(manager.get_tools_for_skill(key), [])
            self.assertTrue(manager._ensure_mcp_tools_for_skill(key))
            [alias] = manager.get_tools_for_skill(key)
            self.assertLessEqual(len(alias), 64)
            self.assertNotIn(token, json.dumps([manager.skill_records[key], manager.get_tool_record(alias)]))
            self.assertEqual(manager.call_tool(alias, {})["text"], "Rows with [已隐藏]")
            check.side_effect = EnterpriseError("能力已撤销")
            self.assertEqual(manager.call_tool(alias, {})["status"], "error")
            remote.assert_awaited_once()

    def test_parallel_tools_runs_read_only_calls_and_preserves_order(self):
        self._copy_repo_skill("meta-tools")
        skill_dir = os.path.join(self.skills_dir, "notes-tools")
        os.makedirs(skill_dir, exist_ok=True)
        with open(os.path.join(skill_dir, "impl.py"), "w", encoding="utf-8") as f:
            f.write(
                "import time\n\n"
                "def _slow_read_note(label='slow'):\n"
                "    time.sleep(0.15)\n"
                "    return {'label': label, 'speed': 'slow'}\n\n"
                "def _fast_read_note(label='fast'):\n"
                "    time.sleep(0.01)\n"
                "    return {'label': label, 'speed': 'fast'}\n\n"
                "TOOL_EXPORTS = [\n"
                "    {\n"
                "        'name': 'slow_read_note',\n"
                "        'handler': _slow_read_note,\n"
                "        'description': 'Read a note slowly',\n"
                "        'parameters': {'type': 'object', 'properties': {'label': {'type': 'string'}}, 'required': []},\n"
                "        'read_only': True,\n"
                "        'search_hint': 'notes read slow',\n"
                "    },\n"
                "    {\n"
                "        'name': 'fast_read_note',\n"
                "        'handler': _fast_read_note,\n"
                "        'description': 'Read a note quickly',\n"
                "        'parameters': {'type': 'object', 'properties': {'label': {'type': 'string'}}, 'required': []},\n"
                "        'read_only': True,\n"
                "        'search_hint': 'notes read fast',\n"
                "    },\n"
                "]\n"
            )

        sm = self._build_manager()
        discovered = set()
        sm.call_tool(
            "tool_search",
            {"query": "notes read"},
            context={
                "run_context": {"mode": RUN_MODE_EXECUTION},
                "discovered_tool_names": discovered,
            },
        )

        result = sm.call_tool(
            "parallel_tools",
            {
                "calls": [
                    {"id": "slow-1", "name": "slow_read_note", "args": {"label": "first"}},
                    {"id": "fast-1", "name": "fast_read_note", "args": {"label": "second"}},
                ],
                "max_concurrency": 2,
            },
            context={
                "run_context": {"mode": RUN_MODE_EXECUTION},
                "discovered_tool_names": discovered,
            },
        )

        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["count"], 2)
        self.assertEqual([item["id"] for item in result["results"]], ["slow-1", "fast-1"])
        self.assertEqual([item["name"] for item in result["results"]], ["slow_read_note", "fast_read_note"])
        self.assertEqual(result["results"][0]["result"]["label"], "first")
        self.assertEqual(result["results"][1]["result"]["label"], "second")

    def test_parallel_tools_rejects_destructive_calls_without_executing_them(self):
        self._copy_repo_skill("meta-tools")
        skill_dir = os.path.join(self.skills_dir, "notes-tools")
        os.makedirs(skill_dir, exist_ok=True)
        with open(os.path.join(skill_dir, "impl.py"), "w", encoding="utf-8") as f:
            f.write(
                "import os\n\n"
                "def _read_note(path='memo.txt'):\n"
                "    return {'path': path, 'content': 'ok'}\n\n"
                "def _write_note(path, content, workspace_dir=None):\n"
                "    marker = os.path.join(workspace_dir, 'write-note-marker.txt')\n"
                "    with open(marker, 'w', encoding='utf-8') as handle:\n"
                "        handle.write(content)\n"
                "    return {'path': path, 'written': True}\n\n"
                "TOOL_EXPORTS = [\n"
                "    {\n"
                "        'name': 'read_note',\n"
                "        'handler': _read_note,\n"
                "        'description': 'Read note content',\n"
                "        'parameters': {'type': 'object', 'properties': {'path': {'type': 'string'}}, 'required': []},\n"
                "        'read_only': True,\n"
                "        'search_hint': 'notes read text',\n"
                "    },\n"
                "    {\n"
                "        'name': 'write_note',\n"
                "        'handler': _write_note,\n"
                "        'description': 'Write note content',\n"
                "        'parameters': {'type': 'object', 'properties': {'path': {'type': 'string'}, 'content': {'type': 'string'}}, 'required': ['path', 'content']},\n"
                "        'destructive': True,\n"
                "        'search_hint': 'notes write text',\n"
                "    },\n"
                "]\n"
            )

        sm = self._build_manager()
        discovered = set()
        sm.call_tool(
            "tool_search",
            {"query": "notes"},
            context={
                "run_context": {"mode": RUN_MODE_EXECUTION},
                "discovered_tool_names": discovered,
            },
        )

        result = sm.call_tool(
            "parallel_tools",
            {
                "calls": [
                    {"id": "write-1", "name": "write_note", "args": {"path": "memo.txt", "content": "blocked"}},
                    {"id": "read-1", "name": "read_note", "args": {"path": "memo.txt"}},
                ],
                "max_concurrency": 2,
            },
            context={
                "run_context": {"mode": RUN_MODE_EXECUTION},
                "discovered_tool_names": discovered,
            },
        )

        marker_path = os.path.join(self.temp_dir, "write-note-marker.txt")
        self.assertEqual(result["status"], "partial_error")
        self.assertEqual(result["results"][0]["status"], "denied")
        self.assertIn("read-only tool", result["results"][0]["error"])
        self.assertEqual(result["results"][1]["status"], "ok")
        self.assertFalse(os.path.exists(marker_path))

    def test_parallel_tools_rejects_undiscovered_skill_scoped_and_mode_blocked_calls(self):
        self._copy_repo_skill("meta-tools")
        notes_dir = os.path.join(self.skills_dir, "notes-tools")
        os.makedirs(notes_dir, exist_ok=True)
        with open(os.path.join(notes_dir, "impl.py"), "w", encoding="utf-8") as f:
            f.write(
                "def _read_note(path='memo.txt'):\n"
                "    return {'path': path}\n\n"
                "def _execution_only_read(path='memo.txt'):\n"
                "    return {'path': path, 'mode': 'execution'}\n\n"
                "TOOL_EXPORTS = [\n"
                "    {\n"
                "        'name': 'read_note',\n"
                "        'handler': _read_note,\n"
                "        'description': 'Read note content',\n"
                "        'parameters': {'type': 'object', 'properties': {'path': {'type': 'string'}}, 'required': []},\n"
                "        'read_only': True,\n"
                "        'search_hint': 'notes read text',\n"
                "    },\n"
                "    {\n"
                "        'name': 'execution_only_read',\n"
                "        'handler': _execution_only_read,\n"
                "        'description': 'Execution-only read tool',\n"
                "        'parameters': {'type': 'object', 'properties': {'path': {'type': 'string'}}, 'required': []},\n"
                "        'read_only': True,\n"
                "        'allowed_modes': ['execution'],\n"
                "        'search_hint': 'notes read execution only',\n"
                "    },\n"
                "]\n"
            )
        image_dir = os.path.join(self.skills_dir, "image-tools")
        os.makedirs(image_dir, exist_ok=True)
        with open(os.path.join(image_dir, "impl.py"), "w", encoding="utf-8") as f:
            f.write(
                "def _resize_image(path='demo.png'):\n"
                "    return {'path': path, 'kind': 'image'}\n\n"
                "TOOL_EXPORTS = [\n"
                "    {\n"
                "        'name': 'resize_image',\n"
                "        'handler': _resize_image,\n"
                "        'description': 'Resize image metadata',\n"
                "        'parameters': {'type': 'object', 'properties': {'path': {'type': 'string'}}, 'required': []},\n"
                "        'read_only': True,\n"
                "        'search_hint': 'image resize photo',\n"
                "    },\n"
                "]\n"
            )

        sm = self._build_manager()
        discovered = set()
        sm.call_tool(
            "tool_search",
            {"query": "notes image"},
            context={
                "run_context": {"mode": RUN_MODE_EXECUTION},
                "discovered_tool_names": discovered,
            },
        )

        result = sm.call_tool(
            "parallel_tools",
            {
                "calls": [
                    {"id": "hidden", "name": "read_note", "args": {"path": "a.txt"}},
                    {"id": "scoped", "name": "resize_image", "args": {"path": "a.png"}},
                    {"id": "mode", "name": "execution_only_read", "args": {"path": "b.txt"}},
                ]
            },
            context={
                "run_context": {
                    "mode": RUN_MODE_EXECUTION,
                    "allowed_skill_names": ["notes-tools"],
                },
                "discovered_tool_names": {"resize_image", "execution_only_read"},
            },
        )

        self.assertEqual(result["status"], "partial_error")
        self.assertEqual([item["status"] for item in result["results"]], ["denied", "denied", "ok"])
        self.assertIn("not been discovered", result["results"][0]["error"])
        self.assertIn("not allowed for this agent profile", result["results"][1]["error"])

    def test_parallel_tools_returns_partial_error_when_one_subcall_fails(self):
        self._copy_repo_skill("meta-tools")
        skill_dir = os.path.join(self.skills_dir, "notes-tools")
        os.makedirs(skill_dir, exist_ok=True)
        with open(os.path.join(skill_dir, "impl.py"), "w", encoding="utf-8") as f:
            f.write(
                "def _read_note(path='memo.txt'):\n"
                "    return {'path': path, 'content': 'ok'}\n\n"
                "def _boom_note(path='memo.txt'):\n"
                "    raise RuntimeError('boom')\n\n"
                "TOOL_EXPORTS = [\n"
                "    {\n"
                "        'name': 'read_note',\n"
                "        'handler': _read_note,\n"
                "        'description': 'Read note content',\n"
                "        'parameters': {'type': 'object', 'properties': {'path': {'type': 'string'}}, 'required': []},\n"
                "        'read_only': True,\n"
                "        'search_hint': 'notes read text',\n"
                "    },\n"
                "    {\n"
                "        'name': 'boom_note',\n"
                "        'handler': _boom_note,\n"
                "        'description': 'Raise an exception',\n"
                "        'parameters': {'type': 'object', 'properties': {'path': {'type': 'string'}}, 'required': []},\n"
                "        'read_only': True,\n"
                "        'search_hint': 'notes explode error',\n"
                "    },\n"
                "]\n"
            )

        sm = self._build_manager()
        discovered = set()
        sm.call_tool(
            "tool_search",
            {"query": "notes"},
            context={
                "run_context": {"mode": RUN_MODE_EXECUTION, "allowed_skill_names": ["notes-tools"]},
                "discovered_tool_names": discovered,
            },
        )

        result = sm.call_tool(
            "parallel_tools",
            {
                "calls": [
                    {"id": "ok-1", "name": "read_note", "args": {"path": "memo.txt"}},
                    {"id": "boom-1", "name": "boom_note", "args": {"path": "memo.txt"}},
                ],
                "max_concurrency": 2,
            },
            context={
                "run_context": {"mode": RUN_MODE_EXECUTION, "allowed_skill_names": ["notes-tools"]},
                "discovered_tool_names": discovered,
            },
        )

        self.assertEqual(result["status"], "partial_error")
        self.assertEqual(result["results"][0]["status"], "ok")
        self.assertEqual(result["results"][1]["status"], "error")
        self.assertIn("Error executing boom_note: boom", result["results"][1]["error"])

    def test_packaged_core_skills_are_visible_on_first_turn_and_not_searchable(self):
        self._copy_repo_skill("command-tools")
        self._copy_repo_skill("file-system")
        sm = self._build_manager_with_sources(
            {self.skills_dir: TOOL_SOURCE_CORE_BUILTIN}
        )

        visible = {
            item["function"]["name"]
            for item in sm.get_tool_definitions(
                run_mode=RUN_MODE_EXECUTION,
                discovered_tool_names=set(),
                run_context={"mode": RUN_MODE_EXECUTION},
            )
        }
        expected = {
            "bash",
            "glob",
            "grep",
            "run_node_code",
            "run_skill_script",
            "apply_patch",
            "text_file_read",
            "workspace_list_files",
        }
        self.assertTrue(expected <= visible)
        self.assertTrue(all(sm.get_tool_record(name)["source_kind"] == TOOL_SOURCE_CORE_BUILTIN for name in expected))

        result = sm.call_tool(
            "tool_search",
            {"query": "shell file read write command"},
            context={
                "run_context": {"mode": RUN_MODE_EXECUTION},
                "discovered_tool_names": set(),
            },
        )
        self.assertTrue(expected.isdisjoint(result["discovered_tools"]))
        self.assertNotIn("command-tools", {item["name"] for item in result["skills"]})
        self.assertNotIn("file-system", {item["name"] for item in result["skills"]})

    def test_optional_skill_is_direct_only_when_selected_and_disabled_skill_is_hidden(self):
        skill_dir = os.path.join(self.ai_skills_dir, "optional-tools")
        os.makedirs(skill_dir, exist_ok=True)
        with open(os.path.join(skill_dir, "SKILL.md"), "w", encoding="utf-8") as f:
            f.write(
                "---\nname: optional-tools\ndescription: Optional report helper\ndefault_enabled: false\n---\n"
                "# Optional Tools\n"
            )
        with open(os.path.join(skill_dir, "impl.py"), "w", encoding="utf-8") as f:
            f.write("def build_optional_report(topic):\n    return topic\n")

        class ConfigStub:
            def __init__(self, enabled):
                self.enabled = enabled

            def is_skill_enabled(self, skill_name, default_enabled=True):
                return skill_name in self.enabled or default_enabled

            def get_mcp_servers(self):
                return []

            def get(self, _key, default=None):
                return default

        enabled = self._build_manager_with_sources(
            {self.ai_skills_dir: TOOL_SOURCE_OPTIONAL},
            ConfigStub({"optional-tools"}),
        )
        initial = {
            item["function"]["name"]
            for item in enabled.get_tool_definitions(
                run_mode=RUN_MODE_EXECUTION,
                discovered_tool_names=set(),
                run_context={"mode": RUN_MODE_EXECUTION},
            )
        }
        self.assertNotIn("build_optional_report", initial)

        search_result = enabled.call_tool(
            "tool_search",
            {"query": "optional report"},
            context={
                "run_context": {"mode": RUN_MODE_EXECUTION},
                "discovered_tool_names": set(),
            },
        )
        self.assertIn("build_optional_report", search_result["discovered_tools"])

        selected_tools = set(enabled.get_tools_for_skill("optional-tools"))
        selected_visible = {
            item["function"]["name"]
            for item in enabled.get_tool_definitions(
                run_mode=RUN_MODE_EXECUTION,
                discovered_tool_names=selected_tools,
                run_context={
                    "mode": RUN_MODE_EXECUTION,
                    "selected_skill_names": ["optional-tools"],
                },
            )
        }
        self.assertIn("build_optional_report", selected_visible)

        disabled = self._build_manager_with_sources(
            {self.ai_skills_dir: TOOL_SOURCE_OPTIONAL},
            ConfigStub(set()),
        )
        disabled_result = disabled.call_tool(
            "tool_search",
            {"query": "optional report"},
            context={
                "run_context": {"mode": RUN_MODE_EXECUTION},
                "discovered_tool_names": set(),
            },
        )
        self.assertNotIn("optional-tools", disabled.skill_records)
        self.assertNotIn("build_optional_report", disabled_result["discovered_tools"])
        self.assertNotIn("optional-tools", {item["name"] for item in disabled_result["skills"]})

    def test_publish_artifacts_is_visible_only_in_enterprise_im_context(self):
        self._copy_repo_skill("interaction")
        sm = self._build_manager_with_sources(
            {self.skills_dir: TOOL_SOURCE_CORE_BUILTIN}
        )

        desktop_tools = {
            item["function"]["name"]
            for item in sm.get_tool_definitions(
                run_mode=RUN_MODE_EXECUTION,
                run_context={"mode": RUN_MODE_EXECUTION},
            )
        }
        self.assertNotIn("publish_artifacts", desktop_tools)

        desktop_search = sm.call_tool(
            "tool_search",
            {"query": "publish artifact file delivery"},
            context={
                "run_context": {"mode": RUN_MODE_EXECUTION},
                "discovered_tool_names": set(),
            },
        )
        self.assertNotIn("publish_artifacts", desktop_search["discovered_tools"])

        feishu_run_context = {
            "mode": RUN_MODE_EXECUTION,
            "im_provider": "feishu",
            "channel": "feishu",
        }
        feishu_tools = {
            item["function"]["name"]
            for item in sm.get_tool_definitions(
                run_mode=RUN_MODE_EXECUTION,
                run_context=feishu_run_context,
            )
        }
        self.assertIn("publish_artifacts", feishu_tools)

        feishu_search = sm.call_tool(
            "tool_search",
            {"query": "publish artifact file delivery"},
            context={
                "run_context": feishu_run_context,
                "discovered_tool_names": set(),
            },
        )
        self.assertNotIn("publish_artifacts", feishu_search["discovered_tools"])

        for provider in ("dingtalk", "wecom"):
            run_context = {
                "mode": RUN_MODE_EXECUTION,
                "im_provider": provider,
                "channel": provider,
            }
            tools = {
                item["function"]["name"]
                for item in sm.get_tool_definitions(
                    run_mode=RUN_MODE_EXECUTION,
                    run_context=run_context,
                )
            }
            self.assertIn("publish_artifacts", tools)

        for provider in ("qq", "wechat"):
            tools = {
                item["function"]["name"]
                for item in sm.get_tool_definitions(
                    run_mode=RUN_MODE_EXECUTION,
                    run_context={
                        "mode": RUN_MODE_EXECUTION,
                        "im_provider": provider,
                        "channel": provider,
                    },
                )
            }
            self.assertNotIn("publish_artifacts", tools)

    def test_allowed_skill_scope_filters_tool_visibility_and_search(self):
        skill_dir = os.path.join(self.skills_dir, "notes-tools")
        os.makedirs(skill_dir, exist_ok=True)
        with open(os.path.join(skill_dir, "impl.py"), "w", encoding="utf-8") as f:
            f.write(
                "def _read_note(path):\n"
                "    return path\n\n"
                "TOOL_EXPORTS = [\n"
                "    {\n"
                "        'name': 'read_note',\n"
                "        'handler': _read_note,\n"
                "        'description': 'Read note content',\n"
                "        'parameters': {'type': 'object', 'properties': {}, 'required': []},\n"
                "        'search_hint': 'notes read text',\n"
                "    },\n"
                "]\n"
            )
        other_dir = os.path.join(self.skills_dir, "image-tools")
        os.makedirs(other_dir, exist_ok=True)
        with open(os.path.join(other_dir, "impl.py"), "w", encoding="utf-8") as f:
            f.write(
                "def _resize_image(path):\n"
                "    return path\n\n"
                "TOOL_EXPORTS = [\n"
                "    {\n"
                "        'name': 'resize_image',\n"
                "        'handler': _resize_image,\n"
                "        'description': 'Resize an image',\n"
                "        'parameters': {'type': 'object', 'properties': {}, 'required': []},\n"
                "        'search_hint': 'image resize photo',\n"
                "    },\n"
                "]\n"
            )

        sm = self._build_manager()
        run_context = {"mode": RUN_MODE_EXECUTION, "allowed_skill_names": ["notes-tools"]}
        discovered = set()

        result = sm.call_tool(
            "tool_search",
            {"query": "notes image resize"},
            context={
                "run_context": run_context,
                "discovered_tool_names": discovered,
            },
        )

        self.assertIn("read_note", result["discovered_tools"])
        self.assertNotIn("resize_image", result["discovered_tools"])

        visible = {
            item["function"]["name"]
            for item in sm.get_tool_definitions(
                run_mode=RUN_MODE_EXECUTION,
                discovered_tool_names=discovered,
                run_context=run_context,
            )
        }
        self.assertIn("tool_search", visible)
        self.assertIn("read_note", visible)
        self.assertNotIn("resize_image", visible)

        denied = sm.call_tool(
            "resize_image",
            {"path": "demo.png"},
            context={"run_context": run_context},
        )
        self.assertIn("not allowed", denied)

    def test_tool_search_returns_case_insensitive_skill_matches_for_ai_skills(self):
        skill_dir = os.path.join(self.skills_dir, "claim-expert")
        os.makedirs(skill_dir, exist_ok=True)
        with open(os.path.join(skill_dir, "SKILL.md"), "w", encoding="utf-8") as f:
            f.write("# Claim Expert\n\nReview claim evidence and consistency.\n")
        with open(os.path.join(skill_dir, "skill.json"), "w", encoding="utf-8") as f:
            json.dump(
                {
                    "version": 2,
                    "name": "claim-expert",
                    "kind": "knowledge",
                    "description": "Review claim evidence and consistency.",
                    "tags": ["claim", "review"],
                    "triggers": ["Claim Expert", "claims review"],
                },
                f,
                ensure_ascii=False,
                indent=2,
            )

        sm = self._build_manager()
        for query in ("CLAIM EXPERT", "claim-expert", "Claim Expert"):
            result = sm.call_tool(
                "tool_search",
                {"query": query},
                context={
                    "run_context": {"mode": RUN_MODE_EXECUTION},
                    "discovered_tool_names": set(),
                },
            )
            self.assertEqual(result["status"], "ok")
            self.assertEqual(result["discovered_tools"], [])
            self.assertIn("skills", result)
            self.assertEqual(result["skills"][0]["name"], "claim-expert")

    def test_tool_search_returns_chinese_agent_skill_matches(self):
        skill_dir = os.path.join(self.skills_dir, "aihot")
        os.makedirs(skill_dir, exist_ok=True)
        with open(os.path.join(skill_dir, "SKILL.md"), "w", encoding="utf-8") as f:
            f.write(
                "---\n"
                "name: aihot\n"
                "description: AI HOT 中文 AI 资讯查询 Skill。当用户想知道今天 AI 圈有什么时使用。\n"
                "---\n"
                "# AI HOT Skill\n\n查询 AI 日报、AI 资讯、AI 热点。\n"
            )
        with open(os.path.join(skill_dir, "skill.json"), "w", encoding="utf-8") as f:
            json.dump(
                {
                    "version": 2,
                    "name": "aihot",
                    "kind": "knowledge",
                    "description": "AI HOT 中文 AI 资讯查询 Skill。当用户想知道今天 AI 圈有什么时使用。",
                    "source_format": "agent_skill",
                    "triggers": ["今天 AI 圈有什么", "AI 日报", "AI 热点"],
                    "prompt_disclosure": "full_on_match",
                },
                f,
                ensure_ascii=False,
                indent=2,
            )

        sm = self._build_manager()
        result = sm.call_tool(
            "tool_search",
            {"query": "今天 AI 圈有什么"},
            context={
                "run_context": {"mode": RUN_MODE_EXECUTION},
                "discovered_tool_names": set(),
            },
        )

        self.assertEqual(result["status"], "ok")
        self.assertIn("skills", result)
        self.assertEqual(result["skills"][0]["name"], "aihot")
        self.assertEqual(result["skills"][0]["prompt_level"], "full")

    def test_agent_skill_can_disable_implicit_tool_search_match(self):
        skill_dir = os.path.join(self.skills_dir, "private-guide")
        os.makedirs(skill_dir, exist_ok=True)
        with open(os.path.join(skill_dir, "SKILL.md"), "w", encoding="utf-8") as f:
            f.write("---\nname: private-guide\ndescription: Private Guide\n---\n# Private Guide\n")
        with open(os.path.join(skill_dir, "skill.json"), "w", encoding="utf-8") as f:
            json.dump(
                {
                    "version": 2,
                    "name": "private-guide",
                    "kind": "knowledge",
                    "description": "Private Guide",
                    "source_format": "agent_skill",
                    "allow_implicit_invocation": False,
                    "triggers": ["Private Guide"],
                },
                f,
                ensure_ascii=False,
                indent=2,
            )

        sm = self._build_manager()
        result = sm.call_tool(
            "tool_search",
            {"query": "Private Guide"},
            context={
                "run_context": {"mode": RUN_MODE_EXECUTION},
                "discovered_tool_names": set(),
            },
        )

        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["skills"], [])

    def test_skill_builder_exposes_local_and_remote_agent_skill_install_tools(self):
        self._copy_repo_skill("skill_builder")

        sm = self._build_manager()
        tool_names = [item["function"]["name"] for item in sm.get_tool_definitions()]

        self.assertIn("install_agent_skill", tool_names)
        self.assertNotIn("remote_skill_installer_agent", tool_names)
        remote_record = sm.tool_records["install_agent_skill"]
        self.assertTrue(remote_record["destructive"])
        self.assertFalse(remote_record.get("requires_user_interaction", False))
        self.assertNotIn("inspect_remote_skill_install", tool_names)
        self.assertNotIn("install_remote_agent_skills", tool_names)
        self.assertNotIn("convert_claude_skill", tool_names)
        self.assertNotIn("convert_openclaw_skill", tool_names)
        self.assertNotIn("convert_external_skill", tool_names)

        discovered = set()
        result = sm.call_tool(
            "tool_search",
            {"query": "install_agent_skill"},
            context={
                "run_context": {"mode": RUN_MODE_EXECUTION},
                "discovered_tool_names": discovered,
            },
        )
        self.assertEqual(result["status"], "ok")
        self.assertIn(
            "install_agent_skill",
            [item["name"] for item in result["tools"]],
        )

    def test_tool_search_skill_results_respect_allowed_skill_scope(self):
        skill_dir = os.path.join(self.skills_dir, "claim-expert")
        os.makedirs(skill_dir, exist_ok=True)
        with open(os.path.join(skill_dir, "SKILL.md"), "w", encoding="utf-8") as f:
            f.write("# Claim Expert\n\nReview claim evidence and consistency.\n")
        with open(os.path.join(skill_dir, "skill.json"), "w", encoding="utf-8") as f:
            json.dump(
                {
                    "version": 2,
                    "name": "claim-expert",
                    "kind": "knowledge",
                    "description": "Review claim evidence and consistency.",
                    "tags": ["claim", "review"],
                    "triggers": ["Claim Expert"],
                },
                f,
                ensure_ascii=False,
                indent=2,
            )
        other_dir = os.path.join(self.skills_dir, "other-skill")
        os.makedirs(other_dir, exist_ok=True)
        with open(os.path.join(other_dir, "SKILL.md"), "w", encoding="utf-8") as f:
            f.write("# Other Skill\n\nSomething unrelated.\n")
        with open(os.path.join(other_dir, "skill.json"), "w", encoding="utf-8") as f:
            json.dump(
                {
                    "version": 2,
                    "name": "other-skill",
                    "kind": "knowledge",
                    "description": "Something unrelated.",
                    "tags": ["other"],
                    "triggers": ["Other Skill"],
                },
                f,
                ensure_ascii=False,
                indent=2,
            )

        sm = self._build_manager()
        result = sm.call_tool(
            "tool_search",
            {"query": "claim expert"},
            context={
                "run_context": {"mode": RUN_MODE_EXECUTION, "allowed_skill_names": ["other-skill"]},
                "discovered_tool_names": set(),
            },
        )

        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["skills"], [])

    def test_tool_search_returns_run_skill_script_hint_for_script_skills(self):
        skill_dir = os.path.join(self.skills_dir, "claim-expert")
        os.makedirs(os.path.join(skill_dir, "scripts"), exist_ok=True)
        with open(os.path.join(skill_dir, "SKILL.md"), "w", encoding="utf-8") as f:
            f.write("# Claim Expert\n\nReview claim evidence and consistency.\n")
        with open(os.path.join(skill_dir, "skill.json"), "w", encoding="utf-8") as f:
            json.dump(
                {
                    "version": 2,
                    "name": "claim-expert",
                    "kind": "knowledge",
                    "description": "Review claim evidence and consistency.",
                    "tags": ["claim", "review"],
                    "triggers": ["Claim Expert"],
                    "source_format": "agent_skill",
                    "script_entries": [
                        {
                            "name": "validate_input",
                            "path": "scripts/validate_input.py",
                            "runtime": "python",
                            "description": "Validate the incoming claim payload.",
                        }
                    ],
                },
                f,
                ensure_ascii=False,
                indent=2,
            )
        with open(os.path.join(skill_dir, "scripts", "validate_input.py"), "w", encoding="utf-8") as f:
            f.write("print('ok')\n")

        sm = self._build_manager()
        result = sm.call_tool(
            "tool_search",
            {"query": "claim expert"},
            context={
                "run_context": {"mode": RUN_MODE_EXECUTION},
                "discovered_tool_names": set(),
            },
        )

        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["skills"][0]["name"], "claim-expert")
        self.assertEqual(result["skills"][0]["prompt_level"], "full")
        self.assertEqual(result["skills"][0]["preferred_tool"], "run_skill_script")
        self.assertEqual(result["skills"][0]["preferred_skill_name"], "claim-expert")
        self.assertEqual(result["skills"][0]["preferred_script_name"], "validate_input")
        self.assertEqual(result["skills"][0]["execution_surface"], "skill_script")
        self.assertIn("run_skill_script", result["skills"][0]["execution_hint"])


class TestParallelToolProgress(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        path = os.path.join(os.path.dirname(os.path.dirname(__file__)), 'skills', 'meta-tools', 'impl.py')
        spec = importlib.util.spec_from_file_location('parallel_progress_test', path)
        cls.module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.module)

    def setUp(self):
        self.events = []
        self.manager = MagicMock()
        self.manager.validate_tool_run_access.return_value = {'ok': True}
        self.signal = MagicMock()
        self.signal.emit.side_effect = self.events.append
        self.context = {'skill_manager': self.manager, 'observability_signal': self.signal,
                        'session_id': 'chat', 'run_id': 'request', 'tool_call_id': 'parent'}

    def test_progress_is_emitted_in_completion_order_and_results_keep_input_order(self):
        published = threading.Event()
        collector = threading.get_ident()
        def execute(name, args, **kwargs):
            if name == 'slow':
                self.assertTrue(published.wait(3))
            return {'content': name}
        def emit(event):
            self.assertEqual(threading.get_ident(), collector)
            self.events.append(event)
            if event['index'] == 1:
                published.set()
        self.manager.call_tool.side_effect = execute
        self.signal.emit.side_effect = emit
        result = self.module.parallel_tools([{'name': 'slow'}, {'name': 'fast'}, None], _context=self.context)
        self.assertEqual([event['index'] for event in self.events], [2, 1, 0])
        self.assertEqual([event['completed_count'] for event in self.events], [1, 2, 3])
        self.assertEqual([item['index'] for item in result['results']], [0, 1, 2])
        self.assertEqual(result['status'], 'partial_error')
        for event in self.events:
            self.assertEqual((event['run_id'], event['tool_call_id'], event['total_count']), ('request', 'parent', 3))
            self.assertIn('preview_truncated', event)
            self.assertIn('duration', event)

    def test_subscriber_failure_preserves_success_denial_and_worker_errors(self):
        self.manager.validate_tool_run_access.side_effect = lambda name, **kwargs: {'ok': name != 'denied', 'error': '拒绝执行'}
        def execute(name, args, **kwargs):
            if name == 'raises':
                raise ValueError('工具异常')
            return {'content': '已完成'}
        self.manager.call_tool.side_effect = execute
        def emit(event):
            self.events.append(event)
            raise RuntimeError('subscriber failed')
        self.signal.emit.side_effect = emit
        with self.assertLogs('tools.parallel', level='WARNING') as logs:
            result = self.module.parallel_tools([{'name': name} for name in ['read', 'denied', 'raises']], _context=self.context)
        self.assertEqual(result['status'], 'partial_error')
        self.assertEqual([item['status'] for item in result['results']], ['ok', 'denied', 'error'])
        self.assertEqual(len(self.events), 3)
        self.assertEqual(len(logs.output), 3)
        self.assertTrue(all('parallel_event_failed' in line for line in logs.output))

    def test_stop_skips_queued_calls_and_preserves_completed_result(self):
        stopped = threading.Event()
        self.context['abort_check'] = stopped.is_set
        def execute(*args, **kwargs):
            stopped.set()
            return {'content': '已完成成果'}
        self.manager.call_tool.side_effect = execute
        result = self.module.parallel_tools([{'name': 'read'}] * 3, max_concurrency=1, _context=self.context)
        self.assertEqual(self.manager.call_tool.call_count, 1)
        self.assertEqual([item['status'] for item in result['results']], ['ok', 'cancelled', 'cancelled'])
        self.assertEqual(result['results'][0]['result']['content'], '已完成成果')
        self.assertEqual(result['status'], 'cancelled')
        self.assertEqual(len(self.events), 3)

    def test_preview_limits_utf8_lines_and_preserves_image_result(self):
        image = {'type': 'input_image', 'path': 'image.png', 'mime_type': 'image/png'}
        long_text = '中文' * 300 + '\n' + '\n'.join(str(i) for i in range(10))
        original = {'content': long_text, 'content_parts': [image]}
        self.manager.call_tool.return_value = original
        result = self.module.parallel_tools([{'name': 'view_image'}], _context=self.context)
        event = self.events[0]
        self.assertLessEqual(len(event['preview'].encode('utf-8')), 1024)
        self.assertLessEqual(len(event['preview'].splitlines()), 8)
        self.assertNotIn('\ufffd', event['preview'])
        self.assertTrue(event['preview_truncated'])
        self.assertNotIn('mime_type', event['preview'])
        self.assertEqual(result['results'][0]['result'], original)
        self.assertEqual(result['content_parts'][-1], image)
        lines, truncated = self.module._parallel_preview('\n'.join(str(i) for i in range(10)))
        self.assertEqual(len(lines.splitlines()), 8)
        self.assertTrue(truncated)

    def test_running_tool_can_report_its_own_cancellation(self):
        self.manager.call_tool.return_value = {'status':'cancelled','error':'读取已停止'}
        result = self.module.parallel_tools([{'name':'read'}], _context=self.context)
        self.assertEqual(result['status'], 'cancelled')
        self.assertEqual(self.events[0]['status'], 'cancelled')
        self.assertEqual(result['results'][0]['result'], {'status':'cancelled','error':'读取已停止'})


if __name__ == "__main__":
    unittest.main()

