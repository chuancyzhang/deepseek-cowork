"""Exercise the Electron entry points, owned cache and source selection together."""
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import threading
from types import SimpleNamespace
import zipfile

import pytest

from core import updater
from core.app_version import APP_VERSION
from core.desktop_updates import DesktopUpdates
from core.platform_runtime import platform_runtime
from core.update_coordinator import UpdateCoordinator, UpdateWorker, load_prepared, prepare_online
from core.update_manifest import DESKTOP_FILES_NAME


def desktop_zip(path, version=APP_VERSION, connection=None, extra=None, root="Cowork"):
    identity = {"schema_version": 1, "app_layout": "electron", "target": "windows-x64", "version": version}
    files = {"deepseek-cowork.exe": b"fixture", "resources/app.asar": b"interface",
             "resources/service/cowork-service.exe": b"service", "desktop-release.json": json.dumps(identity).encode()}
    if connection:
        files["enterprise_connection.json"] = json.dumps(connection).encode()
    files.update(extra or {})
    files[DESKTOP_FILES_NAME] = json.dumps({"schema_version": 1, "files": {
        name: {"size": len(contents), "sha256": hashlib.sha256(contents).hexdigest()}
        for name, contents in files.items() if name != "enterprise_connection.json"
    }}).encode()
    with zipfile.ZipFile(path, "w") as archive:
        for name, contents in files.items():
            archive.writestr(root + "/" + name, contents)
    return {"schema_version": 1, "app_layout": "electron", "target_os": "windows", "arch": "x64", "version": version,
            "filename": f"cowork-desktop-v{version}-windows-x64.zip", "size": path.stat().st_size,
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(), "notes": "更新说明"}


def wait(coordinator):
    while worker := coordinator.worker:
        assert worker.join(10), "update worker did not finish"


def test_desktop_prepares_only_changed_files_and_keeps_ready_after_zip_removed(tmp_path):
    old = tmp_path / "installed.zip"
    desktop_zip(old, "1.0.0", extra={"stable.txt": b"same", "old.txt": b"removed"})
    install = tmp_path / "install"
    with zipfile.ZipFile(old) as archive:
        for member in archive.infolist():
            path = install / member.filename.split("/", 1)[1]
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(archive.read(member))
    (install / "keep.txt").write_bytes(b"user file")
    package = tmp_path / "update.zip"
    desktop_zip(package, "2.0.0", extra={"stable.txt": b"same", "new.txt": b"added"})
    root = tmp_path / "cache"
    result = updater.prepare_desktop_local(str(package), str(root), "1.0.0", None, threading.Event(), None,
                                           install_dir=install)
    stage = Path(result["staged_app_dir"])
    assert stage.is_relative_to(install)
    assert {p.relative_to(stage).as_posix() for p in stage.rglob("*") if p.is_file()} == {
        "new.txt", "desktop-release.json", DESKTOP_FILES_NAME}
    plan = json.loads(Path(result["change_plan_path"]).read_bytes())
    assert [item["path"] for item in plan["deleted"]] == ["old.txt"]
    assert (install / "old.txt").exists() and (install / "keep.txt").exists()
    package.unlink()
    restored = load_prepared(str(root), "1.0.0", layout="electron", install_dir=install)
    assert restored["stage_id"] == result["stage_id"]
    (stage / "new.txt").write_bytes(b"changed after preparation")
    with pytest.raises(updater.UpdaterError, match="发生变化"):
        load_prepared(str(root), "1.0.0", layout="electron", install_dir=install)


