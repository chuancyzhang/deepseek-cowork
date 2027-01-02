"""Enterprise and community update routing, using real HTTP and synthetic ZIPs."""
import hashlib
import io
import json
import threading
import zipfile
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest


from core import updater
from core.update_coordinator import UpdateCoordinator, UpdateWorker, load_prepared, prepare_online, update_log_directory


CONNECTION = {"schema_version": 1, "config_version": 1, "platform_id": "company",
              "platform_name": "示例企业", "platform_url": "https://company.invalid/cowork",
              "distribution_channel": "enterprise"}


def test_brand_sync_retains_complete_snapshot_on_failure_and_accepts_reset(tmp_path):
    import httpx
    from PIL import Image
    from core.enterprise_branding import BrandingSync, tenant_key

    (tmp_path / "enterprise_connection.json").write_text(json.dumps(CONNECTION), encoding="utf-8")
    png = io.BytesIO()
    Image.new("RGBA", (128, 128), "navy").save(png, format="PNG")
    blob = png.getvalue()
    digest = hashlib.sha256(blob).hexdigest()
    brand = {"revision": 2, "display_name": "某某证券", "images": {"light": digest}}
    events = []
    sync = BrandingSync(tmp_path / "data", events.append)

    def remote(request):
        if request.url.path.endswith("platform-info"):
            return httpx.Response(200, json={"platform_id": CONNECTION["platform_id"], "branding": brand})
        return httpx.Response(200, content=blob)
    transport = httpx.MockTransport(remote)
    sync.sync(tmp_path, transport)
    manifest = sync.root / tenant_key(CONNECTION) / "manifest.json"
    from core.platform_runtime import platform_runtime
    manifest = platform_runtime.filesystem_path(manifest)
    before = manifest.read_bytes()
    brand.update(revision=3, images={"light": digest, "dark": "a" * 64})
    with pytest.raises(ValueError, match="invalid_brand_asset"):
        sync.sync(tmp_path, transport)
    assert manifest.read_bytes() == before
    assert len(events) == 1
    brand.update(revision=4, display_name="", images={})
    sync.sync(tmp_path, transport)
    assert json.loads(manifest.read_bytes())["images"] == {}
    assert len(events) == 2
    (tmp_path / "enterprise_connection.json").unlink()
    sync.sync(tmp_path, httpx.MockTransport(lambda _: pytest.fail("个人版不得读取企业品牌")))


def package_files(connection=None):
    files = {"deepseek-cowork.exe": "new exe", "resources/app.asar": "interface",
             "resources/service/cowork-service.exe": "service", "resources/service/_internal/data.txt": "data",
             "desktop-release.json": json.dumps({"schema_version": 1, "app_layout": "electron", "target": "windows-x64", "version": "9.0.0"})}
    if connection:
        files["enterprise_connection.json"] = json.dumps(connection)
    return files


def package(connection=None):
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as archive:
        for name, contents in package_files(connection).items():
            archive.writestr("DeepSeek Cowork-win32-x64/" + name, contents)
    return data.getvalue()


def installed(path, connection=None):
    for name, contents in {**package_files(connection), "deepseek-cowork.exe": "old exe"}.items():
        target = path / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(contents, encoding="utf-8")
    return str(path)


@contextmanager
def platform():
    state = {"requests": [], "info": {"platform_id": "company", "supported_api_versions": [1]}}
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            state["requests"].append(self.path)
            status = state.get("status", 200)
            if self.path.endswith("/platform-info"):
                data = json.dumps(state["info"]).encode()
            elif "/recommended?" in self.path:
                data = json.dumps({"release": state["release"]}).encode()
            else:
                data = state["zip"]
                status = state.get("download_status", status)
            self.send_response(status)
            self.send_header("Content-Length", str(len(data)))
            if "/test-download?" in self.path:
                self.send_header("X-Content-SHA256", state["release"]["sha256"])
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *_):
            pass
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    connection = {**CONNECTION, "platform_url": f"http://127.0.0.1:{server.server_port}/cowork"}
    state["zip"] = package(connection)
    state["release"] = {"id": "release-9", "state": "published", "recommended": True,
                        "app_version": "9.0.0", "app_layout": "electron", "target_os": "windows", "arch": "x64",
                        "notes": "企业发布说明", "bytes": len(state["zip"]),
                        "sha256": hashlib.sha256(state["zip"]).hexdigest()}
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield connection, state
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=3)


def prepare(root, connection):
    return prepare_online(str(root), "5.3.0", True, threading.Event(), lambda *a, **k: None,
                          connection=connection, retry_delays=(), layout="electron")


