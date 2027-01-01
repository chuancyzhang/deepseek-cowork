from core.runtime_tasks import EventSource, TaskWorker
import unittest
import base64
import copy
import os
import sys
import tempfile
import shutil
import socket
import threading
import time
import json
import subprocess
import types
import asyncio
from contextlib import asynccontextmanager
from unittest.mock import MagicMock, patch

# Add project root to path
sys.path.append(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from core.config_manager import ConfigManager, normalize_mcp_servers, parse_mcp_servers_json
from core.skill_manager import SkillManager
from core.interaction import InteractionBridge, interaction_service, parse_interaction_reply
from core import env_utils
from core import sandbox_runtime
from core.clarify_mode import RUN_MODE_EXECUTION, WORKFLOW_MODE_OFFICE_HTML_FIRST
from core.agent import LLMWorker
from core.execution_authorization import ExecutionAuthorization
from core.runtime_coordinator import _normalize_worker_error
from core.daemon import DaemonClient, DaemonRequestHandler, DaemonServer, DaemonState
from core.mcp_client import (
    McpOperationError,
    _open_mcp_session,
    _open_streamable_http_transport,
    clear_mcp_auth_cache,
    describe_mcp_import_error,
    describe_mcp_operation_error,
    list_mcp_server_tools,
    prepare_mcp_server_config,
)
from core.chat_storage import ChatStorage
from core.message_persistence import filter_persistable_messages
from core.runtime_ledger import RuntimeLedger, LedgerJournal
from core.desktop_store import DesktopChatStorage, DesktopStore
from core.runtime_journal import RuntimeJournal
from core.im_session_key import build_im_session_key, parse_im_session_key, resolve_date_key
from core.llm.deepseek import (
    DEFAULT_DEEPSEEK_MODEL,
    DEFAULT_DEEPSEEK_REASONING_EFFORT,
    DEFAULT_DEEPSEEK_THINKING_ENABLED,
    DEEPSEEK_RESPONSES_REPLAY_INPUT_KEY,
    DEEPSEEK_RESPONSES_REPLAY_META_KEY,
)

class TestConfigManager(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.mkdtemp()
        self.config_file = os.path.join(self.temp_dir, "config.json")
        # Mock sys.executable to control config path logic if needed, 
        # but ConfigManager logic is complex regarding paths.
        # For simplicity, we just test basic dict operations if we can bypass load.
        
    def tearDown(self):
        shutil.rmtree(self.temp_dir)

    def _create_config_manager(self, payload=None):
        if payload is not None:
            with open(self.config_file, "w", encoding="utf-8") as f:
                json.dump(payload, f)
        with patch("core.config_manager.get_app_data_dir", return_value=self.temp_dir), \
             patch("core.config_manager.get_base_dir", return_value=self.temp_dir):
            return ConfigManager()

    def test_set_get_config(self):
        # We need to patch where ConfigManager looks for files or just test the dict logic
        cm = self._create_config_manager()
        cm.config = {} # Reset
        cm.set("api_key", "sk-test")
        self.assertEqual(cm.get("api_key"), "sk-test")

    def test_batch_save_coalesces_multiple_writes(self):
        cm = self._create_config_manager()

        with patch.object(cm, "_write_config") as write_mock:
            with cm.batch_save():
                cm.set("api_key", "sk-test")
                cm.set("base_url", "https://example.com/v1")
                cm.set_chat_history_dir(os.path.join(self.temp_dir, "history"))
                cm.set_chat_workspace_root(os.path.join(self.temp_dir, "chat-workspaces"))
                cm.set_god_mode(True)

        self.assertEqual(write_mock.call_count, 1)

    def test_batch_save_failure_rolls_back_without_writing(self):
        cm = self._create_config_manager()
        previous = copy.deepcopy(cm.config)
        with patch.object(cm, "_write_config") as write_mock:
            with self.assertRaisesRegex(ValueError, "invalid"):
                with cm.batch_save():
                    cm.set("api_key", "changed")
                    with cm.batch_save():
                        cm.set_god_mode(True)
                        raise ValueError("invalid")
        write_mock.assert_not_called()
        self.assertEqual(cm.config, previous)
        self.assertFalse(cm._save_pending)
        self.assertEqual(cm._save_batch_depth, 0)

    def test_batch_commit_failure_rolls_back(self):
        cm = self._create_config_manager()
        previous = copy.deepcopy(cm.config)
        with patch.object(cm, "_write_config", side_effect=OSError("disk full")):
            with self.assertRaisesRegex(OSError, "disk full"):
                with cm.batch_save():
                    cm.set_god_mode(True)
        self.assertEqual(cm.config, previous)
        self.assertFalse(cm._save_pending)

    def test_corrupt_config_is_not_replaced_by_defaults(self):
        for original in ("{invalid", "[]"):
            with self.subTest(original=original):
                with open(self.config_file, "w", encoding="utf-8") as handle:
                    handle.write(original)
                cm = self._create_config_manager()
                with self.assertRaisesRegex(RuntimeError, "配置读取失败"):
                    cm.set_god_mode(True)
                with open(self.config_file, encoding="utf-8") as handle:
                    self.assertEqual(handle.read(), original)

    def test_desktop_getters_do_not_copy_full_config_or_write(self):
        from core.desktop_config import DesktopConfigManager
        with patch("core.config_manager.get_app_data_dir", return_value=self.temp_dir), \
             patch("core.config_manager.get_base_dir", return_value=self.temp_dir):
            cm = DesktopConfigManager()
        original = copy.deepcopy
        with patch("core.desktop_config.copy.deepcopy", wraps=original) as deepcopy_mock, \
             patch.object(cm, "save_config") as save_mock:
            for read in (cm.get_model_channels, cm.get_model_provider_configs, cm.get_projects,
                         cm.get_favorites, cm.get_agent_profiles, cm.get_mcp_servers,
                         cm.get_favorite_run_history, cm.get_skill_configs):
                read()
        save_mock.assert_not_called()
        self.assertFalse(any(call.args[0] is cm.config for call in deepcopy_mock.call_args_list))

    def test_setters_skip_writes_when_values_do_not_change(self):
        cm = self._create_config_manager()

        with patch.object(cm, "_write_config") as write_mock:
            cm.set("api_key", cm.get("api_key"))
            cm.set_chat_history_dir(cm.get_chat_history_dir())
            cm.set_chat_workspace_root(cm.get_chat_workspace_root())
            cm.set_god_mode(cm.get_god_mode())
            cm.set_agent_profiles(cm.get_agent_profiles())
            cm.set_mcp_servers(cm.get_mcp_servers())

        self.assertEqual(write_mock.call_count, 0)

    def test_skill_config_normalizes_and_persists_values(self):
        cm = self._create_config_manager()

        cm.set_skill_config("feishu-docs", {" app_id ": "cli_a", "app_secret": None, "": "ignored"})

        self.assertEqual(
            cm.get_skill_config("feishu-docs"),
            {"app_id": "cli_a", "app_secret": ""},
        )
        self.assertEqual(cm.get_skill_config("missing"), {})

    def test_skill_config_empty_values_remove_skill_entry(self):
        cm = self._create_config_manager()
        cm.set_skill_config("dingtalk-docs", {"app_key": "key"})

        cm.set_skill_config("dingtalk-docs", {})

        self.assertEqual(cm.get_skill_config("dingtalk-docs"), {})

    def test_superset_skill_config_change_clears_managed_auth_cache(self):
        cm = self._create_config_manager({})
        with patch("core.config_manager.clear_mcp_auth_cache") as clear_cache:
            cm.set_skill_config("superset-mcp", {"SUPERSET_USERNAME": "admin"})
        clear_cache.assert_called_once_with()

    def test_managed_mcp_ownership_is_inferred_and_follows_skill_toggle(self):
        cm = self._create_config_manager({})
        cm.set_mcp_servers(
            [
                {
                    "id": "superset-mcp",
                    "name": "Superset MCP",
                    "enabled": True,
                    "transport": "streamable_http",
                    "url": "https://superset.example/mcp",
                    "auth": {"type": "superset_password", "skill_name": "superset-mcp"},
                },
                {
                    "id": "manual",
                    "name": "Manual MCP",
                    "enabled": True,
                    "transport": "streamable_http",
                    "url": "https://manual.example/mcp",
                },
            ]
        )

        stored = cm.get_mcp_servers()
        self.assertEqual(stored[0]["source_skill"], "superset-mcp")
        self.assertTrue(stored[0]["managed_by_skill"])
        self.assertFalse(stored[1]["managed_by_skill"])

        cm.set_skill_enabled("superset-mcp", False)
        stored = cm.get_mcp_servers()
        self.assertFalse(stored[0]["enabled"])
        self.assertTrue(stored[1]["enabled"])

        cm.set_skill_enabled("superset-mcp", True)
        self.assertTrue(cm.get_mcp_servers()[0]["enabled"])

        legacy_showdoc = normalize_mcp_servers(
            [
                {
                    "id": "showdoc",
                    "transport": "stdio",
                    "command": "npx",
                    "args": ["-y", "mcp-showdoc"],
                }
            ]
        )[0]
        self.assertEqual(legacy_showdoc["source_skill"], "showdoc-mcp")
        self.assertTrue(legacy_showdoc["managed_by_skill"])

    def test_defaults_include_new_deepseek_settings(self):
        cm = self._create_config_manager()
        self.assertEqual(DEFAULT_DEEPSEEK_MODEL, "deepseek-v4-pro")
        self.assertEqual(cm.get("model_name"), "deepseek-flash")
        self.assertEqual(cm.get("deepseek_reasoning_effort"), "max")
        self.assertEqual(cm.get("deepseek_thinking_enabled"), DEFAULT_DEEPSEEK_THINKING_ENABLED)
        self.assertEqual(cm.get("deepseek_v4_context_window_tokens"), 1000000)
        self.assertEqual(cm.get("context_budget_ratio"), 0.8)
        self.assertEqual(cm.get("context_compression_recent_keep_turns"), 40)
        self.assertTrue(cm.get("model_channels"))
        self.assertTrue(cm.get("model_provider_configs"))
        self.assertEqual(cm.get_selected_model_id(), "deepseek-flash")
        self.assertEqual(
            cm.get_chat_workspace_root(),
            os.path.join(self.temp_dir, "conversation_workspaces"),
        )

    def test_openai_models_default_to_chat_completions_without_saved_protocol(self):
        cm = self._create_config_manager()

        entry = cm._normalize_model_entry(
            "openai",
            {"model_name": "gpt-5.6", "display_name": "Existing GPT-5.6"},
        )

        self.assertEqual(entry["api_protocol"], "chat_completions")

    def test_openai_model_preserves_responses_protocol(self):
        cm = self._create_config_manager()

        entry = cm._normalize_model_entry(
            "openai",
            {
                "model_name": "gpt-5.6",
                "display_name": "GPT-5.6",
                "api_protocol": "responses",
            },
        )

        self.assertEqual(entry["api_protocol"], "responses")

    def test_project_config_adds_renames_pins_and_hides(self):
        cm = self._create_config_manager()
        project_dir = os.path.join(self.temp_dir, "demo")
        os.makedirs(project_dir)

        project = cm.upsert_project(project_dir, name="Demo", pinned=True)
        self.assertEqual(project["name"], "Demo")
        self.assertTrue(project["pinned"])
        self.assertEqual(len(cm.get_projects()), 1)

        cm.upsert_project(project_dir, name="Renamed", pinned=False)
        projects = cm.get_projects()
        self.assertEqual(len(projects), 1)
        self.assertEqual(projects[0]["name"], "Renamed")
        self.assertFalse(projects[0]["pinned"])

        self.assertTrue(cm.hide_project(project_dir))
        archived = cm.get_projects(include_hidden=True)[0]
        self.assertTrue(archived["archived"])
        self.assertGreater(archived["archived_at"], 0)
        self.assertEqual(cm.get_projects(include_hidden=False), [])
        self.assertTrue(cm.restore_project(project_dir))
        restored = cm.get_projects(include_hidden=False)
        self.assertEqual(len(restored), 1)
        self.assertFalse(restored[0]["archived"])
        self.assertEqual(restored[0]["archived_at"], 0)

    def test_project_noop_upsert_keeps_activity_time(self):
        project_dir = os.path.join(self.temp_dir, "stable-project")
        os.makedirs(project_dir)
        cm = self._create_config_manager()
        cm.upsert_project(project_dir, name="Stable")
        projects = cm.get_projects(include_hidden=True)
        projects[0]["updated_at"] = 123
        cm.set_projects(projects)

        cm.upsert_project(project_dir)

        self.assertEqual(cm.get_projects(include_hidden=True)[0]["updated_at"], 123)

    def test_explicit_empty_model_channels_survive_reload(self):
        cm = self._create_config_manager()
        cm.set_model_channels([], "")
        self.assertEqual(cm.get_model_channels(), [])
        self.assertEqual(cm.get_selected_model_id(), "")

        reloaded = self._create_config_manager()
        self.assertEqual(reloaded.get_model_channels(), [])
        self.assertEqual(reloaded.get_selected_model_id(), "")

    def test_fresh_config_initializes_only_official_deepseek_models(self):
        cm = self._create_config_manager()

        channels = cm.get_model_channels()

        self.assertEqual(len(channels), 1)
        channel = channels[0]
        self.assertEqual(channel["channel_id"], "deepseek-official-channel")
        self.assertEqual(channel["display_name"], "deepseek官方")
        self.assertEqual(channel["provider_type"], "openai")
        self.assertEqual(channel["base_url"], "https://api.deepseek.com")
        self.assertEqual(
            [model["id"] for model in channel["models"]],
            ["deepseek-flash", "deepseek-v4-flash", "deepseek-v4-pro"],
        )
        for model in channel["models"]:
            self.assertEqual(model["display_name"], model["id"])
            self.assertEqual(model["model_name"], model["id"])
            self.assertEqual(model["api_protocol"], "responses")
            self.assertEqual(model["reasoning_efforts"], ["high", "max"])
            self.assertEqual(model["reasoning_effort"], "max")
            self.assertTrue(model["supports_vision"])
        self.assertEqual(cm.get_selected_model_id(), "deepseek-flash")
        self.assertEqual(cm.get("model_name"), "deepseek-flash")

    def test_unrelated_existing_config_uses_fresh_deepseek_defaults(self):
        cm = self._create_config_manager({"god_mode": True})

        self.assertEqual(
            [channel["channel_id"] for channel in cm.get_model_channels()],
            ["deepseek-official-channel"],
        )
        self.assertEqual(cm.get_selected_model_id(), "deepseek-flash")

    def test_project_config_migrates_hidden_to_archived(self):
        project_dir = os.path.join(self.temp_dir, "legacy-hidden")
        os.makedirs(project_dir)
        cm = self._create_config_manager(
            {
                "projects": [
                    {
                        "path": project_dir,
                        "name": "Legacy Hidden",
                        "hidden": True,
                    }
                ]
            }
        )

        project = cm.get_projects(include_hidden=True)[0]

        self.assertTrue(project["archived"])
        self.assertTrue(project["hidden"])
        self.assertEqual(cm.get_projects(include_hidden=False), [])

    def test_migrates_legacy_model_config_to_provider_group(self):
        cm = self._create_config_manager(
            {
                "llm_provider": "openai",
                "api_key": "legacy-key",
                "base_url": "https://legacy.example",
                "model_name": "legacy-model",
                "deepseek_thinking_enabled": False,
                "deepseek_reasoning_effort": "max",
            }
        )

        profile = cm.get_model_profile()

        self.assertEqual(profile["provider"], "openai")
        self.assertEqual(profile["api_key"], "legacy-key")
        self.assertEqual(profile["base_url"], "https://legacy.example")
        self.assertEqual(profile["model_name"], "legacy-model")
        self.assertFalse(profile["deepseek_thinking_enabled"])
        self.assertEqual(profile["deepseek_reasoning_effort"], "max")
        self.assertEqual(cm.get("llm_provider"), "openai")
        self.assertEqual(cm.get("model_name"), "legacy-model")
        self.assertEqual(profile["channel_id"], "openai-default-channel")
        self.assertEqual(profile["channel_display_name"], "OpenAI 兼容服务")

    def test_migrates_legacy_anthropic_without_injecting_deepseek_channel(self):
        cm = self._create_config_manager(
            {
                "llm_provider": "anthropic",
                "api_key": "anthropic-key",
                "base_url": "https://anthropic.example",
                "model_name": "claude-legacy",
            }
        )

        channels = cm.get_model_channels()
        profile = cm.get_model_profile()

        self.assertEqual(len(channels), 1)
        self.assertEqual(channels[0]["channel_id"], "anthropic-default-channel")
        self.assertEqual(channels[0]["provider_type"], "anthropic")
        self.assertEqual(profile["model_name"], "claude-legacy")
        self.assertEqual(profile["api_key"], "anthropic-key")

    def test_migrates_provider_configs_to_model_channels(self):
        cm = self._create_config_manager(
            {
                "selected_model_id": "openai-custom",
                "model_provider_configs": {
                    "openai": {
                        "display_name": "Tencent OpenAI",
                        "api_key": "tencent-key",
                        "base_url": "https://tencent.example/v1",
                        "models": [
                            {
                                "id": "openai-custom",
                                "display_name": "GLM Test",
                                "model_name": "glm-test",
                            }
                        ],
                    }
                },
            }
        )

        channels = cm.get_model_channels()
        profile = cm.get_model_profile("openai-custom")

        self.assertEqual(len(channels), 1)
        self.assertTrue(any(channel["channel_id"] == "openai-default-channel" for channel in channels))
        self.assertEqual(profile["channel_display_name"], "Tencent OpenAI")
        self.assertEqual(profile["base_url"], "https://tencent.example/v1")
        self.assertEqual(profile["model_name"], "glm-test")

    def test_set_selected_model_id_syncs_legacy_fields(self):
        cm = self._create_config_manager()
        configs = cm.get_model_provider_configs()
        configs["anthropic"]["api_key"] = "anthropic-key"
        configs["anthropic"]["base_url"] = "https://anthropic.example"
        configs["anthropic"]["models"] = [
            {
                "id": "anthropic-custom",
                "display_name": "Claude Test",
                "model_name": "claude-test",
            }
        ]
        cm.set_model_provider_configs(configs, "anthropic-custom")

        self.assertEqual(cm.get_selected_model_id(), "anthropic-custom")
        self.assertEqual(cm.get("llm_provider"), "anthropic")
        self.assertEqual(cm.get("api_key"), "anthropic-key")
        self.assertEqual(cm.get("base_url"), "https://anthropic.example")
        self.assertEqual(cm.get("model_name"), "claude-test")

    def test_model_channels_support_multiple_openai_base_urls(self):
        cm = self._create_config_manager()
        channels = [
            {
                "channel_id": "deepseek-channel",
                "display_name": "DeepSeek",
                "provider_type": "openai",
                "api_key": "deepseek-key",
                "base_url": "https://api.deepseek.com",
                "models": [
                    {
                        "id": "shared-model",
                        "display_name": "DeepSeek Chat",
                        "model_name": "deepseek-chat",
                        "deepseek_thinking_enabled": True,
                        "deepseek_reasoning_effort": "high",
                    }
                ],
            },
            {
                "channel_id": "tencent-channel",
                "display_name": "腾讯云",
                "provider_type": "openai",
                "api_key": "tencent-key",
                "base_url": "https://tencent.example/v1",
                "models": [
                    {
                        "id": "shared-model",
                        "display_name": "GLM",
                        "model_name": "glm-test",
                    }
                ],
            },
        ]

        cm.set_model_channels(channels, "shared-model-2")
        profiles = cm.iter_model_profiles()
        ids = [profile["id"] for profile in profiles]
        selected = cm.get_model_profile()

        self.assertEqual(ids, ["shared-model", "shared-model-2"])
        self.assertEqual(selected["channel_id"], "tencent-channel")
        self.assertEqual(selected["api_key"], "tencent-key")
        self.assertEqual(selected["base_url"], "https://tencent.example/v1")
        self.assertEqual(cm.get("llm_provider"), "openai")
        self.assertEqual(cm.get("model_name"), "glm-test")

    def test_model_reasoning_efforts_are_normalized_and_remembered(self):
        cm = self._create_config_manager()
        channels = [{
            "channel_id": "gpt-channel",
            "display_name": "GPT 渠道",
            "provider_type": "openai",
            "api_key": "test-key",
            "base_url": "https://example.com/v1",
            "models": [{
                "id": "gpt-model",
                "display_name": "GPT-5.5",
                "model_name": "gpt-5.5",
                "reasoning_efforts": ["low", "medium", "high", "invalid", "high"],
                "reasoning_effort": "medium",
            }],
        }]

        cm.set_model_channels(channels, "gpt-model")
        self.assertEqual(cm.get_model_profile()["reasoning_efforts"], ["low", "medium", "high"])
        self.assertTrue(cm.set_model_reasoning_effort("gpt-model", "high"))
        self.assertEqual(cm.get_model_profile()["reasoning_effort"], "high")
        self.assertFalse(cm.set_model_reasoning_effort("gpt-model", "xhigh"))

    def test_non_reasoning_model_does_not_inherit_legacy_effort(self):
        cm = self._create_config_manager()
        cm.set_model_channels([{
            "channel_id": "plain-channel",
            "display_name": "普通渠道",
            "provider_type": "openai",
            "api_key": "test-key",
            "base_url": "https://example.com/v1",
            "models": [{"id": "plain-model", "model_name": "plain-model"}],
        }], "plain-model")

        profile = cm.get_model_profile()
        self.assertEqual(profile["reasoning_efforts"], [])
        self.assertEqual(profile["reasoning_effort"], "")

    def test_set_model_channels_falls_back_when_selected_model_is_removed(self):
        cm = self._create_config_manager()
        channels = [
            {
                "channel_id": "anthropic-channel",
                "display_name": "Anthropic Test",
                "provider_type": "anthropic",
                "api_key": "anthropic-key",
                "base_url": "https://anthropic.example",
                "models": [
                    {
                        "id": "anthropic-new",
                        "display_name": "Claude New",
                        "model_name": "claude-new",
                    }
                ],
            }
        ]

        cm.set_model_channels(channels, "removed-model")

        self.assertEqual(cm.get_selected_model_id(), "anthropic-new")
        self.assertEqual(cm.get("llm_provider"), "anthropic")
        self.assertEqual(cm.get("api_key"), "anthropic-key")
        self.assertEqual(cm.get("base_url"), "https://anthropic.example")
        self.assertEqual(cm.get("model_name"), "claude-new")

    def test_agent_profiles_are_normalized_and_persisted(self):
        cm = self._create_config_manager(
            {
                "agent_profiles": [
                    {
                        "name": "审查助手",
                        "description": "代码审查",
                        "system_prompt": "只做审查",
                        "skill_names": ["browser-automation", "browser-automation", ""],
                        "enabled": True,
                    },
                    {
                        "name": "审查助手",
                        "skill_names": ["command-tools"],
                    },
                    {
                        "name": "",
                        "skill_names": ["ignored"],
                    },
                ]
            }
        )

        profiles = cm.get_agent_profiles()

        self.assertEqual(len(profiles), 2)
        self.assertEqual(profiles[0]["name"], "审查助手")
        self.assertEqual(profiles[0]["skill_names"], ["browser-automation"])
        self.assertNotEqual(profiles[0]["id"], profiles[1]["id"])

        cm.set_agent_profiles(
            [
                {
                    "id": "agent-writer",
                    "name": "写作助手",
                    "description": "输出润色",
                    "system_prompt": "更简洁",
                    "skill_names": ["command-tools"],
                    "enabled": False,
                }
            ]
        )
        stored = cm.get_agent_profile("agent-writer")
        self.assertIsNotNone(stored)
        self.assertEqual(stored["name"], "写作助手")
        self.assertFalse(stored["enabled"])

    def test_mcp_servers_are_normalized_and_persisted(self):
        cm = self._create_config_manager(
            {
                "mcp_servers": [
                    {
                        "name": "Filesystem MCP",
                        "enabled": True,
                        "transport": "stdio",
                        "command": "npx",
                        "args": ["-y", "@modelcontextprotocol/server-filesystem", "D:\\demo"],
                        "env": {"NODE_ENV": "production"},
                    },
                    {
                        "name": "Remote Docs",
                        "transport": "http",
                        "url": "https://example.com/mcp",
                        "headers": {"Authorization": "Bearer token"},
                        "timeout_seconds": 99,
                    },
                ]
            }
        )

        servers = cm.get_mcp_servers()

        self.assertEqual(len(servers), 2)
        self.assertEqual(servers[0]["transport"], "stdio")
        self.assertEqual(servers[0]["command"], "npx")
        self.assertEqual(servers[0]["env"]["NODE_ENV"], "production")
        self.assertEqual(servers[1]["transport"], "streamable_http")
        self.assertEqual(servers[1]["url"], "https://example.com/mcp")
        self.assertEqual(servers[1]["headers"]["Authorization"], "Bearer token")

        cm.set_mcp_servers(
            [
                {
                    "id": "remote-docs",
                    "name": "Remote Docs",
                    "enabled": False,
                    "transport": "streamable_http",
                    "url": "https://docs.example/mcp",
                    "headers": {"X-Token": "abc"},
                    "timeout_seconds": 45,
                }
            ]
        )
        stored = cm.get_mcp_servers()
        self.assertEqual(len(stored), 1)
        self.assertFalse(stored[0]["enabled"])
        self.assertEqual(stored[0]["id"], "remote-docs")
        self.assertEqual(stored[0]["timeout_seconds"], 45)

    def test_mcp_managed_auth_and_runtime_skill_are_preserved(self):
        servers = normalize_mcp_servers(
            [
                {
                    "id": "superset-mcp",
                    "name": "Superset MCP",
                    "transport": "streamable_http",
                    "url": "https://superset.example/mcp",
                    "runtime_skill": "superset-mcp",
                    "auth": {
                        "type": "superset_password",
                        "skill_name": "superset-mcp",
                        "password_field": "SUPERSET_PASSWORD",
                        "ignored": "drop-me",
                    },
                }
            ]
        )
        self.assertEqual(servers[0]["runtime_skill"], "superset-mcp")
        self.assertEqual(servers[0]["auth"]["type"], "superset_password")
        self.assertNotIn("ignored", servers[0]["auth"])

    def test_superset_managed_auth_logs_in_and_keeps_token_in_memory(self):
        def jwt(expiry):
            header = base64.urlsafe_b64encode(b'{"alg":"HS256"}').decode().rstrip("=")
            payload = base64.urlsafe_b64encode(json.dumps({"exp": expiry}).encode()).decode().rstrip("=")
            return f"{header}.{payload}.signature"

        class ConfigStub:
            def get_skill_config(self, _skill_name):
                return {
                    "SUPERSET_BASE_URL": "https://superset.example",
                    "SUPERSET_USERNAME": "admin",
                    "SUPERSET_PASSWORD": "secret",
                    "SUPERSET_PROVIDER": "ldap",
                }

        class Response:
            status_code = 200
            reason_phrase = "OK"

            def json(self):
                return {"access_token": jwt(int(time.time()) + 3600), "refresh_token": "refresh-secret"}

        server = {
            "id": "superset-mcp",
            "timeout_seconds": 30,
            "headers": {},
            "auth": {"type": "superset_password", "skill_name": "superset-mcp"},
        }
        clear_mcp_auth_cache()
        with patch("httpx.post", return_value=Response()) as post:
            first = prepare_mcp_server_config(server, ConfigStub())
            second = prepare_mcp_server_config(server, ConfigStub())
        self.assertEqual(post.call_count, 1)
        self.assertTrue(first["headers"]["Authorization"].startswith("Bearer "))
        self.assertEqual(first["headers"], second["headers"])
        self.assertEqual(server["headers"], {})
        self.assertEqual(post.call_args.kwargs["json"]["provider"], "ldap")

    def test_superset_refresh_401_reauthenticates_once(self):
        def jwt(expiry):
            header = base64.urlsafe_b64encode(b'{"alg":"HS256"}').decode().rstrip("=")
            payload = base64.urlsafe_b64encode(json.dumps({"exp": expiry}).encode()).decode().rstrip("=")
            return f"{header}.{payload}.signature"

        class ConfigStub:
            def get_skill_config(self, _skill_name):
                return {
                    "SUPERSET_BASE_URL": "https://superset.example",
                    "SUPERSET_USERNAME": "admin",
                    "SUPERSET_PASSWORD": "secret",
                }

        class Response:
            reason_phrase = "OK"

            def __init__(self, status_code, payload):
                self.status_code = status_code
                self._payload = payload
                if status_code == 401:
                    self.reason_phrase = "Unauthorized"

            def json(self):
                return self._payload

        expired_login = Response(
            200,
            {"access_token": jwt(int(time.time()) + 1), "refresh_token": "expired-refresh"},
        )
        refresh_401 = Response(401, {"message": "Token has expired"})
        fresh_login = Response(
            200,
            {"access_token": jwt(int(time.time()) + 3600), "refresh_token": "fresh-refresh"},
        )
        server = {
            "id": "superset-mcp-refresh",
            "timeout_seconds": 30,
            "auth": {"type": "superset_password", "skill_name": "superset-mcp"},
        }
        clear_mcp_auth_cache()
        with patch("httpx.post", side_effect=[expired_login, refresh_401, fresh_login]) as post:
            prepare_mcp_server_config(server, ConfigStub())
            prepared = prepare_mcp_server_config(server, ConfigStub())
        self.assertEqual(post.call_count, 3)
        self.assertTrue(prepared["headers"]["Authorization"].startswith("Bearer "))
        self.assertTrue(post.call_args_list[1].args[0].endswith("/api/v1/security/refresh"))

    def test_stdio_runtime_skill_uses_sandbox_environment(self):
        calls = {}

        class ServerParameters:
            def __init__(self, command, args, cwd, env):
                calls["params"] = {"command": command, "args": args, "cwd": cwd, "env": env}

        class Session:
            def __init__(self, _read, _write):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, _exc_type, _exc, _tb):
                return False

            async def initialize(self):
                calls["initialized"] = True

        @asynccontextmanager
        async def stdio_client(_params):
            yield object(), object()

        mcp_module = types.ModuleType("mcp")
        mcp_module.ClientSession = Session
        mcp_module.StdioServerParameters = ServerParameters
        mcp_client_module = types.ModuleType("mcp.client")
        stdio_module = types.ModuleType("mcp.client.stdio")
        stdio_module.stdio_client = stdio_client

        async def exercise():
            with patch.dict(
                sys.modules,
                {"mcp": mcp_module, "mcp.client": mcp_client_module, "mcp.client.stdio": stdio_module},
            ), patch("core.sandbox_runtime.build_sandbox_env", return_value={"SANDBOX": "ready"}) as build_env:
                async with _open_mcp_session(
                    {
                        "transport": "stdio",
                        "command": "python",
                        "args": ["-m", "demo"],
                        "cwd": "D:\\demo",
                        "runtime_skill": "airflow",
                        "env": {"AIRFLOW_API_URL": "https://airflow.example"},
                    }
                ):
                    pass
                build_env.assert_called_once_with(workspace_dir="D:\\demo", skill_id="airflow")

        asyncio.run(exercise())
        self.assertTrue(calls["initialized"])
        self.assertEqual(calls["params"]["env"]["SANDBOX"], "ready")
        self.assertEqual(calls["params"]["env"]["AIRFLOW_API_URL"], "https://airflow.example")

    def test_upsert_mcp_servers_replaces_by_id(self):
        cm = self._create_config_manager(
            {
                "mcp_servers": [
                    {
                        "id": "showdoc",
                        "name": "Old ShowDoc",
                        "enabled": False,
                        "transport": "stdio",
                        "command": "npx",
                        "args": ["-y", "old"],
                    }
                ]
            }
        )

        summary = cm.upsert_mcp_servers(
            [
                {
                    "id": "showdoc",
                    "name": "ShowDoc MCP",
                    "enabled": False,
                    "transport": "stdio",
                    "command": "npx",
                    "args": ["-y", "mcp-showdoc"],
                },
                {
                    "id": "superset-mcp",
                    "name": "Superset MCP",
                    "enabled": False,
                    "transport": "streamable_http",
                    "url": "http://localhost:5008/mcp",
                    "headers": {"Authorization": "Bearer token"},
                },
            ]
        )

        self.assertEqual(summary["added"], 1)
        self.assertEqual(summary["replaced"], 1)
        stored = cm.get_mcp_servers()
        self.assertEqual(len(stored), 2)
        self.assertEqual(stored[0]["name"], "ShowDoc MCP")
        self.assertEqual(stored[0]["args"], ["-y", "mcp-showdoc"])
        self.assertEqual(stored[1]["transport"], "streamable_http")

    def test_upsert_preserves_retirement_of_replaced_legacy_connection(self):
        from core.connection_retirement import pending
        cm = self._create_config_manager()
        old = {"id": "legacy", "name": "Legacy", "enabled": False, "transport": "stdio",
               "command": "python", "connection_ref": "retired-account"}
        # A previously unavailable retirement journal can leave a loaded legacy
        # reference unregistered until this explicit save retries the operation.
        cm.config["mcp_servers"] = [old]
        self.assertIsNone(pending(cm.data_dir, "mcp:legacy"))
        cm.upsert_mcp_servers([{key: value for key, value in old.items() if key != "connection_ref"}])
        self.assertEqual(pending(cm.data_dir, "mcp:legacy")["stage"], "reconfigure")

    def test_parse_mcp_servers_json_supports_named_mcpservers(self):
        payload = parse_mcp_servers_json(
            """
            {
              "mcpServers": {
                "showdoc": {
                  "type": "streamable-http",
                  "url": "https://www.showdoc.com.cn/mcp.php",
                  "headers": {
                    "Authorization": "Bearer token"
                  }
                }
              }
            }
            """
        )
        servers = normalize_mcp_servers(payload)

        self.assertEqual(len(servers), 1)
        self.assertEqual(servers[0]["id"], "showdoc")
        self.assertEqual(servers[0]["name"], "showdoc")
        self.assertEqual(servers[0]["transport"], "streamable_http")
        self.assertEqual(servers[0]["headers"]["Authorization"], "Bearer token")

    def test_parse_mcp_servers_json_supports_mcp_servers_array(self):
        payload = parse_mcp_servers_json(
            {
                "mcp_servers": [
                    {
                        "name": "Filesystem MCP",
                        "type": "stdio",
                        "command": "npx",
                        "args": ["-y", "@modelcontextprotocol/server-filesystem"],
                        "env": [{"key": "NODE_ENV", "value": "production"}],
                    }
                ]
            }
        )
        servers = normalize_mcp_servers(payload)

        self.assertEqual(len(servers), 1)
        self.assertEqual(servers[0]["transport"], "stdio")
        self.assertEqual(servers[0]["command"], "npx")
        self.assertEqual(servers[0]["env"]["NODE_ENV"], "production")

    def test_mcp_url_only_import_and_legacy_stdio_use_http_without_losing_headers(self):
        for transport in (None, "stdio", "http", "streamable-http", "streamable_http"):
            with self.subTest(transport=transport):
                server = {"url": "https://example.com/mcp", "headers": {"Authorization": "Bearer test"}}
                if transport is not None:
                    server["transport"] = transport
                result = normalize_mcp_servers(parse_mcp_servers_json({"mcpServers": {"remote": server}}))[0]
                self.assertEqual(result["transport"], "streamable_http")
                self.assertEqual(result["type"], "streamable_http")
                self.assertEqual(result["headers"], server["headers"])
                self.assertEqual(normalize_mcp_servers([result]), [result])
        local = normalize_mcp_servers([{"command": "npx", "url": "https://example.com/mcp"}])[0]
        self.assertEqual(local["transport"], "stdio")

    def test_parse_mcp_servers_json_supports_direct_server_array(self):
        payload = parse_mcp_servers_json(
            [
                {
                    "id": "remote-docs",
                    "name": "Remote Docs",
                    "transport": "http",
                    "url": "https://docs.example/mcp",
                }
            ]
        )
        servers = normalize_mcp_servers(payload)

        self.assertEqual(len(servers), 1)
        self.assertEqual(servers[0]["id"], "remote-docs")
        self.assertEqual(servers[0]["transport"], "streamable_http")
        self.assertEqual(servers[0]["url"], "https://docs.example/mcp")

    def test_parse_mcp_servers_json_rejects_invalid_payload(self):
        with self.assertRaisesRegex(ValueError, "Invalid MCP JSON"):
            parse_mcp_servers_json("{bad json}")

        with self.assertRaisesRegex(ValueError, "must contain `mcpServers`, `mcp_servers`, or a server list"):
            parse_mcp_servers_json({"unexpected": {"value": True}})

    def test_describe_mcp_import_error_reports_missing_dependency(self):
        self.assertIn(
            "not installed",
            describe_mcp_import_error(ModuleNotFoundError("No module named 'mcp'", name="mcp")),
        )
        self.assertIn(
            "Missing module: httpx_sse",
            describe_mcp_import_error(ModuleNotFoundError("No module named 'httpx_sse'", name="httpx_sse")),
        )

    def test_superset_connection_refusal_unwraps_exception_group(self):
        grouped = ExceptionGroup(
            "unhandled errors in a TaskGroup",
            [ConnectionRefusedError("[WinError 10061] No connection could be made")],
        )
        error = describe_mcp_operation_error(
            {
                "source_skill": "superset-mcp",
                "url": "https://192.168.239.143:5008/mcp",
            },
            McpOperationError("transport", grouped),
        )

        self.assertIn("无法连接远程 Superset MCP 服务", error)
        self.assertIn("superset mcp run", error)
        self.assertNotIn("TaskGroup", error)

    def test_mcp_tls_error_reports_connection_stage(self):
        error = describe_mcp_operation_error(
            {"url": "https://superset.example:5008/mcp"},
            McpOperationError("transport", RuntimeError("SSL: WRONG_VERSION_NUMBER")),
        )

        self.assertIn("TLS", error)
        self.assertIn("transport", error)

    def test_runtime_mcp_requires_dependency_manager(self):
        result = list_mcp_server_tools(
            {
                "id": "sample-runtime",
                "name": "Sample runtime MCP",
                "enabled": True,
                "transport": "stdio",
                "runtime_skill": "sample-runtime",
            }
        )

        self.assertFalse(result["ok"])
        self.assertIn("dependency preparation cannot be verified", result["error"])

    def test_open_streamable_http_transport_prefers_new_api(self):
        calls = {}

        class FakeAsyncClient:
            def __init__(self, headers=None, follow_redirects=None, timeout=None, trust_env=True):
                calls["client_init"] = {
                    "headers": headers,
                    "follow_redirects": follow_redirects,
                    "timeout": timeout,
                }

            async def __aenter__(self):
                calls["client_entered"] = True
                return self

            async def __aexit__(self, exc_type, exc, tb):
                calls["client_exited"] = True

        async def _new_client(url, http_client=None):
            calls["new_api"] = {"url": url, "http_client": http_client}
            yield ("read", "write", "session")

        async def _old_client(*args, **kwargs):
            raise AssertionError("legacy streamablehttp_client should not be used when new API exists")

        fake_streamable_module = types.ModuleType("mcp.client.streamable_http")
        fake_streamable_module.streamable_http_client = asynccontextmanager(_new_client)
        fake_streamable_module.streamablehttp_client = asynccontextmanager(_old_client)
        fake_httpx_module = types.ModuleType("httpx")
        fake_httpx_module.AsyncClient = FakeAsyncClient

        async def _exercise():
            async with _open_streamable_http_transport("https://example.com/mcp", {"Authorization": "Bearer token"}, 12) as streams:
                self.assertEqual(streams, ("read", "write", "session"))

        with patch.dict(
            sys.modules,
            {
                "mcp.client.streamable_http": fake_streamable_module,
                "httpx": fake_httpx_module,
            },
        ):
            asyncio.run(_exercise())

        self.assertEqual(calls["client_init"]["headers"]["Authorization"], "Bearer token")
        self.assertEqual(calls["client_init"]["timeout"], 12)
        self.assertEqual(calls["new_api"]["url"], "https://example.com/mcp")
        self.assertTrue(calls["client_entered"])
        self.assertTrue(calls["client_exited"])

    def test_open_streamable_http_transport_falls_back_to_legacy_api(self):
        calls = {}

        async def _old_client(url, headers=None, timeout=None, sse_read_timeout=None):
            calls["legacy_api"] = {
                "url": url,
                "headers": headers,
                "timeout": timeout,
                "sse_read_timeout": sse_read_timeout,
            }
            yield ("legacy-read", "legacy-write", "legacy-session")

        fake_streamable_module = types.ModuleType("mcp.client.streamable_http")
        fake_streamable_module.streamablehttp_client = asynccontextmanager(_old_client)

        async def _exercise():
            async with _open_streamable_http_transport("https://legacy.example/mcp", {"X-Token": "abc"}, 18) as streams:
                self.assertEqual(streams, ("legacy-read", "legacy-write", "legacy-session"))

        with patch.dict(
            sys.modules,
            {"mcp.client.streamable_http": fake_streamable_module},
        ):
            asyncio.run(_exercise())

        self.assertEqual(calls["legacy_api"]["url"], "https://legacy.example/mcp")
        self.assertEqual(calls["legacy_api"]["headers"]["X-Token"], "abc")
        self.assertEqual(calls["legacy_api"]["timeout"], 18)
        self.assertEqual(calls["legacy_api"]["sse_read_timeout"], 18)

    def test_legacy_sop_templates_are_cleared_and_automations_become_favorites(self):
        cm = self._create_config_manager(
            {
                "sop_templates": [
                    {"id": "office-flow", "name": "办公流程", "steps": [{"title": "确认目标"}]},
                ],
                "automation_tasks": [
                    {"id": "task-1", "name": "旧任务", "template_id": "office-flow", "schedule_type": "manual"}
                ],
            }
        )

        self.assertEqual(cm.config.get("sop_templates"), [])
        favorites = cm.get_favorites()
        self.assertEqual(len(favorites), 1)
        self.assertEqual(favorites[0]["id"], "task-1")
        self.assertFalse(favorites[0]["schedule"]["enabled"])
        self.assertIn("旧版自动化迁移", favorites[0]["prompt"])
        self.assertNotIn("automation_tasks", cm.config)

    def test_migrates_legacy_deepseek_model_name(self):
        cm = self._create_config_manager({"model_name": "deepseek-reasoner"})
        self.assertEqual(cm.get("model_name"), DEFAULT_DEEPSEEK_MODEL)
        with open(self.config_file, "r", encoding="utf-8") as f:
            stored = json.load(f)
        self.assertEqual(stored["model_name"], DEFAULT_DEEPSEEK_MODEL)

    def test_preserves_custom_model_name(self):
        cm = self._create_config_manager({"model_name": "deepseek-r1-custom"})
        self.assertEqual(cm.get("model_name"), "deepseek-r1-custom")

class TestSkillManager(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.mkdtemp()
        self.skills_dir = os.path.join(self.temp_dir, "skills")
        os.makedirs(self.skills_dir)
        
    def tearDown(self):
        shutil.rmtree(self.temp_dir)

    def test_load_skills(self):
        # Create a dummy skill
        skill_name = "test-skill"
        skill_path = os.path.join(self.skills_dir, skill_name)
        os.makedirs(skill_path)
        
        with open(os.path.join(skill_path, "SKILL.md"), "w") as f:
            f.write("---\nname: test-skill\n---\nTest skill description.")
            
        with open(os.path.join(skill_path, "impl.py"), "w") as f:
            f.write("def test_func():\n    return 'hello'")
            
        sm = SkillManager(auto_load=False, load_mcp_tools=False)
        sm.skills_dirs = [self.skills_dir]
        sm.load_skills()
        self.assertIn("test_func", sm.tools)
        self.assertEqual(sm.tools["test_func"](), "hello")

class TestInteractionBridge(unittest.TestCase):
    def test_bridge_singleton(self):
        from core.interaction import bridge
        self.assertIsInstance(bridge, InteractionBridge)

class TestEnvUtils(unittest.TestCase):
    def tearDown(self):
        sandbox_runtime._RUNTIME_CACHE = None

    def test_get_python_executable_returns_empty_when_unavailable(self):
        with patch.object(env_utils.sys, "frozen", True, create=True), \
             patch.object(env_utils.sys, "executable", r"C:\app\deepseek-cowork.exe"), \
             patch.object(env_utils.sys, "exec_prefix", r"C:\app"), \
             patch.object(env_utils.sys, "base_prefix", r"C:\app", create=True), \
             patch("core.env_utils.os.path.isfile", return_value=False), \
             patch("core.env_utils.shutil.which", return_value=None), \
             patch("core.env_utils.os.getenv", return_value=""):
            self.assertEqual(env_utils.get_python_executable(), "")

    def test_get_resource_dir_uses_pyinstaller_runtime_root(self):
        with patch.object(env_utils.sys, "frozen", True, create=True), \
             patch.object(env_utils.sys, "_MEIPASS", r"C:\app\_internal", create=True):
            self.assertEqual(
                env_utils.get_resource_dir(),
                os.path.abspath(r"C:\app\_internal"),
            )

    def test_get_resource_dir_rejects_missing_frozen_runtime_root(self):
        with patch.object(env_utils.sys, "frozen", True, create=True), \
             patch.object(env_utils.sys, "_MEIPASS", "", create=True):
            with self.assertRaisesRegex(RuntimeError, "PyInstaller"):
                env_utils.get_resource_dir()

    def test_get_python_executable_frozen_does_not_fallback_to_system_python(self):
        with patch.object(env_utils.sys, "frozen", True, create=True), \
             patch.object(env_utils.sys, "executable", r"C:\app\deepseek-cowork.exe"), \
             patch.object(env_utils.sys, "exec_prefix", r"C:\Python311"), \
             patch.object(env_utils.sys, "base_prefix", r"C:\Python311", create=True), \
             patch("core.env_utils.os.path.isfile", return_value=False), \
             patch("core.env_utils.shutil.which", return_value=r"C:\Python311\python.exe"), \
             patch("core.env_utils.os.getenv", return_value=""):
            self.assertEqual(env_utils.get_python_executable(), "")

    def test_runtime_snapshot_resolves_bundled_python_node_and_bash(self):
        temp_dir = tempfile.mkdtemp()
        try:
            python_dir = os.path.join(temp_dir, "python_env")
            node_dir = os.path.join(temp_dir, "node_env")
            bash_dir = os.path.join(temp_dir, "_internal", "git_bash_env", "bin")
            os.makedirs(python_dir, exist_ok=True)
            os.makedirs(node_dir, exist_ok=True)
            os.makedirs(bash_dir, exist_ok=True)
            python_exe = os.path.join(python_dir, "python.exe")
            node_exe = os.path.join(node_dir, "node.exe")
            bash_exe = os.path.join(bash_dir, "bash.exe")
            for path in (python_exe, node_exe, bash_exe):
                with open(path, "w", encoding="utf-8") as f:
                    f.write("")
            sandbox_runtime._RUNTIME_CACHE = None
            with patch("core.sandbox_runtime.get_base_dir", return_value=temp_dir), \
                 patch("core.sandbox_runtime.get_app_data_dir", return_value=os.path.join(temp_dir, "data")), \
                 patch("core.sandbox_runtime._copy_runtime_dir", side_effect=lambda source, _name: source), \
                 patch.object(sandbox_runtime.sys, "frozen", True, create=True), \
                 patch.object(env_utils.sys, "frozen", True, create=True):
                snapshot = env_utils.get_runtime_snapshot()
            self.assertEqual(snapshot["python"]["path"], python_exe)
            self.assertEqual(snapshot["node"]["path"], node_exe)
            self.assertEqual(snapshot["bash"]["path"], bash_exe)
            self.assertTrue(snapshot["python"]["available"])
            self.assertTrue(snapshot["node"]["available"])
            self.assertTrue(snapshot["bash"]["available"])
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_build_sandbox_env_adds_skill_dependency_paths(self):
        temp_dir = tempfile.mkdtemp()
        try:
            sandbox_runtime._RUNTIME_CACHE = None
            with patch("core.sandbox_runtime.get_base_dir", return_value=temp_dir), \
                 patch("core.sandbox_runtime.get_app_data_dir", return_value=os.path.join(temp_dir, "data")):
                env = sandbox_runtime.build_sandbox_env(workspace_dir=temp_dir, skill_id="demo-skill")
            self.assertIn(os.path.join("demo-skill", "python", "site-packages"), env["PYTHONPATH"])
            self.assertIn(os.path.join("demo-skill", "node", "node_modules"), env["NODE_PATH"])
            self.assertEqual(env["COWORK_WORKSPACE_DIR"], os.path.abspath(temp_dir))
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_ensure_package_installed_reports_missing_runtime(self):
        env_utils._INSTALL_FAILED.clear()
        with patch.object(env_utils, "get_python_executable", return_value=""), \
             patch.object(env_utils, "_sandbox_can_import", return_value=False):
            with self.assertRaises(RuntimeError) as cm:
                env_utils.ensure_package_installed("openpyxl")
            self.assertIn("bundled Python runtime is missing", str(cm.exception))

    def test_explicit_package_retry_clears_cached_failure(self):
        key = 'python-runner:qa_package'
        env_utils._INSTALL_FAILED[key] = 'previous install failed'
        try:
            with patch.object(env_utils, 'get_python_executable', return_value=env_utils.sys.executable), \
                 patch.object(env_utils, '_inject_skill_python_path'), \
                 patch.object(env_utils, '_sandbox_can_import', side_effect=[False, False, True, True]), \
                 patch('core.sandbox_runtime.install_skill_dependencies', return_value={'ok': True}) as install:
                with self.assertRaisesRegex(RuntimeError, 'previous install failed'):
                    env_utils.ensure_package_installed('qa-package', 'qa_package', skill_id='python-runner')
                env_utils.ensure_package_installed('qa-package', 'qa_package', skill_id='python-runner', retry=True)
                install.assert_called_once()
                self.assertNotIn(key, env_utils._INSTALL_FAILED)
        finally:
            env_utils._INSTALL_FAILED.pop(key, None)
            env_utils._INSTALL_SUCCESS.discard(key)

    def test_ensure_package_installed_uses_sandbox_probe_instead_of_host_import(self):
        env_utils._INSTALL_FAILED.clear()
        env_utils._INSTALL_SUCCESS.clear()
        with patch.object(env_utils, "get_python_executable", return_value="C:\\runtime\\python.exe"), \
             patch.object(env_utils, "_inject_skill_python_path"), \
             patch.object(env_utils, "_sandbox_can_import", side_effect=[False, True, True]) as sandbox_probe, \
             patch("core.sandbox_runtime.install_skill_dependencies", return_value={"ok": True, "installed": True, "message": "ok"}) as installer, \
             patch("core.sandbox_runtime.build_sandbox_env", return_value={"PYTHONPATH": "C:\\sandbox\\site-packages"}), \
             patch.object(env_utils, "_refresh_sys_path"), \
             patch.object(env_utils, "_attach_external_site_packages"), \
             patch.object(env_utils.importlib, "import_module", return_value=object()):
            env_utils.ensure_package_installed("Pillow", "PIL", skill_id="python-runner")

        self.assertEqual(installer.call_count, 1)
        self.assertEqual(sandbox_probe.call_count, 3)
        self.assertIn("python-runner:PIL", env_utils._INSTALL_SUCCESS)

    def test_ensure_package_installed_forces_reinstall_when_cached_skill_dependency_is_stale(self):
        env_utils._INSTALL_FAILED.clear()
        env_utils._INSTALL_SUCCESS.clear()
        with patch.object(env_utils, "get_python_executable", return_value="C:\\runtime\\python.exe"), \
             patch.object(env_utils, "_inject_skill_python_path"), \
             patch.object(env_utils, "_sandbox_can_import", side_effect=[False, False, True]) as sandbox_probe, \
             patch("core.sandbox_runtime.install_skill_dependencies", side_effect=[
                 {"ok": True, "installed": False, "message": "Dependencies already installed."},
                 {"ok": True, "installed": True, "message": "reinstalled"},
             ]) as installer, \
             patch("core.sandbox_runtime.build_sandbox_env", return_value={"PYTHONPATH": "C:\\sandbox\\site-packages"}), \
             patch.object(env_utils, "_refresh_sys_path"), \
             patch.object(env_utils, "_attach_external_site_packages"), \
             patch.object(env_utils.importlib, "import_module", side_effect=ImportError()):
            env_utils.ensure_package_installed("Pillow", "PIL", skill_id="python-runner")

        self.assertEqual(sandbox_probe.call_count, 3)
        self.assertEqual(installer.call_args_list[1].kwargs["force"], True)
        self.assertIn("python-runner:PIL", env_utils._INSTALL_SUCCESS)

    def test_sandbox_import_probe_returns_traceback_details(self):
        completed = subprocess.CompletedProcess(
            args=["python"],
            returncode=1,
            stdout='{"ok": false, "error": "Traceback\\nImportError: boom"}\n',
            stderr="",
        )
        with patch("core.sandbox_runtime.build_sandbox_env", return_value={"PYTHONPATH": "C:\\sandbox\\site-packages"}), \
             patch("subprocess.Popen"), \
             patch("core.tool_output.capture_process", return_value={"stdout":completed.stdout,"stderr":completed.stderr,"exit_code":completed.returncode}):
            probe = env_utils._sandbox_import_probe("C:\\runtime\\python.exe", "markitdown", skill_id="python-runner")

        self.assertFalse(probe["ok"])
        self.assertIn("ImportError: boom", probe["error"])

    def test_ensure_package_installed_includes_import_probe_details_on_failure(self):
        env_utils._INSTALL_FAILED.clear()
        env_utils._INSTALL_SUCCESS.clear()
        with patch.object(env_utils, "get_python_executable", return_value="C:\\runtime\\python.exe"), \
             patch.object(env_utils, "_inject_skill_python_path"), \
             patch.object(env_utils, "_sandbox_can_import", side_effect=[False, False, False]), \
             patch("core.sandbox_runtime.install_skill_dependencies", side_effect=[
                 {"ok": True, "installed": False, "message": "Dependencies already installed."},
                 {"ok": True, "installed": True, "message": "reinstalled"},
             ]), \
             patch("core.sandbox_runtime.build_sandbox_env", return_value={"PYTHONPATH": "C:\\sandbox\\site-packages"}), \
             patch.object(env_utils, "_refresh_sys_path"), \
             patch.object(env_utils, "_attach_external_site_packages"), \
             patch.object(env_utils, "_sandbox_import_probe", return_value={
                 "ok": False,
                 "returncode": 1,
                 "stdout": "",
                 "stderr": "",
                 "error": "Traceback\\nImportError: DLL load failed",
             }), \
             patch.object(env_utils.importlib, "import_module", side_effect=ImportError()):
            with self.assertRaises(RuntimeError) as cm:
                env_utils.ensure_package_installed("markitdown", "markitdown", skill_id="python-runner")

        self.assertIn("still cannot import markitdown", str(cm.exception))
        self.assertIn("DLL load failed", str(cm.exception))

class _DaemonConfigStub:
    def __init__(self, history_dir, values=None, profile=None):
        self._history_dir = history_dir
        self._values = dict(values or {})
        self._profile = profile
    def get_chat_history_dir(self):
        os.makedirs(self._history_dir, exist_ok=True)
        return self._history_dir
    def get(self, key, default=None):
        return self._values.get(key, default)
    def get_model_profile(self, model_id=None):
        return self._profile
    def get_god_mode(self):
        # Existing protocol/recovery fixtures model the previously authorized path.
        return bool(self._values.get("god_mode", True))
    def get_chat_workspace_root(self):
        return os.path.join(self._history_dir, "conversation_workspaces")


class _PromptSkillManagerStub:
    def builtin_skill_catalog(self, available_tool_names, run_context=None):
        return []

    def select_builtin_skill_prompts(self, task, available_tool_names, run_context=None):
        return []

    def builtin_skill_catalog_prompt(self, *args, **kwargs):
        return ""

    def get_tool_definitions(self, *args, **kwargs):
        return []
    def get_system_prompts(self, *args, **kwargs):
        return ""
    def get_brief_skill_prompt(self, skill_name):
        return ""
    def get_skill_display_name(self, skill_name):
        return skill_name
    def get_tools_for_skill(self, _skill_name):
        return []
    def get_tool_record(self, _tool_name):
        return None
    def get_skill_of_tool(self, _tool_name):
        return None

    def is_tool_allowed(self, name, run_mode):
        return True

    def is_tool_visible(self, name, run_mode, discovered_tool_names=None, run_context=None):
        return True

class TestInteractionService(unittest.TestCase):
    def setUp(self):
        self.service = InteractionBridge()

    def _wait_for_pending(self, session_id, timeout=1.0):
        deadline = time.time() + timeout
        while time.time() < deadline:
            pending = self.service.get_pending_request(session_id)
            if pending:
                return pending
            time.sleep(0.01)
        self.fail(f"Pending interaction for {session_id} was not created in time.")

    def test_request_resolve_roundtrip(self):
        result_holder = {}

        def worker():
            result_holder["result"] = self.service.create_request(
                "session-a",
                "approval",
                "continue?",
                timeout_seconds=1,
            )

        thread = threading.Thread(target=worker)
        thread.start()
        pending = self._wait_for_pending("session-a")
        self.assertTrue(self.service.resolve_request(pending["request_id"], True))
        thread.join(1)

        result = result_holder["result"]
        self.assertEqual(result["status"], "completed")
        self.assertTrue(result["approved"])

    def test_sessions_are_isolated(self):
        results = {}

        def worker(session_id):
            results[session_id] = self.service.create_request(
                session_id,
                "text",
                f"input for {session_id}",
                timeout_seconds=1,
            )

        thread_a = threading.Thread(target=worker, args=("session-a",))
        thread_b = threading.Thread(target=worker, args=("session-b",))
        thread_a.start()
        thread_b.start()

        pending_a = self._wait_for_pending("session-a")
        pending_b = self._wait_for_pending("session-b")
        self.assertEqual(pending_a["session_id"], "session-a")
        self.assertEqual(pending_b["session_id"], "session-b")
        self.assertNotEqual(pending_a["request_id"], pending_b["request_id"])

        self.service.resolve_request(pending_a["request_id"], "alpha")
        self.service.resolve_request(pending_b["request_id"], "beta")
        thread_a.join(1)
        thread_b.join(1)

        self.assertEqual(results["session-a"]["text"], "alpha")
        self.assertEqual(results["session-b"]["text"], "beta")

    def test_timeout_returns_timeout_payload(self):
        result = self.service.create_request(
            "session-timeout",
            "approval",
            "continue?",
            timeout_seconds=0.05,
        )
        self.assertEqual(result["status"], "timeout")
        self.assertFalse(result["approved"])

    def test_cancel_session_requests_unblocks_waiter(self):
        result_holder = {}

        def worker():
            result_holder["result"] = self.service.create_request(
                "session-cancel",
                "choice",
                "pick one",
                options=[{"label": "Alpha", "value": "alpha"}],
                timeout_seconds=1,
            )

        thread = threading.Thread(target=worker)
        thread.start()
        self._wait_for_pending("session-cancel")
        self.assertEqual(self.service.cancel_session_requests("session-cancel"), 1)
        thread.join(1)

        result = result_holder["result"]
        self.assertEqual(result["status"], "cancelled")
        self.assertFalse(result["approved"])

    def test_invalid_request_id_is_rejected(self):
        self.assertFalse(self.service.resolve_request("missing-request", True))

    def test_parse_interaction_reply_rejects_invalid_choice(self):
        payload, valid, error = parse_interaction_reply(
            {
                "request_id": "req-choice",
                "kind": "choice",
                "options": [{"label": "Alpha", "value": "alpha"}],
                "allow_free_text": False,
            },
            "unknown",
        )
        self.assertFalse(valid)
        self.assertEqual(payload["status"], "invalid")
        self.assertIn("choice", error)


class TestDaemonState(unittest.TestCase):


    def setUp(self):
        self.temp_dir = tempfile.mkdtemp()
        storage = DesktopChatStorage(os.path.join(self.temp_dir, "chat_history.sqlite"))
        self.ledger = RuntimeLedger(storage)
        storage.runtime_ledger = self.ledger
        self.state = DaemonState(_DaemonConfigStub(self.temp_dir), storage=storage, journal=LedgerJournal(self.ledger))
        self.state.desktop_store = DesktopStore(storage)

    def tearDown(self):
        self.state.skill_catalog.stop_watching()
        self.ledger.close()
        shutil.rmtree(self.temp_dir, ignore_errors=True)

    def _patch_worker_result(self, callback):
        class Worker(TaskWorker):
            agent_manager = None

            def __init__(self, messages, config, workspace_dir, **kwargs):
                super().__init__()
                for name in ("thinking_signal", "content_signal", "tool_call_signal", "tool_result_signal",
                             "observability_signal", "agent_state_signal", "output_signal", "finished_signal"):
                    setattr(self, name, EventSource())
                self.messages = messages
                self.workspace_dir = workspace_dir
                self.options = kwargs
                self.execution_authorization = ExecutionAuthorization.start(
                    config, kwargs["session_id"], kwargs["request_id"], workspace_dir)

            def stop(self):
                self.execution_authorization.cancel()

            def run(self):
                self.finished_signal.emit(callback(self.options["session_id"], self.messages, self.workspace_dir,
                    run_context=self.options.get("run_context"), turn_id=self.options["turn_id"],
                    request_id=self.options["request_id"]))

        replacement = patch("core.engines.cowork.agent.LLMWorker", Worker)
        replacement.start()
        self.addCleanup(replacement.stop)

    def test_is_context_overflow_error(self):
        self.assertTrue(self.state._is_context_overflow_error({"error": "maximum context length exceeded"}))
        self.assertFalse(self.state._is_context_overflow_error({"error": "network timeout"}))

    def test_provider_error_appends_replay_safe_generated_messages(self):
        messages = [{"id": "u1", "role": "user", "content": "start"}]
        generated = [
            {
                "id": "a1",
                "role": "assistant",
                "content": "",
                "tool_calls": [{
                    "id": "call-1",
                    "type": "function",
                    "function": {"name": "read_file", "arguments": "{}"},
                }],
            },
            {"id": "t1", "role": "tool", "tool_call_id": "call-1", "content": "ok"},
        ]

        self.state.append_worker_result_messages(
            "session-error-ledger",
            messages,
            {
                "error": "provider failed",
                "error_type": "RuntimeError",
                "generated_messages": generated,
            },
            "test",
        )

        self.assertEqual([message.get("id") for message in messages], ["u1", "a1", "t1"])

    def test_empty_worker_error_is_normalized_at_daemon_boundary(self):
        result = _normalize_worker_error({
            "error": "",
            "error_type": "PermissionError",
        })

        self.assertEqual(result["error"], "PermissionError: no message")
        self.assertEqual(result["error_type"], "PermissionError")

    def test_request_messages_prefers_ui_snapshot_over_sqlite(self):
        session_id = "desktop-session"
        self.state.chat_storage.save_conversation(
            session_id,
            [{"role": "user", "content": "old sqlite prompt"}],
            title="old",
        )
        snapshot = [
            {"role": "user", "content": "fresh prompt"},
            {"role": "assistant", "content": "fresh answer"},
        ]

        messages = self.state.request_messages(session_id, snapshot)

        self.assertEqual([msg.get("content") for msg in messages], ["fresh prompt", "fresh answer"])
        self.assertEqual([msg.get("content") for msg in self.state.sessions[session_id]], ["fresh prompt", "fresh answer"])

    def test_daemon_steer_commits_user_message_before_worker_acceptance(self):
        session_id = "daemon-guidance-commit"
        observed = {}

        class Worker:
            def steer(inner_self, message, expected_turn_id=None):
                observed["sqlite"] = self.state.chat_storage.get_messages(session_id)
                return {"accepted": True, "turn_id": str(expected_turn_id)}

        self.state.sessions[session_id] = [
            {"id": "u1", "role": "user", "content": "开始"}
        ]
        self.state.active_workers[session_id] = {
            "worker": Worker(),
            "turn_id": "7",
            "run_id": "request-7",
        }
        message = {
            "id": "guide-7",
            "role": "user",
            "content": "继续检查",
            "meta": {
                "same_turn_guidance": True,
                "turn_id": "7",
                "request_id": "request-7",
            },
        }

        self.state.ensure_runtime_run(session_id, "7", "7", "daemon:test", self.state.sessions[session_id])
        result = self.state.steer_session(session_id, "7", message)

        self.assertTrue(result["accepted"])
        self.assertTrue(result["message_committed"])
        self.assertEqual([item["id"] for item in observed["sqlite"]], ["u1", "guide-7"])

    def test_ui_owned_daemon_steer_never_writes_conversation_history(self):
        session_id = "ui-guidance-single-writer"
        committed = [
            {"id": "u1", "role": "user", "content": "开始"},
            {"id": "a1", "role": "assistant", "content": "已显示阶段"},
            {
                "id": "guide-8",
                "role": "user",
                "content": "继续检查",
                "meta": {"same_turn_guidance": True, "turn_id": "8"},
            },
        ]
        self.state.chat_storage.save_conversation_safely(
            session_id,
            committed,
            title="UI owned",
        )

        class Worker:
            def steer(inner_self, message, expected_turn_id=None):
                return {"accepted": True, "turn_id": str(expected_turn_id)}

        self.state.sessions[session_id] = copy.deepcopy(committed[:1])
        self.state.active_workers[session_id] = {
            "worker": Worker(),
            "turn_id": "8",
            "run_id": "request-8",
            "writer_owner": "ui:1234",
        }

        self.state.ensure_runtime_run(session_id, "8", "8", "ui:1234", committed)
        with patch.object(self.state, "save_session") as save_session:
            result = self.state.steer_session(
                session_id,
                "8",
                copy.deepcopy(committed[-1]),
            )

        self.assertTrue(result["accepted"])
        self.assertFalse(result["message_committed"])
        self.assertEqual(result["history_writer_owner"], "ui:1234")
        save_session.assert_not_called()
        self.assertEqual(
            [item["id"] for item in self.state.chat_storage.get_messages(session_id)],
            ["u1", "a1", "guide-8"],
        )

    def test_run_llm_sync_uses_snapshot_and_dedupes_current_user_message(self):
        session_id = "desktop-dedupe"
        snapshot = [
            {"id": "user-first", "role": "user", "content": "first"},
            {"id": "assistant-reply", "role": "assistant", "content": "reply"},
            {"id": "user-continue", "role": "user", "content": "continue"},
        ]
        captured = {}

        def run_once(sid, worker_messages, workspace_dir, run_context=None, turn_id=None, request_id=None):
            captured["messages"] = list(worker_messages)
            captured["turn_id"] = turn_id
            captured["request_id"] = request_id
            return {"generated_messages": [{"id": "assistant-done", "role": "assistant", "content": "done"}]}

        self._patch_worker_result(run_once)

        self.state.run_llm_sync(
            session_id,
            "continue",
            workspace_dir=self.temp_dir,
            run_context={},
            messages_snapshot=snapshot,
            user_message_id="user-continue",
        )

        self.assertEqual([msg.get("content") for msg in captured["messages"]], ["first", "reply", "continue"])
        self.assertTrue(captured["turn_id"])
        self.assertTrue(captured["request_id"])
        saved_messages = self.state.chat_storage.get_messages(session_id)
        self.assertEqual([msg.get("content") for msg in saved_messages], ["first", "reply", "continue", "done"])

    def test_ui_owned_run_llm_sync_leaves_history_commit_to_ui(self):
        session_id = "ui-owned-sync"
        self._patch_worker_result(lambda *_args, **_kwargs: {
            "content": "done",
            "generated_messages": [
                {"id": "assistant-ui-sync", "role": "assistant", "content": "done"}
            ],
        })

        result = self.state.run_llm_sync(
            session_id,
            "hello",
            workspace_dir=self.temp_dir,
            messages_snapshot=[
                {"id": "user-ui-sync", "role": "user", "content": "hello"}
            ],
            user_message_id="user-ui-sync",
            request_id="run-ui-sync",
            turn_id="turn-ui-sync",
            writer_owner="ui:test",
        )

        self.assertEqual(result["content"], "done")
        self.assertFalse(self.state.chat_storage.has_conversation(session_id))
        manifest = self.state.runtime_journal.load_manifest(session_id)
        self.assertFalse(manifest.get("pending_commit_run_id"))

    def test_run_llm_sync_classifies_provider_error_as_failed(self):
        session_id = "desktop-provider-failed"
        self._patch_worker_result(lambda *_args, **_kwargs: {
            "error": "upstream unavailable",
            "generated_messages": [],
        })

        result = self.state.run_llm_sync(
            session_id,
            "hello",
            workspace_dir=self.temp_dir,
            request_id="run-provider-failed",
            turn_id="turn-provider-failed",
        )

        self.assertEqual(result["_runtime_terminal"], "failed")
        run = self.state.runtime_journal.get_run(
            session_id,
            "run-provider-failed",
        )
        self.assertEqual(run["status"], "failed")
        self.assertNotEqual(run["status"], "interrupted")

    def test_run_llm_sync_stop_wins_over_late_success(self):
        session_id = "desktop-stop-wins"
        run_id = "run-stop-wins"

        def late_success(*_args, **_kwargs):
            self.state.runtime_journal.interrupt_run(
                session_id,
                run_id,
                reason="interrupted by user",
            )
            return {
                "content": "late success must not win",
                "generated_messages": [{
                    "id": "late-assistant",
                    "role": "assistant",
                    "content": "late success must not win",
                }],
            }

        self._patch_worker_result(late_success)

        result = self.state.run_llm_sync(
            session_id,
            "stop this run",
            workspace_dir=self.temp_dir,
            request_id=run_id,
            turn_id="turn-stop-wins",
            writer_owner="ui:test",
        )

        self.assertEqual(result["_runtime_terminal"], "interrupted")
        self.assertIn("interrupted", result["error"].lower())
        run = self.state.runtime_journal.get_run(session_id, run_id)
        self.assertEqual(run["status"], "interrupted")
        manifest = self.state.runtime_journal.load_manifest(session_id)
        self.assertFalse(manifest.get("pending_commit_run_id"))

    def test_save_session_uses_shared_persistence_filter(self):
        session_id = "daemon-persistence-filter"
        self.state.sessions[session_id] = [
            {"id": "u1", "role": "user", "content": "问题"},
            {
                "id": "skill-context",
                "role": "system",
                "content": "runtime only",
                "meta": {
                    "kind": "skill_context",
                    "source": "skill_prompt_query_match",
                },
            },
            {"id": "a1", "role": "assistant", "content": "回答"},
        ]

        self.state.save_session(session_id)

        self.assertEqual(
            [message["id"] for message in self.state.sessions[session_id]],
            ["u1", "skill-context", "a1"],
        )
        self.assertEqual(
            [message["id"] for message in self.state.chat_storage.get_messages(session_id)],
            ["u1", "skill-context", "a1"],
        )

    def test_snapshot_restores_context_after_idle_suspend(self):
        session_id = "desktop-after-idle"
        self.state.sessions[session_id] = [{"role": "user", "content": "stale memory"}]
        self.state.last_activity = time.time() - (23 * 60)
        self.state.idle_timeout = 10 * 60
        self.state.maybe_suspend()
        self.assertNotIn(session_id, self.state.sessions)
        snapshot = [
            {"role": "user", "content": "fresh after idle"},
            {"role": "assistant", "content": "still here"},
        ]

        messages = self.state.request_messages(session_id, snapshot)

        self.assertEqual([msg.get("content") for msg in messages], ["fresh after idle", "still here"])

    def test_idle_suspend_never_saves_snapshot_and_skips_active_worker(self):
        session_id = "long-running-session"
        self.state.sessions[session_id] = [
            {"id": "u1", "role": "user", "content": "keep"}
        ]
        self.state.active_workers[session_id] = {"worker": object(), "turn_id": "turn-1"}
        self.state.last_activity = time.time() - (23 * 60)
        self.state.idle_timeout = 10 * 60

        with patch.object(self.state, "save_session") as save_session:
            self.state.maybe_suspend()
            self.assertIn(session_id, self.state.sessions)
            self.assertFalse(self.state.suspended)
            self.state.active_workers.clear()
            self.state.maybe_suspend()

        save_session.assert_not_called()
        self.assertEqual(self.state.sessions, {})
        self.assertTrue(self.state.suspended)

    def test_missing_in_memory_session_cannot_write_empty_snapshot(self):
        session_id = "missing-memory-session"
        self.state.chat_storage.save_conversation_safely(
            session_id,
            [{"id": "u1", "role": "user", "content": "keep"}],
        )

        self.assertFalse(self.state.save_session(session_id))
        self.assertEqual(
            [item["content"] for item in self.state.chat_storage.get_messages(session_id)],
            ["keep"],
        )

    def test_daemon_sqlite_conflict_records_explicit_commit_conflict(self):
        session_id = "daemon-conflict-session"
        run_id = "daemon-conflict-run"
        baseline = [{"id": "u1", "role": "user", "content": "committed"}]
        divergent = [{"id": "u1", "role": "user", "content": "different"}]
        self.state.chat_storage.save_conversation_safely(session_id, baseline)
        self.state.runtime_journal.begin_run(
            session_id,
            run_id,
            writer_owner="daemon:1",
            base_messages=baseline,
        )
        self.state.sessions[session_id] = divergent

        self.assertFalse(self.state.save_session(session_id, run_id=run_id))
        self.assertEqual(
            [item["content"] for item in self.state.chat_storage.get_messages(session_id)],
            ["committed"],
        )
        manifest = self.state.runtime_journal.load_manifest(session_id)
        self.assertFalse(manifest.get("pending_commit_run_id"))
        run = self.state.runtime_journal.get_run(session_id, run_id)
        self.assertEqual(run.get("commit_status"), "conflict")
        self.assertIn("diverged", run.get("commit_error") or "")

    def test_deepseek_v4_uses_large_context_budget(self):
        state = DaemonState(
            _DaemonConfigStub(
                self.temp_dir,
                values={"context_budget_ratio": 0.8},
                profile={"model_name": "deepseek-v4-pro"},
            )
        )

        self.assertEqual(state._context_window_tokens({"selected_model_id": "openai-default"}), 1000000)
        self.assertEqual(state._context_budget_threshold({"selected_model_id": "openai-default"}), 800000)

    def test_gpt_5_6_uses_documented_context_budget(self):
        state = DaemonState(
            _DaemonConfigStub(
                self.temp_dir,
                values={"context_budget_ratio": 0.8},
                profile={"model_name": "gpt-5.6-terra"},
            )
        )

        self.assertEqual(state._context_window_tokens({"selected_model_id": "openai-default"}), 1050000)
        self.assertEqual(state._context_budget_threshold({"selected_model_id": "openai-default"}), 840000)

    def test_deepseek_v4_does_not_compress_under_budget(self):
        state = DaemonState(
            _DaemonConfigStub(
                self.temp_dir,
                values={"context_budget_ratio": 0.8},
                profile={"model_name": "deepseek-v4-pro"},
            )
        )
        session_id = "im-v4-under-budget"
        im_key = build_im_session_key("u1", "chat-a", "2026-05-25")
        state.chat_storage.upsert_im_session("feishu", im_key, session_id)
        messages = [{"role": "user", "content": "x" * 800000}]

        self.assertIsNone(state._build_overflow_retry_messages(session_id, messages, run_context={}, force=False))

    def test_budget_compression_keeps_recent_tail_and_summary(self):
        state = DaemonState(
            _DaemonConfigStub(
                self.temp_dir,
                values={
                    "context_window_tokens": 1000,
                    "context_budget_ratio": 0.5,
                    "context_compression_recent_keep_turns": 2,
                },
                profile={"model_name": "small-model"},
            )
        )
        session_id = "im-budget-compress"
        im_key = build_im_session_key("u1", "chat-b", "2026-05-25")
        state.chat_storage.upsert_im_session("feishu", im_key, session_id)
        messages = [
            {"role": "user", "content": "目标 " + ("x" * 1000)},
            {"role": "assistant", "content": "决定采用方案 A"},
            {"role": "user", "content": "继续 " + ("y" * 1000)},
            {"role": "assistant", "content": "完成处理"},
        ]

        compressed = state._build_overflow_retry_messages(session_id, messages, run_context={}, force=False)

        self.assertIsNotNone(compressed)
        self.assertEqual(compressed[0]["role"], "system")
        self.assertIn("Context Summary", compressed[0]["content"])
        self.assertEqual(compressed[-2:], messages[-2:])

    def test_compression_boundary_keeps_tool_round_together(self):
        state = DaemonState(
            _DaemonConfigStub(
                self.temp_dir,
                values={
                    "context_window_tokens": 1000,
                    "context_budget_ratio": 0.5,
                    "context_compression_recent_keep_turns": 2,
                },
                profile={"model_name": "small-model"},
            )
        )
        session_id = "im-tool-boundary"
        im_key = build_im_session_key("u1", "chat-c", "2026-05-25")
        state.chat_storage.upsert_im_session("feishu", im_key, session_id)
        tool_assistant = {
            "role": "assistant",
            "content": "",
            "reasoning_content": "need tool",
            "tool_calls": [
                {
                    "id": "call-1",
                    "type": "function",
                    "function": {"name": "demo", "arguments": "{}"},
                }
            ],
        }
        tool_result = {"role": "tool", "tool_call_id": "call-1", "content": "ok"}
        messages = [
            {"role": "user", "content": "old " + ("x" * 2500)},
            {"role": "assistant", "content": "old answer"},
            tool_assistant,
            tool_result,
            {"role": "assistant", "content": "done"},
        ]

        compressed = state._build_overflow_retry_messages(session_id, messages, run_context={}, force=False)

        self.assertEqual(compressed[1], tool_assistant)
        self.assertEqual(compressed[2], tool_result)


class TestAgentSystemPrompt(unittest.TestCase):
    def test_tool_arguments_parse_once_and_invalid_calls_close_without_execution(self):
        from core.llm.providers import LLMProvider

        class Skills(_PromptSkillManagerStub):
            def __init__(self):
                self.calls = []
            def check_for_updates(self):
                return False
            def get_tool_record(self, name):
                return {"source_kind": "core_builtin", "read_only": True}
            def call_tool(self, name, args, context=None):
                self.calls.append((name, args))
                return "read result"

        class Provider(LLMProvider):
            provider_name = "fixture"
            model_name = "fixture"
            base_url = ""
            thinking_enabled = False
            def __init__(self, raw, call_id):
                self.raw, self.call_id, self.calls = raw, call_id, 0
            def chat_stream(self, messages, tools=None, prompt_cache_key=None, request_context=None):
                self.calls += 1
                if self.calls == 1:
                    yield {"type": "tool_call", "index": 0, "id": self.call_id,
                           "function": {"name": "read_file", "arguments": self.raw}}
                else:
                    yield {"type": "content", "content": "done"}

        cases = [(raw, valid, "argument-call") for raw, valid in [
            (' {"path": "sample.txt"} ', True), ('', True), (' \n\t ', True),
            ('{"path":', False), ('[1]', False), ('false', False), ('null', False), ('""', False),
        ]] + [('{}', False, None)]
        for raw, valid, call_id in cases:
            with self.subTest(raw=raw, call_id=call_id), tempfile.TemporaryDirectory() as directory:
                manager, provider, finished = Skills(), Provider(raw, call_id), []
                with patch("core.agent.SkillManager", return_value=manager), \
                     patch("core.agent.LLMFactory.create_provider", return_value=provider):
                    worker = LLMWorker([{"role": "user", "content": "read"}],
                        _DaemonConfigStub(directory, values={"api_key": "test-key"}), workspace_dir=directory,
                        session_id="arguments", request_id="run", turn_id="turn", run_context={"mode": RUN_MODE_EXECUTION})
                    worker.finished_signal.subscribe(finished.append)
                    with patch("core.agent.json.loads", wraps=json.loads) as parse:
                        worker.run()
                if call_id is None:
                    self.assertIn("缺少 tool_call_id", finished[0]["error"])
                    self.assertEqual(manager.calls, [])
                    self.assertFalse(any(message.get("tool_calls") for message in finished[0]["generated_messages"]))
                    continue
                self.assertEqual(sum(call.args[0] == raw for call in parse.call_args_list), int(bool(raw.strip())))
                self.assertNotIn("error", finished[0])
                expected_args = {"path": "sample.txt"} if raw.strip() else {}
                self.assertEqual(manager.calls, [("read_file", expected_args)] if valid else [])
                generated = finished[0]["generated_messages"]
                assistant = next(message for message in generated if message.get("tool_calls"))
                self.assertEqual(assistant["tool_calls"][0]["function"]["arguments"], raw)
                result = next(message for message in generated if message.get("role") == "tool")
                self.assertEqual(result["tool_call_id"], "argument-call")
                if not valid:
                    self.assertEqual(result["result_obj"]["status"], "invalid_tool_call")

    def test_permission_context_does_not_rewrite_stable_prefix_or_tool_definitions(self):
        from core.execution_authorization import ExecutionAuthorization
        with tempfile.TemporaryDirectory() as directory:
            worker = self._build_prompt_worker(directory)
            stable = worker._build_stable_system_prompt()
            tools = list(worker.tools)
            snapshot = {"python": {"available": False}, "node": {"available": False}, "bash": {"available": False}}
            full_runtime = worker._build_runtime_context_prompt(snapshot)
            worker.execution_authorization = ExecutionAuthorization("session-1", "run", False, os.path.join(directory, "artifacts", "run"))
            restricted_runtime = worker._build_runtime_context_prompt(snapshot)
            self.assertEqual(worker._build_stable_system_prompt(), stable)
            self.assertEqual(worker.tools, tools)
            self.assertNotIn("# 当前运行的执行授权", full_runtime)
            self.assertTrue(restricted_runtime.startswith(full_runtime))
            self.assertIn(worker.execution_authorization.artifact_root, restricted_runtime)

    def _build_prompt_worker(self, temp_dir):
        with patch("core.agent.SkillManager", return_value=_PromptSkillManagerStub()):
            worker = LLMWorker(
                [],
                _DaemonConfigStub(temp_dir),
                workspace_dir=temp_dir,
                session_id="session-1",
                conversation_id="conversation-1",
                run_context={"mode": RUN_MODE_EXECUTION},
            )
        worker._prompt_context_date = "2026-06-16"
        return worker

    def test_request_prompt_appends_runtime_context_to_the_ledger(self):
        temp_dir = tempfile.mkdtemp()
        try:
            worker = self._build_prompt_worker(temp_dir)
            current_messages = [
                {"role": "system", "content": worker._build_stable_system_prompt()},
                {"role": "user", "content": "hello"},
            ]
            runtime_prompt = worker._build_runtime_context_prompt(
                {
                    "python": {"available": True, "version": "3.a", "path": "python-a.exe"},
                    "node": {"available": False},
                    "bash": {"available": False},
                    "available_packages": ["stale-package"],
                    "missing_packages": ["another-stale-package"],
                }
            )
            generated_messages = []
            runtime_message = worker._append_runtime_context(
                runtime_prompt,
                current_messages,
                generated_messages,
            )
            request_messages = worker._build_request_messages(current_messages)

            self.assertEqual(request_messages[0]["content"], current_messages[0]["content"])
            self.assertEqual(request_messages[-1]["role"], "system")
            self.assertIn("# 当前运行状态", request_messages[-1]["content"])
            self.assertIn("应用 Python 路径:", runtime_prompt)
            self.assertIn("沙盒 Python 版本: 3.a", runtime_prompt)
            self.assertIn("Node.js 不随应用分发", runtime_prompt)
            self.assertNotIn("JavaScript、JSON 和前端脚本可优先使用", runtime_prompt)
            self.assertNotIn("运行时库检测", runtime_prompt)
            self.assertNotIn("stale-package", runtime_prompt)
            self.assertEqual(len(current_messages), 3)
            self.assertEqual(generated_messages, [runtime_message])
            self.assertEqual(runtime_message["meta"]["kind"], "runtime_context")
            self.assertTrue(runtime_message["meta"]["hidden"])

            self.assertIsNone(
                worker._append_runtime_context(
                    runtime_prompt,
                    current_messages,
                    generated_messages,
                )
            )
            self.assertEqual(request_messages, current_messages)
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_retired_ppt_flags_do_not_change_runtime_or_stable_prompt(self):
        temp_dir = tempfile.mkdtemp()
        try:
            worker = self._build_prompt_worker(temp_dir)
            worker.run_context.update({
                "workflow_mode": WORKFLOW_MODE_OFFICE_HTML_FIRST,
                "office_output_profile": "ppt",
            })
            original_runtime = worker._build_runtime_context_prompt({})
            original_stable = worker._build_stable_system_prompt()
            worker.run_context.update({
                "ppt_agent_mode": True,
                "ppt_agent_output_format": "pptx",
                "ppt_agent_template_file": os.path.join(temp_dir, "template.pptx"),
                "ppt_agent_renderer": "powerpoint",
                "ppt_agent_visual_status": "validating",
                "ppt_agent_template_screenshots": ["slide-1.png"],
            })
            first = worker._build_runtime_context_prompt({})
            worker.run_context["ppt_agent_visual_status"] = "verified"
            worker.run_context["ppt_agent_template_screenshots"] = [
                "slide-1.png",
                "slide-2.png",
            ]
            second = worker._build_runtime_context_prompt({})

            self.assertEqual(first, original_runtime)
            self.assertEqual(first, second)
            self.assertEqual(worker._build_stable_system_prompt(), original_stable)
            self.assertNotIn("模板截图数量", first)
            self.assertNotIn("视觉校验状态", first)
            self.assertNotIn("template.pptx", first)
            self.assertNotIn("PowerPoint.Application", first)
            self.assertNotIn("PPT Agent", first)
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_request_prefix_diagnostic_rejects_history_rewrites(self):
        temp_dir = tempfile.mkdtemp()
        try:
            worker = self._build_prompt_worker(temp_dir)
            events = []
            worker.observability_signal.subscribe(events.append)
            previous = [
                {"role": "system", "content": "stable"},
                {"role": "user", "content": "hello"},
            ]
            current = previous + [{"role": "assistant", "content": "done"}]

            self.assertEqual(
                worker._verify_request_prefix(previous, current, "chat_completions"),
                current,
            )
            self.assertTrue(events[-1]["ok"])
            self.assertEqual(events[-1]["matched_message_count"], 2)

            rewritten = [dict(previous[0]), {"role": "user", "content": "changed"}]
            with self.assertRaisesRegex(RuntimeError, "first_difference_index=1"):
                worker._verify_request_prefix(previous, rewritten, "chat_completions")
            self.assertFalse(events[-1]["ok"])
            self.assertEqual(events[-1]["first_difference_index"], 1)
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_previous_provider_prefix_is_recovered_across_worker_restarts(self):
        temp_dir = tempfile.mkdtemp()
        try:
            worker = self._build_prompt_worker(temp_dir)
            request_messages = [
                {"role": "system", "content": "stable"},
                {"role": "user", "content": "first"},
                {
                    "role": "system",
                    "content": "runtime v1",
                    "meta": {
                        "hidden": True,
                        "kind": "runtime_context",
                        "ledger_revision": 1,
                    },
                },
                {"role": "assistant", "content": "first answer"},
                {"role": "user", "content": "second"},
                {
                    "role": "system",
                    "content": "runtime v2",
                    "meta": {"hidden": True, "kind": "runtime_context_update"},
                },
            ]
            sanitized = [
                {key: value for key, value in message.items() if key != "meta"}
                for message in request_messages
            ]

            recovered = worker._previous_request_prefix_from_ledger(
                request_messages,
                sanitized,
            )

            self.assertEqual(recovered, sanitized[:3])
            self.assertEqual(
                worker._verify_request_prefix(recovered, sanitized, "chat_completions"),
                sanitized,
            )
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_stable_system_prompt_ignores_runtime_snapshot_changes(self):
        temp_dir = tempfile.mkdtemp()
        try:
            worker = self._build_prompt_worker(temp_dir)
            worker._stable_system_prompt = None
            first = worker._build_stable_system_prompt()
            worker.tools = [{"type": "function", "function": {"name": "bash"}}]
            worker._prompt_context_date = "2026-06-17"
            second = worker._build_stable_system_prompt()

            self.assertEqual(first, second)
            self.assertNotIn("当前日期", first)
            self.assertNotIn("当前可用工具清单（仅以下工具真正暴露给你，可直接调用）", first)
            self.assertNotIn("JavaScript、JSON 和前端脚本可优先使用", first)
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_project_roots_add_one_runtime_line_only(self):
        with tempfile.TemporaryDirectory() as root:
            worker = self._build_prompt_worker(root)
            snapshot = {"python": {}, "node": {}, "bash": {}}
            stable = worker._build_stable_system_prompt()
            single = worker._build_runtime_context_prompt(snapshot)
            other = os.path.join(root, "examples")
            worker.run_context["workspace_roots"] = [other, root]
            line = "其他工作区文件夹: " + json.dumps([other], ensure_ascii=False)
            multi = worker._build_runtime_context_prompt(snapshot)
            self.assertEqual(multi, single.replace("当前工作区: " + root, "当前工作区: " + root + "\n" + line))
            self.assertEqual(worker._build_stable_system_prompt(), stable)

    def test_wecom_selection_only_changes_append_only_runtime_context(self):
        temp_dir = tempfile.mkdtemp()
        try:
            worker = self._build_prompt_worker(temp_dir)

            class SkillManagerStub(_PromptSkillManagerStub):
                def get_brief_skill_prompt(self, skill_name):
                    return "[Experience Package] 企业微信办公套件" if skill_name == "wecom-unified" else ""

                def get_skill_display_name(self, skill_name):
                    return "企业微信办公套件" if skill_name == "wecom-unified" else skill_name

            worker.skill_manager = SkillManagerStub()
            snapshot = {
                "python": {"available": True, "version": "3.test", "path": "python.exe"},
                "node": {"available": False},
                "bash": {"available": False},
            }
            worker.run_context["selected_skill_names"] = []
            stable_without_selection = worker._build_stable_system_prompt()
            runtime_without_selection = worker._build_runtime_context_prompt(snapshot)
            worker.run_context["selected_skill_names"] = ["wecom-unified"]
            stable_with_selection = worker._build_stable_system_prompt()
            runtime_with_selection = worker._build_runtime_context_prompt(snapshot)

            self.assertEqual(stable_without_selection, stable_with_selection)
            self.assertNotIn("wecom-unified", runtime_without_selection)
            self.assertIn("wecom-unified", runtime_with_selection)
            self.assertIn("企业微信办公套件", runtime_with_selection)
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_grilling_count_is_dynamic_not_cached_in_stable_prompt(self):
        temp_dir = tempfile.mkdtemp()
        try:
            worker = self._build_prompt_worker(temp_dir)
            snapshot = {
                "python": {"available": True, "version": "3.test", "path": "python.exe"},
                "node": {"available": False},
                "bash": {"available": False},
            }
            stable_prompt = worker._build_stable_system_prompt()
            worker.run_context["mode"] = "grilling"
            worker.run_context["grill_round_count"] = 1
            first_runtime = worker._build_runtime_context_prompt(snapshot)
            worker.run_context["grill_round_count"] = 2
            second_runtime = worker._build_runtime_context_prompt(snapshot)

            self.assertNotIn("当前任务已澄清", stable_prompt)
            self.assertNotIn("最多澄清 3 轮", stable_prompt)
            self.assertIn("已完成 1/10 轮", first_runtime)
            self.assertIn("已完成 2/10 轮", second_runtime)
            self.assertIn("仍未解决的问题、风险、显式假设", second_runtime)
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_stable_system_prompt_is_frozen_per_worker(self):
        temp_dir = tempfile.mkdtemp()
        try:
            worker = self._build_prompt_worker(temp_dir)
            worker._stable_system_prompt = None
            first = worker._get_stable_system_prompt()
            memories_path = os.path.join(temp_dir, "memories.md")
            with open(memories_path, "w", encoding="utf-8") as handle:
                handle.write("new memory that should wait for the next worker")
            second = worker._get_stable_system_prompt()

            self.assertEqual(first, second)
            self.assertNotIn("new memory", second)
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_experience_is_loaded_next_run_with_the_bound_project_only(self):
        from core.memory_store import MemoryStore
        with tempfile.TemporaryDirectory() as directory:
            store = MemoryStore(directory)
            project_a = os.path.join(directory, "project-a")
            project_b = os.path.join(directory, "project-b")
            store.update_experience("全局已验证方法")
            store.update_experience("项目 A 方法", "workspace", project_a)
            store.update_experience("项目 B 方法", "workspace", project_b)
            worker = self._build_prompt_worker(directory)
            worker.memory_project_dir = project_a
            before = worker._get_stable_system_prompt()
            self.assertIn("项目 A 方法", before)
            self.assertNotIn("项目 B 方法", before)
            store.update_experience("本轮新经验", "workspace", project_a)
            self.assertEqual(worker._get_stable_system_prompt(), before)
            next_worker = self._build_prompt_worker(directory)
            next_worker.memory_project_dir = project_a
            self.assertIn("本轮新经验", next_worker._get_stable_system_prompt())
            chat_worker = self._build_prompt_worker(directory)
            self.assertIn("全局已验证方法", chat_worker._get_stable_system_prompt())
            self.assertNotIn("项目 A 方法", chat_worker._get_stable_system_prompt())

    def test_workspace_agents_md_is_appended_to_stable_system_prompt(self):
        temp_dir = tempfile.mkdtemp()
        try:
            with open(os.path.join(temp_dir, "AGENTS.md"), "w", encoding="utf-8-sig") as handle:
                handle.write("请运行项目测试。\n保留现有 API。")

            worker = self._build_prompt_worker(temp_dir)
            prompt = worker._build_stable_system_prompt()

            self.assertIn("# 工作区约定（AGENTS.md）", prompt)
            self.assertIn("请运行项目测试。", prompt)
            self.assertIn("保留现有 API。", prompt)
            self.assertIn("不能覆盖 Cowork 固定的安全与权限策略", prompt)
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_workspace_agents_md_only_reads_workspace_root(self):
        temp_dir = tempfile.mkdtemp()
        try:
            os.makedirs(os.path.join(temp_dir, "nested"))
            with open(os.path.join(temp_dir, "nested", "AGENTS.md"), "w", encoding="utf-8") as handle:
                handle.write("nested instructions")
            with open(os.path.join(temp_dir, "AGENTS.override.md"), "w", encoding="utf-8") as handle:
                handle.write("override instructions")

            worker = self._build_prompt_worker(temp_dir)
            prompt = worker._build_stable_system_prompt()

            self.assertNotIn("# 工作区约定（AGENTS.md）", prompt)
            self.assertNotIn("nested instructions", prompt)
            self.assertNotIn("override instructions", prompt)
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_workspace_agents_md_empty_file_is_ignored(self):
        temp_dir = tempfile.mkdtemp()
        try:
            with open(os.path.join(temp_dir, "AGENTS.md"), "w", encoding="utf-8") as handle:
                handle.write(" \r\n\t")

            worker = self._build_prompt_worker(temp_dir)

            self.assertNotIn("# 工作区约定（AGENTS.md）", worker._build_stable_system_prompt())
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_workspace_agents_md_larger_than_32_kib_is_not_truncated(self):
        temp_dir = tempfile.mkdtemp()
        try:
            content = "规则" * 20000 + "末尾规则"
            with open(os.path.join(temp_dir, "AGENTS.md"), "w", encoding="utf-8") as handle:
                handle.write(content)

            worker = self._build_prompt_worker(temp_dir)
            prompt = worker._build_stable_system_prompt()

            self.assertIn(content, prompt)
            self.assertIn("末尾规则", prompt)
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_new_worker_reloads_workspace_agents_md(self):
        temp_dir = tempfile.mkdtemp()
        try:
            agents_path = os.path.join(temp_dir, "AGENTS.md")
            with open(agents_path, "w", encoding="utf-8") as handle:
                handle.write("first version")
            first_worker = self._build_prompt_worker(temp_dir)
            first_prompt = first_worker._get_stable_system_prompt()

            with open(agents_path, "w", encoding="utf-8") as handle:
                handle.write("second version")
            second_worker = self._build_prompt_worker(temp_dir)
            second_prompt = second_worker._get_stable_system_prompt()

            self.assertIn("first version", first_prompt)
            self.assertNotIn("second version", first_prompt)
            self.assertIn("second version", second_prompt)
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_workspace_agents_md_read_errors_stop_before_provider_call(self):
        temp_dir = tempfile.mkdtemp()
        try:
            with open(os.path.join(temp_dir, "AGENTS.md"), "wb") as handle:
                handle.write(b"\xff\xfe\x00")
            worker = self._build_prompt_worker(temp_dir)
            worker.api_key = "test-key"
            results = []
            worker.finished_signal.subscribe(results.append)

            with patch("core.agent.LLMFactory.create_provider") as create_provider:
                worker.run()

            create_provider.assert_not_called()
            self.assertEqual(len(results), 1)
            self.assertIn("系统提示词加载失败", results[0]["error"])
            self.assertIn("AGENTS.md 解码失败", results[0]["error"])
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_workspace_agents_md_rejects_directory_and_oversized_file(self):
        temp_dir = tempfile.mkdtemp()
        try:
            agents_path = os.path.join(temp_dir, "AGENTS.md")
            os.makedirs(agents_path)
            worker = self._build_prompt_worker(temp_dir)
            with self.assertRaisesRegex(RuntimeError, "不是普通文件"):
                worker._load_workspace_agents_prompt()

            shutil.rmtree(agents_path)
            with open(agents_path, "wb") as handle:
                handle.truncate(10 * 1024 * 1024 + 1)
            next_worker = self._build_prompt_worker(temp_dir)
            with self.assertRaisesRegex(RuntimeError, "超过普通文本文件的 10 MiB 上限"):
                next_worker._load_workspace_agents_prompt()
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_prompt_observability_omits_hash_fields(self):
        temp_dir = tempfile.mkdtemp()
        try:
            worker = self._build_prompt_worker(temp_dir)
            events = []
            worker.observability_signal = type(
                "_Signal",
                (),
                {"emit": lambda _self, payload: events.append(payload)},
            )()

            worker._emit_prompt_observability(
                "stable",
                "runtime",
                [{"role": "system", "content": "stable"}, {"role": "system", "content": "runtime"}],
            )

            self.assertEqual(events[0]["prompt_cache_key"], "conversation-1")
            self.assertNotIn("stable_prompt_hash", events[0])
            self.assertNotIn("runtime_context_hash", events[0])
            self.assertNotIn("tools_hash", events[0])
            self.assertNotIn("message_prefix_hash", events[0])
            self.assertEqual(events[1]["type"], "tool_exposure")
            self.assertEqual(
                set(events[1]["groups"]),
                {
                    "core_builtin_direct",
                    "session_selected",
                    "tool_search_discovered",
                    "other_direct",
                },
            )
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_prompt_observability_reports_tool_exposure_sources(self):
        temp_dir = tempfile.mkdtemp()
        try:
            worker = self._build_prompt_worker(temp_dir)

            class SkillManagerStub(_PromptSkillManagerStub):
                def get_tools_for_skill(self, skill_name):
                    return ["browser_skill_cli"] if skill_name == "browser-automation" else []

                def get_tool_record(self, tool_name):
                    if tool_name == "bash":
                        return {"source_kind": "core_builtin"}
                    return {"source_kind": "optional"}

                def get_skill_of_tool(self, tool_name):
                    return "command-tools" if tool_name == "bash" else "browser-automation"

            worker.skill_manager = SkillManagerStub()
            worker.run_context["selected_skill_names"] = ["browser-automation"]
            worker.run_context["browser_backend"] = {"backend": "external"}
            worker.discovered_tool_names = {"browser_skill_cli"}
            worker.tools = [
                {"type": "function", "function": {"name": "bash"}},
                {"type": "function", "function": {"name": "browser_skill_cli"}},
            ]
            events = []
            worker.observability_signal = type(
                "_Signal",
                (),
                {"emit": lambda _self, payload: events.append(payload)},
            )()

            worker._emit_prompt_observability("stable", "runtime", [])

            exposure = next(event for event in events if event.get("type") == "tool_exposure")
            self.assertEqual(exposure["groups"]["core_builtin_direct"], ["bash"])
            self.assertEqual(exposure["groups"]["session_selected"], ["browser_skill_cli"])
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_dynamic_status_is_after_stable_policy(self):
        temp_dir = tempfile.mkdtemp()
        try:
            worker = self._build_prompt_worker(temp_dir)
            from core.execution_authorization import ExecutionAuthorization
            worker.execution_authorization = ExecutionAuthorization("prompt", "run", True, "")
            worker.workspace_dir = temp_dir
            worker.run_context = {"mode": RUN_MODE_EXECUTION}
            worker.tools = []
            worker.parent_agent_id = ""
            worker.skill_manager = _PromptSkillManagerStub()
            worker.config_manager = _DaemonConfigStub(temp_dir)
            prompt = worker._build_system_prompt(
                {
                    "python": {"available": True, "version": "3.test", "path": "python.exe"},
                    "node": {"available": False},
                    "bash": {"available": False},
                }
            )

            self.assertLess(prompt.index("策略 [持久化]:"), prompt.index("# 当前运行状态"))
            self.assertLess(prompt.index("策略 [能力暴露]:"), prompt.index("当前运行模式: execution"))
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_system_prompt_describes_tool_layers_and_document_boundaries(self):
        temp_dir = tempfile.mkdtemp()
        try:
            worker = self._build_prompt_worker(temp_dir)
            from core.execution_authorization import ExecutionAuthorization
            worker.execution_authorization = ExecutionAuthorization("prompt", "run", True, "")
            worker.workspace_dir = temp_dir
            worker.run_context = {"mode": RUN_MODE_EXECUTION}
            worker.tools = [
                {"type": "function", "function": {"name": "tool_search"}},
                {"type": "function", "function": {"name": "workspace_list_files"}},
                {"type": "function", "function": {"name": "text_file_read"}},
                {"type": "function", "function": {"name": "apply_patch"}},
                {"type": "function", "function": {"name": "run_python_code"}},
                {"type": "function", "function": {"name": "run_node_code"}},
                {"type": "function", "function": {"name": "view_image"}},
            ]
            worker.parent_agent_id = ""
            worker.skill_manager = _PromptSkillManagerStub()
            worker.config_manager = _DaemonConfigStub(temp_dir)

            prompt = worker._build_system_prompt(
                {
                    "python": {"available": True, "version": "3.test", "path": "python.exe"},
                    "node": {"available": True, "version": "20.test", "path": "node.exe"},
                    "bash": {"available": False},
                }
            )

            self.assertIn("能力分层", prompt)
            self.assertIn("ai_skills", prompt)
            self.assertIn("可选能力", prompt)
            self.assertIn("核心内置 Tool 已直接出现在当前工具清单", prompt)
            self.assertIn("不要先用 'tool_search' 搜索这些内置 Tool", prompt)
            self.assertIn("workspace_list_files", prompt)
            self.assertIn("'glob' 只查路径", prompt)
            self.assertIn("text_file_read", prompt)
            self.assertIn("apply_patch", prompt)
            self.assertIn("文本内容", prompt)
            self.assertIn("唯一工具", prompt)
            self.assertIn("读取相关段落", prompt)
            self.assertIn("在提交时检测实际冲突", prompt)
            self.assertIn("*** Begin Patch", prompt)
            self.assertIn("*** End of File", prompt)
            self.assertIn("重复片段必须补足上下文", prompt)
            self.assertIn("删除会一次展示全部路径并要求确认", prompt)
            self.assertNotIn("text_file_" + "write", prompt)
            self.assertNotIn("text_file_" + "update", prompt)
            self.assertIn("documents", prompt)
            self.assertIn("document_read", prompt)
            self.assertIn("用现有 Python 库编辑", prompt)
            self.assertIn("document_render", prompt)
            self.assertIn("view_image", prompt)
            self.assertIn("document_render(review=false)", prompt)
            self.assertIn("document_render(review=true)", prompt)
            self.assertIn("run_python_code", prompt)
            self.assertIn("当前用户环境已检测到 Node.js（node.exe）", prompt)
            self.assertIn("JavaScript、JSON 和前端脚本可优先使用 'run_node_code'", prompt)
            self.assertIn("当前可用工具清单", prompt)
            self.assertNotIn("默认关闭的可选插件", prompt)
            self.assertNotIn("运行时库检测", prompt)
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_workspace_tools_appear_in_prompt_without_workspace_binding(self):
        temp_dir = tempfile.mkdtemp()
        try:
            worker = self._build_prompt_worker(temp_dir)
            worker.run_context = {
                "mode": RUN_MODE_EXECUTION,
                "workspace_mode": "chat_only",
            }
            worker.workspace_dir = None
            worker.discovered_tool_names = set()
            worker.is_subagent = False
            worker.skill_manager = SkillManager(
                workspace_dir=None,
                config_manager=None,
                load_mcp_tools=False,
            )

            worker._refresh_tool_definitions()
            prompt = worker._build_system_prompt(
                {
                    "python": {"available": True, "version": "3.test", "path": "python.exe"},
                    "node": {"available": False},
                    "bash": {"available": False},
                }
            )

            visible_names = {
                item["function"]["name"]
                for item in worker.tools
                if isinstance(item, dict) and isinstance(item.get("function"), dict)
            }
            for name in (
                "workspace_list_files",
                "text_file_read",
                "apply_patch",
                "glob",
                "grep",
                "bash",
            ):
                self.assertIn(name, visible_names)
                self.assertIn(f"`{name}`", prompt)
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_image_turn_keeps_tool_search_available(self):
        worker = LLMWorker.__new__(LLMWorker)
        worker.tools = [
            {"type": "function", "function": {"name": "tool_search"}},
            {"type": "function", "function": {"name": "text_file_read"}},
        ]
        tools = worker._tools_for_messages(
            [
                {
                    "role": "user",
                    "content": "你能看到这张图吗",
                    "content_parts": [{"type": "input_image", "path": "demo.png"}],
                }
            ]
        )

        tool_names = [item["function"]["name"] for item in tools]
        self.assertEqual(tool_names, ["tool_search", "text_file_read"])


class TestLLMWorkerToolLoopGuard(unittest.TestCase):
    def test_deepseek_empty_reasoning_tool_round_continues_after_success_or_error(self):
        from core.llm.providers import OpenAIProvider
        from core.chat_storage import ChatStorage
        from core.agent import sanitize_llm_messages

        class Skills(_PromptSkillManagerStub):
            def get_tool_definitions(self, *args, **kwargs):
                return [{"type": "function", "function": {
                    "name": "read_file", "description": "read",
                    "parameters": {"type": "object", "properties": {}},
                }}]

            def check_for_updates(self):
                return False

            def get_tool_record(self, name):
                return {"source_kind": "core_builtin", "read_only": True}

            def call_tool(self, name, args, context=None):
                return tool_result

        def frame(delta, finish=None):
            return {"choices": [{"delta": delta, "finish_reason": finish}]}

        for failed in (False, True):
            with self.subTest(tool_failed=failed), tempfile.TemporaryDirectory() as directory:
                tool_result = (
                    {"ok": False, "status": "invalid_kind", "error": "目标不是网页。", "executed": False}
                    if failed else {"ok": True, "content": "file contents"}
                )
                client = MagicMock()
                client.chat.completions.create.side_effect = [
                    [frame({"reasoning_content": ""}),
                     frame({"tool_calls": [{"index": 0, "id": "call-empty", "function": {
                         "name": "read_file", "arguments": "{}",
                     }}]}), frame({"reasoning_content": None}, "tool_calls")],
                    [frame({"content": "done"}), frame({}, "stop")],
                ]
                with patch("openai.OpenAI", return_value=client):
                    provider = OpenAIProvider("test-key", "https://api.deepseek.com", "deepseek-flash")
                finished, events = [], []
                with (
                    patch("core.agent.SkillManager", return_value=Skills()),
                    patch("core.agent.LLMFactory.create_provider", return_value=provider),
                ):
                    worker = LLMWorker(
                        [{"role": "user", "content": "read file"}],
                        _DaemonConfigStub(directory, values={"api_key": "test-key"}),
                        workspace_dir=directory, session_id="empty-replay",
                        turn_id="turn-1", request_id="run-1",
                        run_context={"mode": RUN_MODE_EXECUTION},
                    )
                    worker.finished_signal.subscribe(finished.append)
                    worker.observability_signal.subscribe(events.append)
                    worker.run()
                self.assertEqual(len(finished), 1)
                self.assertNotIn("error", finished[0])
                self.assertEqual(finished[0]["content"], "done")
                self.assertEqual(client.chat.completions.create.call_count, 2)
                wire = client.chat.completions.create.call_args.kwargs["messages"]
                assistant = next(message for message in wire if message.get("tool_calls"))
                self.assertEqual(assistant["reasoning_content"], "")
                self.assertEqual(sum(m.get("tool_call_id") == "call-empty" for m in wire), 1)
                attempt = worker.runtime_journal.get_attempt("empty-replay", "run-1:request:2")
                self.assertEqual(attempt["empty_reasoning_message_count"], 1)
                self.assertEqual(attempt["status"], "completed")
                self.assertTrue(any(event["type"] == "provider_empty_reasoning_replayed" for event in events))

                # Reopening the saved tool round must preserve the same native field.
                generated = finished[0]["generated_messages"]
                storage = ChatStorage(os.path.join(directory, "roundtrip.sqlite"))
                storage.save_conversation("roundtrip", generated)
                restored = storage.get_messages("roundtrip")
                native = next(message for message in restored if message.get("tool_calls"))
                self.assertEqual(native["reasoning_content"], "")
                replay = sanitize_llm_messages(restored, require_reasoning_replay=True)
                replay_wire, _ = provider._prepare_chat_completions_messages(replay)
                self.assertEqual(next(m for m in replay_wire if m.get("tool_calls"))["reasoning_content"], "")

    def test_tool_result_is_kept_when_final_journal_write_fails(self):
        class _SkillManagerStub(_PromptSkillManagerStub):
            def __init__(self, *_args, **_kwargs):
                self.calls = []

            def get_tool_definitions(self, *args, **kwargs):
                return [{
                    "type": "function",
                    "function": {
                        "name": "read_file",
                        "description": "read",
                        "parameters": {"type": "object", "properties": {}},
                    },
                }]

            def check_for_updates(self):
                return False

            def get_system_prompts(self, *args, **kwargs):
                return ""

            def get_brief_skill_prompt(self, skill_name):
                return ""

            def get_skill_display_name(self, skill_name):
                return skill_name

            def get_skill_of_tool(self, name):
                return ""

            def get_tool_record(self, name):
                return {"source_kind": "core_builtin"}

            def call_tool(self, name, args, context=None):
                self.calls.append((name, args))
                return {"status": "ok", "content": f"result-{len(self.calls)}"}

            def is_tool_allowed(self, name, run_mode):
                return True

            def is_tool_visible(self, name, run_mode, discovered_tool_names=None, run_context=None):
                return True

        class _ProviderStub:
            provider_name = "stub"
            model_name = "stub-model"
            base_url = "https://provider.example/v1"
            api_protocol = "chat_completions"
            thinking_enabled = False
            requires_responses_replay = False
            requires_deepseek_responses_replay = False

            def chat_stream(self, messages, tools=None, prompt_cache_key=None, request_context=None):
                yield {
                    "type": "tool_call",
                    "index": 0,
                    "id": "call-1",
                    "function": {"name": "read_file", "arguments": "{}"},
                }
                yield {
                    "type": "tool_call",
                    "index": 1,
                    "id": "call-2",
                    "function": {"name": "read_file", "arguments": "{}"},
                }

        temp_dir = tempfile.mkdtemp()
        finished = []
        skill_manager = _SkillManagerStub()
        try:
            with (
                patch("core.agent.SkillManager", return_value=skill_manager),
                patch("core.agent.LLMFactory.create_provider", return_value=_ProviderStub()),
            ):
                worker = LLMWorker(
                    [{"role": "user", "content": "read twice"}],
                    _DaemonConfigStub(temp_dir, values={"api_key": "test-key"}),
                    workspace_dir=temp_dir,
                    session_id="journal-failure-session",
                    turn_id="turn-1",
                    request_id="run-1",
                    run_context={"mode": RUN_MODE_EXECUTION},
                )
                real_record_tool = worker.runtime_journal.record_tool

                def fail_finished_record(session_id, execution_id, payload):
                    if str((payload or {}).get("status") or "") == "succeeded":
                        raise PermissionError("denied")
                    return real_record_tool(session_id, execution_id, payload)

                worker.runtime_journal.record_tool = fail_finished_record
                worker.finished_signal.subscribe(finished.append)
                worker.run()

            self.assertEqual(len(skill_manager.calls), 1)
            self.assertEqual(finished[0].get("error_type"), "RuntimeJournalWriteError")
            generated = finished[0].get("generated_messages") or []
            assistant = next(message for message in generated if message.get("tool_calls"))
            self.assertEqual(len(assistant["tool_calls"]), 2)
            tool_messages = [message for message in generated if message.get("role") == "tool"]
            self.assertEqual({message.get("tool_call_id") for message in tool_messages}, {"call-1", "call-2"})
            skipped = next(message for message in tool_messages if message.get("tool_call_id") == "call-2")
            self.assertTrue((skipped.get("meta") or {}).get("not_executed"))
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_provider_attempt_persists_request_ids_response_id_and_terminal(self):
        provider_calls = []

        class _SkillManagerStub(_PromptSkillManagerStub):
            def get_tool_definitions(self, *args, **kwargs):
                return []

            def check_for_updates(self):
                return False

            def get_system_prompts(self, *args, **kwargs):
                return ""

            def get_brief_skill_prompt(self, skill_name):
                return ""

            def get_skill_display_name(self, skill_name):
                return skill_name

            def get_skill_of_tool(self, name):
                return ""

            def is_tool_allowed(self, name, run_mode):
                return True

            def is_tool_visible(self, name, run_mode, discovered_tool_names=None, run_context=None):
                return True

        class _ProviderStub:
            provider_name = "stub"
            model_name = "stub-model"
            base_url = "https://provider.example/v1"
            api_protocol = "responses"
            thinking_enabled = False

            def chat_stream(
                self,
                messages,
                tools=None,
                prompt_cache_key=None,
                request_context=None,
            ):
                provider_calls.append(
                    {
                        "messages": messages,
                        "tools": tools,
                        "request_context": request_context,
                    }
                )
                yield {
                    "type": "provider_request",
                    "client_request_id": request_context.get("client_request_id"),
                    "provider_request_id": "provider-request-1",
                    "provider_sequence": 1,
                }
                yield {
                    "type": "provider_request",
                    "client_request_id": request_context.get("client_request_id"),
                    "response_id": "response-1",
                    "provider_sequence": 2,
                }
                yield {"type": "content", "content": "done"}
                yield {
                    "type": "provider_terminal",
                    "status": "completed",
                    "response_id": "response-1",
                    "provider_sequence": 9,
                }

        temp_dir = tempfile.mkdtemp()
        finished = []
        try:
            with (
                patch("core.agent.SkillManager", return_value=_SkillManagerStub()),
                patch("core.agent.LLMFactory.create_provider", return_value=_ProviderStub()),
            ):
                worker = LLMWorker(
                    [{"role": "user", "content": "hello"}],
                    _DaemonConfigStub(temp_dir, values={"api_key": "test-key"}),
                    workspace_dir=temp_dir,
                    session_id="attempt-session",
                    turn_id="attempt-turn",
                    request_id="attempt-run",
                    run_context={
                        "mode": RUN_MODE_EXECUTION,
                        "ppt_agent_mode": False,
                        "ppt_agent_strategy": "should-not-reach-provider",
                    },
                )
                worker.finished_signal.subscribe(finished.append)
                worker.run()

            self.assertEqual(finished[0].get("content"), "done")
            attempt_id = "attempt-run:request:1"
            attempt = worker.runtime_journal.get_attempt(
                "attempt-session",
                attempt_id,
            )
            self.assertEqual(attempt.get("client_request_id"), attempt_id)
            self.assertEqual(attempt.get("provider_request_id"), "provider-request-1")
            self.assertEqual(attempt.get("response_id"), "response-1")
            self.assertEqual(attempt.get("last_provider_sequence"), 9)
            self.assertEqual(attempt.get("status"), "completed")
            self.assertEqual(len(provider_calls), 1)
            self.assertNotIn("run_context", provider_calls[0]["request_context"])
            self.assertNotIn("ppt_agent_mode", provider_calls[0]["request_context"])
            self.assertEqual(
                set(provider_calls[0]["request_context"]),
                {
                    "client_request_id",
                    "run_id",
                    "turn_id",
                    "abort_check",
                    "register_stream",
                    "release_stream",
                    "capture_request",
                    "enterprise_questions",
                    "enterprise_accepted",
                    "chat_audit_version",
                    "security_rebuildable",
                    "security_rebuilt",
                },
            )
            self.assertIs(provider_calls[0]["request_context"]["security_rebuildable"], True)
            self.assertIs(provider_calls[0]["request_context"]["security_rebuilt"], False)
            self.assertEqual(provider_calls[0]["request_context"]["enterprise_questions"], [])
            self.assertTrue(callable(provider_calls[0]["request_context"]["enterprise_accepted"]))
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_responses_without_actionable_output_does_not_create_second_request(self):
        class _SkillManagerStub(_PromptSkillManagerStub):
            def get_tool_definitions(self, *args, **kwargs):
                return []

            def check_for_updates(self):
                return False

            def get_system_prompts(self, *args, **kwargs):
                return ""

            def get_brief_skill_prompt(self, skill_name):
                return ""

            def get_skill_display_name(self, skill_name):
                return skill_name

            def get_skill_of_tool(self, name):
                return ""

            def is_tool_allowed(self, name, run_mode):
                return True

            def is_tool_visible(self, name, run_mode, discovered_tool_names=None, run_context=None):
                return True

        class _ProviderStub:
            provider_name = "stub"
            model_name = "stub-model"
            base_url = ""
            api_protocol = "responses"
            thinking_enabled = False
            requires_responses_replay = True

            def __init__(self):
                self.call_count = 0

            def chat_stream(self, messages, tools=None, prompt_cache_key=None, request_context=None):
                self.call_count += 1
                yield {
                    "type": "response_items",
                    "items": [
                        {
                            "id": "reasoning-only",
                            "type": "reasoning",
                            "summary": [],
                        }
                    ],
                }
                yield {"type": "provider_terminal", "status": "completed"}

        temp_dir = tempfile.mkdtemp()
        finished = []
        provider = _ProviderStub()
        try:
            with (
                patch("core.agent.SkillManager", return_value=_SkillManagerStub()),
                patch("core.agent.LLMFactory.create_provider", return_value=provider),
            ):
                worker = LLMWorker(
                    [{"role": "user", "content": "hello"}],
                    _DaemonConfigStub(temp_dir, values={"api_key": "test-key"}),
                    workspace_dir=temp_dir,
                    session_id="responses-empty-session",
                    turn_id="turn-1",
                    request_id="run-1",
                    run_context={"mode": RUN_MODE_EXECUTION},
                )
                worker.finished_signal.subscribe(finished.append)
                worker.run()

            self.assertEqual(provider.call_count, 1)
            self.assertIn("without actionable assistant content", finished[0].get("error", ""))
            self.assertFalse(
                any(
                    message.get("role") == "assistant"
                    for message in finished[0].get("generated_messages") or []
                )
            )
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_repeated_tool_signature_stops_on_third_model_request(self):
        class _SkillManagerStub(_PromptSkillManagerStub):
            def __init__(self, *_args, **_kwargs):
                self.call_count = 0

            def get_tool_definitions(self, *args, **kwargs):
                return []

            def check_for_updates(self):
                return False

            def get_system_prompts(self, *args, **kwargs):
                return ""

            def get_brief_skill_prompt(self, skill_name):
                return ""

            def get_skill_display_name(self, skill_name):
                return skill_name

            def get_skill_of_tool(self, name):
                return ""

            def call_tool(self, name, args, context=None):
                self.call_count += 1
                return {"status": "ok", "content": f"result {self.call_count}"}

            def is_tool_allowed(self, name, run_mode):
                return True

            def is_tool_visible(self, name, run_mode, discovered_tool_names=None, run_context=None):
                return True

        class _ProviderStub:
            provider_name = "stub"
            model_name = "stub-model"
            base_url = ""
            thinking_enabled = False

            def chat_stream(self, messages, tools=None, prompt_cache_key=None, request_context=None):
                yield {
                    "type": "tool_call",
                    "index": 0,
                    "id": f"call-{len([m for m in messages if m.get('role') == 'assistant'])}",
                    "function": {"name": "read_file", "arguments": '{"path":"demo.txt"}'},
                }

        temp_dir = tempfile.mkdtemp()
        finished = []
        try:
            skill_manager_instances = []

            def _skill_manager_factory(*args, **kwargs):
                manager = _SkillManagerStub()
                skill_manager_instances.append(manager)
                return manager

            with (
                patch("core.agent.SkillManager", side_effect=_skill_manager_factory),
                patch("core.agent.LLMFactory.create_provider", return_value=_ProviderStub()),
            ):
                worker = LLMWorker(
                    [{"role": "user", "content": "read demo"}],
                    _DaemonConfigStub(temp_dir, values={"api_key": "test-key"}),
                    workspace_dir=temp_dir,
                    run_context={"mode": RUN_MODE_EXECUTION},
                )
                worker.finished_signal.subscribe(lambda data: finished.append(data))
                worker.run()

            self.assertTrue(finished)
            self.assertIn("连续 3 次重复的工具调用", finished[0]["content"])
            self.assertEqual(skill_manager_instances[0].call_count, 2)
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_tool_execution_exception_is_persisted_as_explicit_tool_result(self):
        class _SkillManagerStub(_PromptSkillManagerStub):
            def __init__(self, *_args, **_kwargs):
                self.call_count = 0

            def get_tool_definitions(self, *args, **kwargs):
                return []

            def check_for_updates(self):
                return False

            def get_system_prompts(self, *args, **kwargs):
                return ""

            def get_brief_skill_prompt(self, skill_name):
                return ""

            def get_skill_display_name(self, skill_name):
                return skill_name

            def get_skill_of_tool(self, name):
                return ""

            def get_tool_record(self, name):
                return {"read_only": name == "read_file", "destructive": False}

            def call_tool(self, name, args, context=None):
                self.call_count += 1
                raise RuntimeError("工具后端不可用")

            def is_tool_allowed(self, name, run_mode):
                return True

            def is_tool_visible(self, name, run_mode, discovered_tool_names=None, run_context=None):
                return True

        class _ProviderStub:
            provider_name = "stub"
            model_name = "stub-model"
            base_url = ""
            thinking_enabled = False

            def __init__(self):
                self.requests = []

            def chat_stream(self, messages, tools=None, prompt_cache_key=None, request_context=None):
                self.requests.append(messages)
                if len(self.requests) == 1:
                    yield {
                        "type": "tool_call",
                        "index": 0,
                        "id": "call-error",
                        "function": {"name": "read_file", "arguments": "{}"},
                    }
                    return
                yield {"type": "content", "content": "已记录工具错误"}

        temp_dir = tempfile.mkdtemp()
        finished = []
        provider = _ProviderStub()
        try:
            with (
                patch("core.agent.SkillManager", return_value=_SkillManagerStub()),
                patch("core.agent.LLMFactory.create_provider", return_value=provider),
            ):
                worker = LLMWorker(
                    [{"role": "user", "content": "读取文件"}],
                    _DaemonConfigStub(temp_dir, values={"api_key": "test-key"}),
                    workspace_dir=temp_dir,
                    run_context={"mode": RUN_MODE_EXECUTION},
                )
                worker.finished_signal.subscribe(finished.append)
                worker.run()

            self.assertEqual(len(provider.requests), 2)
            self.assertEqual(worker.skill_manager.call_count, 3)
            self.assertTrue(finished)
            self.assertNotIn("error", finished[0])
            self.assertTrue(
                any(message.get("tool_calls") for message in provider.requests[1])
            )
            self.assertTrue(
                any(message.get("role") == "tool" for message in provider.requests[1])
            )
            self.assertTrue(
                any(
                    message.get("role") == "system"
                    and "上一轮工具失败" in str(message.get("content") or "")
                    for message in provider.requests[1]
                )
            )
            tool_message = next(
                message
                for message in finished[0]["generated_messages"]
                if message.get("role") == "tool"
            )
            self.assertEqual(tool_message["tool_call_id"], "call-error")
            self.assertIn("工具后端不可用", tool_message["content"])
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_read_only_tool_error_string_is_retried_before_replanning(self):
        class _SkillManagerStub(_PromptSkillManagerStub):
            def __init__(self, *_args, **_kwargs):
                self.call_count = 0

            def get_tool_definitions(self, *args, **kwargs):
                return []

            def check_for_updates(self):
                return False

            def get_system_prompts(self, *args, **kwargs):
                return ""

            def get_brief_skill_prompt(self, skill_name):
                return ""

            def get_skill_display_name(self, skill_name):
                return skill_name

            def get_skill_of_tool(self, name):
                return ""

            def get_tool_record(self, name):
                return {"read_only": True, "destructive": False}

            def call_tool(self, name, args, context=None):
                self.call_count += 1
                if self.call_count < 3:
                    return "Error executing read_file: transient backend failure"
                return {"status": "ok", "content": "recovered"}

            def is_tool_allowed(self, name, run_mode):
                return True

            def is_tool_visible(self, name, run_mode, discovered_tool_names=None, run_context=None):
                return True

        class _ProviderStub:
            provider_name = "stub"
            model_name = "stub-model"
            base_url = ""
            thinking_enabled = False

            def __init__(self):
                self.requests = []

            def chat_stream(self, messages, tools=None, prompt_cache_key=None, request_context=None):
                self.requests.append(messages)
                if len(self.requests) == 1:
                    yield {
                        "type": "tool_call",
                        "index": 0,
                        "id": "call-read-retry",
                        "function": {"name": "read_file", "arguments": "{}"},
                    }
                    return
                yield {"type": "content", "content": "读取成功"}

        temp_dir = tempfile.mkdtemp()
        finished = []
        manager = _SkillManagerStub()
        provider = _ProviderStub()
        try:
            with (
                patch("core.agent.SkillManager", return_value=manager),
                patch("core.agent.LLMFactory.create_provider", return_value=provider),
            ):
                worker = LLMWorker(
                    [{"role": "user", "content": "读取文件"}],
                    _DaemonConfigStub(temp_dir, values={"api_key": "test-key"}),
                    workspace_dir=temp_dir,
                    session_id="string-error-retry-session",
                    turn_id="turn-1",
                    request_id="run-1",
                    run_context={"mode": RUN_MODE_EXECUTION},
                )
                worker.finished_signal.subscribe(finished.append)
                worker.run()

            self.assertEqual(manager.call_count, 3)
            self.assertEqual(len(provider.requests), 2)
            self.assertEqual(finished[0].get("content"), "读取成功")
            tool_message = next(
                message
                for message in finished[0]["generated_messages"]
                if message.get("role") == "tool"
            )
            self.assertIn("recovered", tool_message["content"])
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_repeated_failed_tool_repair_keeps_visible_call_history(self):
        self._check_failed_tool_repair("read_file", expected_calls=6, expected_rounds=2)

    def test_browser_repair_reports_last_failure_after_changing_targets(self):
        self._check_failed_tool_repair("browser_action", expected_calls=3, expected_rounds=3)

    def _check_failed_tool_repair(self, tool_name, expected_calls, expected_rounds):
        class _SkillManagerStub(_PromptSkillManagerStub):
            def __init__(self, *_args, **_kwargs):
                self.call_count = 0

            def get_tool_definitions(self, *args, **kwargs):
                return []

            def check_for_updates(self):
                return False

            def get_system_prompts(self, *args, **kwargs):
                return ""

            def get_brief_skill_prompt(self, skill_name):
                return ""

            def get_skill_display_name(self, skill_name):
                return skill_name

            def get_skill_of_tool(self, name):
                return ""

            def get_tool_record(self, name):
                return {"read_only": name == "read_file", "destructive": False}

            def call_tool(self, name, args, context=None):
                self.call_count += 1
                if name == "browser_action":
                    return {"ok": False, "executed": False, "status": "element_unavailable",
                            "error": f"目标 {self.call_count} 不存在，请重新观察。",
                            "observation": {"text": "private page contents"}}
                return {"status": "error", "error": "still unavailable"}

            def is_tool_allowed(self, name, run_mode):
                return True

            def is_tool_visible(self, name, run_mode, discovered_tool_names=None, run_context=None):
                return True

        class _ProviderStub:
            provider_name = "stub"
            model_name = "stub-model"
            base_url = ""
            thinking_enabled = False

            def __init__(self):
                self.call_count = 0

            def chat_stream(self, messages, tools=None, prompt_cache_key=None, request_context=None):
                self.call_count += 1
                args = ({"action": "click", "tab_id": "t", "element_id": f"e{self.call_count}"}
                        if tool_name == "browser_action" else {})
                yield {
                    "type": "tool_call",
                    "index": 0,
                    "id": f"call-failed-{self.call_count}",
                    "function": {"name": tool_name, "arguments": json.dumps(args)},
                }

        temp_dir = tempfile.mkdtemp()
        finished = []
        manager = _SkillManagerStub()
        provider = _ProviderStub()
        try:
            with (
                patch("core.agent.SkillManager", return_value=manager),
                patch("core.agent.LLMFactory.create_provider", return_value=provider),
            ):
                worker = LLMWorker(
                    [{"role": "user", "content": "读取文件"}],
                    _DaemonConfigStub(temp_dir, values={"api_key": "test-key"}),
                    workspace_dir=temp_dir,
                    session_id="repair-budget-session",
                    turn_id="turn-1",
                    request_id="run-1",
                    run_context={"mode": RUN_MODE_EXECUTION},
                )
                worker.finished_signal.subscribe(finished.append)
                worker.run()

            self.assertEqual(provider.call_count, 3)
            self.assertEqual(manager.call_count, expected_calls)
            error = finished[0]["error"]
            if tool_name == "browser_action":
                self.assertIn("未执行", error)
                self.assertIn("目标 3 不存在", error)
                self.assertNotIn("private page contents", error)
            else:
                self.assertIn("read_file", error)
                self.assertIn("still unavailable", error)
            persistable = filter_persistable_messages(
                finished[0].get("generated_messages") or []
            )
            self.assertTrue(any(message.get("tool_calls") for message in persistable))
            self.assertEqual(sum(message.get("role") == "tool" for message in persistable), expected_rounds)
            self.assertFalse(any(message.get("role") == "system" and
                (message.get("meta") or {}).get("runtime_repair_only") for message in persistable))
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_unknown_side_effect_tool_is_quarantined_and_replanned_without_reexecution(self):
        class _SkillManagerStub(_PromptSkillManagerStub):
            def __init__(self, *_args, **_kwargs):
                self.call_count = 0

            def get_tool_definitions(self, *args, **kwargs):
                return []

            def check_for_updates(self):
                return False

            def get_system_prompts(self, *args, **kwargs):
                return ""

            def get_brief_skill_prompt(self, skill_name):
                return ""

            def get_skill_display_name(self, skill_name):
                return skill_name

            def get_skill_of_tool(self, name):
                return ""

            def get_tool_record(self, name):
                return {"read_only": False, "destructive": True}

            def call_tool(self, name, args, context=None):
                self.call_count += 1
                raise RuntimeError("connection lost after dispatch")

            def is_tool_allowed(self, name, run_mode):
                return True

            def is_tool_visible(self, name, run_mode, discovered_tool_names=None, run_context=None):
                return True

        class _ProviderStub:
            provider_name = "stub"
            model_name = "stub-model"
            base_url = ""
            thinking_enabled = False

            def __init__(self):
                self.requests = []

            def chat_stream(self, messages, tools=None, prompt_cache_key=None, request_context=None):
                self.requests.append(messages)
                if len(self.requests) == 1:
                    yield {
                        "type": "tool_call",
                        "index": 0,
                        "id": "call-side-effect",
                        "function": {"name": "read_file", "arguments": "{}"},
                    }
                    return
                yield {"type": "content", "content": "正常完成"}

        temp_dir = tempfile.mkdtemp()
        manager = _SkillManagerStub()
        try:
            first_finished = []
            first_provider = _ProviderStub()
            with (
                patch("core.agent.SkillManager", return_value=manager),
                patch("core.agent.LLMFactory.create_provider", return_value=first_provider),
            ):
                first_worker = LLMWorker(
                    [{"role": "user", "content": "执行一次副作用操作"}],
                    _DaemonConfigStub(temp_dir, values={"api_key": "test-key"}),
                    workspace_dir=temp_dir,
                    session_id="unknown-tool-session",
                    turn_id="turn-1",
                    request_id="run-1",
                    run_context={"mode": RUN_MODE_EXECUTION},
                )
                first_worker.finished_signal.subscribe(first_finished.append)
                first_worker.run()

            self.assertEqual(manager.call_count, 1)
            self.assertEqual(first_finished[0].get("content"), "正常完成")
            persistable = filter_persistable_messages(
                first_finished[0].get("generated_messages") or []
            )
            self.assertTrue(any(message.get("role") == "tool" for message in persistable))
            self.assertTrue(any(message.get("tool_calls") for message in persistable))
            unknown_record = first_worker.runtime_journal.find_tool_execution(
                "unknown-tool-session",
                name="read_file",
                args_hash=RuntimeJournal.checksum({}),
                statuses={"unknown"},
            )
            self.assertIsNotNone(unknown_record)

            second_finished = []
            second_provider = _ProviderStub()
            with (
                patch("core.agent.SkillManager", return_value=manager),
                patch("core.agent.LLMFactory.create_provider", return_value=second_provider),
            ):
                second_worker = LLMWorker(
                    [{"role": "user", "content": "继续完成"}],
                    _DaemonConfigStub(temp_dir, values={"api_key": "test-key"}),
                    workspace_dir=temp_dir,
                    session_id="unknown-tool-session",
                    turn_id="turn-2",
                    request_id="run-2",
                    run_context={"mode": RUN_MODE_EXECUTION},
                )
                second_worker.finished_signal.subscribe(second_finished.append)
                second_worker.run()

            self.assertEqual(manager.call_count, 1)
            self.assertEqual(second_finished[0].get("content"), "正常完成")
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_same_execution_sidecar_result_is_reused_after_crash_window(self):
        class _SkillManagerStub(_PromptSkillManagerStub):
            def __init__(self, *_args, **_kwargs):
                self.call_count = 0

            def get_tool_definitions(self, *args, **kwargs):
                return []

            def check_for_updates(self):
                return False

            def get_system_prompts(self, *args, **kwargs):
                return ""

            def get_brief_skill_prompt(self, skill_name):
                return ""

            def get_skill_display_name(self, skill_name):
                return skill_name

            def get_skill_of_tool(self, name):
                return ""

            def get_tool_record(self, name):
                return {"read_only": True, "destructive": False}

            def call_tool(self, name, args, context=None):
                self.call_count += 1
                return {"status": "ok", "content": "must not execute"}

            def is_tool_allowed(self, name, run_mode):
                return True

            def is_tool_visible(self, name, run_mode, discovered_tool_names=None, run_context=None):
                return True

        class _ProviderStub:
            provider_name = "stub"
            model_name = "stub-model"
            base_url = ""
            thinking_enabled = False

            def __init__(self):
                self.request_count = 0

            def chat_stream(self, messages, tools=None, prompt_cache_key=None, request_context=None):
                self.request_count += 1
                if self.request_count == 1:
                    yield {
                        "type": "tool_call",
                        "index": 0,
                        "id": "call-recovered",
                        "function": {"name": "read_file", "arguments": "{}"},
                    }
                    return
                yield {"type": "content", "content": "reused safely"}

        temp_dir = tempfile.mkdtemp()
        manager = _SkillManagerStub()
        provider = _ProviderStub()
        finished = []
        try:
            with (
                patch("core.agent.SkillManager", return_value=manager),
                patch("core.agent.LLMFactory.create_provider", return_value=provider),
            ):
                worker = LLMWorker(
                    [{"role": "user", "content": "continue after crash"}],
                    _DaemonConfigStub(temp_dir, values={"api_key": "test-key"}),
                    workspace_dir=temp_dir,
                    session_id="tool-reuse-session",
                    turn_id="turn-reuse",
                    request_id="run-reuse",
                    run_context={"mode": RUN_MODE_EXECUTION},
                )
                execution_id, args_hash = worker._tool_execution_identity(
                    types.SimpleNamespace(id="call-recovered"), {}, 1,
                )
                worker.runtime_journal.record_tool("tool-reuse-session", execution_id, {
                    "run_id": "run-reuse", "tool_call_id": "call-recovered",
                    "name": "read_file", "args": {}, "args_hash": args_hash,
                    "status": "succeeded", "committed": False,
                    "result_obj": {"status": "ok", "content": "recovered result"},
                    "result_text": '{"status":"ok","content":"recovered result"}',
                })
                worker.finished_signal.subscribe(finished.append)
                worker.run()

            self.assertEqual(manager.call_count, 0)
            self.assertEqual(finished[0].get("content"), "reused safely")
            tool_message = next(
                message
                for message in finished[0].get("generated_messages") or []
                if message.get("role") == "tool"
            )
            self.assertIn("recovered result", tool_message.get("content") or "")
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_chat_repeated_finish_with_usage_completes_tool_round_once(self):
        from core.llm.providers import OpenAIProvider

        class Skills(_PromptSkillManagerStub):
            def __init__(self):
                self.calls = []

            def get_tool_definitions(self, *args, **kwargs):
                return [{"type": "function", "function": {
                    "name": "read_file", "description": "read",
                    "parameters": {"type": "object", "properties": {}},
                }}]

            def check_for_updates(self):
                return False

            def get_system_prompts(self, *args, **kwargs):
                return ""

            def get_brief_skill_prompt(self, name):
                return ""

            def get_skill_display_name(self, name):
                return name

            def get_skill_of_tool(self, name):
                return ""

            def get_tool_record(self, name):
                return {"source_kind": "core_builtin", "read_only": True}

            def call_tool(self, name, args, context=None):
                self.calls.append((name, args))
                return "file contents"

            def is_tool_allowed(self, name, run_mode):
                return True

            def is_tool_visible(self, name, run_mode, discovered_tool_names=None, run_context=None):
                return True

        def frame(delta, reason=None, usage=None):
            return {"choices": [{"delta": delta, "finish_reason": reason}], "usage": usage}

        client = MagicMock()
        client.chat.completions.create.side_effect = [
            [frame({"tool_calls": [{"index": 0, "id": "call-1", "function": {"name": "read_file", "arguments": "{}"}}]}),
             frame({}, "tool_calls"), frame({}, "tool_calls", {"prompt_tokens": 10, "completion_tokens": 3})],
            [frame({"content": "done"}), frame({}, "stop"), frame({}, "stop", {"prompt_tokens": 15, "completion_tokens": 4})],
        ]
        with patch("openai.OpenAI", return_value=client):
            provider = OpenAIProvider("test-key", "https://provider.example/v1", "test-model", thinking_enabled=False, reasoning_effort="")
        skills = Skills()
        finished = []
        with (
            tempfile.TemporaryDirectory() as temp_dir,
            patch("core.agent.SkillManager", return_value=skills),
            patch("core.agent.LLMFactory.create_provider", return_value=provider),
        ):
            worker = LLMWorker(
                [{"role": "user", "content": "read file"}],
                _DaemonConfigStub(temp_dir, values={"api_key": "test-key"}),
                workspace_dir=temp_dir,
                session_id="repeated-finish", turn_id="turn-1", request_id="run-1",
                run_context={"mode": RUN_MODE_EXECUTION},
            )
            worker.finished_signal.subscribe(finished.append)
            worker.run()

            self.assertEqual(len(finished), 1)
            self.assertNotIn("error", finished[0])
            self.assertEqual(finished[0]["content"], "done")
            self.assertEqual(skills.calls, [("read_file", {})])
            self.assertEqual(client.chat.completions.create.call_count, 2)
            generated = finished[0]["generated_messages"]
            self.assertEqual(sum(bool(message.get("tool_calls")) for message in generated), 1)
            self.assertEqual(sum(message.get("role") == "tool" for message in generated), 1)
            replay = client.chat.completions.create.call_args.kwargs["messages"]
            self.assertTrue(any(message.get("role") == "tool" and message.get("tool_call_id") == "call-1" for message in replay))

    def test_provider_stream_error_does_not_commit_partial_tool_call_block(self):
        class _SkillManagerStub(_PromptSkillManagerStub):
            def __init__(self, *_args, **_kwargs):
                pass

            def get_tool_definitions(self, *args, **kwargs):
                return []

            def check_for_updates(self):
                return False

            def get_system_prompts(self, *args, **kwargs):
                return ""

            def get_brief_skill_prompt(self, skill_name):
                return ""

            def get_skill_display_name(self, skill_name):
                return skill_name

            def get_skill_of_tool(self, name):
                return ""

            def is_tool_allowed(self, name, run_mode):
                return True

            def is_tool_visible(self, name, run_mode, discovered_tool_names=None, run_context=None):
                return True

        class _ProviderStub:
            provider_name = "stub"
            model_name = "stub-model"
            base_url = ""
            thinking_enabled = False

            def chat_stream(self, messages, tools=None, prompt_cache_key=None, request_context=None):
                yield {
                    "type": "tool_call",
                    "index": 0,
                    "id": "call-partial",
                    "function": {"name": "read_file", "arguments": "{\"path\":"},
                }
                yield {
                    "type": "error",
                    "content": "peer closed connection without complete body",
                }

        temp_dir = tempfile.mkdtemp()
        finished = []
        try:
            with (
                patch("core.agent.SkillManager", return_value=_SkillManagerStub()),
                patch("core.agent.LLMFactory.create_provider", return_value=_ProviderStub()),
            ):
                worker = LLMWorker(
                    [{"role": "user", "content": "读取文件"}],
                    _DaemonConfigStub(temp_dir, values={"api_key": "test-key"}),
                    workspace_dir=temp_dir,
                    run_context={"mode": RUN_MODE_EXECUTION},
                )
                worker.finished_signal.subscribe(finished.append)
                worker.run()

            self.assertTrue(finished)
            self.assertIn("peer closed connection", finished[0]["error"])
            self.assertFalse(
                any(
                    message.get("role") == "assistant" and message.get("tool_calls")
                    for message in finished[0]["generated_messages"]
                )
            )
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_worker_stop_closes_active_provider_stream(self):
        class _SkillManagerStub(_PromptSkillManagerStub):
            def __init__(self, *_args, **_kwargs):
                pass

            def get_tool_definitions(self, *args, **kwargs):
                return []

            def check_for_updates(self):
                return False

            def get_system_prompts(self, *args, **kwargs):
                return ""

            def is_tool_allowed(self, name, run_mode):
                return True

            def is_tool_visible(self, name, run_mode, discovered_tool_names=None, run_context=None):
                return True

        class _BlockingStream:
            def __init__(self):
                self.entered = threading.Event()
                self.closed = threading.Event()

            def __iter__(self):
                self.entered.set()
                self.closed.wait(5)
                return
                yield None

            def close(self):
                self.closed.set()

        blocking_stream = _BlockingStream()

        class _ProviderStub:
            provider_name = "stub"
            model_name = "stub-model"
            base_url = ""
            thinking_enabled = False

            def chat_stream(
                self,
                messages,
                tools=None,
                prompt_cache_key=None,
                request_context=None,
            ):
                context = request_context or {}
                if not context["register_stream"](blocking_stream):
                    return
                try:
                    yield {"type": "provider_request"}
                    yield from blocking_stream
                finally:
                    context["release_stream"](blocking_stream)

        temp_dir = tempfile.mkdtemp()
        worker = None
        try:
            with (
                patch("core.agent.SkillManager", return_value=_SkillManagerStub()),
                patch("core.agent.LLMFactory.create_provider", return_value=_ProviderStub()),
            ):
                worker = LLMWorker(
                    [{"role": "user", "content": "wait"}],
                    _DaemonConfigStub(temp_dir, values={"api_key": "test-key"}),
                    workspace_dir=temp_dir,
                    session_id="cancel-stream-session",
                    turn_id="turn-1",
                    request_id="run-1",
                    run_context={"mode": RUN_MODE_EXECUTION},
                )
                worker.start()
                self.assertTrue(blocking_stream.entered.wait(2))
                worker.stop()
                self.assertTrue(blocking_stream.closed.wait(1))
                self.assertTrue(worker.join(3))
                self.assertIsNone(worker._active_provider_stream)
        finally:
            if worker is not None and worker.is_running():
                worker.stop()
                worker.join(3)
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_parallel_workers_enter_provider_without_cross_session_lock(self):
        class _SkillManagerStub(_PromptSkillManagerStub):
            def __init__(self, *_args, **_kwargs):
                pass

            def get_tool_definitions(self, *args, **kwargs):
                return []

            def check_for_updates(self):
                return False

            def get_system_prompts(self, *args, **kwargs):
                return ""

            def is_tool_allowed(self, name, run_mode):
                return True

            def is_tool_visible(self, name, run_mode, discovered_tool_names=None, run_context=None):
                return True

        barrier = threading.Barrier(2)
        entered_sessions = []
        entered_lock = threading.Lock()

        class _ProviderStub:
            provider_name = "stub"
            model_name = "stub-model"
            base_url = ""
            thinking_enabled = False

            def chat_stream(self, messages, tools=None, prompt_cache_key=None, request_context=None):
                with entered_lock:
                    entered_sessions.append(True)
                barrier.wait(timeout=2)
                yield {"type": "content", "content": "ok"}
                yield {
                    "type": "provider_terminal",
                    "status": "completed",
                    "finish_reason": "stop",
                }

        temp_dir = tempfile.mkdtemp()
        workers = []
        try:
            with (
                patch("core.agent.SkillManager", return_value=_SkillManagerStub()),
                patch(
                    "core.agent.LLMFactory.create_provider",
                    side_effect=lambda *_args, **_kwargs: _ProviderStub(),
                ),
            ):
                for index in range(2):
                    worker = LLMWorker(
                        [{"role": "user", "content": f"session-{index}"}],
                        _DaemonConfigStub(temp_dir, values={"api_key": "test-key"}),
                        workspace_dir=temp_dir,
                        session_id=f"parallel-session-{index}",
                        turn_id="turn-1",
                        request_id=f"run-{index}",
                        run_context={"mode": RUN_MODE_EXECUTION},
                    )
                    workers.append(worker)
                    worker.start()
                self.assertTrue(all(worker.join(5) for worker in workers))
                self.assertEqual(entered_sessions, [True, True])
        finally:
            for worker in workers:
                if worker.is_running():
                    worker.stop()
                    worker.join(3)
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_deepseek_responses_worker_persists_and_replays_items_across_tool_turn(self):
        class _SkillManagerStub(_PromptSkillManagerStub):
            def __init__(self, *_args, **_kwargs):
                self.call_count = 0

            def get_tool_definitions(self, *args, **kwargs):
                return []

            def check_for_updates(self):
                return False

            def get_system_prompts(self, *args, **kwargs):
                return ""

            def get_brief_skill_prompt(self, skill_name):
                return ""

            def get_skill_display_name(self, skill_name):
                return skill_name

            def get_skill_of_tool(self, name):
                return ""

            def call_tool(self, name, args, context=None):
                self.call_count += 1
                return {"status": "ok", "content": "tool result"}

            def is_tool_allowed(self, name, run_mode):
                return True

            def is_tool_visible(self, name, run_mode, discovered_tool_names=None, run_context=None):
                return True

        class _ProviderStub:
            provider_name = "DeepSeek Responses"
            model_name = "deepseek-v4-flash"
            base_url = "https://api.deepseek.com"
            thinking_enabled = True
            requires_deepseek_responses_replay = True

            def __init__(self):
                self.requests = []

            def chat_stream(self, messages, tools=None, prompt_cache_key=None, request_context=None):
                self.requests.append(messages)
                if len(self.requests) == 1:
                    yield {"type": "reasoning", "content": "先调用工具"}
                    yield {
                        "type": "server_tool_status",
                        "id": "ws-observe",
                        "name": "web_search",
                        "status": "searching",
                    }
                    yield {
                        "type": "tool_call",
                        "index": 0,
                        "id": "call-1",
                        "function": {"name": "read_file", "arguments": '{"path":"demo.txt"}'},
                    }
                    yield {
                        "type": "response_items",
                        "items": [
                            {
                                "id": "rs_1",
                                "type": "reasoning",
                                "summary": [],
                                "content": [{"type": "reasoning_text", "text": "先调用工具"}],
                            },
                            {
                                "id": "fc_1",
                                "type": "function_call",
                                "call_id": "call-1",
                                "name": "read_file",
                                "arguments": '{"path":"demo.txt"}',
                            },
                        ],
                    }
                    return
                yield {"type": "reasoning", "content": "整理结果"}
                yield {"type": "content", "content": "完成"}
                yield {
                    "type": "response_items",
                    "items": [
                        {
                            "id": "rs_2",
                            "type": "reasoning",
                            "summary": [],
                            "content": [{"type": "reasoning_text", "text": "整理结果"}],
                        },
                        {
                            "id": "msg_2",
                            "type": "message",
                            "role": "assistant",
                            "status": "completed",
                            "content": [{"type": "output_text", "text": "完成", "annotations": []}],
                        },
                    ],
                }

        temp_dir = tempfile.mkdtemp()
        finished = []
        observability = []
        provider = _ProviderStub()
        try:
            with (
                patch("core.agent.SkillManager", side_effect=_SkillManagerStub),
                patch("core.agent.LLMFactory.create_provider", return_value=provider),
            ):
                worker = LLMWorker(
                    [{"role": "user", "content": "read demo"}],
                    _DaemonConfigStub(temp_dir, values={"api_key": "test-key"}),
                    workspace_dir=temp_dir,
                    run_context={"mode": RUN_MODE_EXECUTION},
                )
                worker.finished_signal.subscribe(lambda data: finished.append(data))
                worker.observability_signal.subscribe(lambda data: observability.append(data))
                worker.run()

            self.assertEqual(len(provider.requests), 2)
            self.assertEqual(
                provider.requests[1][:len(provider.requests[0])],
                provider.requests[0],
            )
            replayed_assistant = next(
                message
                for message in provider.requests[1]
                if message.get("role") == "assistant" and message.get("tool_calls")
            )
            self.assertEqual(
                replayed_assistant[DEEPSEEK_RESPONSES_REPLAY_INPUT_KEY][0]["id"],
                "rs_1",
            )
            first_generated_assistant = next(
                message
                for message in finished[0]["generated_messages"]
                if message.get("role") == "assistant" and message.get("tool_calls")
            )
            self.assertEqual(
                first_generated_assistant["meta"][DEEPSEEK_RESPONSES_REPLAY_META_KEY][1]["call_id"],
                "call-1",
            )
            self.assertTrue(any(
                event.get("type") == "server_tool_status"
                and event.get("status") == "searching"
                for event in observability
            ))
            self.assertEqual(finished[0]["content"], "完成")
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_standard_responses_worker_persists_and_replays_items_with_strict_prefix(self):
        class _SkillManagerStub(_PromptSkillManagerStub):
            def __init__(self, *_args, **_kwargs):
                pass

            def get_tool_definitions(self, *args, **kwargs):
                return []

            def get_system_prompts(self, *args, **kwargs):
                return ""

            def get_skill_of_tool(self, _name):
                return ""

            def call_tool(self, name, args, context=None):
                return {"status": "ok", "content": "tool result"}

            def is_tool_allowed(self, name, run_mode):
                return True

            def is_tool_visible(self, name, run_mode, discovered_tool_names=None, run_context=None):
                return True

        class _ProviderStub:
            provider_name = "GPT Responses"
            model_name = "gpt-5.6"
            base_url = "https://api.openai.com/v1"
            api_protocol = "responses"
            thinking_enabled = True
            requires_responses_replay = True
            requires_deepseek_responses_replay = False

            def __init__(self):
                self.requests = []

            def chat_stream(self, messages, tools=None, prompt_cache_key=None, request_context=None):
                self.requests.append(messages)
                if len(self.requests) == 1:
                    yield {
                        "type": "tool_call",
                        "index": 0,
                        "id": "call-1",
                        "function": {"name": "read_file", "arguments": '{"path":"demo.txt"}'},
                    }
                    yield {
                        "type": "response_items",
                        "items": [{
                            "id": "fc_1",
                            "type": "function_call",
                            "call_id": "call-1",
                            "name": "read_file",
                            "arguments": '{"path":"demo.txt"}',
                        }],
                    }
                    return
                yield {"type": "content", "content": "完成"}
                yield {
                    "type": "response_items",
                    "items": [{
                        "id": "msg_2",
                        "type": "message",
                        "role": "assistant",
                        "status": "completed",
                        "content": [{"type": "output_text", "text": "完成", "annotations": []}],
                    }],
                }

        from core.llm.responses_replay import (
            PROVIDER_REPLAY_NAMESPACE_META_KEY,
            RESPONSES_REPLAY_INPUT_KEY,
            RESPONSES_REPLAY_META_KEY,
        )

        temp_dir = tempfile.mkdtemp()
        finished = []
        provider = _ProviderStub()
        try:
            with (
                patch("core.agent.SkillManager", side_effect=_SkillManagerStub),
                patch("core.agent.LLMFactory.create_provider", return_value=provider),
            ):
                worker = LLMWorker(
                    [{"role": "user", "content": "read demo"}],
                    _DaemonConfigStub(temp_dir, values={"api_key": "test-key"}),
                    workspace_dir=temp_dir,
                    run_context={"mode": RUN_MODE_EXECUTION},
                )
                worker.finished_signal.subscribe(finished.append)
                worker.run()

            self.assertEqual(len(provider.requests), 2)
            self.assertEqual(
                provider.requests[1][:len(provider.requests[0])],
                provider.requests[0],
            )
            replayed_assistant = next(
                message for message in provider.requests[1]
                if message.get("role") == "assistant" and message.get("tool_calls")
            )
            self.assertEqual(replayed_assistant[RESPONSES_REPLAY_INPUT_KEY][0]["id"], "fc_1")
            generated_assistant = next(
                message for message in finished[0]["generated_messages"]
                if message.get("role") == "assistant" and message.get("tool_calls")
            )
            self.assertEqual(
                generated_assistant["meta"][RESPONSES_REPLAY_META_KEY][0]["call_id"],
                "call-1",
            )
            self.assertEqual(
                generated_assistant["meta"][PROVIDER_REPLAY_NAMESPACE_META_KEY],
                {
                    "version": 1,
                    "provider_family": "gpt responses",
                    "base_url": "https://api.openai.com/v1",
                    "model": "gpt-5.6",
                    "protocol": "responses",
                },
            )
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_responses_image_only_worker_persists_content_part_and_sanitized_replay(self):
        class _SkillManagerStub(_PromptSkillManagerStub):
            def __init__(self, *_args, **_kwargs):
                pass

            def get_tool_definitions(self, *args, **kwargs):
                return []

            def get_system_prompts(self, *args, **kwargs):
                return ""

            def is_tool_allowed(self, name, run_mode):
                return True

            def is_tool_visible(self, name, run_mode, discovered_tool_names=None, run_context=None):
                return True

        class _ProviderStub:
            provider_name = "GPT Responses"
            model_name = "gpt-image-capable"
            base_url = "https://api.openai.com/v1"
            api_protocol = "responses"
            thinking_enabled = False
            supports_image_generation = True
            requires_responses_replay = True
            requires_deepseek_responses_replay = False

            def chat_stream(self, messages, tools=None, prompt_cache_key=None, request_context=None):
                from io import BytesIO
                from PIL import Image

                buffer = BytesIO()
                Image.new("RGB", (5, 4), (30, 80, 180)).save(buffer, format="PNG")
                yield {
                    "type": "output_image",
                    "item_id": "ig_worker_1",
                    "image_base64": base64.b64encode(buffer.getvalue()).decode("ascii"),
                }
                yield {
                    "type": "response_items",
                    "items": [{"type": "image_generation_call", "id": "ig_worker_1"}],
                }

        from core.llm.responses_replay import RESPONSES_REPLAY_META_KEY

        temp_dir = tempfile.mkdtemp()
        finished = []
        try:
            with (
                patch("core.agent.SkillManager", side_effect=_SkillManagerStub),
                patch("core.agent.LLMFactory.create_provider", return_value=_ProviderStub()),
            ):
                worker = LLMWorker(
                    [{"role": "user", "content": "画一张图"}],
                    _DaemonConfigStub(temp_dir, values={"api_key": "test-key"}),
                    workspace_dir=temp_dir,
                    session_id="image-session",
                    run_context={"mode": RUN_MODE_EXECUTION},
                )
                worker.finished_signal.subscribe(finished.append)
                worker.run()

            self.assertNotIn("error", finished[0])
            self.assertEqual(finished[0]["content"], "")
            self.assertEqual(len(finished[0]["content_parts"]), 1)
            assistant = next(
                message for message in finished[0]["generated_messages"]
                if message.get("role") == "assistant"
            )
            image_part = assistant["content_parts"][0]
            self.assertTrue(os.path.isfile(image_part["path"]))
            replay = assistant["meta"][RESPONSES_REPLAY_META_KEY]
            self.assertEqual(
                replay,
                [{"type": "image_generation_call", "id": "ig_worker_1"}],
            )
            self.assertNotIn("result", replay[0])
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_responses_stop_keeps_partial_text_out_of_provider_ledger(self):
        class _SkillManagerStub(_PromptSkillManagerStub):
            def __init__(self, *_args, **_kwargs):
                pass

            def get_tool_definitions(self, *args, **kwargs):
                return []

            def get_system_prompts(self, *args, **kwargs):
                return ""

            def is_tool_allowed(self, name, run_mode):
                return True

            def is_tool_visible(self, name, run_mode, discovered_tool_names=None, run_context=None):
                return True

        class _ProviderStub:
            provider_name = "GPT Responses"
            model_name = "gpt-5.6"
            base_url = "https://api.openai.com/v1"
            api_protocol = "responses"
            thinking_enabled = False
            requires_responses_replay = True
            requires_deepseek_responses_replay = False

            def __init__(self):
                self.worker = None

            def chat_stream(self, messages, tools=None, prompt_cache_key=None, request_context=None):
                yield {"type": "content", "content": "partial"}
                self.worker.is_stopped = True

        temp_dir = tempfile.mkdtemp()
        finished = []
        provider = _ProviderStub()
        try:
            with (
                patch("core.agent.SkillManager", side_effect=_SkillManagerStub),
                patch("core.agent.LLMFactory.create_provider", return_value=provider),
            ):
                worker = LLMWorker(
                    [{"role": "user", "content": "start"}],
                    _DaemonConfigStub(temp_dir, values={"api_key": "test-key"}),
                    workspace_dir=temp_dir,
                    run_context={"mode": RUN_MODE_EXECUTION},
                )
                provider.worker = worker
                worker.finished_signal.subscribe(finished.append)
                worker.run()

            self.assertEqual(finished[0]["content"], "partial")
            generated = finished[0]["generated_messages"]
            self.assertFalse(any(message.get("role") == "assistant" for message in generated))
            self.assertFalse(
                any(
                    (message.get("meta") or {}).get("source")
                    == "responses_generation_stopped"
                    for message in generated
                )
            )
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_chat_completions_prefix_survives_worker_restart(self):
        class _SkillManagerStub(_PromptSkillManagerStub):
            def __init__(self, *_args, **_kwargs):
                pass

            def get_tool_definitions(self, *args, **kwargs):
                return []

            def get_system_prompts(self, *args, **kwargs):
                return ""

            def is_tool_allowed(self, name, run_mode):
                return True

            def is_tool_visible(self, name, run_mode, discovered_tool_names=None, run_context=None):
                return True

        class _ProviderStub:
            provider_name = "Chat Completions"
            model_name = "chat-model"
            base_url = "https://chat.example/v1"
            api_protocol = "chat_completions"
            thinking_enabled = False
            requires_responses_replay = False
            requires_deepseek_responses_replay = False

            def __init__(self):
                self.requests = []

            def chat_stream(self, messages, tools=None, prompt_cache_key=None, request_context=None):
                self.requests.append(messages)
                yield {"type": "content", "content": f"answer-{len(self.requests)}"}

        temp_dir = tempfile.mkdtemp()
        provider = _ProviderStub()
        try:
            with (
                patch("core.agent.SkillManager", side_effect=_SkillManagerStub),
                patch("core.agent.LLMFactory.create_provider", return_value=provider),
            ):
                first_finished = []
                first_messages = [{"id": "user-1", "role": "user", "content": "first"}]
                first_worker = LLMWorker(
                    first_messages,
                    _DaemonConfigStub(temp_dir, values={"api_key": "test-key"}),
                    workspace_dir=temp_dir,
                    run_context={"mode": RUN_MODE_EXECUTION},
                )
                first_worker.finished_signal.subscribe(first_finished.append)
                first_worker.run()

                restored_ledger = first_messages + first_finished[0]["generated_messages"]
                restored_ledger.append({"id": "user-2", "role": "user", "content": "second"})
                second_worker = LLMWorker(
                    restored_ledger,
                    _DaemonConfigStub(temp_dir, values={"api_key": "test-key"}),
                    workspace_dir=temp_dir,
                    run_context={"mode": RUN_MODE_EXECUTION},
                )
                second_worker.run()

            self.assertEqual(len(provider.requests), 2)
            self.assertEqual(
                provider.requests[1][:len(provider.requests[0])],
                provider.requests[0],
            )
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)


class TestLLMWorkerGuidance(unittest.TestCase):
    def _worker(self, turn_id="turn-1"):
        worker = LLMWorker.__new__(LLMWorker)
        worker.data_security_run = None
        TaskWorker.__init__(worker)
        worker.step_signal = EventSource()
        worker.observability_signal = EventSource()
        worker.turn_id = turn_id
        worker.session_id = "guidance-test"
        worker.is_subagent = False
        worker._enterprise_questions = []
        worker.is_stopped = False
        worker._guidance_lock = threading.Lock()
        worker._pending_guidance = []
        worker._guidance_open = True
        return worker

    def test_steer_queues_and_applies_messages_in_fifo_order(self):
        worker = self._worker()
        first = {"id": "g1", "role": "user", "content": "first"}
        second = {"id": "g2", "role": "user", "content": "second"}

        self.assertTrue(worker.steer(first, "turn-1")["accepted"])
        self.assertTrue(worker.steer(second, "turn-1")["accepted"])
        current_messages = []
        generated_messages = []
        with patch("core.agent.time.time", return_value=1234):
            self.assertTrue(worker._append_pending_guidance(current_messages, generated_messages))

        self.assertEqual([item["id"] for item in current_messages], ["g1", "g2"])
        self.assertEqual(current_messages, generated_messages)
        self.assertEqual([item["created_at"] for item in current_messages], [1234, 1234])

    def test_steer_rejects_mismatched_or_closed_turn(self):
        worker = self._worker()
        message = {"role": "user", "content": "guide"}

        self.assertEqual(worker.steer(message, "other")["error"], "turn_mismatch")
        worker._take_pending_guidance(close=True)
        self.assertEqual(worker.steer(message, "turn-1")["error"], "turn_not_active")

    def test_update_guidance_preserves_fifo_position_and_turn_metadata(self):
        worker = self._worker()
        first = {
            "id": "g1",
            "role": "user",
            "content": "first",
            "meta": {"same_turn_guidance": True, "turn_id": "turn-1"},
        }
        second = {"id": "g2", "role": "user", "content": "second"}
        replacement = {
            "id": "wrong-id",
            "role": "assistant",
            "content": "first edited",
            "content_parts": [{"type": "text", "text": "first edited"}],
            "meta": {"display_content": "first edited", "turn_id": "wrong-turn"},
        }

        self.assertTrue(worker.steer(first, "turn-1")["accepted"])
        self.assertTrue(worker.steer(second, "turn-1")["accepted"])
        result = worker.update_guidance("g1", replacement, "turn-1")

        self.assertTrue(result["updated"])
        self.assertEqual([item["id"] for item in worker._pending_guidance], ["g1", "g2"])
        self.assertEqual(worker._pending_guidance[0]["role"], "user")
        self.assertEqual(worker._pending_guidance[0]["content"], "first edited")
        self.assertEqual(worker._pending_guidance[0]["meta"]["turn_id"], "turn-1")
        self.assertTrue(worker._pending_guidance[0]["meta"]["same_turn_guidance"])

    def test_delete_guidance_and_reject_mutation_after_safe_point(self):
        worker = self._worker()
        self.assertTrue(worker.steer({"id": "g1", "content": "first"}, "turn-1")["accepted"])
        self.assertTrue(worker.steer({"id": "g2", "content": "second"}, "turn-1")["accepted"])

        deleted = worker.delete_guidance("g1", "turn-1")
        self.assertTrue(deleted["deleted"])
        self.assertEqual([item["id"] for item in worker._pending_guidance], ["g2"])
        self.assertEqual(worker.delete_guidance("missing", "turn-1")["error"], "guidance_not_pending")

        worker._take_pending_guidance()
        update = worker.update_guidance("g2", {"content": "too late"}, "turn-1")
        self.assertEqual(update["error"], "guidance_not_pending")

    def test_guidance_mutations_preserve_existing_request_prefix_for_cache_reuse(self):
        worker = self._worker()
        worker.request_id = "request-1"
        worker.conversation_id = "conversation-cache-key"
        previous_provider_messages = [
            {"id": "system-1", "role": "system", "content": "stable"},
            {"id": "assistant-1", "role": "assistant", "content": "working"},
        ]
        current_messages = [dict(item) for item in previous_provider_messages]
        generated_messages = []

        self.assertTrue(worker.steer({"id": "g1", "content": "draft"}, "turn-1")["accepted"])
        self.assertTrue(
            worker.update_guidance("g1", {"id": "g1", "content": "edited"}, "turn-1")["updated"]
        )
        self.assertEqual(current_messages, previous_provider_messages)
        self.assertTrue(worker._append_pending_guidance(current_messages, generated_messages))
        worker._verify_request_prefix(previous_provider_messages, current_messages, "test")

        self.assertEqual(current_messages[:2], previous_provider_messages)
        self.assertEqual(current_messages[2]["content"], "edited")
        self.assertEqual(worker.conversation_id, "conversation-cache-key")


class TestDaemonInteractionRoundtrip(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.mkdtemp()
        storage = DesktopChatStorage(os.path.join(self.temp_dir, "chat_history.sqlite"))
        self.ledger = RuntimeLedger(storage)
        storage.runtime_ledger = self.ledger
        self.state = DaemonState(_DaemonConfigStub(self.temp_dir), storage=storage, journal=LedgerJournal(self.ledger))
        self.state.desktop_store = DesktopStore(storage)
        self.server = DaemonServer(("127.0.0.1", 0), DaemonRequestHandler, self.state)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        host, port = self.server.server_address
        self.client = DaemonClient(host=host, port=port, timeout=1)

    def tearDown(self):
        interaction_service.cancel_session_requests("daemon-session-test", reason="cancelled")
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=1)
        self.state.skill_catalog.stop_watching()
        self.ledger.close()
        shutil.rmtree(self.temp_dir, ignore_errors=True)

    def test_daemon_client_request_omits_inactive_ppt_agent_details(self):
        with patch.object(self.client, "_request", return_value={"status": "ok"}) as request:
            self.client.send_message(
                "session-wire-context",
                "hello",
                run_context={
                    "mode": RUN_MODE_EXECUTION,
                    "ppt_agent_mode": False,
                    "ppt_agent_strategy": "huashu",
                    "ppt_agent_template_file": "unused.pptx",
                },
            )

        payload = request.call_args.args[0]
        self.assertEqual(
            [key for key in payload["run_context"] if key.startswith("ppt_agent_")],
            [],
        )

    def test_daemon_stream_request_discards_retired_ppt_agent_details(self):
        fake_socket = MagicMock()
        fake_reader = MagicMock()
        fake_reader.__iter__.return_value = iter([])
        fake_socket.makefile.return_value.__enter__.return_value = fake_reader

        with patch("core.daemon.socket.create_connection", return_value=fake_socket):
            list(
                self.client.send_message_stream(
                    "session-wire-context",
                    "hello",
                    run_context={
                        "mode": RUN_MODE_EXECUTION,
                        "workflow_mode": WORKFLOW_MODE_OFFICE_HTML_FIRST,
                        "ppt_agent_mode": True,
                        "ppt_agent_strategy": " huashu ",
                        "ppt_agent_template_file": " template.pptx ",
                    },
                )
            )

        wire_payload = json.loads(fake_socket.sendall.call_args.args[0].decode("utf-8"))
        self.assertFalse(any(key.startswith("ppt_agent_") for key in wire_payload["run_context"]))
        self.assertEqual(wire_payload["run_context"]["workflow_mode"], "")

    def test_get_pending_interaction_and_respond_roundtrip(self):
        result_holder = {}

        def worker():
            result_holder["result"] = interaction_service.create_request(
                "daemon-session-test",
                "approval",
                "continue?",
                timeout_seconds=1,
            )

        thread = threading.Thread(target=worker)
        thread.start()
        pending = None
        deadline = time.time() + 1
        while time.time() < deadline:
            response = self.client.get_pending_interaction("daemon-session-test")
            pending = (response or {}).get("pending") if isinstance(response, dict) else None
            if pending:
                break
            time.sleep(0.01)
        self.assertIsNotNone(pending)

        ack = self.client.respond_interaction(pending["request_id"], True)
        thread.join(1)

        self.assertEqual(ack["status"], "ok")
        self.assertTrue(ack["resolved"])
        self.assertTrue(result_holder["result"]["approved"])
        self.assertEqual(result_holder["result"]["status"], "completed")

    def test_steer_message_roundtrip_checks_active_turn(self):
        class _Worker:
            turn_id = "turn-7"

            def steer(self, message, expected_turn_id=None):
                return {
                    "accepted": expected_turn_id == self.turn_id,
                    "turn_id": self.turn_id,
                    "content": message.get("content"),
                }

        self.state.ensure_runtime_run("session-7", "turn-7", "turn-7", "daemon:test", [])
        self.state.set_active_worker("session-7", _Worker(), turn_id="turn-7", run_id="turn-7")
        accepted = self.client.steer_message(
            "session-7", "turn-7", {"role": "user", "content": "focus tests"}
        )
        rejected = self.client.steer_message(
            "session-7", "stale-turn", {"role": "user", "content": "wrong"}
        )

        self.assertTrue(accepted["accepted"])
        self.assertEqual(accepted["turn_id"], "turn-7")
        self.assertFalse(rejected["accepted"])
        self.assertEqual(rejected["error"], "turn_mismatch")

    def test_reconnect_marks_unfinished_old_run_interrupted_and_preserves_result(self):
        session_id = "old-finalizing-session"
        run_id = "old-finalizing-run"
        self.state.runtime_journal.begin_run(
            session_id,
            run_id,
            turn_id="turn-old-finalizing",
            writer_owner="daemon:old",
            base_messages=[],
            extra={
                "execution_backend": "daemon",
                "daemon_instance_id": "old-daemon-instance",
            },
        )
        self.state.runtime_journal.update_run(
            session_id,
            run_id,
            {
                "status": "finalizing",
                "updated_at": time.time() - 10,
                "final_result": {
                    "content": "durable answer",
                    "generated_messages": [{
                        "id": "old-final-answer",
                        "role": "assistant",
                        "content": "durable answer",
                    }],
                },
            },
        )
        run_path = self.state.runtime_journal._record_path(
            session_id,
            "runs",
            run_id,
        )
        run = self.state.runtime_journal._read(run_path)
        run["updated_at"] = time.time() - 10
        self.state.runtime_journal._atomic_write(run_path, run)

        attached = self.client.attach_run(session_id, run_id, starting_after=0)

        self.assertEqual(attached["status"], "ok")
        self.assertEqual(attached["run"]["status"], "interrupted")
        self.assertEqual(attached["run"]["final_result"]["content"], "durable answer")
        interrupted = [event for event in attached["events"] if event["type"] == "run_interrupted"]
        self.assertEqual(len(interrupted), 1)
        self.assertEqual(interrupted[0]["payload"]["current_daemon_instance_id"], self.state.daemon_instance_id)

    def test_attach_does_not_rewrite_current_instance_while_owner_finalizes(self):

        class _FinishedWorker(TaskWorker):
            request_id = "finished-worker-run"

            def run(self):
                return

        session_id = "finished-worker-session"
        worker = _FinishedWorker()
        self.state.runtime_journal.begin_run(
            session_id,
            worker.request_id,
            turn_id="finished-worker-turn",
            writer_owner="daemon:test",
            base_messages=[],
            extra={
                "execution_backend": "daemon",
                "daemon_instance_id": self.state.daemon_instance_id,
            },
        )
        self.state.set_active_worker(
            session_id,
            worker,
            turn_id="finished-worker-turn",
            run_id=worker.request_id,
        )
        worker.start()
        self.assertTrue(worker.join(1))

        attached = self.client.attach_run(session_id, worker.request_id)

        self.assertFalse(attached["worker_active"])
        self.assertEqual(attached["run"]["status"], "running")
        self.assertNotIn(session_id, self.state.active_workers)
        self.state.finalize(session_id, worker.request_id, "finished-worker-turn", [], {"content": "finished"})
        attached = self.client.attach_run(session_id, worker.request_id)
        self.assertEqual(attached["run"]["status"], "completed")
        self.assertNotIn(session_id, self.state.active_workers)

    def test_stop_session_fences_registration_until_finalization(self):
        class _Worker:
            request_id = "stop-runtime-run"

            def __init__(self):
                self.stopped = False

            def stop(self):
                self.stopped = True

        session_id = "stop-runtime-session"
        worker = _Worker()
        self.state.runtime_journal.begin_run(
            session_id,
            worker.request_id,
            turn_id="stop-runtime-turn",
            writer_owner="daemon:test",
            base_messages=[],
            extra={
                "execution_backend": "daemon",
                "daemon_instance_id": self.state.daemon_instance_id,
            },
        )
        self.state.set_active_worker(
            session_id,
            worker,
            turn_id="stop-runtime-turn",
            run_id=worker.request_id,
        )

        stopped = self.state.stop_session(session_id)

        self.assertTrue(stopped)
        self.assertTrue(worker.stopped)
        run = self.state.runtime_journal.get_run(session_id, worker.request_id)
        self.assertEqual(run["status"], "stopping")
        self.assertTrue(run["stop_requested"])
        self.state.finalize(session_id, worker.request_id, run["turn_id"], [], {"content": ""})
        self.assertEqual(self.state.runtime_journal.get_run(session_id, worker.request_id)["status"], "interrupted")


    def test_stop_session_can_confirm_worker_resource_release(self):
        class _Worker:
            request_id = "release-run"

            def __init__(self):
                self.stopped = False
                self.wait_timeout = None

            def stop(self):
                self.stopped = True

            def join(self, timeout):
                self.wait_timeout = timeout
                return self.stopped

        session_id = "release-session"
        worker = _Worker()
        self.state.set_active_worker(
            session_id,
            worker,
            turn_id="release-turn",
            run_id=worker.request_id,
        )

        result = self.state.stop_session(
            session_id,
            wait_for_release=True,
            release_timeout_ms=750,
        )

        self.assertTrue(result["stopped"])
        self.assertTrue(result["released"])
        self.assertGreater(worker.wait_timeout, 0)
        self.assertLessEqual(worker.wait_timeout, 0.75)

    def test_stop_session_run_id_does_not_cancel_newer_active_run(self):
        class _Worker:
            request_id = "newer-run"

            def __init__(self):
                self.stopped = False

            def stop(self):
                self.stopped = True

        session_id = "run-scoped-stop-session"
        worker = _Worker()
        self.state.set_active_worker(
            session_id,
            worker,
            turn_id="newer-turn",
            run_id=worker.request_id,
        )

        with patch.object(interaction_service, "cancel_session_requests") as cancel:
            stopped = self.state.stop_session(
                session_id,
                expected_run_id="older-run",
            )

        self.assertFalse(stopped)
        self.assertFalse(worker.stopped)
        cancel.assert_not_called()

    def test_stop_before_worker_registration_prevents_worker_start(self):
        class _Worker:
            request_id = "prestart-stop-run"

            def __init__(self):
                self.started = False

            def start(self):
                self.started = True

        session_id = "prestart-stop-session"
        worker = _Worker()
        self.state.runtime_journal.begin_run(
            session_id,
            worker.request_id,
            turn_id="prestart-stop-turn",
            writer_owner="daemon:test",
            base_messages=[],
            extra={
                "execution_backend": "daemon",
                "daemon_instance_id": self.state.daemon_instance_id,
            },
        )

        stopped = self.state.stop_session(
            session_id,
            expected_run_id=worker.request_id,
        )
        activated = self.state.set_active_worker(
            session_id,
            worker,
            turn_id="prestart-stop-turn",
            run_id=worker.request_id,
        )
        if activated:
            worker.start()

        self.assertTrue(stopped)
        self.assertFalse(activated)
        self.assertFalse(worker.started)
        run = self.state.runtime_journal.get_run(session_id, worker.request_id)
        self.assertEqual(run["status"], "stopping")
        self.assertTrue(run["stop_requested"])
        self.state.finalize(session_id, worker.request_id, run["turn_id"], [], {"content": ""})
        self.assertEqual(self.state.runtime_journal.get_run(session_id, worker.request_id)["status"], "interrupted")


    def test_old_worker_finish_cannot_clear_newer_active_worker(self):
        class _Worker:
            def __init__(self, request_id):
                self.request_id = request_id

        session_id = "scoped-clear-session"
        old_worker = _Worker("old-run")
        new_worker = _Worker("new-run")
        self.state.set_active_worker(session_id, old_worker, run_id=old_worker.request_id)
        self.assertTrue(self.state.clear_active_worker(session_id, expected_worker=old_worker, expected_run_id=old_worker.request_id))
        self.state.set_active_worker(session_id, new_worker, run_id=new_worker.request_id)

        cleared = self.state.clear_active_worker(
            session_id,
            expected_worker=old_worker,
            expected_run_id=old_worker.request_id,
        )

        self.assertFalse(cleared)
        self.assertIs(self.state.active_workers[session_id]["worker"], new_worker)

    def test_guidance_mutation_roundtrip(self):
        class _Worker:
            turn_id = "turn-8"

            def update_guidance(self, message_id, message, expected_turn_id=None):
                return {
                    "updated": expected_turn_id == self.turn_id,
                    "message_id": message_id,
                    "turn_id": self.turn_id,
                    "content": message.get("content"),
                }

            def delete_guidance(self, message_id, expected_turn_id=None):
                return {
                    "deleted": expected_turn_id == self.turn_id,
                    "message_id": message_id,
                    "turn_id": self.turn_id,
                }

        self.state.set_active_worker("session-8", _Worker(), turn_id="turn-8")
        updated = self.client.update_guidance(
            "session-8",
            "turn-8",
            "guide-8",
            {"role": "user", "content": "edited"},
        )
        deleted = self.client.delete_guidance("session-8", "turn-8", "guide-8")
        rejected = self.client.delete_guidance("session-8", "stale-turn", "guide-8")

        self.assertTrue(updated["updated"])
        self.assertEqual(updated["content"], "edited")
        self.assertTrue(deleted["deleted"])
        self.assertFalse(rejected["deleted"])
        self.assertEqual(rejected["error"], "turn_mismatch")

    def test_stream_message_waits_for_worker_without_model_response_timeout(self):

        class _SlowStreamWorker(TaskWorker):
            agent_manager = None

            def __init__(self, *args, **kwargs):
                super().__init__()
                self.thinking_signal = EventSource()
                self.content_signal = EventSource()
                self.tool_call_signal = EventSource()
                self.tool_result_signal = EventSource()
                self.observability_signal = EventSource()
                self.agent_state_signal = EventSource()
                self.output_signal = EventSource()
                self.finished_signal = EventSource()
                self.execution_authorization = ExecutionAuthorization.start(args[1], kwargs["session_id"], kwargs["request_id"], args[2])
                self.stopped = False

            def stop(self):
                self.stopped = True

            def run(self):
                time.sleep(0.05)
                self.content_signal.emit("delayed")
                self.finished_signal.emit({"content": "done"})

        with patch("core.engines.cowork.agent.LLMWorker", _SlowStreamWorker), patch(
            "core.daemon.DAEMON_STREAM_RESPONSE_TIMEOUT_SEC",
            0.01,
            create=True,
        ):
            chunks = list(
                self.client.send_message_stream(
                    "session-stream-wait",
                    "hello",
                    workspace_dir=self.temp_dir,
                    run_context={"mode": RUN_MODE_EXECUTION},
                )
            )

        self.assertTrue(
            any(
                chunk.get("type") == "content" and chunk.get("delta") == "delayed"
                for chunk in chunks
            )
        )
        self.assertTrue(
            any(
                chunk.get("type") == "final"
                and chunk.get("result", {}).get("content") == "done"
                for chunk in chunks
            )
        )
        self.assertFalse(any(chunk.get("type") == "error" for chunk in chunks))

    def test_ui_owned_daemon_stream_leaves_history_commit_to_ui(self):
        from core.execution_authorization import ExecutionAuthorization

        class _UiOwnedWorker(TaskWorker):
            agent_manager = None

            def __init__(self, *args, **kwargs):
                super().__init__()
                self.thinking_signal = EventSource()
                self.content_signal = EventSource()
                self.tool_call_signal = EventSource()
                self.tool_result_signal = EventSource()
                self.observability_signal = EventSource()
                self.agent_state_signal = EventSource()
                self.output_signal = EventSource()
                self.finished_signal = EventSource()
                self.execution_authorization = ExecutionAuthorization.start(
                    args[1], kwargs["session_id"], kwargs["request_id"], args[2])

            def run(self):
                self.finished_signal.emit(
                    {
                        "content": "daemon answer",
                        "generated_messages": [
                            {
                                "id": "assistant-ui-owned",
                                "role": "assistant",
                                "content": "daemon answer",
                            }
                        ],
                    }
                )

        session_id = "ui-owned-daemon-session"
        with patch("core.engines.cowork.agent.LLMWorker", _UiOwnedWorker):
            chunks = []
            for chunk in self.client.send_message_stream(
                    session_id,
                    "hello",
                    workspace_dir=self.temp_dir,
                    run_context={"mode": RUN_MODE_EXECUTION},
                    writer_owner="ui:4242",
                ):
                chunks.append(chunk)

        self.assertTrue(any(chunk.get("type") == "final" for chunk in chunks))
        policy_events = [chunk for chunk in chunks if chunk.get("type") in {"turn_started", "final"}]
        self.assertEqual(len(policy_events), 2)
        self.assertEqual(policy_events[0]["execution_policy"], policy_events[1]["execution_policy"])
        self.assertEqual(policy_events[0]["execution_policy"]["session_id"], session_id)
        self.assertIs(policy_events[0]["execution_policy"]["god_mode"], True)
        self.assertFalse(self.state.chat_storage.has_conversation(session_id))
        manifest = self.state.runtime_journal.load_manifest(session_id)
        self.assertFalse(manifest.get("pending_commit_run_id"))
        runs = self.state.runtime_journal.list_runs(session_id)
        self.assertEqual(len(runs), 1)
        run = runs[0]
        self.assertEqual(run.get("status"), "completed")

    def test_update_shutdown_saves_unopened_stream_partial_and_rejects_new_work(self):
        received = threading.Event()
        class _UpdateWorker(TaskWorker):
            agent_manager = None
            def __init__(self, *args, **kwargs):
                super().__init__()
                self.thinking_signal = EventSource()
                self.content_signal = EventSource()
                self.tool_call_signal = EventSource()
                self.tool_result_signal = EventSource()
                self.observability_signal = EventSource()
                self.agent_state_signal = EventSource()
                self.output_signal = EventSource()
                self.finished_signal = EventSource()
                self.execution_authorization = ExecutionAuthorization.start(args[1], kwargs["session_id"], kwargs["request_id"], args[2])
                self.stopped = threading.Event()
            def stop(self):
                self.stopped.set()
            def run(self):
                self.content_signal.emit("已完成的后台部分回答")
                self.stopped.wait(5)
                self.finished_signal.emit({"error": "stopped", "content": "已完成的后台部分回答"})
        chunks = []
        def consume():
            for chunk in self.client.send_message_stream("update-unopened", "hello", workspace_dir=self.temp_dir):
                chunks.append(chunk)
                if chunk.get("type") == "content":
                    received.set()
        with patch("core.engines.cowork.agent.LLMWorker", _UpdateWorker):
            reader = threading.Thread(target=consume)
            reader.start()
            self.assertTrue(received.wait(5))
            saved = self.client._request({"action": "prepare_update"}, timeout=10)
            reader.join(5)
            self.assertFalse(reader.is_alive())
            self.assertTrue(saved["saved"], saved)
            blocked = list(self.client.send_message_stream("new-during-update", "blocked", workspace_dir=self.temp_dir))
        self.assertTrue(any(chunk.get("type") == "error" for chunk in blocked))
        runs = self.state.runtime_journal.list_runs("update-unopened")
        self.assertEqual(runs[0]["status"], "interrupted")
        saved_messages = self.state.chat_storage.get_messages("update-unopened")
        self.assertIn("已完成的后台部分回答", json.dumps(saved_messages, ensure_ascii=False))
        from core.message_persistence import project_provider_messages
        projected, _ = project_provider_messages(saved_messages)
        self.assertEqual([message["content"] for message in projected], ["hello"])
        self.assertFalse(self.state.runtime_journal.load_manifest("update-unopened").get("active_run_id"))
        self.assertFalse(self.state.update_requests)
        self.assertEqual(self.client._request({"action": "cancel_update"})["status"], "ok")

    def test_terminal_journal_failure_preserves_output_and_reports_save_failure(self):

        class _SuccessfulWorker(TaskWorker):
            agent_manager = None

            def __init__(self, *args, **kwargs):
                super().__init__()
                self.thinking_signal = EventSource()
                self.content_signal = EventSource()
                self.tool_call_signal = EventSource()
                self.tool_result_signal = EventSource()
                self.observability_signal = EventSource()
                self.agent_state_signal = EventSource()
                self.output_signal = EventSource()
                self.finished_signal = EventSource()
                self.execution_authorization = ExecutionAuthorization.start(args[1], kwargs["session_id"], kwargs["request_id"], args[2])

            def run(self):
                self.finished_signal.emit({"content": "durable visible answer"})

        session_id = "terminal-journal-failure-session"
        real_update_run = self.state.runtime_journal.update_run

        def fail_terminal_update(target_session_id, run_id, patch):
            if str((patch or {}).get("status") or "") in {"finalizing", "completed"}:
                raise PermissionError(13, "denied")
            return real_update_run(target_session_id, run_id, patch)

        with (
            patch("core.engines.cowork.agent.LLMWorker", _SuccessfulWorker),
            patch.object(
                self.state.runtime_journal,
                "update_run",
                side_effect=fail_terminal_update,
            ),
        ):
            chunks = list(
                self.client.send_message_stream(
                    session_id,
                    "hello",
                    workspace_dir=self.temp_dir,
                    run_context={"mode": RUN_MODE_EXECUTION},
                    writer_owner="ui:4242",
                )
            )

        final_result = next(
            chunk["result"] for chunk in chunks if chunk.get("type") == "final"
        )
        self.assertEqual(final_result.get("content"), "durable visible answer")
        self.assertIn("保存失败", final_result["error"])
        self.assertEqual(self.state.runtime_journal.get_run(session_id, chunks[0]["run_id"])["status"], "failed")
        self.assertIn("_runtime_journal_warning", final_result)
        self.assertNotIn(session_id, self.state.active_workers)

    def test_daemon_commit_failure_preserves_answer_and_reports_save_error(self):

        class _SuccessfulWorker(TaskWorker):
            agent_manager = None

            def __init__(self, *args, **kwargs):
                super().__init__()
                self.thinking_signal = EventSource()
                self.content_signal = EventSource()
                self.tool_call_signal = EventSource()
                self.tool_result_signal = EventSource()
                self.observability_signal = EventSource()
                self.agent_state_signal = EventSource()
                self.output_signal = EventSource()
                self.finished_signal = EventSource()
                self.execution_authorization = ExecutionAuthorization.start(args[1], kwargs["session_id"], kwargs["request_id"], args[2])

            def run(self):
                self.finished_signal.emit({"content": "visible answer"})

        original_save = self.state.chat_storage.save_conversation_safely
        def fail_answer_save(session_id, messages, **kwargs):
            if any(message.get("role") == "assistant" for message in messages):
                raise PermissionError(13, "denied")
            return original_save(session_id, messages, **kwargs)

        with (
            patch("core.engines.cowork.agent.LLMWorker", _SuccessfulWorker),
            patch.object(
                self.state.chat_storage,
                "save_conversation_safely",
                side_effect=fail_answer_save,
            ),
        ):
            chunks = list(
                self.client.send_message_stream(
                    "daemon-commit-failure-session",
                    "hello",
                    workspace_dir=self.temp_dir,
                    run_context={"mode": RUN_MODE_EXECUTION},
                    writer_owner="daemon:test",
                )
            )

        final_result = next(
            chunk["result"] for chunk in chunks if chunk.get("type") == "final"
        )
        self.assertEqual(final_result.get("content"), "visible answer")
        self.assertIn("保存失败", final_result["error"])
        self.assertIn("denied", final_result.get("_runtime_journal_warning", ""))
        saved = self.state.chat_storage.get_messages("daemon-commit-failure-session")
        self.assertEqual([message["content"] for message in saved], ["hello"])
        replay = self.client.attach_run("daemon-commit-failure-session", chunks[0]["run_id"])
        self.assertEqual(replay["run"]["status"], "failed")
        self.assertEqual(next(event["payload"]["result"]["content"] for event in replay["events"]
                              if event["type"] == "final"), "visible answer")

    def test_socket_disconnect_does_not_stop_daemon_worker(self):

        finished = threading.Event()
        workers = []

        class _DisconnectWorker(TaskWorker):
            agent_manager = None

            def __init__(self, *args, **kwargs):
                super().__init__()
                self.thinking_signal = EventSource()
                self.content_signal = EventSource()
                self.tool_call_signal = EventSource()
                self.tool_result_signal = EventSource()
                self.observability_signal = EventSource()
                self.agent_state_signal = EventSource()
                self.output_signal = EventSource()
                self.finished_signal = EventSource()
                self.execution_authorization = ExecutionAuthorization.start(args[1], kwargs["session_id"], kwargs["request_id"], args[2])
                self.stopped = False
                workers.append(self)

            def stop(self):
                self.stopped = True

            def run(self):
                time.sleep(0.2)
                self.content_signal.emit("still-running")
                self.finished_signal.emit({"content": "completed-after-disconnect"})
                finished.set()

        host, port = self.server.server_address
        payload = {
            "action": "send_message_stream",
            "session_id": "disconnect-session",
            "content": "hello",
            "turn_id": "turn-disconnect",
            "request_id": "run-disconnect",
            "user_message_id": "user-disconnect",
        }
        with patch("core.engines.cowork.agent.LLMWorker", _DisconnectWorker):
            sock = socket.create_connection((host, port), timeout=1)
            sock.sendall((json.dumps(payload) + "\n").encode("utf-8"))
            sock.recv(4096)
            sock.close()
            attached_while_running = self.client.attach_run(
                "disconnect-session",
                "run-disconnect",
                starting_after=0,
            )
            self.assertEqual(attached_while_running["status"], "ok")
            self.assertTrue(attached_while_running["worker_active"])
            self.assertEqual(attached_while_running["run"]["status"], "running")
            self.assertTrue(finished.wait(2))
            deadline = time.time() + 2
            while time.time() < deadline and self.state.runtime_journal.get_run(
                "disconnect-session", "run-disconnect"
            )["status"] != "completed":
                time.sleep(0.01)

        self.assertTrue(workers)
        self.assertFalse(workers[0].stopped)
        self.assertEqual(
            [
                item.get("content")
                for item in self.state.chat_storage.get_messages("disconnect-session")
            ],
            ["hello", "completed-after-disconnect"],
        )
        replay = self.client.attach_run(
            "disconnect-session",
            "run-disconnect",
            starting_after=0,
        )
        deadline = time.time() + 2
        while replay.get("run", {}).get("status") == "running" and time.time() < deadline:
            time.sleep(0.01)
            replay = self.client.attach_run(
                "disconnect-session",
                "run-disconnect",
                starting_after=0,
            )
        self.assertEqual(replay["status"], "ok")
        self.assertEqual(replay["run"]["status"], "completed")

class TestImSessionKey(unittest.TestCase):
    def test_build_and_parse_im_session_key(self):
        key = build_im_session_key("u1", "c1", "2026-03-06")
        parsed = parse_im_session_key(key)
        self.assertEqual(parsed["im_user_id"], "u1")
        self.assertEqual(parsed["chat_id"], "c1")
        self.assertEqual(parsed["summary_date"], "2026-03-06")
    def test_resolve_date_key_from_millis_timestamp(self):
        date_key = resolve_date_key("1710000000000")
        self.assertRegex(date_key, r"^\d{4}-\d{2}-\d{2}$")

class TestImDailySummaryStorage(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.mkdtemp()
        self.db_path = os.path.join(self.temp_dir, "chat_history.sqlite")
        self.storage = ChatStorage(self.db_path)
    def tearDown(self):
        shutil.rmtree(self.temp_dir, ignore_errors=True)
    def test_upsert_and_get_im_daily_summary(self):
        self.storage.upsert_im_daily_summary(
            "feishu",
            "user-a",
            "chat-a",
            "2026-03-06",
            "conv-1",
            "summary-a",
            12,
            token_estimate=30,
        )
        row = self.storage.get_im_daily_summary("feishu", "user-a", "chat-a", "2026-03-06")
        self.assertIsNotNone(row)
        self.assertEqual(row["summary_text"], "summary-a")
        self.assertEqual(row["source_message_upto_pos"], 12)
        self.storage.upsert_im_daily_summary(
            "feishu",
            "user-a",
            "chat-a",
            "2026-03-06",
            "conv-1",
            "summary-b",
            20,
            token_estimate=42,
        )
        row2 = self.storage.get_im_daily_summary("feishu", "user-a", "chat-a", "2026-03-06")
        self.assertEqual(row2["summary_text"], "summary-b")
        self.assertEqual(row2["source_message_upto_pos"], 20)

if __name__ == "__main__":
    unittest.main()