@pytest.mark.parametrize("archive_root", ["Cowork", "DeepSeek Cowork-win32-x64"])
def test_local_same_version_uses_owned_copy_and_restores_offline(tmp_path, monkeypatch, archive_root):
    package = tmp_path / "任意文件名.zip"
    manifest = desktop_zip(package, root=archive_root)
    (tmp_path / "latest-desktop-windows-x64.json").write_text(json.dumps(manifest))
    root = tmp_path / "cache"
    result = updater.prepare_desktop_local(str(package), str(root), APP_VERSION, None, threading.Event(), None)
    assert result["manifest_verified"] and result["update_source"] == "local"
    assert Path(result["zip_path"]) != package and package.exists()
    package.unlink()  # A removable USB/source folder is no longer required.
    monkeypatch.setattr(updater, "fetch_latest_release", lambda **kw: pytest.fail("local recovery must work offline"))
    restored = load_prepared(str(root), APP_VERSION, layout="electron")
    assert restored["sha256"] == manifest["sha256"]
    assert restored["release"]["tag_name"] == APP_VERSION
    assert not Path(result["staged_app_dir"]).exists()
    assert len(list(root.glob("staged-*"))) == 1


def test_local_rejects_downgrade_and_mismatched_sidecar(tmp_path):
    package = tmp_path / "renamed-as-new.zip"
    desktop_zip(package, "1.0.0")
    with pytest.raises(updater.UpdaterError, match="低于"):
        updater.prepare_desktop_local(str(package), str(tmp_path / "cache"), APP_VERSION, None, threading.Event(), None)
    manifest = desktop_zip(package)
    manifest["sha256"] = "0" * 64
    (tmp_path / "latest-desktop-windows-x64.json").write_text(json.dumps(manifest))
    with pytest.raises(updater.UpdaterError, match="不一致"):
        updater.prepare_desktop_local(str(package), str(tmp_path / "cache"), APP_VERSION, None, threading.Event(), None)


@pytest.mark.skipif(os.name != "nt", reason="Windows path boundary")
def test_extract_and_plan_support_paths_beyond_max_path(tmp_path):
    member = "resources/service/_internal/" + "nested-resource/" * 7 + "selection-index.json"
    package = tmp_path / "package.zip"
    desktop_zip(package, extra={member: b"kept"})
    root = tmp_path / ("long-directory-" * 6)
    staged = updater.extract_update_zip(str(package), str(root), layout="electron")
    path = Path(staged) / member
    assert len(str(path)) > 260
    assert platform_runtime.filesystem_path(path).read_bytes() == b"kept"
    install = tmp_path / "install"
    install.mkdir()
    plan = updater.build_update_plan(str(install), staged, layout="electron")
    assert next(item for item in plan["added"] if item["path"] == member)["sha256"] == hashlib.sha256(b"kept").hexdigest()
    import shutil
    shutil.rmtree(platform_runtime.filesystem_path(root))


def test_extraction_cancellation_removes_only_partial_staging(tmp_path):
    package = tmp_path / "package.zip"
    desktop_zip(package)
    cancelled = threading.Event()
    def progress(message, percent):
        if percent is not None:
            cancelled.set()
    with pytest.raises(updater.UpdateCancelled):
        updater.extract_update_zip(str(package), str(tmp_path / "cache"), progress, layout="electron", cancel_event=cancelled)
    assert package.exists()
    assert list((tmp_path / "cache").iterdir()) == []


def test_public_download_failure_switches_to_pinned_github_zip(tmp_path):
    package = tmp_path / "new.zip"
    manifest = desktop_zip(package, "99.0.0")
    seen = []
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass
        def do_GET(self):
            seen.append(self.path)
            if self.path == "/public/updates/desktop-windows-x64/latest.json":
                contents = json.dumps(manifest).encode()
            elif self.path == "/github/download/v99.0.0/" + manifest["filename"]:
                contents = package.read_bytes()
            else:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Length", str(len(contents)))
            self.end_headers()
            self.wfile.write(contents)
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    base = f"http://127.0.0.1:{server.server_port}"
    events = []
    try:
        result = prepare_online(str(tmp_path / "cache"), APP_VERSION, True, threading.Event(),
            lambda phase, **fields: events.append(phase), retry_delays=(0, 0, 0, 0), layout="electron",
            source_config={"public_base_url": base + "/public", "github_releases_url": base + "/github", "manifest_schema": 1})
    finally:
        server.shutdown(); server.server_close(); thread.join()
    assert result["sha256"] == manifest["sha256"]
    assert result["source_name"] == "github" and "switching" in events
    assert not any("/github/latest" in path for path in seen)
    assert seen[-1] == "/github/download/v99.0.0/" + manifest["filename"]