def test_signed_link_prepares_same_version_and_restores_without_url(tmp_path, monkeypatch):
    from core.desktop_updates import DesktopUpdates
    with platform() as (connection, state):
        monkeypatch.setenv("COWORK_DESKTOP_INSTALL_DIR", installed(tmp_path / "install", connection))
        monkeypatch.setattr(updater, "update_connection", lambda _: connection)
        monkeypatch.setattr(updater, "is_windows", lambda: True)
        monkeypatch.setattr("core.desktop_updates.APP_VERSION", "9.0.0")
        events = []
        service = SimpleNamespace(config=SimpleNamespace(data_dir=str(tmp_path)), publish=events.append)
        updates = DesktopUpdates(service)
        updates.coordinator.current_version = "9.0.0"
        url = connection["platform_url"] + "/api/v1/client-releases/" + "a"*32 + "/test-download?exp=1999999999&sig=" + "b"*64
        def submit(value):
            updates.dispatch("updates.test_link", {"url": value})
            worker = updates.coordinator.worker
            if worker:
                worker.join(5)
            return updates.snapshot()
        assert "当前企业" in submit(url.replace("/cowork/", "/other/"))["error"]
        assert not state["requests"]
        state["download_status"] = 410
        assert "过期" in submit(url)["error"]
        state["download_status"] = 200
        digest = state["release"]["sha256"]
        state["release"]["sha256"] = "0"*64
        assert "校验失败" in submit(url)["error"]
        state["release"]["sha256"] = digest
        result = submit(url)
        assert result["can_install"] and result["reinstall"] and result["source"] == "test", result
        assert result["test_id"] == "aaaaaaaa"
        assert "sig=" not in str(events)
        root = updates.coordinator.cache_root
        assert "sig=" not in (Path(root) / "prepared.json").read_text(encoding="utf-8")
        previous = len(state["requests"])
        assert load_prepared(root, "9.0.0", connection, layout="electron",
                             install_dir=str(updates.install_dir))["test_id"] == "aaaaaaaa"
        assert len(state["requests"]) == previous
        monkeypatch.setattr(updater, "update_connection", lambda _: None)
        with pytest.raises(ValueError, match="企业客户端"):
            DesktopUpdates(service).dispatch("updates.test_link", {"url": url})


def test_browser_test_zip_ignores_stale_sidecar_but_checks_company(tmp_path):
    path = tmp_path / "cowork-desktop-v9.0.0-windows-x64-test-1234abcd.zip"
    path.write_bytes(package(CONNECTION))
    (tmp_path / "latest-desktop-windows-x64.json").write_text(json.dumps({
        "filename": "cowork-desktop-v9.0.0-windows-x64.zip", "sha256": "0"*64}))
    install = installed(tmp_path / "install", CONNECTION)
    def prepare_zip():
        return updater.prepare_desktop_local(str(path), str(tmp_path / "cache"), "9.0.0", CONNECTION,
                                             threading.Event(), None, install_dir=install)
    assert not prepare_zip()["manifest_verified"]
    path.write_bytes(package({**CONNECTION, "platform_id": "other"}))
    with pytest.raises(updater.UpdaterError, match="其他企业"):
        prepare_zip()


def test_http_enterprise_download_and_install_plan_bypass_loopback_proxy(tmp_path, monkeypatch):
    monkeypatch.setenv("HTTP_PROXY", "http://127.0.0.1:1")
    monkeypatch.setenv("HTTPS_PROXY", "http://127.0.0.1:1")
    monkeypatch.setenv("NO_PROXY", "")
    with platform() as (connection, state), patch("core.enterprise_client.EnterpriseStore.read", return_value={}):
        install = installed(tmp_path / "install", connection)
        with patch.object(updater, "fetch_latest_release", side_effect=AssertionError("GitHub must not be used")):
            result = prepare(tmp_path / "updates", connection)
        assert Path(result["zip_path"]).read_bytes() == state["zip"]
        assert result["release"]["body"] == "企业发布说明"
        assert result["connection"] == connection
        assert state["requests"] == ["/cowork/api/v1/platform-info",
                                     "/cowork/api/v1/client-releases/recommended?target_os=windows&arch=x64&app_layout=electron&package_schema=2",
                                     "/cowork/api/v1/client-releases/release-9/download"]
        worker = UpdateWorker("plan", str(tmp_path / "updates"), install, "5.3.0", True, result, connection=connection, layout="electron")
        worker.run()
        assert worker.error is None
        assert worker.result["change_summary"]["modified"] == 1
        assert Path(worker.result["change_plan_path"]).is_file()
        assert load_prepared(str(tmp_path / "updates"), "5.3.0", layout="electron") is None
        assert load_prepared(str(tmp_path / "updates"), "5.3.0", {**connection, "platform_id": "other"}, layout="electron") is None
        assert load_prepared(str(tmp_path / "updates"), "5.3.0", connection, layout="electron")
        # Recheck recommendation on restart, but reuse the verified matching ZIP.
        state["requests"].clear()
        prepare(tmp_path / "updates", connection)
        assert len(state["requests"]) == 2


