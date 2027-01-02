"""Application-owned update preparation. No widget owns a download or retry timer."""
import copy
import hashlib
import json
import os
import re
import shutil
import threading
import time
import uuid
from functools import wraps

import markdown
from bs4 import BeautifulSoup
from core.runtime_tasks import EventSource, TaskWorker

from core.app_version import APP_VERSION, is_newer_version
from core import updater as backend
from core.runtime_logs import append_log

RETRY_DELAYS = (15, 30, 60, 120)


def release_notes_text(source):
    # Parsing never executes HTML or downloads resources. Only plain text leaves here.
    soup = BeautifulSoup(markdown.markdown(str(source or ""), extensions=["tables", "fenced_code"]), "html.parser")
    for node in soup.find_all(["img", "picture", "svg", "video", "audio", "source", "iframe", "object", "embed", "script", "style", "link", "meta"]):
        node.decompose()
    for node in soup.find_all(["p", "div", "h1", "h2", "h3", "h4", "li", "tr", "pre", "blockquote"]):
        node.insert_before("\n")
        node.insert_after("\n")
    return "\n".join(line.strip() for line in soup.get_text().splitlines() if line.strip())


def atomic_json(path, payload):
    path = str(backend.platform_runtime.filesystem_path(path))
    os.makedirs(os.path.dirname(path), exist_ok=True)
    temporary = path + ".tmp"
    with open(temporary, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temporary, path)


def update_log_directory(root):
    # Production uses data_dir/updates; explicitly supplied test/cache roots
    # remain isolated instead of writing to the current user's app data.
    root = os.path.normpath(root)
    # Only package caches are channel-scoped; logs and installer transactions
    # stay at the stable application root, including after an app restart.
    if os.path.basename(os.path.dirname(root)) == "channels" and len(os.path.basename(root)) == 64:
        root = os.path.dirname(os.path.dirname(root))
    if os.path.basename(root) == "desktop" and os.path.basename(os.path.dirname(root)) == "updates":
        root = os.path.dirname(root)
    return os.path.dirname(root) if os.path.basename(root) == "updates" else root


def update_log(root, phase, **fields):
    append_log("app_update", json.dumps({"time": time.strftime("%Y-%m-%d %H:%M:%S"),
               "phase": phase, **fields}, ensure_ascii=False), update_log_directory(root))


def persist_prepared(root, result):
    """Publish the new cache first; only then retire owned, obsolete artifacts."""
    manifest = backend.platform_runtime.filesystem_path(os.path.join(root, "prepared.json"))
    if result.get("stage_id"):
        from core.desktop_update_payload import stage_dir
        try:
            previous = json.loads(manifest.read_bytes())
        except (OSError, ValueError):
            previous = {}
        try:
            atomic_json(manifest, result)
        except OSError:
            try:
                stage = stage_dir(result["install_dir"], result["stage_id"])
                shutil.rmtree(backend.platform_runtime.filesystem_path(stage))
            except (OSError, backend.UpdaterError) as exc:
                update_log(root, "cache_cleanup_failed", artifact=result["stage_id"], error=str(exc))
            raise
        if (isinstance(previous, dict) and previous.get("install_dir") == result["install_dir"]
                and previous.get("stage_id") and previous["stage_id"] != result["stage_id"]):
            try:
                old = backend.platform_runtime.filesystem_path(stage_dir(result["install_dir"], previous["stage_id"]))
                if old.is_dir() and not (old / "backup").exists():
                    shutil.rmtree(old)
            except (OSError, backend.UpdaterError) as exc:
                update_log(root, "cache_cleanup_failed", artifact=previous.get("stage_id"), error=str(exc))
        return
    atomic_json(manifest, result)
    if result.get("app_layout") != "electron":
        return
    native_root = backend.platform_runtime.filesystem_path(os.path.abspath(root))
    keep_zip = backend.platform_runtime.filesystem_path(result["zip_path"])
    staged = backend.platform_runtime.filesystem_path(result["staged_app_dir"])
    keep_stage = staged.relative_to(native_root).parts[0]
    for item in native_root.iterdir():
        # Generated staging is always an immediate child; never follow links,
        # enter transactions, or touch the user's selected local ZIP.
        if (item.name != keep_stage and re.fullmatch(r"staged-\d{8}-\d{6}-[a-f0-9]{8}", item.name)
                and item.is_dir() and not item.is_symlink() and not os.path.isjunction(item)):
            try:
                shutil.rmtree(item)
            except OSError as exc:
                update_log(root, "cache_cleanup_failed", artifact=item.name, error=str(exc))
    downloads = native_root / "downloads"
    for item in downloads.iterdir():
        if (item != keep_zip and item.is_file() and not item.is_symlink()
                and re.fullmatch(r"(?:local-[a-f0-9]{64}|cowork-desktop-v\d+\.\d+\.\d+-windows-x64)\.zip(?:\.download)?", item.name)):
            try:
                item.unlink()
            except OSError as exc:
                update_log(root, "cache_cleanup_failed", artifact=item.name, error=str(exc))