def test_checking_current_version_and_explicit_full_retry_after_delta_failure(tmp_path, monkeypatch):
    from desktop_bundle_fixture import release
    from scripts.desktop_first_run import expand
    from web.platform.server import desktop_bundle as fmt

    first, starting = release(tmp_path, fmt.FIRST)
    with zipfile.ZipFile(tmp_path / starting["packages"]["full"]["filename"]) as archive:
        archive.extractall(tmp_path)
    install = tmp_path / "Cowork"
    expand(install, lambda *_: None)
    monkeypatch.setenv("COWORK_DESKTOP_INSTALL_DIR", str(install))
    monkeypatch.setattr(updater, "update_connection", lambda path: None)
    monkeypatch.setattr(updater, "is_windows", lambda: True)
    state = SimpleNamespace(lock=threading.RLock(), update_preparing=False, update_requests={})
    service = SimpleNamespace(config=SimpleNamespace(data_dir=str(tmp_path)), state=state,
        store=SimpleNamespace(active_runs=lambda: []), jobs=SimpleNamespace(active={}), publish=lambda *_: None, closing=False)
    updates = DesktopUpdates(service)
    updates.coordinator.current_version = fmt.FIRST
    release_info = {"tag_name": fmt.FIRST, "body": "", "assets": []}
    monkeypatch.setattr(updater, "fetch_latest_release", lambda **kw: release_info)
    updates.dispatch("updates.check", {})
    wait(updates.coordinator)
    assert updates.snapshot()["phase"] == "current"
    assert not updates.snapshot()["reinstall"]

    _, metadata = release(tmp_path, "5.5.2", previous=first, edit=True)
    assets = [updater.ReleaseAsset(row["filename"], "https://example.invalid/" + row["filename"],
              row["size"], "test", "sha256:" + row["sha256"], kind).as_dict()
              for kind, row in metadata["packages"].items()]
    release_info.update(tag_name=metadata["version"], assets=assets)
    (install / "resources/app.asar").write_bytes(b"damaged")
    requested = []
    def download(asset, **kwargs):
        requested.append(asset["package_kind"])
        return str(tmp_path / asset["name"])
    monkeypatch.setattr(updater, "download_asset", download)
    updates.dispatch("updates.check", {})
    wait(updates.coordinator)
    assert requested == ["incremental"]
    assert updates.snapshot()["offer_full"] and updates.snapshot()["phase"] == "error"
    assert (install / "resources/app.asar").read_bytes() == b"damaged"
    updates.dispatch("updates.check", {"full": True})
    wait(updates.coordinator)
    assert requested == ["incremental", "full"]
    assert updates.snapshot()["ready"] and updates.snapshot()["package_kind"] == "full"
    assert updates.snapshot()["package_size"] == metadata["packages"]["full"]["size"]


def test_network_retry_budget_is_shared_and_validation_is_not_retried(tmp_path, monkeypatch):
    calls = []
    def fetch(**options):
        calls.append(options)
        raise updater.UpdateNetworkError("offline")
    monkeypatch.setattr(updater, "fetch_latest_release", fetch)
    with pytest.raises(updater.UpdateNetworkError):
        prepare_online(str(tmp_path), APP_VERSION, True, threading.Event(), lambda *a, **kw: None,
                       retry_delays=(0, 0, 0, 0), layout="electron")
    assert len(calls) == 5
    calls.clear()
    def invalid(**options):
        calls.append(options)
        raise updater.UpdaterError("invalid manifest")
    monkeypatch.setattr(updater, "fetch_latest_release", invalid)
    with pytest.raises(updater.UpdaterError):
        prepare_online(str(tmp_path), APP_VERSION, True, threading.Event(), lambda *a, **kw: None,
                       retry_delays=(0, 0, 0, 0), layout="electron")
    assert len(calls) == 1


