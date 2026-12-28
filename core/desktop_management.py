"""Desktop management adapters; domain validation remains in the shared core."""
from __future__ import annotations

import copy
import json
import logging
from pathlib import Path
import threading
import time
import uuid

from core.theme_service import ThemeRepository, resolve_theme
from core.theme_tokens import default_design_tokens
from core.theme_presets import BUILTIN_THEMES, builtin_theme
from core.conversation_agents import builtin_agent_profiles

log = logging.getLogger("desktop.management")


def _builtin_theme_entry(theme_id, name, description):
    # Keep the two small swatches in sync with the presets without resolving
    # an entire theme over IPC for each button whenever a menu opens.
    swatches = {}
    for mode in ("light", "dark"):
        profile = builtin_theme(theme_id, dark=mode == "dark")
        tokens = profile["overrides"].get("tokens") or default_design_tokens()
        swatches[mode] = {key: tokens[key] for key in ("bg_main", "bg_sidebar", "primary")}
    return {"id": theme_id, "name": name, "description": description, "builtin": True, "swatches": swatches}


class Management:
    methods = frozenset({
        "jobs.list", "jobs.get", "jobs.cancel", "skills.inventory", "skills.get", "skills.enable",
        "skills.configure", "skills.read", "skills.write", "skills.import", "skills.export", "skills.delete",
        "skills.browser_status", "skills.browser_action",
        "skills.computer_status", "skills.computer_prepare", "skills.computer_control", "skills.computer_settings",
        "mcp.list", "mcp.enable", "mcp.parse", "mcp.save", "mcp.delete", "mcp.test", "experts.list", "experts.save", "experts.delete",
        "favorites.list", "favorites.save", "favorites.delete", "favorites.history", "favorites.run", "favorites.reuse",
        "favorites.from_answer",
        "variables.list", "variables.text", "variables.save", "variables.delete", "variables.undo",
        "themes.list", "themes.resolve", "themes.activate", "themes.appearance", "themes.delete",
        "themes.import", "themes.export", "themes.preview", "themes.commit_preview", "themes.discard_preview", "themes.fonts", "settings.general",
        "settings.delete_model", "settings.channels", "settings.channel_save",
        "settings.channel_delete_preview", "settings.channel_delete",
    })

    def __init__(self, service):
        self.s = service
        self.config = service.config
        self.lock = threading.RLock()
        self.themes = ThemeRepository(self.config.data_dir)

    def theme(self, theme_id=None, *, dark=False, reading=None):
        identity = theme_id or self.themes.load().active_theme_id
        profile = builtin_theme(identity, dark=dark) if identity in BUILTIN_THEMES else self.themes.get_theme(identity)
        if not profile:
            raise ValueError("主题不存在。")
        profile = copy.deepcopy(profile)
        profile["overrides"] = {**profile.get("overrides", {}), **(reading or {})}
        return {**resolve_theme(profile, default_design_tokens()),
                **{key: profile.get(key) or {} for key in ("surfaces", "components", "content", "workspace_scene")}}

    def skill_change(self, action, names):
        from core.skill_catalog import SkillChangeEvent
        self.s.state.skill_catalog.publish_change(SkillChangeEvent.create(action, names, source="desktop"))
        self.s.publish({"event": "skills_changed"})

    @staticmethod
    def checked(result):
        if isinstance(result, tuple):
            ok, message = result
            if not ok:
                raise ValueError(message)
            return {"saved": True, "message": message}
        if isinstance(result, dict) and (result.get("ok") is False or result.get("status") == "failed"):
            raise ValueError(result.get("error") or result.get("message") or "操作失败。")
        return result

    def dispatch(self, method, p):
        if method == "skills.computer_control":
            return self.computer_control(p)
        if method == "favorites.list" and p.get("include_issues") is False:
            # Home reads a configuration snapshot without waiting on discovery.
            return self.s.automations.list(include_issues=False)
        with self.lock:
            return self._dispatch(method, p)

    def channel_deletion(self, channel_id):
        from core.desktop_settings import DesktopSettings
        from core.multimedia import CAPABILITIES, SKILL_CAPABILITIES, configuration

        channels = self.config.get_model_channels()
        channel = next((item for item in channels if item["channel_id"] == channel_id), None)
        if channel is None:
            raise ValueError("服务已不存在，请刷新列表。")
        media = configuration(self.config)
        affected = [kind for kind, binding in media["bindings"].items()
                    if isinstance(binding, dict) and binding.get("channel_id") == channel_id]
        bindings = {kind: binding for kind, binding in media["bindings"].items() if kind not in affected}
        disable_media = bool(affected and media["enabled"] and not any(bindings.get(kind) for kind in SKILL_CAPABILITIES))
        selected = self.config.get_selected_model_id()
        removes_default = any(model["id"] == selected for model in channel["models"])
        replacements = [
            {"id": profile["id"], "label": f'{profile["channel_display_name"]} · {profile["display_name"]}'}
            for profile in self.config.iter_model_profiles()
            if profile["channel_id"] != channel_id and profile.get("api_key")
            and self.s.media.model_usage(profile, bindings=media["bindings"])["chat_supported"] is not False
        ] if removes_default else []
        impact = {"channel_id": channel_id, "name": channel["display_name"], "model_count": len(channel["models"]),
                  "configured": bool(channel["api_key"]), "media": [CAPABILITIES[kind] for kind in affected if kind in SKILL_CAPABILITIES],
                  "disable_media": disable_media, "removes_default": removes_default, "replacements": replacements}
        impact["revision"] = DesktopSettings.revision([channel, selected, media, impact])
        return impact, channels, bindings, affected

    def delete_channel(self, channel_id, params):
        log.info("model_channel_delete_requested channel=%s", channel_id)
        try:
            with self.s.media.lock:
                with self.config.batch_save():
                    impact, channels, bindings, affected = self.channel_deletion(channel_id)
                    if params.get("revision") != impact["revision"]:
                        raise ValueError("服务或关联配置已有变化，请重新核对后删除。")
                    replacement = str(params.get("replacement_model_id") or "")
                    candidates = {item["id"] for item in impact["replacements"]}
                    if (candidates or replacement) and replacement not in candidates:
                        raise ValueError("请选择新的默认模型。")
                    self.config.set_model_channels([item for item in channels if item["channel_id"] != channel_id],
                                                   replacement if impact["removes_default"] else None)
                    if affected:
                        values = self.config.get_skill_config("multimedia")
                        self.config.set_skill_config("multimedia", {**values, "bindings": json.dumps(bindings, ensure_ascii=False)})
                    if impact["disable_media"]:
                        self.config.set_skill_enabled("multimedia", False)
                self.s.media.reconcile()
        except Exception as error:
            log.warning("model_channel_delete_failed channel=%s error_type=%s", channel_id, type(error).__name__)
            raise
        log.info("model_channel_deleted channel=%s models=%s media=%s", channel_id, impact["model_count"], affected)
        if affected:
            self.skill_change("updated", ["multimedia"])
        self.s.publish({"event": "settings_changed"})
        return self.s.public_settings()

    def _dispatch(self, method, p):
        action = method.split(".")[1]
        if method.startswith("jobs."):
            return self.s.jobs.list(query=p.get("query", ""), status=p.get("status", ""), before=p.get("before", ""), limit=p.get("limit", 100)) if action == "list" else getattr(self.s.jobs, action)(str(p["id"]))
        if method.startswith("skills."):
            if action in {"computer_status", "computer_prepare", "computer_settings"}:
                from core import computer_use_component
                if action == "computer_status":
                    return {**computer_use_component.status(), "enabled": self.config.is_skill_enabled("computer-use", False),
                            "system_input":self.config.get("computer_system_input") is True}
                if action == "computer_settings":
                    if type(p.get("system_input")) is bool:
                        self.config.set_computer_system_input(p["system_input"])
                        return {"system_input": self.config.get("computer_system_input")}
                    from .computer_use_native import mac_permissions
                    return mac_permissions(p.get("permission"))
                return self.s.jobs.submit("准备电脑操作组件", computer_use_component.prepare)
            if action in {"browser_status", "browser_action"}:
                return self.browser_component(action, p)
            catalog = self.s.state.skill_catalog
            snapshot = catalog.snapshot()
            manager = snapshot.manager
            name = str(p.get("name") or "")
            from core.skill_manager import RETIRED_SKILLS
            if name in RETIRED_SKILLS:
                raise ValueError(RETIRED_SKILLS[name])
            if action == "inventory":
                items = snapshot.display_skills()
                for item in items:
                    item["editable"] = bool(manager.is_skill_editable(item["name"]))
                if p.get("tools"):
                    return self._tool_inventory(items)
                return items
            if action == "get":
                record = next((item for item in snapshot.display_skills() if item["name"] == name), None)
                if not record:
                    raise ValueError("技能不存在。")
                fields = manager.get_skill_config_fields(name)
                values = self.config.get_skill_config(name)
                # Passwords can be replaced; listing never exposes their values.
                public = {field["name"]: values[field["name"]] for field in fields
                          if field["kind"] != "secret" and field["name"] in values}
                managed = [{"id": server["id"], "name": server["name"], "transport": server["transport"]}
                           for server in self.config.get_mcp_servers() if server["source_skill"] == name]
                return {**record, "fields": fields, "values": public, "configured_fields": list(values), "managed": managed,
                        "files": self.checked(manager.list_skill_files(name))}
            if action == "enable":
                entry = next((item for item in snapshot.display_skills() if item["name"] == name), None)
                if not entry or type(p.get("enabled")) is not bool:
                    raise ValueError("请选择有效的工具和开关状态。")
                if p["enabled"] and not entry["config_status"]["complete"]:
                    raise ValueError("请先完成连接配置。")
                if not p["enabled"] and entry.get("source_kind") == "core_builtin":
                    raise ValueError("内置技能默认启用，不能停用。")
                if name == "multimedia":
                    with self.s.media.lock:
                        self.config.set_skill_enabled(name, bool(p["enabled"]), persist_strict=True)
                        self.s.media.reconcile()
                    self.s.publish({"event": "settings_changed"})
                else:
                    with self.config.batch_save():
                        self.config.set_skill_enabled(name, p["enabled"])
                        if p["enabled"]:
                            self._bind_skill_servers(manager, name, True)
                self.skill_change("enabled" if p["enabled"] else "disabled", [name])
                return {"saved": True}
            if action == "configure":
                if name == "multimedia":
                    raise ValueError("请在多媒体技能的模型配置页保存，保留配置校验与版本检查。")
                fields = manager.get_skill_config_fields(name)
                previous = self.config.get_skill_config(name)
                changes = p.get("values", {})
                if not fields or not isinstance(changes, dict) or changes.keys() - {field["name"] for field in fields}:
                    raise ValueError("连接字段已变化，请重新打开详情。")
                disconnect = p.get("disconnect") is True
                values = {} if disconnect else {**previous, **changes}
                if not disconnect:
                    for field in fields:
                        key = field["name"]
                        if field["kind"] == "secret" and not str(changes.get(key, "")).strip() and previous.get(key):
                            values[key] = previous[key]
                            if any(k.lower().endswith(("url", "endpoint", "host", "address"))
                                   and previous.get(k, f.get("default", "")) != changes[k]
                                   for f in fields if (k := f["name"]) in changes):
                                raise ValueError("更换服务地址时，请重新填写凭据。")
                    status = manager.get_skill_config_status(name, values)
                    if not status.get("complete"):
                        labels = {field["name"]: field["label"] for field in fields}
                        raise ValueError("；".join([*("请填写" + labels[key] for key in status["missing_required"]),
                                                    *status["config_errors"]]))
                entry = next((item for item in snapshot.display_skills() if item["name"] == name), None)
                if not entry or entry["source_kind"] == "core_builtin":
                    raise ValueError("内置技能只读。")
                with self.config.batch_save():
                    self.config.set_skill_config(name, values)
                    self._bind_skill_servers(manager, name, entry["enabled"] or p.get("enable") is True, disconnect=disconnect)
                    if disconnect or p.get("enable") is True:
                        self.config.set_skill_enabled(name, not disconnect)
                if not disconnect:
                    from core.connection_retirement import complete_skill_reconfiguration
                    complete_skill_reconfiguration(self.config, name)
                log.info("tool_connection_saved skill=%s disconnect=%s enable=%s", name, disconnect, p.get("enable") is True)
                self.skill_change("updated", [name])
                return {"saved": True}
            if action == "read":
                return self.checked(manager.read_skill_file(name, p["path"]))
            if action == "write":
                current = self.checked(manager.read_skill_file(name, p["path"]))
                if current["content"] != p["original"]:
                    raise ValueError("技能文件已被其他操作修改。当前编辑已保留，请重新载入后合并。")
                result = self.checked(manager.write_skill_file(name, p["path"], p["content"]))
                self.skill_change("updated", [name])
                return result
            if action == "import":
                def install(cancelled, progress):
                    result = self.checked(manager.import_skill(p["path"], enabled=False, prepare_dependencies=False))
                    self.skill_change("created", manager.last_imported_skill_names)
                    return result
                return self.s.jobs.submit("导入技能", install)
            if action == "export":
                return self.checked(manager.export_skill(name, p["path"]))
            if action == "delete":
                if not manager.is_skill_editable(name):
                    raise ValueError("只读技能不能删除。")
                with self.config.batch_save():
                    self.config.set_skill_config(name, {})
                    self._bind_skill_servers(manager, name, False, disconnect=True)
                    self.config.set_skill_enabled(name, False)
                result = self.checked(manager.delete_skill(name))
                if result.get("status") != "deleted":
                    raise ValueError(result.get("message") or "此技能不能删除。")
                self.skill_change("deleted", [name])
                return result
        if method.startswith("mcp."):
            if action == "parse":
                from core.config_manager import parse_mcp_servers_json, normalize_mcp_servers
                try:
                    value = p.get("value", "")
                    incoming = parse_mcp_servers_json(value.lstrip("\ufeff") if isinstance(value, str) else value)
                    if not incoming:
                        raise ValueError("JSON 中没有 MCP 服务。")
                    if any(not isinstance(server, dict) for server in incoming):
                        raise ValueError("每项 MCP 服务都必须是 JSON 对象。")
                    for server in incoming:
                        transport = str(server.get("transport") or server.get("type") or "").strip().lower()
                        if transport not in {"", "stdio", "http", "streamable-http", "streamable_http", "streamablehttp"}:
                            raise ValueError("目前支持 stdio 和 Streamable HTTP，请使用对应的服务配置。")
                    parsed = normalize_mcp_servers(incoming)
                    if any(not server["command"] if server["transport"] == "stdio" else not server["url"] for server in parsed):
                        raise ValueError("本机服务需要 command，远程服务需要 url。")
                except (ValueError, TypeError, OverflowError) as exc:
                    log.info("mcp_json_parse_failed reason=%s", type(exc).__name__)
                    raise ValueError("MCP JSON 解析失败：" + str(exc)) from exc
                log.info("mcp_json_parsed count=%s transports=%s", len(parsed), ",".join(sorted({server["transport"] for server in parsed})))
                return parsed
            servers = self.config.get_mcp_servers()
            if action == "list":
                return [self._public_server(server) for server in servers]
            if action == "enable":
                server = next((item for item in servers if item["id"] == p.get("id")), None)
                if not server or type(p.get("enabled")) is not bool:
                    raise ValueError("连接不存在，请刷新后重试。")
                if server["managed_by_skill"]:
                    raise ValueError("请从对应工具管理连接。")
                server["enabled"] = p["enabled"]
                with self.config.batch_save():
                    self.config.set_mcp_servers(servers)
            if action == "test":
                from core.mcp_client import test_mcp_server_connection
                target = next((server for server in servers if server["id"] == p.get("id")), None)
                if not target:
                    raise ValueError("连接不存在，请先保存。")
                return self.s.jobs.submit("测试 " + str(target.get("name") or target["id"]),
                    lambda cancelled, progress: self.checked(test_mcp_server_connection(target, config_manager=self.config,
                        skill_manager=self.s.state.skill_catalog.snapshot().manager,reconfiguration_test=True)))
            if action == "save":
                from core.config_manager import parse_mcp_servers_json, normalize_mcp_servers
                incoming = parse_mcp_servers_json(p["value"])
                normalized = normalize_mcp_servers(incoming)
                if not normalized or len(normalized) != len(incoming):
                    raise ValueError("请检查 MCP 服务配置。")
                for server, target in zip(incoming, normalized):
                    server["id"] = target["id"]
                    current = next((item for item in servers if item["id"] == target["id"]), None)
                    if target["managed_by_skill"] or current and current["managed_by_skill"]:
                        raise ValueError("请从对应工具管理连接。")
                    if not current:
                        continue
                    for key in ("env", "headers"):
                        if current.get(key) and key not in server:
                            if any(target[k] != current[k] for k in ("transport", "command", "args", "cwd", "url")):
                                raise ValueError("更改程序、参数或地址时，请重新填写连接认证。")
                            server[key] = current[key]
                    server.pop("connection_setup_required", None)
                    server.pop("connection_ref", None)
                with self.config.batch_save():
                    self.config.upsert_mcp_servers(incoming)
                for server in incoming:
                    if server.get("id"):
                        self.config.prepare_mcp_reconfiguration(server["id"])
            elif action == "delete":
                if any(item["id"] == p["id"] and item["managed_by_skill"] for item in servers):
                    raise ValueError("请从对应工具管理连接。")
                self.config.prepare_mcp_reconfiguration(p["id"])
                self.config.set_mcp_servers([item for item in servers if item["id"] != p["id"]])
            self.s.state.skill_catalog.reload(reason="desktop_mcp_change")
            self.s.publish({"event": "skills_changed"})
            log.info("desktop_mcp_change action=%s", action)
            return {"saved": True}
        if method.startswith("experts."):
            items = self.config.get_agent_profiles()
            builtins = builtin_agent_profiles(items)
            if action == "list":
                log.debug("experts_list custom=%d builtin=%d", len(items), len(builtins))
                return items + builtins
            identity = (p.get("value") or {}).get("id") if action == "save" else p.get("id")
            if any(item["id"] == identity for item in builtins):
                raise ValueError("内置专家不能修改或删除，请复制为自建专家后编辑。")
            if action == "save":
                value = p["value"]
                if not str(value.get("name") or "").strip() or not str(value.get("system_prompt") or "").strip():
                    raise ValueError("请填写专家名称和工作指引。")
                value = {**value, "id": value.get("id") or uuid.uuid4().hex, "updated_at": int(time.time())}
                items = [item for item in items if item["id"] != value["id"]] + [value]
            else:
                items = [item for item in items if item["id"] != p["id"]]
            self.config.set_agent_profiles(items)
            log.info("expert_changed action=%s expert=%s", action, value["id"] if action == "save" else identity)
            return {"saved": True}
        if method.startswith("favorites."):
            if action == "list":
                return self.s.automations.list()
            if action == "from_answer":
                return self.s.automations.from_answer(p["conversation_id"], p["message_id"])
            if action == "history":
                return self.s.automations.history(p.get("task_id", ""), limit=p.get("limit", 100), result_filter=p.get("result_filter", "all"), offset=p.get("offset", 0))
            if action == "save":
                from core.task_automation import editable_task
                value = p["value"]
                return self.s.automations.save(editable_task(value), value.get("id") or "", value.get("revision"),
                                               operation_id=p.get("request_id") or "")
            if action == "delete":
                return self.s.automations.delete(p["id"], p.get("revision"))
            if action == "reuse":
                # Only the native host can submit paths selected in the picker.
                # The plugin SDK and model tools retain their existing run API.
                return self.s.automations.run(p["id"], operation_id=p["request_id"], inputs={
                    "revision": p["revision"], "prompt": p["prompt"], "paths": p.get("paths", []),
                    "project_path": p.get("project_path", ""),
                    **({"fields": p["fields"]} if "fields" in p else {}),
                    **({"model_id": p["model_id"]} if p.get("model_id") else {}),
                })
            inputs = {"revision": p.get("revision"), "fields": p["fields"]} if "fields" in p else None
            return self.s.automations.run(p["id"], source=p.get("source") or "task",
                                          operation_id=p.get("request_id") or "", inputs=inputs)
        if method.startswith("variables."):
            if action == "text":
                return self.config.get_variable_store().get_text_by_id(p["id"])
            if action == "list":
                return self.config.list_app_variables(query=str(p.get("query") or ""))
            if action == "save":
                return self.config.upsert_app_variable(**p["value"])
            if action == "undo":
                return self.config.restore_previous_app_variables()
            return self.config.delete_app_variable(p["id"])
        if method.startswith("themes."):
            themes = self.themes
            if p.get("conversation_id"):
                record = self.s.conversations.record(str(p["conversation_id"]))
                if record["meta"].get("creation_session"):
                    themes = ThemeRepository(self.config.data_dir, preview_session=str(p["conversation_id"]))
            if action == "fonts":
                from core.system_fonts import installed_font_families
                return installed_font_families()
            if action == "list":
                snapshot = self.themes.load()
                appearance = self.themes.load_appearance()
                return {"active": snapshot.active_theme_id, "appearance": appearance,
                        "themes": [_builtin_theme_entry(key, *value) for key, value in BUILTIN_THEMES.items()] + list(snapshot.themes),
                        "preview": themes.load_preview()}
            if action == "resolve":
                appearance = self.themes.load_appearance()
                return self.theme(p.get("id"), dark=bool(p.get("dark")), reading=appearance["reading"])
            if action == "activate":
                source = p["id"] if p["id"] in BUILTIN_THEMES else "custom"
                log.debug("theme_activation_started theme=%s", source)
                self.themes.activate_theme(p["id"])
                log.info("theme_activated theme=%s", source)
            elif action == "appearance":
                if "patch" in p:
                    self.themes.save_appearance(p["patch"], patch=True)
                else:
                    self.themes.save_appearance(p["value"])
            elif action == "delete":
                if p["id"] in BUILTIN_THEMES:
                    raise ValueError("内置主题不能删除。")
                self.themes.delete_theme(p["id"])
            elif action == "import":
                return self.themes.import_theme(p["path"], default_design_tokens())
            elif action == "export":
                return self.themes.export_theme(p["id"], default_design_tokens(), target_path=p["path"])
            elif action == "preview":
                preview = themes.load_preview()
                return {"preview": preview, "resolved": resolve_theme(preview, default_design_tokens()) if preview else None}
            elif action == "discard_preview":
                themes.clear_preview(p["id"], preview_revision=p["revision"])
            elif action == "commit_preview":
                themes.commit_preview(preview_id=p["id"], preview_revision=p["revision"], name=p["name"],
                    activate=True, default_tokens=default_design_tokens())
            self.s.publish({"event": "appearance_changed"})
            return self._dispatch("themes.list", {"conversation_id": p.get("conversation_id")})
        if method == "settings.general":
            permitted = {"chat_workspace_root", "experimental_long_context", "context_budget_ratio", "deepseek_v4_context_window_tokens"}
            if "value" in p:
                unknown = set(p["value"]) - permitted
                if unknown:
                    raise ValueError("不支持的设置项。")
                with self.config.batch_save():
                    for key, value in p["value"].items():
                        setter = getattr(self.config, "set_" + key, None)
                        if setter:
                            setter(value)
                        else:
                            if key == "context_budget_ratio" and not .1 <= float(value) <= 1:
                                raise ValueError("上下文使用比例应在 10% 到 100% 之间。")
                            if key == "deepseek_v4_context_window_tokens" and int(value) <= 0:
                                raise ValueError("请输入大于零的数值。")
                            self.config.set(key, value)
            return {key: self.config.get(key) for key in permitted}
        if method == "settings.channels":
            return [{**channel, "api_key": "", "configured": bool(channel.get("api_key"))} for channel in self.config.get_model_channels()]
        if method == "settings.channel_delete_preview":
            with self.s.media.lock:
                return self.channel_deletion(str(p.get("channel_id") or ""))[0]
        if method == "settings.channel_delete":
            return self.delete_channel(str(p.get("channel_id") or ""), p)
        if method == "settings.channel_save":
            value = p["value"]
            identity = value.get("channel_id") or uuid.uuid4().hex
            if not str(value.get("display_name") or "").strip() or not str(value.get("base_url") or "").startswith(("https://", "http://")):
                raise ValueError("请填写服务名称和有效的 HTTP 或 HTTPS 地址。")
            if not isinstance(value.get("models"), list) or any(not str(model.get("model_name") or "").strip() for model in value["models"]):
                raise ValueError("请填写每个模型的标识。")
            with self.config.batch_save():
                channels = self.config.get_model_channels()
                previous = next((item for item in channels if item["channel_id"] == identity), {})
                if p.get("existing") and not previous:
                    raise ValueError("服务已删除，当前编辑已保留。")
                value = {**previous, **value, "channel_id": identity, "api_key": value.get("api_key") or previous.get("api_key", "")}
                self.config.set_model_channels([value if item["channel_id"] == identity else item for item in channels] + ([] if previous else [value]))
            self.s.publish({"event": "settings_changed"})
            return self.s.public_settings()
        if method == "settings.delete_model":
            with self.config.batch_save():
                channels = self.config.get_model_channels()
                for channel in channels:
                    channel["models"] = [model for model in channel.get("models", []) if model["id"] != p["id"]]
                self.config.set_model_channels(channels)
            self.s.publish({"event": "settings_changed"})
            return self.s.public_settings()
        raise ValueError("不支持的管理操作。")

    def _bind_skill_servers(self, manager, name, enabled, *, disconnect=False):
        """Commit owned transports with their tool. An unrelated service may not be replaced."""
        if not disconnect and not manager.get_skill_mcp_server_presets(name):
            return
        servers = [item for item in self.config.get_mcp_servers() if item["source_skill"] != name]
        if not disconnect:
            generated = self.checked(manager.build_skill_mcp_server_configs(name, prepare_dependencies=False))
            for item in generated["servers"]:
                if any(existing["id"] == item["id"] for existing in servers):
                    raise ValueError("已有同名 MCP 服务，请先在管理连接中核对。")
                servers.append({**item, "enabled": enabled})
        self.config.set_mcp_servers(servers)

    @staticmethod
    def _public_server(server):
        public = {k: v for k, v in server.items() if k not in ("env", "headers")}
        if server.get("managed_by_skill"):
            public["args"] = []
        public["protected_fields"] = [key for key in ("env", "headers") if server.get(key)]
        return public

    def _tool_inventory(self, skills):
        from core.connection_retirement import mcp_issue
        from core.skillhub import read_origin
        tools = []
        for skill in skills:
            if skill.get("source_format") in ("mcp", "mcp_server") or skill["name"].startswith("mcp-server-"):
                continue
            status = skill["config_status"]
            if skill.get("editable"):
                try:
                    origin = read_origin(skill["path"]) or {}
                    skill["origin"] = {key: origin.get(key) for key in ("source", "slug", "version", "namespace")}
                except (ValueError, OSError):
                    skill["issue"] = "无法读取 SkillHub 来源，请检查安装记录。"
            if skill["name"] == "multimedia":
                from core.multimedia import configuration, SKILL_CAPABILITIES
                bindings = configuration(self.config)["bindings"]
                status = {"has_config": True, "complete": any(bindings.get(key) for key in SKILL_CAPABILITIES)}
            tools.append({**skill, "tool_id": "skill:" + skill["name"], "provider": "skill",
                          "needs_setup": not status["complete"] or bool(skill.get("issue")), "connection": status["has_config"],
                          "locked": skill.get("source_kind") == "core_builtin"})
        for server in self.config.get_mcp_servers():
            if server.get("managed_by_skill") and any(item["name"] == server["source_skill"] for item in tools):
                continue
            issue = mcp_issue(server, self.config)
            tools.append({**self._public_server(server), "tool_id": "mcp:" + server["id"], "provider": "mcp",
                          "connection": True, "needs_setup": bool(issue), "issue": issue,
                          "description": "本机程序" if server["transport"] == "stdio" else "远程连接"})
        return tools

    def computer_control(self, p):
        from .computer_use_backend import get_session
        cid, run = p.get("conversation_id"), p.get("run_id")
        command = p.get("command", "status")
        if not cid or not run or command not in {"status", "take", "return", "preview", "revoke", "resolve"}:
            raise ValueError("请指定当前电脑操作任务。")
        state = self.s.state
        with state.lock:
            active = state.active_workers.get(cid) or {}
            worker = active.get("worker")
            if not worker or active.get("run_id") != run or worker.is_stopped:
                raise ValueError("电脑操作任务已结束。")
            auth = worker.execution_authorization
            if (auth.session_id != cid or auth.run_id != run
                    or not (auth._computer_state or worker.skill_manager.get_tools_for_skill("computer-use"))):
                raise ValueError("当前任务尚未开始操作电脑。")
            session = get_session(auth)
            if command in {"take", "return"}:
                session.transfer(command == "take")
                if session.human:
                    worker.pause()
                else:
                    worker.resume()
                log.info("computer.control session=%s run=%s human=%s", cid, run, session.human)
        if command == "take":
            # Wait outside the coordinator lock for an interrupted native call.
            with session.serial:
                pass
        if command in {"revoke", "resolve"}:
            with session.serial:
                if session.closed:
                    raise ValueError("电脑操作任务已结束。")
                if command == "revoke":
                    session.grants.clear()
                    log.info("computer.grants_revoked session=%s run=%s", cid, run)
                else:
                    if not session.human or not session.pending or p.get("receipt_id") != session.pending["receipt_id"]:
                        raise ValueError("请先接管并核实当前待确认操作。")
                    log.info("computer.resolved_by_user run=%s receipt=%s", run, p["receipt_id"])
                    session.pending = session.observation = None
                    session.before.clear()
        preview = session.preview() if command == "preview" else None
        return {"human":session.human, "preview":preview, "activity":session.activity,
                "pending":session.receipt(), "grants":sorted({key[2] for key in session.grants.copy()})}

    def browser_component(self, action, p):
        from core import browser_skill_component as component
        from core.browser_backend import BrowserBackendCoordinator
        coordinator = BrowserBackendCoordinator(self.config)
        if action == "browser_status":
            return {**component.browser_skill_status(), "enabled": self.config.is_skill_enabled("browser-automation"),
                    "runs": coordinator.snapshot()}
        command = p.get("command")
        if command == "open_browser":
            return component.launch_browser_skill_extension_manager(p.get("browser"))
        if command not in {"prepare", "check", "recover"}:
            raise ValueError("不支持的浏览器组件操作。")
        def operate(cancelled, progress):
            def report(message, percent=0):
                if cancelled.is_set():
                    raise RuntimeError("操作已停止，已准备的组件保留。")
                progress(message, progress=percent)
            if command == "recover":
                return coordinator.recover()
            if command == "prepare":
                with coordinator.maintenance():
                    component.install_browser_skill(report, require_idle=True)
                    component.prepare_browser_skill_extension(report)
                return component.browser_skill_status()
            return component.browser_skill_status(run_diagnostics=True, progress_callback=report, abort_check=cancelled.is_set)
        return self.s.jobs.submit({"prepare": "准备 BrowserSkill", "check": "检查浏览器连接", "recover": "释放已结束的浏览任务"}[command], operate)