def load_prepared(root, current_version, connection=None, source_config=None, *, layout="qt", cancel=None, install_dir=None):
    manifest = os.path.join(root, "prepared.json")
    if not os.path.isfile(backend.platform_runtime.filesystem_path(manifest)):
        return None
    with open(backend.platform_runtime.filesystem_path(manifest), encoding="utf-8") as handle:
        result = json.load(handle)
    if not isinstance(result, dict):
        raise backend.UpdaterError("更新缓存清单格式无效。")
    if result.get("app_layout", "qt") != layout:
        return None
    if result.get("connection") != connection:
        return None
    local = result.get("update_source") == "local"
    if not local and connection is None and result.get("source_config") != (source_config if source_config is not None else backend.community_source_config()):
        return None
    comparison = backend.compare_versions(result["release"]["tag_name"], current_version)
    if comparison < 0 or (comparison == 0 and not local):
        return None
    verify_enterprise_recommendation(result, connection, layout)
    if install_dir is not None:
        from core.desktop_update_payload import verify_prepared
        if not result.get("stage_id") or result.get("install_dir") != os.path.abspath(install_dir):
            return None
        verify_prepared(install_dir, result, cancel, payload=True)
        result["cache_reused"] = True
        return result
    zip_path = result.get("zip_path", "")
    # The manifest is a cache, never authority to read/delete arbitrary paths.
    expected = backend.expected_asset_path(result["asset"], os.path.join(root, "downloads"))
    if os.path.normcase(os.path.abspath(zip_path)) != os.path.normcase(expected):
        raise backend.UpdaterError("更新缓存路径无效。")
    if not backend.is_cached_asset_valid(result["asset"], zip_path):
        return None
    if result.get("sha256") != (backend._hash_file(zip_path, cancel) if cancel is not None else backend._hash_file(zip_path)):
        return None
    # The ZIP is verified; staging may have been modified since the previous run.
    if backend.is_windows():
        result["staged_app_dir"] = backend.extract_update_zip(zip_path, target_dir=root, **({"layout": layout, "cancel_event": cancel} if layout != "qt" else {}))
        backend.validate_online_package(result["staged_app_dir"], connection)
        if layout == "electron":
            backend.validate_desktop_staged(result["staged_app_dir"], result["release"]["tag_name"], connection)
            persist_prepared(root, result)
    else:
        result["manual_install"] = True
    result["cache_reused"] = True
    return result


def verify_enterprise_recommendation(result, connection, layout):
    if connection and result.get("update_source") == "online":
        options = {"layout": layout} if layout != "qt" else {}
        current = backend.fetch_enterprise_release(connection, **options)
        selected = backend.select_release_asset(
            current, full=result.get("package_kind") == "full", **options) if current else None
        if not selected or not backend.same_release_asset(result.get("asset", {}), selected.as_dict()):
            raise backend.UpdaterError("企业推荐版本已变更或撤回，请重新检查更新。")