def test_enterprise_cache_rechecks_recommendation_and_never_uses_github(tmp_path, monkeypatch):
    root = tmp_path / "cache"
    package = tmp_path / "local.zip"
    desktop_zip(package)
    result = updater.prepare_desktop_local(str(package), str(root), APP_VERSION, None, threading.Event(), None)
    connection = {"platform_id": "company", "platform_url": "https://company.example"}
    result.update(connection=connection, update_source="online", source_name="enterprise")
    result["release"]["tag_name"] = "99.0.0"
    (root / "prepared.json").write_text(json.dumps(result))
    monkeypatch.setattr(updater, "fetch_enterprise_release", lambda *a, **kw: None)
    monkeypatch.setattr(updater, "fetch_latest_release", lambda **kw: pytest.fail("enterprise must not switch to public"))
    with pytest.raises(updater.UpdaterError, match="变更或撤回"):
        load_prepared(str(root), APP_VERSION, connection, layout="electron")


def test_prepared_notice_dismissal_restart_and_install_failure_keeps_input_gate_open(tmp_path, monkeypatch):
    install = tmp_path / "install"
    install.mkdir()
    for name in ("deepseek-cowork.exe", "resources/app.asar", "resources/service/cowork-service.exe", "desktop-release.json"):
        path = install / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"old fixture")
    monkeypatch.setenv("COWORK_DESKTOP_INSTALL_DIR", str(install))
    monkeypatch.setattr(updater, "update_connection", lambda path: None)
    events = []
    state = SimpleNamespace(lock=threading.RLock(), update_preparing=False, update_requests={})
    service = SimpleNamespace(config=SimpleNamespace(data_dir=str(tmp_path)), state=state,
        store=SimpleNamespace(active_runs=lambda: []), jobs=SimpleNamespace(active={}), publish=events.append, closing=False)
    updates = DesktopUpdates(service)
    package = tmp_path / "same-version.zip"
    desktop_zip(package)
    updates.dispatch("updates.local", {"path": str(package)})
    wait(updates.coordinator)
    snapshot = updates.snapshot()
    assert snapshot["ready"] and snapshot["notice"] and snapshot["reinstall"]
    updates.dispatch("updates.dismiss", {"identity": snapshot["identity"]})
    assert not updates.snapshot()["notice"] and updates.snapshot()["can_install"]
    recovered = DesktopUpdates(service)
    recovered.coordinator.start_automatic()
    wait(recovered.coordinator)
    assert recovered.snapshot()["ready"] and recovered.snapshot()["notice"], recovered.snapshot()
    from core.desktop_settings import DesktopSettings
    service.updates = recovered
    result = DesktopSettings(service).dispatch("settings.action", {"page": "update", "action": "update.install"})
    assert result == {"requested": True} and events[-1]["event"] == "update_install_requested"
    monkeypatch.setattr(updater, "fetch_latest_release", lambda **kw: None)
    recovered.dispatch("updates.check", {})
    wait(recovered.coordinator)
    assert recovered.snapshot()["ready"] and recovered.snapshot()["source"] == "local"
    monkeypatch.setattr(updater, "create_windows_update_script", lambda *a, **kw: (_ for _ in ()).throw(OSError("cannot create installer")))
    transaction = recovered.dispatch("updates.prepare_install", {"host_pid": os.getpid(), "id": "a" * 32})
    recovered.install_thread.join(10)
    failure = recovered.dispatch("updates.install_status", transaction)
    assert failure["phase"] == "failed" and "cannot create" in failure["error"]
    assert not state.update_preparing
    assert recovered.snapshot()["can_install"]
    updates.close(); recovered.close()


