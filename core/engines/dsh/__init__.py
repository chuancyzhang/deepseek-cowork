"""DSH owns its native Session, Cordis profile, plugins and model requests."""
from __future__ import annotations

from contextlib import ExitStack, contextmanager
import logging
import os
from pathlib import Path
import shutil
import tempfile
import threading
from urllib.parse import urlparse
import uuid

from core.engines.base import EngineCapabilities
from . import release
from .transport import HarnessHost

log = logging.getLogger("runtime.dsh")


def connection(profile):
    if not profile or not profile.get("api_key"):
        raise ValueError("请先在“模型与服务”中配置 DeepSeek API Key。")
    if profile.get("enterprise") or profile.get("enterprise_unavailable"):
        raise ValueError("DSH 尚不能沿用该企业模型的授权与审计，请改用 Cowork 引擎。")
    base = str(profile.get("base_url") or "").rstrip("/")
    parsed = urlparse(base)
    official = base in ("https://api.deepseek.com", "https://api.deepseek.com/v1",
                        "https://api.deepseek.com/anthropic")
    if official:
        base = "https://api.deepseek.com/anthropic"
    elif (profile.get("provider_type") != "anthropic" or parsed.username or parsed.password
          or parsed.query or parsed.fragment or not parsed.hostname
          or not (parsed.scheme == "https" or (parsed.scheme == "http" and parsed.hostname == "127.0.0.1"))):
        raise ValueError("此模型服务与 DSH 的 Messages 接口不兼容。请选择 DeepSeek 官方模型或切回 Cowork。")
    model = profile.get("model_name")
    if not model:
        raise ValueError("缺少 DSH 模型名称，请重新选择。")
    return {"api_key": profile["api_key"], "endpoint": base, "model": model}