def prepare_online(root, current_version, install_enabled, cancel, emit, retry_delays=RETRY_DELAYS, update_id="", connection=None,
                   source_config=None, *, layout="qt", install_dir=None, cached=None, full=False):
    """One retry budget across check and download; successful checks do not reset it."""
    result = None
    config = None if connection else (source_config if source_config is not None else backend.community_source_config())
    source = "enterprise" if connection else "public" if config["public_base_url"] else "github"
    fallback_reason = ""
    downloads = os.path.join(root, "downloads")
    layout_options = {"layout": layout} if layout != "qt" else {}
    for attempt in range(1, len(retry_delays) + 2):
        backend.check_cancel(cancel)
        try:
            if result is None:
                emit("checking", message="正在检查更新…", attempt=attempt, source_name=source, fallback_reason=fallback_reason)
                release = backend.fetch_enterprise_release(connection, **layout_options) if connection else backend.fetch_latest_release(source=source, source_config=config, **layout_options)
                backend.check_cancel(cancel)
                if release is None:
                    return {"release": {}, "current_version": current_version, "update_available": False,
                            "update_source": "online", "connection": connection, "install_enabled": install_enabled,
                            "updates_dir": root, "source_name": source, "message": "企业平台暂无推荐版本，请联系管理员发布并推荐客户端。" if connection else "更新源尚未发布新版工作台安装包，当前版本可以继续使用。"}
                version = str(release.get("tag_name") or release.get("name") or "")
                result = {"release": {"tag_name": version, "body": release.get("body") or "", "html_url": release.get("html_url") or backend.GITHUB_RELEASES_URL},
                          "current_version": current_version, "update_available": is_newer_version(version, current_version),
                          "update_source": "online", "connection": connection, "install_enabled": install_enabled, "updates_dir": root,
                          "source_config": config, "source_name": source, "fallback_reason": fallback_reason}
                if not result["update_available"]:
                    return result
                result["asset"] = backend.select_release_asset(release, full=full, **layout_options).as_dict()
                if kind := result["asset"].get("package_kind"):
                    result.update(package_kind=kind, package_size=result["asset"]["size"])
                    update_log(root, "download_selected", update_id=update_id, kind=kind, bytes=result["package_size"])
                if layout != "qt":
                    result["app_layout"] = layout
                if cached and backend.same_release_asset(result["asset"], cached.get("asset", {})):
                    return cached
                emit("available", message="发现新版本", result=result)
            if not install_enabled and backend.is_windows():
                return result
            expected = backend.expected_asset_path(result["asset"], downloads)
            validation = {"verify_archive": False} if install_dir is not None else {}
            identity_path = os.path.join(downloads, "asset.json")
            try:
                with open(identity_path, encoding="utf-8") as handle:
                    identity = json.load(handle)
            except (OSError, ValueError):
                identity = {}
            if not isinstance(identity, dict):
                identity = {}
            matches = backend.same_release_asset(identity.get("asset") or {}, result["asset"]) and backend.is_cached_asset_valid(result["asset"], expected, **validation)
            if matches:
                matches = identity.get("sha256") == backend._hash_file(expected)
            result["cache_reused"] = matches
            if matches:
                result["source_name"] = identity.get("source_name") or source
                result["fallback_reason"] = identity.get("fallback_reason") or ""
            backend.cleanup_update_artifacts(downloads, keep_paths=[expected] if matches else [])
            progress = lambda message, percent: emit("downloading", message="正在下载更新…", percent=percent if percent is not None else -1, attempt=attempt)
            zip_path = backend.download_asset(result["asset"], target_dir=downloads, progress_callback=progress, cancel_event=cancel,
                                              **({"connection": connection} if connection else {"public_source": True} if source == "public" else {}),
                                              **validation)
            if install_dir is not None:
                from core.desktop_update_payload import prepare_payload
                payload = prepare_payload(root, zip_path, install_dir, current_version, connection, cancel,
                    lambda message, percent: emit("validating", message=message, percent=percent), asset=result["asset"],
                    version=result["release"]["tag_name"], update_id=update_id)
                result.update(payload, zip_path=zip_path)
                persist_prepared(root, result)
                atomic_json(identity_path, {"asset": result["asset"], "sha256": result["sha256"],
                                            "source_name": result["source_name"], "fallback_reason": result["fallback_reason"]})
                return result
            atomic_json(identity_path, {"asset": result["asset"], "sha256": backend._hash_file(zip_path),
                                        "source_name": result["source_name"], "fallback_reason": result["fallback_reason"]})
            backend.check_cancel(cancel)
            emit("validating", message="正在准备安装包…", percent=-1)
            if not backend.is_windows():
                result.update(zip_path=zip_path, sha256=backend._hash_file(zip_path), manual_install=True)
                atomic_json(os.path.join(root, "prepared.json"), result)
                return result
            staged = backend.extract_update_zip(zip_path, target_dir=root, **({"layout": layout, "cancel_event": cancel,
                "progress_callback": lambda message, percent: emit("validating", message=message, percent=percent)} if layout != "qt" else {}))
            backend.validate_online_package(staged, connection)
            if layout == "electron":
                backend.validate_desktop_staged(staged, result["release"]["tag_name"], connection)
            backend.check_cancel(cancel)
            result.update(zip_path=zip_path, staged_app_dir=staged, sha256=backend._hash_file(zip_path))
            persist_prepared(root, result)
            return result
        except backend.UpdateNetworkError as exc:
            update_log(root, "network_error", update_id=update_id, attempt=attempt, source=source, error=str(exc))
            if attempt > len(retry_delays):
                raise
            if source == "public":
                source = "github"
                fallback_reason = str(exc)
                if result:
                    # Keep the already selected version, size and digest. Only transport changes.
                    result["asset"]["browser_download_url"] = config["github_releases_url"] + f"/download/v{result['release']['tag_name'].lstrip('vV')}/{result['asset']['name']}"
                    result.update(source_name=source, fallback_reason=fallback_reason)
                update_log(root, "source_switched", update_id=update_id, source=source, reason=fallback_reason)
                emit("switching", message="公共更新源暂时不可用，正在改用 GitHub…", source_name=source,
                     fallback_reason=fallback_reason, result=result or {}, percent=-1)
                continue
            delay = max(retry_delays[attempt - 1], exc.retry_after)
            message = f"更新服务请求过于频繁，{int(delay) + 1} 秒后重试（{attempt}/5）" if exc.retry_after else f"暂时无法连接更新服务，将重试（{attempt}/5）"
            emit("retrying", message=message, attempt=attempt, percent=-1)
            if cancel.wait(delay):
                raise backend.UpdateCancelled("已取消本次更新。")
    raise AssertionError("retry budget exhausted")