@pytest.mark.parametrize("field,value", [("state", "withdrawn"), ("recommended", False), ("arch", "arm64"),
                                       ("app_layout", "qt"), ("app_layout", None),
                                       ("sha256", "bad"), ("bytes", 0), ("id", "../other"), ("app_version", "next")])
def test_invalid_recommendation_never_downloads(tmp_path, field, value):
    with platform() as (connection, state):
        state["release"][field] = value
        with pytest.raises(updater.UpdaterError, match="企业推荐版本"):
            prepare(tmp_path, connection)
        assert len(state["requests"]) == 2


@pytest.mark.parametrize("info,message", [({"platform_id": "other", "supported_api_versions": [1]}, "平台标识"),
                                         ({"platform_id": "company", "supported_api_versions": [2]}, "协议不兼容")])
def test_platform_identity_and_protocol_fail_closed(tmp_path, info, message):
    with platform() as (connection, state), patch.object(updater, "fetch_latest_release") as github:
        state["info"] = info
        with pytest.raises(updater.UpdaterError, match=message):
            prepare(tmp_path, connection)
        assert len(state["requests"]) == 1
        github.assert_not_called()


def test_no_recommendation_and_no_newer_version_do_not_download(tmp_path):
    with platform() as (connection, state):
        state["release"]["app_version"] = "5.3.0"
        assert not prepare(tmp_path, connection)["update_available"]
        state["release"] = None
        result = prepare(tmp_path, connection)
        assert not result["update_available"]
        assert "暂无推荐版本" in result["message"]
        assert all(not path.endswith("/download") for path in state["requests"])


@pytest.mark.parametrize("failure", ["digest", "withdrawn", "redirect", "foreign_package"])
def test_invalid_download_cannot_be_prepared(tmp_path, failure):
    with platform() as (connection, state):
        if failure == "digest":
            state["release"]["sha256"] = "0" * 64
        elif failure == "foreign_package":
            state["zip"] = package({**connection, "platform_id": "other"})
            state["release"].update(bytes=len(state["zip"]), sha256=hashlib.sha256(state["zip"]).hexdigest())
        else:
            state["download_status"] = 410 if failure == "withdrawn" else 302
        with pytest.raises((updater.UpdaterError, ValueError)):
            prepare(tmp_path, connection)
        assert not (tmp_path / "prepared.json").exists()
        assert not list(tmp_path.rglob("*.download"))


def test_community_distribution_ignores_previous_enterprise_login(tmp_path):
    install = installed(tmp_path / "install")
    staged = installed(tmp_path / "staged")
    with patch("core.enterprise_client.EnterpriseStore.read", side_effect=AssertionError("community must not read enterprise state")):
        coordinator = UpdateCoordinator(install, True, root=str(tmp_path / "updates"), layout="electron")
        with patch.object(coordinator, "_start") as start:
            coordinator.check()
        assert coordinator.connection is None
        assert coordinator.cache_root != coordinator.root
        start.assert_called_once_with("online")
        updater.build_update_plan(install, staged, layout="electron")


def test_enterprise_source_cache_isolation_and_confirmed_connection(tmp_path):
    install = installed(tmp_path / "install", CONNECTION)
    coordinator = UpdateCoordinator(install, True, root=str(tmp_path / "updates"), layout="electron")
    with patch("core.enterprise_client.EnterpriseStore.read", return_value={}), patch.object(coordinator, "_start"):
        coordinator.start_automatic()
        first_root = coordinator.cache_root
        assert coordinator.connection == CONNECTION
        assert first_root != coordinator.root
        assert coordinator.root == str(tmp_path / "updates")
        assert update_log_directory(first_root) == str(tmp_path)
    other = {**CONNECTION, "platform_id": "other", "platform_url": "https://other.invalid"}
    coordinator.prepared = {"staged_app_dir": "stale"}
    with patch("core.enterprise_client.EnterpriseStore.read", return_value={"connection": other}), patch.object(coordinator, "_start"):
        coordinator.check()
    assert coordinator.connection == other
    assert coordinator.prepared is None
    assert coordinator.cache_root != first_root
    assert coordinator.root == str(tmp_path / "updates")