class HarnessEngine:
    capabilities = EngineCapabilities("dsh", "DeepSeek Harness", modes=("normal", "execution"),
                                      enterprise=True, team_spaces=True, creation=True,
                                      native_plugins=True, requires_setup=True)

    def __init__(self, config, *, inflight=None):
        self.inflight = inflight
        self.config = config
        self.root = Path(config.data_dir).resolve() / "engines/dsh"
        self.pointer = self.root / "active.json"
        self.lock = threading.RLock()
        self._maintenance = threading.Lock()
        self._plugin_host = None
        self.active = set()
        self.updating = False
        self.closed = False

    def current(self):
        data = release.read_json(self.pointer)
        if data:
            folder = self.root / "versions" / data["generation"]
            if (folder.resolve().parent != (self.root / "versions").resolve()
                    or not (folder / "node_modules/node-win-x64/bin/node.exe").is_file()
                    or not (folder / "node_modules/@deepseek-ai/dsh/lib/profile-boot.js").is_file()):
                return {}
        return data

    def ready(self):
        return bool(self.current()) and not self.updating and not self.closed

    def previous(self):
        active = self.current()
        name = active.get("previous")
        if not isinstance(name, str) or not name.isalnum() or name == active.get("generation"):
            return None
        path = self.root / "versions" / name
        if path.resolve().parent != (self.root / "versions").resolve() or path.resolve() != path:
            return None
        modules = path / "node_modules"
        if not (modules / "node-win-x64/bin/node.exe").is_file():
            return None
        try:
            version = release.read_json(modules / "@deepseek-ai/dsh/package.json").get("version")
            if version:
                release.version_key(version)
                return {"generation": name, "version": version}
        except (OSError, TypeError, ValueError):
            log.warning("dsh_previous_invalid generation=%s", name)
        return None

    native_efforts = ("none", "off", "low", "high", "max")

    def _model(self, profile, context):
        profile = profile or self.config.get_model_profile(context.get("selected_model_id"))
        if context.get("team_space"):
            from core.team_space_storage import TeamSpaceError, validate_binding
            try:
                validate_binding(context["team_space"])
            except TeamSpaceError as exc:
                raise ValueError(str(exc)) from exc
        if profile and profile.get("enterprise") and not isinstance(profile["enterprise"], dict):
            raise ValueError("企业模型绑定无效。")
        if profile and profile.get("enterprise_unavailable"):
            raise ValueError("所选企业模型不可用，请在企业账号中登录或刷新授权。")
        if profile and (profile.get("enterprise") or context.get("team_space") or context.get("enterprise_capabilities")
                        or context.get("creation_session")
                        or context.get("host_model_required")):
            if not profile.get("model_name") or not (profile.get("api_key") or profile.get("enterprise")):
                raise ValueError("请先配置可用的模型服务。")
            return {"managed": True, "model": profile["model_name"]}
        model = connection(profile)
        effort = context.get("reasoning_effort") or profile.get("reasoning_effort")
        if effort:
            if effort not in self.native_efforts:
                raise ValueError("此推理深度不适用于 DSH。请选择模型默认、关闭、低、高或最高。")
            model["effort"] = "off" if effort == "none" else effort
        return model

    def model_issue(self, profile):
        """Validate a configured default using the same rules as an ordinary submission."""
        if not profile or not (profile.get("api_key") or profile.get("enterprise") or profile.get("enterprise_unavailable")):
            return ""
        try:
            self._model(profile, {})
        except ValueError as exc:
            return str(exc)
        return ""

    def model_options(self, profile):
        if profile.get("enterprise") or profile.get("enterprise_unavailable"):
            return {}
        return {"engine_issue": self.model_issue({**profile, "reasoning_effort": ""}),
                "engine_efforts": self.native_efforts}

    def snapshot(self, profile, context):
        model = self._model(profile, context)
        current = self.current()
        if not current:
            raise ValueError("请先在设置的“执行引擎”中准备 DeepSeek Harness。")
        if self.updating:
            raise ValueError("DSH 正在切换版本，请稍后重试。")
        return {"id": self.capabilities.id, "version": current["version"], "generation": current["generation"],
                **({"managed": True} if model.get("managed") else {})}

    def _stop_plugins(self):
        if self._plugin_host:
            self._plugin_host.close()
            self._plugin_host = None

    @contextmanager
    def lease(self, snapshot, context, run):
        model = self._model(context.get("selected_model_profile"), context)
        if snapshot.get("managed") and not model.get("managed"):
            raise RuntimeError("本轮受控任务缺少原授权上下文，已停止执行。请检查会话和账号。")
        # A process belongs to exactly one active run. Normal sessions and
        # plugins persist in the version's home, never in a shared process.
        slot = object()
        with self.lock:
            if self.closed or self.updating or self.current().get("generation") != snapshot["generation"]:
                raise RuntimeError("DSH 版本已变化，本轮未执行，请重试。")
            self.active.add(slot)
        try:
            with ExitStack() as stack:
                folder = self.root / "versions" / snapshot["generation"]
                home, credentials = folder / "home", model
                if model.get("managed"):
                    # Python needs extended paths for cleanup. Node requires a normal cwd.
                    directory = stack.enter_context(tempfile.TemporaryDirectory(
                        dir=release.long_path(self.root), prefix="managed-"))
                    home = self.root / Path(directory).name
                    credentials = {"managed": True, "endpoint": "http://127.0.0.1:1", "api_key": "host-managed"}
                host = HarnessHost(folder, credentials, snapshot["version"], home=home)
                stack.callback(host.close)
                log.info("dsh_lease_start run=%s pid=%s managed=%s", run, host.process.pid, bool(model.get("managed")))
                yield host, model
        finally:
            with self.lock:
                self.active.discard(slot)
            log.info("dsh_lease_end run=%s", run)

    def client(self):
        return self._plugin_request("client")

    def plugin_inventory(self):
        return self._plugin_request("plugins")

    def _plugin_request(self, action):
        with self.lock:
            current = self.current()
            if not current or self.updating or self.closed:
                raise ValueError("请先完成 DSH 准备。")
            # Plugin management must work before model setup or while Cowork uses a different provider.
            if not self._plugin_host or not self._plugin_host.alive:
                self._stop_plugins()
                folder = self.root / "versions" / current["generation"]
                release.sync_client(folder)
                self._plugin_host = HarnessHost(folder, None, current["version"])
            return self._plugin_host.call(action)

    def shared_reply(self, snapshot, context, provider, resources, prompt, cancelled, progress, operation_id):
        from .shared import SharedDiscussion
        if not snapshot.get("managed") or not context.get("team_space"):
            raise ValueError("共享讨论缺少团队授权，提问已保留。")
        with self.lease(snapshot, context, operation_id) as (host, model):
            return SharedDiscussion(host, provider, resources, prompt, cancelled, progress, operation_id).answer(model)

    def worker(self, snapshot, *args, **kwargs):
        from .worker import HarnessWorker
        return HarnessWorker(self, snapshot, *args, **kwargs)

    def existing_profile(self):
        home = Path(os.environ.get("DSH_HOME", "").strip() or Path.home() / ".dsh").expanduser()
        for path in (home / "profiles/desktop", home / "profiles/web"):
            if (path / "package.json").is_file():
                return path
        return None

    def prepare(self, cancelled, progress, *, update=False, source=None, rollback=None):
        if not self._maintenance.acquire(blocking=False):
            raise RuntimeError("已有引擎准备任务正在运行。")
        try:
            return self._prepare(cancelled, progress, update, source, rollback)
        finally:
            self._maintenance.release()

    def _prepare(self, cancelled, progress, update, source, rollback):
        previous = self.current()
        target = self.previous() if rollback is not None else None
        if rollback is not None and (not target or target["generation"] != rollback):
            raise ValueError("可恢复的版本已变化，请刷新执行引擎设置后重试。")
        version = previous.get("version", release.VERSION)
        if target:
            version = target["version"]
        elif update:
            progress("正在检查 DSH 上游版本…")
            version = release.upstream_version(version)
        if not target and not source and previous and version == previous["version"]:
            return {"refresh": True, "message": f"DSH {version} 已准备好。"}
        generation = target["generation"] if target else uuid.uuid4().hex
        folder = self.root / "versions" / generation
        candidate = {"version": version, "generation": generation}
        log.info("dsh_prepare version=%s generation=%s", version, generation)
        try:
            if previous and source:
                progress("正在复制已安装的 DSH 引擎…")
                release.copy_runtime(self.root / "versions" / previous["generation"], folder, cancelled)
            elif not target:
                release.install(folder, version, cancelled, progress)
            required = set()
            with self.lock:
                if self.active or self.closed or (self.inflight and self.inflight("dsh")):
                    raise RuntimeError("还有 DSH 任务正在运行，当前版本已保留，请稍后再更新。")
                if previous and not target and not source:
                    profile = self.root / "versions" / previous["generation"] / "home/profiles/desktop/package.json"
                    if profile.is_file():
                        required = {row["name"] for row in self.plugin_inventory()
                                    if row["state"] == "enabled"}
                self.updating = True
                self._stop_plugins()
            release.cancelled_check(cancelled)
            if previous and not target:
                progress("正在复制原生会话和插件配置…")
                release.copy_home(self.root / "versions" / previous["generation"] / "home", folder / "home",
                                  replace_profile=bool(source))
            if source:
                progress("正在导入已有的插件清单和配置…")
                required = release.import_profile(folder, source, cancelled)
            progress("正在验证 DSH 桌面宿主与会话接口…")
            probe = HarnessHost(folder, None, version)
            try:
                status = probe.call("check")
                missing = required.difference(status["bundles" if source else "enabled"])
                if missing:
                    raise RuntimeError("未找到以下插件，原配置已保留。" + "、".join(sorted(missing)))
            finally:
                probe.close()
            progress("正在离线验证对话、工具和用量…")
            release.cancelled_check(cancelled)
            release.verify_session(folder, version, cancelled)
            release.cancelled_check(cancelled)
            with self.lock:
                if self.closed or self.current() != previous or self.active or (self.inflight and self.inflight("dsh")):
                    raise RuntimeError("引擎状态已变化，当前版本已保留。")
                release.write_json(self.pointer, {**candidate, "previous": previous.get("generation")})
            log.info("dsh_activated version=%s generation=%s restored=%s", version, generation, bool(target))
            if source:
                return {"refresh": True, "message": "已导入本机 DSH 插件和设置。"}
            if target and version == previous["version"]:
                return {"refresh": True, "message": "已切回上次的 DSH 配置。"}
            return {"refresh": True, "message": f"已切换到 DSH {version}。" if previous else f"DSH {version} 已准备好。"}
        except Exception:
            log.exception("dsh_prepare_failed version=%s generation=%s", version, generation)
            if not target and folder.exists() and folder.resolve().parent == (self.root / "versions").resolve():
                try:
                    shutil.rmtree(release.long_path(folder))
                except OSError:
                    log.exception("dsh_candidate_cleanup_failed generation=%s", generation)
            raise
        finally:
            self.updating = False

    def close(self):
        with self.lock:
            self.closed = True
            self._stop_plugins()