class UpdateWorker(TaskWorker):
    def __init__(self, operation, root, install_dir, current_version, install_enabled, payload=None, parent=None, connection=None, source_config=None, *, layout="qt"):
        super().__init__()
        self.event = EventSource()
        self.operation, self.root, self.install_dir = operation, root, install_dir
        self.current_version, self.install_enabled = current_version, install_enabled
        self.payload = payload
        self.connection = copy.deepcopy(connection)
        self.source_config = copy.deepcopy(source_config)
        self.cancel = threading.Event()
        self.result = None
        self.error = None
        self.update_id = uuid.uuid4().hex
        self._last_phase = ""
        self.layout = layout

    def emit_state(self, phase, **fields):
        if phase != self._last_phase:
            update_log(self.root, phase, update_id=self.update_id, attempt=fields.get("attempt"))
            self._last_phase = phase
        self.event.emit(copy.deepcopy({"phase": phase, **fields}))

    def run(self):
        try:
            update_log(self.root, "start", update_id=self.update_id, operation=self.operation,
                       channel="enterprise" if self.connection else "community",
                       platform_id=(self.connection or {}).get("platform_id"))
            desktop_options = {"install_dir": self.install_dir} if self.layout == "electron" and self.install_enabled else {}
            if self.operation == "restore":
                cached = load_prepared(self.root, self.current_version, self.connection, self.source_config, layout=self.layout,
                                       cancel=self.cancel, **desktop_options)
                self.result = cached or {"release": {}, "update_available": False, "message": "检查是否有可用更新"}
            elif self.operation == "online":
                cached = None
                try:
                    # Enterprise caches are reused only after checking the current recommendation.
                    cached = None if self.connection or self.payload == "full" else load_prepared(self.root, self.current_version, source_config=self.source_config,
                        **({"layout": self.layout, "cancel": self.cancel} if self.layout != "qt" else {}), **desktop_options)
                    if cached and not cached.get("manual_install"):
                        self.emit_state("ready", message="更新已准备好", result=cached)
                except (ValueError, KeyError, OSError, backend.UpdaterError) as exc:
                    update_log(self.root, "cache_invalid", error=str(exc))
                self.result = prepare_online(self.root, self.current_version, self.install_enabled, self.cancel, self.emit_state,
                                             update_id=self.update_id, connection=self.connection, source_config=self.source_config,
                                             **({"layout": self.layout} if self.layout != "qt" else {}),
                                             **({"full": True} if self.payload == "full" else {}),
                                             **({**desktop_options, "cached": cached} if desktop_options else {}))
            elif self.operation == "test":
                self.result = backend.prepare_test_link(self.payload, self.root, self.current_version, self.connection,
                    self.cancel, self.emit_state, install_dir=self.install_dir, update_id=self.update_id)
            elif self.operation == "local":
                if self.layout == "electron":
                    self.result = backend.prepare_desktop_local(self.payload, self.root, self.current_version, self.connection, self.cancel,
                        lambda message, percent: self.emit_state("validating", message=message, percent=percent),
                        install_dir=self.install_dir, update_id=self.update_id)
                else:
                    self.result = self._prepare_legacy_local()
            elif self.operation == "plan":
                self._prepare_plan()
            self.result["update_id"] = self.update_id
            update_log(self.root, "prepared", update_id=self.update_id, operation=self.operation,
                       source=self.result.get("source_name"), version=self.result.get("release", {}).get("tag_name"))
        except Exception as exc:
            self.error = exc
            update_log(self.root, "cancelled" if isinstance(exc, backend.UpdateCancelled) else "error", update_id=self.update_id, operation=self.operation, error=str(exc))

    def _prepare_legacy_local(self):
        path = self.payload
        version = backend.local_update_package_version(path)
        if backend.compare_versions(version, self.current_version) < 0:
            raise backend.UpdaterError("安装包版本低于当前版本，不能降级安装。")
        self.emit_state("validating", message="正在验证本地安装包…", percent=-1)
        staged = backend.extract_update_zip(path, target_dir=self.root)
        backend.check_cancel(self.cancel)
        return {"update_source": "local", "update_available": True, "install_enabled": True,
                       "release": {"tag_name": version, "body": ""}, "zip_path": path,
                       "staged_app_dir": staged, "updates_dir": self.root}
    def _prepare_plan(self):
        self.emit_state("planning", message="正在准备安装…", percent=-1)
        self.result = copy.deepcopy(self.payload)
        backend.check_cancel(self.cancel)
        if (self.result.get("update_source") == "online"
                and self.result.get("connection") != backend.update_connection(self.install_dir)):
            raise backend.UpdaterError("更新来源已改变，请重新检查更新。")
        if self.result.get("update_source") == "online":
            if not self.connection and self.result.get("source_config") != backend.community_source_config():
                raise backend.UpdaterError("更新来源已改变，请重新检查更新。")
            backend.validate_online_package(self.result["staged_app_dir"], self.result.get("connection"))
        if self.layout == "electron":
            current = backend.update_connection(self.install_dir)
            if current != self.result.get("connection"):
                raise backend.UpdaterError("安装包所属的企业或更新来源已改变，请重新选择安装包。")
        plan = backend.build_update_plan(self.install_dir, self.result["staged_app_dir"], **({"layout": self.layout, "cancel_event": self.cancel} if self.layout != "qt" else {}))
        backend.check_cancel(self.cancel)
        target_version = self.result["release"]["tag_name"]
        update_log(self.root, "plan_compared", update_id=self.update_id, current_version=self.current_version,
                   target_version=target_version, summary=plan["summary"])
        if (is_newer_version(target_version, self.current_version)
                and not any(plan[group] for group in ("added", "modified", "deleted"))):
            raise backend.UpdaterError(
                f"安装包标为 {target_version}，但文件与当前版本完全相同，无法升级。"
                "应用保持运行，请获取重新构建的完整安装包后再试。")
        self.result.update(change_plan=plan, change_summary=plan["summary"], change_plan_path=backend.write_update_plan(plan, self.root))
        self.result["updates_dir"] = self.root