@pytest.fixture
def install_service(tmp_path, monkeypatch):
    install = tmp_path / "install"
    install.mkdir()
    for name in ("deepseek-cowork.exe", "resources/app.asar", "resources/service/cowork-service.exe", "desktop-release.json"):
        target = install / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(b"old")
    monkeypatch.setenv("COWORK_DESKTOP_INSTALL_DIR", str(install))
    monkeypatch.setattr(updater, "update_connection", lambda path: None)
    state = SimpleNamespace(lock=threading.RLock(), update_preparing=False, update_requests={})
    service = SimpleNamespace(config=SimpleNamespace(data_dir=str(tmp_path)), state=state,
        store=SimpleNamespace(active_runs=lambda: []), jobs=SimpleNamespace(active={}), publish=lambda event: None,
        closing=False, dispatch=lambda *a: {"stopped": True})
    updates = DesktopUpdates(service)
    package = tmp_path / "update.zip"
    desktop_zip(package)
    updates.dispatch("updates.local", {"path": str(package)})
    wait(updates.coordinator)
    launches = []
    class Installer:
        pid = 12345
        def __init__(self, script):
            self.root = Path(script).parent
            self.code = None
            (self.root / "ready.json").write_text(json.dumps({"id": self.root.name}))
        def poll(self):
            if (self.root / "show.json").exists() and not (self.root / "visible.json").exists():
                from core.update_coordinator import atomic_json
                atomic_json(self.root / "visible.json", {"id": self.root.name, "pid": self.pid})
            if (self.root / "abort.json").exists():
                self.code = 0
            return self.code
        def wait(self, timeout=None):
            assert self.poll() is not None
            return self.code
    def launch(script):
        process = Installer(script)
        launches.append(process)
        return process
    monkeypatch.setattr(updater, "launch_windows_update_script", launch)
    yield updates, service, launches
    if updates.attempt and updates.attempt["phase"] not in {"committed", "failed", "cancelled"}:
        updates.dispatch("updates.abort_install", {"id": updates.attempt["id"]})
    if updates.install_thread:
        updates.install_thread.join(10)
        assert not updates.install_thread.is_alive()
    updates.close()


def install_wait(updates, phase):
    import time
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        state = updates.dispatch("updates.install_status", {"id": updates.attempt["id"]})
        if state["phase"] == phase:
            return state
        time.sleep(.01)
    pytest.fail(f"install never reached {phase}: {state}")


def test_cancel_before_prepare_is_idempotent_and_never_freezes(install_service):
    updates, service, launches = install_service
    request = {"id": "1" * 32, "host_pid": os.getpid()}
    assert updates.dispatch("updates.abort_install", request)["phase"] == "cancelled"
    assert updates.dispatch("updates.prepare_install", request)["phase"] == "cancelled"
    assert not launches and not service.state.update_preparing


def test_cancel_during_installer_creation_blocks_late_launch_and_restores_input(install_service, monkeypatch):
    updates, service, launches = install_service
    started, release = threading.Event(), threading.Event()
    original = updater.create_windows_update_script
    def slow(*args, **kwargs):
        started.set()
        assert release.wait(5)
        return original(*args, **kwargs)
    monkeypatch.setattr(updater, "create_windows_update_script", slow)
    request = {"id": "2" * 32, "host_pid": os.getpid()}
    assert updates.dispatch("updates.prepare_install", request)["phase"] == "preparing"
    assert started.wait(5)
    assert updates.dispatch("updates.prepare_install", request)["id"] == request["id"]
    updates.dispatch("updates.abort_install", request)
    assert service.state.update_preparing
    release.set()
    install_wait(updates, "cancelled")
    assert not launches and not service.state.update_preparing
    assert updates.snapshot()["can_install"]