def test_enterprise_restart_acknowledges_installer_at_stable_root(tmp_path, monkeypatch):
    from core.update_startup import acknowledge_update_request, update_startup_request
    from core.app_version import APP_VERSION
    install = installed(tmp_path / "install", CONNECTION)
    root = str(tmp_path / "updates")
    with patch("core.enterprise_client.EnterpriseStore.read", return_value={}):
        coordinator = UpdateCoordinator(install, True, root=root, layout="electron")
        with patch.object(coordinator, "_start"):
            coordinator.check()
        identity = "b" * 32
        receipt = Path(coordinator.root, "transactions", identity, "opened.json")
        # A package can raise config_version; restart must still acknowledge the
        # same transaction, independently of the new cache identity.
        installed(Path(install), {**CONNECTION, "config_version": 2})
        restarted = UpdateCoordinator(install, True, root=root, layout="electron")
        with patch.object(restarted, "_start"):
            restarted.check()
        assert restarted.cache_root != coordinator.cache_root
        monkeypatch.setenv("COWORK_UPDATE_ID", identity)
        monkeypatch.setenv("COWORK_UPDATE_RECEIPT", str(receipt))
        receipt.parent.mkdir(parents=True)
        (receipt.parent / "config.json").write_text(json.dumps({"id": identity, "install_dir": install}))
        (receipt.parent / "commit.json").write_text(json.dumps({"id": identity, "saved": True}))
        (receipt.parent / "transaction.json").write_text(json.dumps({"id": identity, "phase": "installed"}))
        assert acknowledge_update_request(update_startup_request(install), restarted.root, install, APP_VERSION)
        assert json.loads(receipt.read_text())["id"] == identity


def test_account_change_before_install_requires_new_check(tmp_path):
    install = installed(tmp_path / "install", CONNECTION)
    payload = {"update_source": "online", "connection": CONNECTION, "staged_app_dir": "unused"}
    other = {**CONNECTION, "platform_id": "other"}
    with patch("core.enterprise_client.EnterpriseStore.read", return_value={"connection": other}), patch.object(updater, "build_update_plan") as plan:
        worker = UpdateWorker("plan", str(tmp_path), install, "5.3.0", True, payload, connection=CONNECTION, layout="electron")
        worker.run()
        assert "更新来源已改变" in str(worker.error)
        plan.assert_not_called()
        coordinator = UpdateCoordinator(install, True, root=str(tmp_path), layout="electron")
        coordinator.connection = CONNECTION
        coordinator.prepared = payload
        coordinator.worker = SimpleNamespace(operation="plan", cancel=threading.Event(), error=worker.error, deleteLater=lambda: None)
        coordinator._finished()
        assert coordinator.prepared is None
        assert coordinator.state["phase"] == "error"
        assert "更新来源已改变" in coordinator.state["message"]


def test_local_enterprise_zip_needs_no_network(tmp_path):
    install = installed(tmp_path / "install", CONNECTION)
    path = tmp_path / "cowork-desktop-v9.0.0-windows-x64.zip"
    path.write_bytes(package(CONNECTION))
    with patch.object(updater.requests, "get", side_effect=AssertionError("unexpected network")), patch("core.enterprise_client.EnterpriseStore.read", return_value={}):
        worker = UpdateWorker("local", str(tmp_path / "updates"), install, "5.3.0", True, str(path), connection=CONNECTION, layout="electron")
        worker.run()
        assert worker.error is None
        from core.desktop_update_payload import verify_prepared
        from core.update_coordinator import verify_enterprise_recommendation
        verify_enterprise_recommendation(worker.result, CONNECTION, "electron")
        verify_prepared(install, worker.result, payload=True)


def test_enterprise_outage_has_bounded_retry_without_github_fallback(tmp_path):
    with patch.object(updater, "fetch_enterprise_release", side_effect=updater.UpdateNetworkError("offline")) as fetch, patch.object(updater, "fetch_latest_release") as github:
        with pytest.raises(updater.UpdateNetworkError):
            prepare_online(str(tmp_path), "5.3.0", True, threading.Event(), lambda *a, **k: None,
                           connection=CONNECTION, retry_delays=(0, 0, 0, 0), layout="electron")
        assert fetch.call_count == 5
        github.assert_not_called()


def test_community_online_package_cannot_switch_to_enterprise(tmp_path):
    staged = installed(tmp_path / "staged", CONNECTION)
    with pytest.raises(updater.UpdaterError, match="社区更新服务返回了企业"):
        updater.validate_online_package(staged, None)


@pytest.mark.parametrize("candidate", [None, {**CONNECTION, "platform_url": "https://other.invalid"},
                                       {**CONNECTION, "platform_name": "changed"}])
def test_enterprise_local_package_still_enforces_connection(tmp_path, candidate):
    install = installed(tmp_path / "install", CONNECTION)
    staged = installed(tmp_path / "staged", candidate)
    with patch("core.enterprise_client.EnterpriseStore.read", return_value={}):
        with pytest.raises(updater.UpdaterError):
            updater.build_update_plan(install, staged, layout="electron")