def _serialized(method):
    @wraps(method)
    def invoke(self, *args, **kwargs):
        with self._lock:
            return method(self, *args, **kwargs)
    return invoke


class UpdateCoordinator:

    def __init__(self, install_dir, install_enabled, current_version=APP_VERSION, root=None, parent=None, *, layout="qt"):
        self._lock = threading.RLock()
        self.changed = EventSource()
        self.installation_ready = EventSource()
        self.installation_cancel_requested = EventSource()
        self.install_dir, self.install_enabled = install_dir, install_enabled
        self.current_version = current_version
        self.layout = layout
        self.root = root or backend.updates_dir()
        self.cache_root = self.root
        self.connection = None
        self.source_config = None
        self.worker = None
        self.prepared = None
        self.pending = None
        self.install_requested = False
        self.automatic_started = False
        self.state = {"phase": "idle", "message": "检查是否有可用更新", "percent": -1, "result": {}, "error": ""}
        try:
            self.connection = backend.update_connection(self.install_dir)
            self.source_config = None if self.connection else backend.community_source_config()
        except backend.UpdaterError as exc:
            self.state.update(phase="error", message=str(exc), error=str(exc), source="online")

    @_serialized
    def snapshot(self):
        return copy.deepcopy({**self.state, "busy": self.worker is not None, "install_requested": self.install_requested})

    @_serialized
    def publish(self, **fields):
        self.state.update(fields)
        self.changed.emit(self.snapshot())

    @_serialized
    def start_automatic(self):
        if self.automatic_started:
            return
        self.automatic_started = True
        if self.worker is None:
            if self.layout == "electron":
                self._select_channel()
                self._start("restore")
            else:
                self.check()

    def _select_channel(self):
        connection = backend.update_connection(self.install_dir)
        source_config = None if connection else backend.community_source_config()
        if connection != self.connection or source_config != self.source_config:
            self.prepared = None
            self.state["result"] = {}
        self.connection, self.source_config = connection, source_config
        key = hashlib.sha256(json.dumps({"connection": connection, "source": source_config, "layout": self.layout}, sort_keys=True).encode()).hexdigest()
        self.cache_root = os.path.join(self.root, "channels", key)

    @_serialized
    def check(self, *, full=False):
        self.automatic_started = True
        if self.worker is None and self.state["phase"] != "installing":
            if self.layout == "electron":
                try:
                    self._select_channel()
                except backend.UpdaterError as exc:
                    self.publish(phase="error", message=str(exc), error=str(exc), result={})
                    return
                if full:
                    self._start("online", "full")
                else:
                    self._start("online")
                return
            try:
                connection = backend.update_connection(self.install_dir)
                source_config = None if connection else backend.community_source_config()
            except backend.UpdaterError as exc:
                self.install_requested = False
                self.prepared = None
                update_log(self.root, "source_error", error=str(exc))
                self.publish(phase="error", message=str(exc), error=str(exc), result={}, source="online")
                return
            if connection != self.connection or source_config != self.source_config:
                self.prepared = None
                self.state["result"] = {}
            self.connection = connection
            self.source_config = source_config
            if connection or source_config["public_base_url"]:
                key = hashlib.sha256(json.dumps(connection or source_config, sort_keys=True).encode("utf-8")).hexdigest()
                self.cache_root = os.path.join(self.root, "channels", key)
            else:
                self.cache_root = self.root
            self._start("online")

    @_serialized
    def _start(self, operation, payload=None):
        work_root = self.cache_root if operation in {"online", "restore"} or self.layout == "electron" else self.root
        self.worker = UpdateWorker(operation, work_root, self.install_dir, self.current_version, self.install_enabled, payload, self,
                                   connection=self.connection, source_config=self.source_config,
                                   **({"layout": self.layout} if self.layout != "qt" else {}))
        self.worker.event.subscribe(self._event)
        self.worker.finished.subscribe(self._finished)
        fields = {"error": "", "source": "local" if operation == "local" else "online" if operation == "online" else self.state.get("source", "online")}
        if self.layout == "electron":
            fields.update(phase="planning" if operation == "plan" else "checking" if operation == "online" else "validating",
                          message="正在准备安装…" if operation == "plan" else "正在检查更新…" if operation == "online" else "正在校验安装包…", percent=-1)
        if operation in {"online", "local", "test"}:
            fields.update(fallback_reason="", source_name=operation if operation != "online" else "")
            if not self.prepared:
                fields["result"] = {}
        if operation == "test":
            fields.update(source="local", message="正在检查企业测试链接…")
        self.publish(**fields)
        self.worker.start()

    @_serialized
    def _event(self, event):
        if self.pending or (self.worker and self.worker.cancel.is_set()):
            return
        if event.get("phase") == "ready":
            self.prepared = event["result"]
        elif event.get("phase") == "available" and self.prepared:
            if not backend.same_release_asset(self.prepared.get("asset") or {}, event["result"].get("asset") or {}):
                self.prepared = None
        # A valid cached package remains immediately installable while a fresh check runs.
        if self.prepared and event.get("phase") == "checking":
            return
        self.publish(**event)

    @_serialized
    def request_install(self):
        if not self.install_enabled or self.state["phase"] == "installing" or self.install_requested:
            return
        self.install_requested = True
        if self.prepared:
            if self.worker:
                self.pending = ("plan", self.prepared)
                self.worker.cancel.set()
            else:
                self._start("plan", self.prepared)
        elif self.worker is None:
            self.check()
        self.publish()

    @_serialized
    def begin_desktop_install(self):
        if self.worker or not self.prepared or not self.prepared.get("stage_id"):
            raise backend.UpdaterError("更新文件尚未准备好，请稍候。")
        self.install_requested = True
        self.publish(phase="installing", message="正在准备关闭应用…")
        return self.prepared

    @_serialized
    def select_local(self, path, *, test_link=False):
        if not self.install_enabled or self.state["phase"] in {"planning", "installing"}:
            return
        if self.layout == "electron":
            self._select_channel()
        if test_link and (self.layout != "electron" or not self.connection):
            raise backend.UpdaterError("仅企业客户端支持测试链接。")
        operation, payload = ("test", path.strip()) if test_link else ("local", os.path.abspath(path))
        self.automatic_started = True
        self.install_requested = False
        self.prepared = None
        self.publish(result={}, error="")
        if self.worker:
            self.pending = (operation, payload)
            self.worker.cancel.set()
            self.publish(message="正在结束下载，随后检查测试链接…" if test_link else "正在结束下载，随后验证本地安装包…")
        else:
            self._start(operation, payload)

    @_serialized
    def cancel(self):
        if self.state.get("phase") == "installing":
            if self.state.get("can_cancel_install"):
                self.installation_cancel_requested.emit()
            return
        self.install_requested = False
        self.pending = None
        if self.worker:
            self.worker.cancel.set()
        else:
            self.publish(phase="ready" if self.prepared else "idle", message="更新已准备好" if self.prepared else "已取消本次更新")

    @_serialized
    def _finished(self):
        worker, self.worker = self.worker, None
        worker.error = worker.error or worker.failure
        if self.pending:
            operation, payload = self.pending
            self.pending = None
            self._start(operation, payload)
            return
        if worker.cancel.is_set():
            worker.error = backend.UpdateCancelled("已取消本次更新。")
        if worker.error:
            if isinstance(worker.error, backend.UpdateCancelled):
                self.publish(phase="ready" if self.prepared else "idle", message="更新已准备好" if self.prepared else "已取消本次更新", percent=-1)
                return
            self.install_requested = False
            message = ("暂时无法下载更新，可重试或选择本地安装包" if isinstance(worker.error, backend.UpdateNetworkError)
                       else str(worker.error) if isinstance(worker.error, backend.UpdaterError)
                       else "更新准备未完成，当前版本继续可用。")
            if getattr(worker.error, "retry_after", 0):
                message = "更新服务请求过于频繁，请稍后重试或选择本地安装包。"
            cached_available = (self.prepared and worker.operation == "online" and
                                (self.prepared.get("update_source") == "local" or
                                 not self.connection and isinstance(worker.error, backend.UpdateNetworkError)))
            if cached_available:
                message = "更新已准备好，可直接安装；暂时无法检查其他更新"
            else:
                self.prepared = None
            self.publish(phase="ready" if self.prepared else "error", message=message, error=str(worker.error), percent=-1)
            return
        result = worker.result
        if result.get("manual_install"):
            self.prepared = None
            self.install_requested = False
            self.publish(phase="downloaded", message="安装包已下载并校验。请关闭应用后手动安装。", result=result, percent=100)
            return
        if result.get("staged_app_dir"):
            self.prepared = result
            self.publish(phase="ready", message="更新已准备好", result=result, percent=100)
            if worker.operation == "plan":
                self.install_requested = False
                self.publish(phase="installing", message="正在准备关闭应用…")
                self.installation_ready.emit(copy.deepcopy(result))
            elif self.install_requested:
                self._start("plan", result)
        else:
            if worker.operation == "online" and self.prepared and self.prepared.get("update_source") == "local":
                self.publish(phase="ready", message="本地安装包已准备好。" + result.get("message", ""), percent=100)
                return
            self.prepared = None
            self.install_requested = False
            self.publish(phase="available" if result["update_available"] else "current",
                         message=result.get("message") or ("发现新版本" if result["update_available"] else "当前已是最新版本"), result=result, percent=-1)
            if worker.operation == "restore":
                self.check()

    @_serialized
    def install_aborted(self, message="更新已准备好，尚未安装"):
        self.install_requested = False
        self.publish(phase="ready", message=message, percent=-1, can_cancel_install=False)