def test_lost_owner_cancels_ready_installer_without_commit(install_service, monkeypatch):
    import core.desktop_updates as module
    updates, service, launches = install_service
    monkeypatch.setattr(module, "OWNER_TIMEOUT", .15)
    request = {"id": "3" * 32, "host_pid": os.getpid()}
    updates.dispatch("updates.prepare_install", request)
    install_wait(updates, "ready")
    updates.install_thread.join(5)  # No more status requests: the owner is gone.
    assert updates.attempt["phase"] == "failed"
    assert launches[0].poll() == 0 and not service.state.update_preparing
    assert not (updates.transaction / "commit.json").exists()


def test_commit_and_abort_cannot_both_win(install_service):
    updates, service, launches = install_service
    request = {"id": "4" * 32, "host_pid": os.getpid()}
    updates.dispatch("updates.prepare_install", request)
    install_wait(updates, "ready")
    entered, release = threading.Event(), threading.Event()
    def shutdown(*args):
        entered.set()
        assert release.wait(5)
    service.dispatch = shutdown
    result = []
    thread = threading.Thread(target=lambda: result.append(updates.dispatch("updates.commit_install", {**request, "conversation_id": "active-chat"})))
    thread.start()
    try:
        assert entered.wait(5)
        assert updates.dispatch("updates.install_status", request)["phase"] == "committing"
        assert updates.dispatch("updates.abort_install", request)["phase"] == "committing"
        assert not (updates.transaction / "abort.json").exists()
    finally:
        release.set(); thread.join(5)
    assert result[0]["phase"] == "committed"
    assert updates.dispatch("updates.commit_install", request)["phase"] == "committed"
    assert json.loads((updates.transaction / "commit.json").read_text())["conversation_id"] == "active-chat"
    assert len(launches) == 1


def test_failed_shutdown_cancels_installer_and_unfreezes(install_service):
    updates, service, launches = install_service
    request = {"id": "5" * 32, "host_pid": os.getpid()}
    updates.dispatch("updates.prepare_install", request)
    install_wait(updates, "ready")
    def fail(*args):
        raise RuntimeError("save failed")
    service.dispatch = fail
    with pytest.raises(RuntimeError, match="save failed"):
        updates.dispatch("updates.commit_install", request)
    install_wait(updates, "failed")
    assert "save failed" in updates.snapshot()["install"]["error"]
    assert launches[0].poll() == 0 and not service.state.update_preparing


def test_commit_write_failure_after_shutdown_stops_uncommitted_helper(install_service, monkeypatch):
    from core import desktop_updates
    updates, service, launches = install_service
    request = {"id": "c" * 32, "host_pid": os.getpid()}
    updates.dispatch("updates.prepare_install", request)
    install_wait(updates, "ready")
    original = desktop_updates.atomic_json
    def fail_commit(file, value):
        if file.name == "commit.json":
            raise OSError("commit disk full")
        original(file, value)
    monkeypatch.setattr(desktop_updates, "atomic_json", fail_commit)
    service.dispatch = lambda *_: {"stopped": True}
    with pytest.raises(desktop_updates.UpdateServiceStopped, match="commit disk full"):
        updates.dispatch("updates.commit_install", request)
    assert launches[0].poll() == 0
    assert not (updates.transaction / "commit.json").exists()


def test_restart_cancels_uncommitted_transaction_and_preserves_result(install_service):
    updates, service, _ = install_service
    directory = updates.root / "transactions" / ("6" * 32)
    directory.mkdir(parents=True)
    (directory / "config.json").write_text(json.dumps({"id": directory.name, "install_dir": str(updates.install_dir)}))
    (directory / "transaction.json").write_text(json.dumps({"id": directory.name, "phase": "ready"}))
    recovered = DesktopUpdates(service)
    assert (directory / "abort.json").exists()
    assert recovered.dispatch("updates.install_status", {"id": directory.name})["phase"] == "cancelled"
    recovered.close()


@pytest.mark.skipif(os.name != "nt", reason="Windows installer coordination")
def test_reinstalled_retirement_unblocks_next_install_and_survives_restart(install_service, monkeypatch):
    from core.update_coordinator import atomic_json
    updates, service, _ = install_service
    old = []
    for i, phase in enumerate(("writing", "rollback_failed", "writing"), start=1):
        identity = str(i) * 32
        directory = updates.root / "transactions" / identity
        install = updates.install_dir if i < 3 else updates.install_dir.parent / "another-install"
        atomic_json(directory / "config.json", {"id": identity, "install_dir": str(install), "same_volume": True,
                    "plan_path": str(install / ".cowork-update" / identity / "plan.json")})
        atomic_json(directory / "transaction.json", {"id": identity, "phase": phase, "cursor": 1})
        atomic_json(directory / "result.json", {"id": identity, "phase": phase, "error": "旧更新失败"})
        old.append(directory)
    index = updates.install_dir / ".cowork-update/active.json"
    atomic_json(index, {"id": old[0].name, "root": str(old[0])})
    recovered = DesktopUpdates(service)
    try:
        ids = recovered.snapshot()["interrupted_ids"]
        assert ids == [d.name for d in old[:2]]
        assert "恢复文件已丢失" in recovered.snapshot()["recovery_message"]
        def interrupted_write(path, value):
            if path.parent == old[1]:
                raise OSError("interrupted retirement")
            atomic_json(path, value)
        with monkeypatch.context() as patch:
            patch.setattr("core.desktop_updates.atomic_json", interrupted_write)
            with pytest.raises(OSError, match="interrupted retirement"):
                recovered.dispatch("updates.end_interrupted", {"ids": ids})
        assert recovered.snapshot()["interrupted_ids"] == ids[1:]
        result = recovered.dispatch("updates.end_interrupted", {"ids": ids})
        assert not result["recovery_message"] and not result["last_install_result"] and not index.exists()
        assert not recovered.dispatch("updates.end_interrupted", {"ids": ids})["recovery_message"]
        assert not index.with_name("active.lock").exists()
        assert [json.loads((d / "transaction.json").read_bytes())["phase"] for d in old] == [
            "abandoned_reinstalled", "abandoned_reinstalled", "writing"]
    finally:
        recovered.close()
    restarted = DesktopUpdates(service)
    try:
        assert not restarted.snapshot()["last_install_result"]
        restarted.dispatch("updates.local", {"path": str(updates.install_dir.parent / "update.zip")})
        wait(restarted.coordinator)
        assert restarted.snapshot()["can_install"]
        restarted.dispatch("updates.prepare_install", {"id": "f" * 32, "host_pid": os.getpid()})
        install_wait(restarted, "ready")
    finally:
        restarted.close()


def test_recovery_uses_cursor_and_original_contents(tmp_path):
    from core.update_coordinator import atomic_json
    from core.update_recovery import recovery_issue
    stage = tmp_path / ".cowork-update" / ("a" * 32)
    plan = stage / "plan.json"
    directory = tmp_path / "transactions" / ("2" * 32)
    digest = hashlib.sha256(b"original").hexdigest()
    atomic_json(plan, {"format_version": 1, "added": [], "modified": [
        {"path": name, "before_sha256": digest} for name in ("first", "later")], "deleted": []})
    config = {"same_volume": True, "plan_path": str(plan), "plan_digest": hashlib.sha256(plan.read_bytes()).hexdigest()}
    journal = {"phase": "rollback_failed", "cursor": 1}
    def issue():
        return recovery_issue(tmp_path, directory, config, journal)
    assert issue()
    (tmp_path / "first").write_bytes(b"original")
    assert not issue()
    (stage / "backup").mkdir()
    (stage / "backup/first").write_bytes(b"original")
    (tmp_path / "first").write_bytes(b"modified")
    assert not issue()
    journal["cursor"] = 2
    assert issue()
    journal["phase"] = "installed_not_opened"
    assert not issue()
    plan.write_bytes(b"broken")
    assert issue()


@pytest.mark.skipif(os.name != "nt", reason="Windows junction and extended-length paths")
def test_redirected_data_root_and_long_backup(install_service):
    import _winapi
    from core.update_coordinator import atomic_json
    from core.update_recovery import recovery_issue, same_update_path
    updates, service, _ = install_service
    data = updates.root.parents[1]
    actual = data / "redirected"
    actual.mkdir()
    alias = data / "企业数据"
    _winapi.CreateJunction(str(actual), str(alias))
    service.config.data_dir = str(alias)
    identity = "b" * 32
    directory = actual / "updates/desktop/transactions" / identity
    stage = updates.install_dir / ".cowork-update" / identity
    plan = stage / "plan.json"
    relative = "nested-segment/" * 20 + "original.bin"
    original = platform_runtime.filesystem_path(stage / "backup" / relative)
    original.parent.mkdir(parents=True)
    original.write_bytes(b"original")
    atomic_json(plan, {"format_version": 1, "added": [], "deleted": [], "modified": [
        {"path": relative, "before_sha256": hashlib.sha256(b"original").hexdigest()}]})
    config = {"id": identity, "install_dir": str(updates.install_dir), "same_volume": True,
              "plan_path": str(plan), "plan_digest": hashlib.sha256(plan.read_bytes()).hexdigest()}
    journal = {"id": identity, "phase": "writing", "cursor": 1}
    atomic_json(directory / "config.json", config)
    atomic_json(directory / "transaction.json", journal)
    assert len(str(stage / "backup" / relative)) > 260
    assert not recovery_issue(updates.install_dir, directory, config, journal)
    assert same_update_path(alias / "updates/desktop/transactions" / identity / "opened.json", directory / "opened.json")
    original.unlink()
    index = stage.parent / "active.json"
    index.write_bytes(b"{invalid")
    recovered = DesktopUpdates(service)
    try:
        assert recovered.snapshot()["interrupted_ids"] == [identity]
        assert not recovered.dispatch("updates.end_interrupted", {"ids": [identity]})["recovery_message"]
        assert json.loads((directory / "transaction.json").read_bytes())["phase"] == "abandoned_reinstalled"
        assert [p.read_bytes() for p in index.parent.glob("active.invalid-*.json")] == [b"{invalid"]
        from core.update_startup import acknowledge_update_request
        next_id = "c" * 32
        next_dir = directory.parent / next_id
        atomic_json(next_dir / "config.json", {**config, "id": next_id})
        atomic_json(next_dir / "transaction.json", {"id": next_id, "phase": "installed"})
        atomic_json(next_dir / "commit.json", {"id": next_id})
        request = {"id": next_id, "install_dir": str(updates.install_dir), "receipt": str(next_dir / "opened.json")}
        assert acknowledge_update_request(request, recovered.root, updates.install_dir, APP_VERSION)
        assert json.loads((next_dir / "opened.json").read_bytes())["version"] == APP_VERSION
    finally:
        recovered.close()


def test_desktop_installer_and_channel_logs_are_in_the_application_inventory(tmp_path):
    from core.update_diagnostics import log_installer_event
    from core.update_coordinator import update_log
    from core.runtime_logs import collect_files
    transaction = tmp_path / "updates/desktop/transactions" / ("7" * 32)
    transaction.mkdir(parents=True)
    (transaction / "update-launch.log").write_text("raw startup failure")
    log_installer_event(transaction, "installer_launch_requested")
    update_log(str(tmp_path / "updates/desktop/channels" / ("8" * 64)), "planning")
    files, issues = collect_files(tmp_path)
    assert not issues
    assert {file.source for file in files} >= {"app_update", "update-launch"}
    assert not (tmp_path / "updates/desktop/logs").exists()
