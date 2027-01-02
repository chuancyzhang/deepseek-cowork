"""Immutable, validated ZIP releases; no uploaded executable is ever launched."""
from __future__ import annotations

import hashlib
import hmac
import json
import logging
from pathlib import Path, PurePosixPath
import re
import stat
import time
import tempfile
import zipfile
import httpx

from sqlalchemy import select, update

from . import branding, desktop_bundle as bundle
from .database import BrandImage
from .connection_contract import CONNECTION_FILE, validate_connection
from .package_policy import DESKTOP_ARCHIVE_ROOT, MAX_DEFAULT_CONFIG_BYTES, validate_default_config
from .database import ClientRelease, Operation, Platform, uid
from .security import PlatformError, digest, encode

log = logging.getLogger(__name__)
DESKTOP_ROOT = "DeepSeek Cowork-win32-x64"
DESKTOP_REQUIRED_FILES = {"deepseek-cowork.exe", "desktop-release.json", "resources/app.asar",
                          "resources/service/cowork-service.exe", "resources/service/_internal/python_env/python.exe",
                          "resources/web/editors/dist/terminal.html"}
FORBIDDEN_ROOTS = {"user_data", "chat_history", "conversation_workspaces", ".git", ".env", "updates"}
FORBIDDEN_FILES = {"config.json", "connections.sqlite3", "connection_templates.local.json", "variables.sqlite3",
                   "enterprise.sqlite3", "enterprise.sqlite3-wal", "enterprise.sqlite3-shm",
                   "enterprise_session.json", "enterprise_sessions.sqlite3", "enterprise_binding.json"}
DEVICE_NAMES = re.compile(r"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$", re.I)
GITHUB_RELEASES = "https://github.com/chuancyzhang/deepseek-cowork/releases"


def normalize_report(report):
    """Accept the build's public manifest as well as its detailed audit report."""
    if not isinstance(report, dict):
        raise PlatformError("incompatible_report", "请选择更新清单或打包检查报告。")
    if report.get("schema_version") == 2:
        try:
            bundle.validate_manifest(report)
        except ValueError as exc:
            raise PlatformError("incompatible_report", str(exc)) from exc
        full = report["packages"]["full"]
        return {"app_version": report["version"], "app_layout": "electron", "zip_bytes": full["size"],
                "zip_sha256": full["sha256"], "packages": report["packages"],
                "supported_connection_schemas": [1], "supported_platform_api_versions": [1]}
    if "schema_version" not in report:
        if report.get("app_layout") != "electron":
            raise PlatformError("incompatible_report", "仅支持 Electron 工作台的更新清单或打包报告。")
        return {key: value for key, value in report.items() if key != "enterprise_packages"}
    version = report.get("version", "")
    if (type(report.get("schema_version")) is not int or report["schema_version"] != 1
            or report.get("app_layout") != "electron" or report.get("target_os") != "windows" or report.get("arch") != "x64"
            or not isinstance(version, str) or not re.fullmatch(r"\d+\.\d+\.\d+", version)
            or report.get("filename") != f"cowork-desktop-v{version}-windows-x64.zip"
            or type(report.get("size")) is not int or report["size"] <= 0
            or not re.fullmatch(r"[a-fA-F0-9]{64}", str(report.get("sha256", "")))
            or not isinstance(report.get("notes", ""), str)):
        raise PlatformError("incompatible_report", "新版工作台更新清单的版本、平台或摘要无效。")
    return {"app_version": version, "app_layout": "electron", "zip_bytes": report["size"],
            "zip_sha256": report["sha256"].lower(), "supported_connection_schemas": [1],
            "supported_platform_api_versions": [1]}


def sha256(path):
    result = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for part in iter(lambda: handle.read(1024 * 1024), b""):
            result.update(part)
    return result.hexdigest()


def inspect_archive(archive, settings, *, enterprise=False, layout="electron", version=None):
    if layout != "electron":
        raise PlatformError("invalid_layout", "企业中心仅支持 Electron 工作台。")
    internal = "resources/service/_internal"
    default_config = internal + "/config.json"
    files, total, seen = {}, 0, set()
    infos = archive.infolist()
    if not infos or len(infos) > 50000:
        raise PlatformError("invalid_archive", "安装包为空或包含过多文件。")
    root = infos[0].filename.partition("/")[0]
    if root not in {DESKTOP_ARCHIVE_ROOT, DESKTOP_ROOT}:
        raise PlatformError("unsafe_archive", "安装包顶层目录与标准客户端包不匹配。")
    for info in infos:
        name = info.filename
        parts = name.rstrip("/").split("/")
        kind = stat.S_IFMT(info.external_attr >> 16)
        if ("\\" in name or name.startswith("/") or len(parts) < 1 or parts[0] != root
                or any(not p or p in {".", ".."} or ":" in p or p.endswith((".", " "))
                       or DEVICE_NAMES.fullmatch(p) or any(ord(c) < 32 for c in p) for p in parts)
                or kind not in {0, stat.S_IFDIR, stat.S_IFREG} or info.flag_bits & 1):
            raise PlatformError("unsafe_archive", "安装包包含越界路径、链接或不受支持的文件类型。")
        relative = "/".join(parts[1:])
        canonical = name.rstrip("/").casefold()
        if canonical in seen:
            raise PlatformError("unsafe_archive", "安装包包含重复或大小写冲突的路径。")
        seen.add(canonical)
        if relative == default_config and not info.is_dir():
            try:
                if info.file_size > MAX_DEFAULT_CONFIG_BYTES:
                    raise ValueError()
                validate_default_config(archive.read(info))
            except (ValueError, UnicodeError):
                raise PlatformError("private_archive", "_internal/config.json 不是空白默认配置，不能分发；请使用默认配置重新构建标准包。") from None
        elif any(p.casefold() in FORBIDDEN_ROOTS for p in parts[1:]) or PurePosixPath(relative).name.casefold() in FORBIDDEN_FILES:
            raise PlatformError("private_archive", "标准包包含用户数据或本机配置，不能分发：" + relative)
        reserved = parts[1].casefold() if len(parts) > 1 else ""
        if not enterprise and reserved in {"enterprise_brand.json", "enterprise-brand", CONNECTION_FILE}:
            raise PlatformError("already_enterprise", "标准客户端包不能包含企业连接或品牌种子。")
        total += info.file_size
        if total > settings.max_unpacked_bytes or (info.file_size > 1024 * 1024 and info.file_size > max(info.compress_size, 1) * 1000):
            raise PlatformError("archive_too_large", "安装包展开体积或压缩比超过限制。")
        if not info.is_dir():
            files[relative] = info
    if not DESKTOP_REQUIRED_FILES <= set(files):
        raise PlatformError("missing_runtime", "安装包缺少 EXE 或必要运行资源。")
    metadata = files["desktop-release.json"]
    try:
        if metadata.file_size > 16384:
            raise ValueError()
        identity = json.loads(archive.read(metadata))
        if (identity.get("schema_version") != 1 or identity.get("app_layout") != layout
                or identity.get("target") != "windows-x64" or not re.fullmatch(r"\d+\.\d+\.\d+", str(identity.get("version", "")))
                or version is not None and identity["version"] != version):
            raise ValueError()
    except (ValueError, AttributeError, KeyError):
        raise PlatformError("version_mismatch", "包内版本、平台或客户端结构与发布记录不一致。") from None
    capability = files.get(internal + "/enterprise_capabilities.json")
    if not capability or capability.file_size > 8192:
        raise PlatformError("incompatible_archive", "标准包尚未包含企业接入能力声明，请使用新版构建。")
    try:
        data = json.loads(archive.read(capability))
        if data != {"supported_connection_schemas": [1], "supported_platform_api_versions": [1]}:
            raise ValueError()
    except (ValueError, UnicodeDecodeError):
        raise PlatformError("incompatible_archive", "安装包中的企业能力声明无效。") from None
    if enterprise and CONNECTION_FILE not in files:
        raise PlatformError("missing_connection", "企业包缺少连接配置。")
    return files


def desktop_manifest(item):
    """Offline clients must verify the branded ZIP, never the standard source ZIP."""
    if item.app_layout != "electron":
        raise PlatformError("manifest_unavailable", "旧版客户端使用原打包报告，不提供新版工作台清单。", 404)
    if packages := (item.report or {}).get("enterprise_packages"):
        return {"schema_version": 2, "app_layout": "electron", "version": item.app_version,
                "target_os": item.target_os, "arch": item.arch, "packages": packages, "notes": item.notes}
    return {"schema_version": 1, "app_layout": "electron", "version": item.app_version,
            "target_os": item.target_os, "arch": item.arch,
            "filename": f"cowork-desktop-v{item.app_version}-windows-x64.zip",
            "size": item.output_bytes, "sha256": item.output_sha256, "notes": item.notes}


def public_release(item, *, admin=False):
    value = {"id": item.id, "state": item.state, "app_version": item.app_version, "target_os": item.target_os,
             "arch": item.arch, "notes": item.notes, "recommended": item.recommended, "sha256": item.output_sha256,
             "bytes": item.output_bytes, "published_at": item.published_at, "revision": item.revision}
    value["app_layout"] = item.app_layout
    if (item.report or {}).get("enterprise_packages"):
        value["packages"] = item.report["enterprise_packages"]
    if admin:
        value.update(stage=item.stage, error=item.error, created_at=item.created_at,
                     source_sha256=item.source_sha256, source_bytes=item.source_bytes, connection=item.snapshot)
    return value


class Releases:
    def __init__(self, settings, database):
        self.settings, self.database = settings, database
        self.root = settings.data_dir / "releases"
        self.root.mkdir(parents=True, exist_ok=True)

    def directory(self, release_id):
        if not re.fullmatch(r"[a-f0-9]{32}", release_id):
            raise PlatformError("not_found", "发布记录不存在。", 404)
        directory = self.root / release_id
        directory.mkdir(exist_ok=True)
        return directory

    def _test_signature(self, item, expires):
        key = hashlib.sha256(("cowork-release-test-download-v1:" + self.settings.encryption_key).encode()).digest()
        value = f"v1:{item.id}:{item.revision}:{item.generation}:{item.output_sha256}:{expires}"
        return hmac.digest(key, value.encode(), "sha256").hex()

    def test_package(self, db, release_id, *, query=None):
        unavailable = PlatformError("test_unavailable", "测试链接无效或已失效，请联系管理员重新生成。", 404)
        item = db.get(ClientRelease, release_id)
        if not item or item.state != "ready" or item.app_layout != "electron":
            raise unavailable
        if query is not None:
            expires, signature = query.get("exp", ""), query.get("sig", "")
            if (len(query.multi_items()) != 2 or not re.fullmatch(r"[0-9]{10}", expires)
                    or not re.fullmatch(r"[0-9a-f]{64}", signature)
                    or not hmac.compare_digest(signature, self._test_signature(item, expires))):
                raise unavailable
            if int(expires) <= time.time():
                raise PlatformError("test_expired", "测试下载链接已过期，请联系管理员重新生成。", 410)
        path = self.download_path(item)
        if (not path.is_file() or not item.output_bytes or path.stat().st_size != item.output_bytes
                or not re.fullmatch(r"[0-9a-f]{64}", item.output_sha256)):
            raise PlatformError("release_file_missing", "发布文件不完整，请联系管理员。", 503)
        filename = f"cowork-desktop-v{item.app_version}-windows-x64-test-{item.id[:8]}.zip"
        return item, path, filename

    def create_test_link(self, release_id, actor):
        with self.database.transaction() as db:
            item, _, filename = self.test_package(db, release_id)
            expires = int(time.time()) + 86400
            signature = self._test_signature(item, expires)
            self.database.audit(db, "release.test_link", member_id=actor, target=item.id)
            return {"url": f"{self.settings.public_url}/api/v1/client-releases/{item.id}/test-download?exp={expires}&sig={signature}",
                    "expires_at": expires, "filename": filename, "sha256": item.output_sha256, "bytes": item.output_bytes}

    async def github_candidate(self, actor):
        """Discovery is bounded; the ZIP URL is pinned to the discovered release tag."""
        try:
            async with httpx.AsyncClient(timeout=20, follow_redirects=True) as client:
                async with client.stream("GET", GITHUB_RELEASES + "/latest/download/" + bundle.MANIFEST,
                                         headers={"Cache-Control": "no-cache", "User-Agent": "cowork-enterprise-importer"}) as response:
                    response.raise_for_status()
                    content = bytearray()
                    async for block in response.aiter_bytes():
                        content.extend(block)
                        if len(content) > 1024 * 1024:
                            raise PlatformError("invalid_manifest", "GitHub 更新清单过大。")
                manifest = json.loads(content)
            if not isinstance(manifest, dict) or "schema_version" not in manifest:
                raise PlatformError("invalid_manifest", "GitHub 缺少有效的新版工作台更新清单。")
            report = normalize_report(manifest)
            if report["zip_bytes"] > self.settings.max_archive_bytes:
                raise PlatformError("archive_too_large", "GitHub 安装包超过中心允许的大小。")
        except (httpx.HTTPError, ValueError) as exc:
            log.warning("github_manifest_failed error=%s", type(exc).__name__)
            raise PlatformError("github_unavailable", "无法读取 GitHub 新版工作台清单，请重试或上传本地 ZIP 和清单。", 502) from None
        item = self.create({"app_version": report["app_version"], "app_layout": "electron", "notes": manifest.get("notes", "")}, actor)
        with self.database.transaction() as db:
            record = db.get(ClientRelease, item["id"])
            record.report, record.stage = report, "import_pending"
            record.generation = uid()
            item["generation"] = record.generation
        return item, manifest

    async def import_github(self, release_id, manifest, actor, generation):
        full = manifest["packages"]["full"] if manifest.get("schema_version") == 2 else manifest
        url = GITHUB_RELEASES + f"/download/v{manifest['version']}/{full['filename']}"
        try:
            # Discovery already normalized and persisted this report. Keep the
            # upload's state/generation checks without repeating manifest parsing.
            with self.database.transaction() as db:
                record = db.get(ClientRelease, release_id)
                if not record or record.generation != generation:
                    raise PlatformError("cancelled", "GitHub 导入已取消。", 409)
                report = record.report
            async with httpx.AsyncClient(timeout=30, follow_redirects=True) as client:
                async with client.stream("GET", url, headers={"User-Agent": "cowork-enterprise-importer"}) as response:
                    response.raise_for_status()
                    async def blocks():
                        async for block in response.aiter_bytes(1024 * 1024):
                            with self.database.transaction() as db:
                                record = db.get(ClientRelease, release_id)
                                if not record or record.stage != "receive" or record.generation != generation:
                                    raise PlatformError("cancelled", "GitHub 导入已取消。", 409)
                            yield block
                    await self._upload(release_id, blocks(), report, actor, expected_stage="import_pending", expected_generation=generation)
            generation = self.prepare(release_id, actor, expected_generation=generation)
            import asyncio
            await asyncio.to_thread(self.process, release_id, generation)
            log.info("github_import_finished release=%s version=%s", release_id, manifest["version"])
        except Exception as exc:
            log.exception("github_import_failed release=%s", release_id)
            with self.database.transaction() as db:
                record = db.get(ClientRelease, release_id)
                if record and record.generation == generation and record.stage != "cancelled":
                    record.state = "failed"
                    record.stage = "import_failed"
                    record.error = exc.message if isinstance(exc, PlatformError) else "从 GitHub 导入失败，请重试导入或上传本地安装包。"
                    self.database.audit(db, "release.import_failed", member_id=actor, target=release_id, outcome="failed")

    def create(self, payload, actor):
        version = payload.get("app_version", "")
        if (not isinstance(version, str) or not re.fullmatch(r"\d+\.\d+\.\d+", version) or payload.get("arch", "x64") != "x64"
                or payload.get("target_os", "windows") != "windows" or payload.get("app_layout", "electron") != "electron"):
            raise PlatformError("invalid_release", "请填写三段版本号；企业中心仅支持 Windows x64 Electron 工作台。")
        notes = str(payload.get("notes", ""))
        if len(notes) > 20000:
            raise PlatformError("invalid_release", "更新说明过长。")
        with self.database.transaction() as db:
            item = ClientRelease(app_version=version, notes=notes, created_by=actor)
            db.add(item)
            db.flush()
            self.database.audit(db, "release.created", member_id=actor, target=item.id)
            result = public_release(item, admin=True)
        return result

    def check_archive_size(self, size):
        if type(size) is not int or size < 0:
            raise PlatformError("incompatible_report", "请核对客户端 ZIP 的文件大小。")
        if size > self.settings.max_archive_bytes:
            limit = self.settings.max_archive_bytes // (1024 * 1024)
            raise PlatformError("archive_too_large", f"客户端 ZIP 超过上传上限（{limit} MiB）。", 413)

    async def upload(self, release_id, stream, report, actor, *, expected_stage=None, expected_generation=None):
        return await self._upload(release_id, stream, normalize_report(report), actor,
                                  expected_stage=expected_stage, expected_generation=expected_generation)

    async def _upload(self, release_id, stream, report, actor, *, expected_stage=None, expected_generation=None):
        required = {"app_version", "zip_sha256", "zip_bytes", "supported_connection_schemas", "supported_platform_api_versions"}
        if not isinstance(report, dict) or not required <= set(report):
            raise PlatformError("incompatible_report", "检查报告缺少版本、摘要、大小或兼容性字段。")
        self.check_archive_size(report["zip_bytes"])
        for key in ("supported_connection_schemas", "supported_platform_api_versions"):
            if not isinstance(report[key], list) or not report[key] or any(type(v) is not int for v in report[key]) or 1 not in report[key]:
                raise PlatformError("incompatible_report", "需要支持企业连接 v1 与中心 API v1 的标准包。")
        directory = self.directory(release_id)
        generation = expected_generation or uid()
        with self.database.transaction() as db:
            item = db.scalar(select(ClientRelease).where(ClientRelease.id == release_id).with_for_update())
            if not item:
                raise PlatformError("not_found", "发布记录不存在。", 404)
            if item.app_layout != "electron":
                raise PlatformError("retired_release", "旧版客户端已停止分发，请新建 Electron 发布。", 410)
            if (expected_stage and item.stage != expected_stage) or (expected_generation and item.generation != expected_generation):
                raise PlatformError("cancelled", "导入已取消或发布记录已变化。", 409)
            if item.state not in {"draft", "failed"} or (item.stage == "receive" and item.state != "failed"):
                raise PlatformError("release_busy", "当前记录不可上传，请等待处理完成或新建记录。", 409)
            if report["app_version"] != item.app_version:
                raise PlatformError("version_mismatch", "报告版本与发布记录不一致。")
            if report.get("app_layout") != item.app_layout:
                raise PlatformError("layout_mismatch", "安装包清单与发布记录的客户端结构不一致。")
            item.stage, item.generation, item.error = "receive", generation, ""
            item.revision += 1
        temporary = directory / (generation + ".upload")
        count, hasher = 0, hashlib.sha256()
        try:
            with temporary.open("xb") as handle:
                async for block in stream:
                    count += len(block)
                    self.check_archive_size(count)
                    hasher.update(block)
                    handle.write(block)
            if count != report["zip_bytes"] or hasher.hexdigest() != str(report["zip_sha256"]).lower():
                raise PlatformError("checksum_mismatch", "实际文件大小或 SHA-256 与报告不符。")
            source = directory / (hasher.hexdigest() + ".source.zip")
            temporary.replace(source)
            with self.database.transaction() as db:
                item = db.get(ClientRelease, release_id)
                if item.generation != generation or item.stage != "receive":
                    raise PlatformError("release_changed", "上传对应的发布状态已变化。", 409)
                item.source_sha256, item.source_bytes, item.report = hasher.hexdigest(), count, report
                item.stage, item.state = "received", "draft"
                self.database.audit(db, "release.uploaded", member_id=actor, target=release_id)
            return {"state": "draft", "stage": "received"}
        except BaseException:
            with self.database.transaction() as db:
                item = db.get(ClientRelease, release_id)
                if item and item.generation == generation:
                    item.stage, item.state, item.error = "receive", "failed", "上传中断或文件检查失败，请重新上传。"
                    self.database.audit(db, "release.upload_failed", member_id=actor, target=release_id, outcome="receive_failed")
            raise
        finally:
            temporary.unlink(missing_ok=True)

    def prepare(self, release_id, actor, *, expected_generation=None):
        with self.database.transaction() as db:
            item = db.scalar(select(ClientRelease).where(ClientRelease.id == release_id).with_for_update())
            if expected_generation and (not item or item.generation != expected_generation or item.stage != "received"):
                raise PlatformError("cancelled", "导入已取消或发布记录已变化。", 409)
            if not item or item.state not in {"draft", "failed"} or not item.source_sha256 or item.stage == "receive":
                raise PlatformError("release_not_ready", "请先完整上传标准包和报告。", 409)
            if item.app_layout != "electron":
                raise PlatformError("retired_release", "旧版客户端已停止分发。", 410)
            source_path = self.directory(release_id) / (item.source_sha256 + ".source.zip")
            if not source_path.is_file():
                raise PlatformError("source_missing", "完整源文件不存在，请重新上传。", 409)
            platform = db.get(Platform, 1)
            item.snapshot = validate_connection({"schema_version": 1, "config_version": platform.config_version,
                                                 "platform_id": platform.platform_id, "platform_name": platform.name,
                                                 "platform_url": platform.public_url, "distribution_channel": "enterprise"},
                                                development=self.settings.development)
            item.brand_snapshot = branding.describe(branding.published(db, lock=True))
            item.state, item.stage, item.error = "processing", "validate", ""
            item.revision += 1
            generation = uid()
            # A distinct operation generation invalidates cancelled worker callbacks.
            item.generation = generation
            self.database.audit(db, "release.prepare", member_id=actor, target=release_id)
        return generation

    def stage(self, release_id, generation, name):
        with self.database.transaction() as db:
            changed = db.execute(update(ClientRelease).where(ClientRelease.id == release_id,
                ClientRelease.generation == generation, ClientRelease.state == "processing").values(stage=name)).rowcount
            if not changed:
                raise PlatformError("cancelled", "处理已取消。", 409)

    def process(self, release_id, generation):
        directory = self.directory(release_id)
        candidate = directory / (generation + ".candidate.zip")
        try:
            with self.database.transaction() as db:
                item = db.get(ClientRelease, release_id)
                if not item or item.generation != generation or item.state != "processing":
                    return
                brand = {**item.brand_snapshot, "platform_id": item.snapshot["platform_id"],
                         "platform_url": item.snapshot["platform_url"], "schema_version": 1}
                additions = {"enterprise_brand.json": encode(brand).encode("utf-8")}
                for digest in set(brand["images"].values()):
                    asset = db.get(BrandImage, digest)
                    if asset is None or hashlib.sha256(asset.png).hexdigest() != digest:
                        raise PlatformError("brand_asset_missing", "品牌快照图片缺失或已损坏。")
                    additions[f"enterprise-brand/{digest}.png"] = asset.png
                snapshot, expected_sha, expected_bytes = item.snapshot, item.source_sha256, item.source_bytes
                layout, version, report = item.app_layout, item.app_version, dict(item.report)
            source_path = directory / (expected_sha + ".source.zip")
            if source_path.stat().st_size != expected_bytes or sha256(source_path) != expected_sha:
                raise PlatformError("checksum_mismatch", "完整源文件摘要复核失败，请重新上传。")
            with zipfile.ZipFile(source_path) as source:
                packed = bundle.ROOT + bundle.INDEX in source.namelist()
            if packed:
                additions[CONNECTION_FILE] = encode(snapshot).encode("utf-8")
                report["enterprise_packages"] = self._package_bundles(
                    source_path, candidate, release_id, generation, version, additions, report)
            else:
                if report.get("packages"):
                    raise PlatformError("incompatible_report", "新版清单与标准包结构不一致。")
                self._package_flat(source_path, candidate, release_id, generation, version, layout, additions, snapshot)
            result_hash, result_bytes = sha256(candidate), candidate.stat().st_size
            self.stage(release_id, generation, "ready")
            final = directory / (generation + ".enterprise.zip")
            candidate.replace(final)
            with self.database.transaction() as db:
                changed = db.execute(update(ClientRelease).where(ClientRelease.id == release_id,
                    ClientRelease.generation == generation, ClientRelease.state == "processing")
                    .values(state="ready", stage="ready", output_sha256=result_hash, output_bytes=result_bytes, report=report)).rowcount
                if not changed:
                    final.unlink(missing_ok=True)
                    (directory / (generation + ".incremental.zip")).unlink(missing_ok=True)
                    return
                self.database.audit(db, "release.ready", target=release_id)
        except Exception as exc:
            (directory / (generation + ".incremental.zip")).unlink(missing_ok=True)
            reason = exc.message if isinstance(exc, PlatformError) else "校验或封装失败，请检查源文件与服务器存储。"
            with self.database.transaction() as db:
                db.execute(update(ClientRelease).where(ClientRelease.id == release_id,
                    ClientRelease.generation == generation, ClientRelease.state == "processing")
                    .values(state="failed", error=reason))
                self.database.audit(db, "release.prepare_failed", target=release_id, outcome=type(exc).__name__[:80])
            log.warning("release.failed release=%s reason=%s", release_id, type(exc).__name__)
        finally:
            candidate.unlink(missing_ok=True)

    def _package_flat(self, source_path, candidate, release_id, generation, version, layout, additions, snapshot):
        expected_files = {}
        original_inventory = None
        with zipfile.ZipFile(source_path) as source:
            files = inspect_archive(source, self.settings, layout=layout, version=version)
            root = files["desktop-release.json"].filename.partition("/")[0]
            self.stage(release_id, generation, "package")
            with zipfile.ZipFile(candidate, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as output:
                for index, (name, info) in enumerate(files.items()):
                    if index % 100 == 0:
                        self.stage(release_id, generation, "package")
                    if name == "desktop-files.json":
                        if info.file_size > 16 * 1024 * 1024:
                            raise PlatformError("invalid_inventory", "文件清单超过大小限制。")
                        original_inventory = json.loads(source.read(info))
                        continue
                    hasher = hashlib.sha256()
                    with source.open(info) as reader, output.open(info, "w", force_zip64=True) as writer:
                        for block in iter(lambda: reader.read(1024 * 1024), b""):
                            hasher.update(block)
                            writer.write(block)
                    expected_files[name] = {"size": info.file_size, "sha256": hasher.hexdigest()}
                if "desktop-files.json" in files and (
                    not isinstance(original_inventory, dict) or original_inventory.get("schema_version") != 1
                    or original_inventory.get("files") != expected_files
                ):
                    raise PlatformError("invalid_inventory", "标准安装包清单与文件内容不一致。")
                for name, data in additions.items():
                    expected_files[name] = {"size": len(data), "sha256": hashlib.sha256(data).hexdigest()}
                additions["desktop-files.json"] = encode({"schema_version": 1, "files": expected_files}).encode("utf-8")
                if len(additions["desktop-files.json"]) > 16 * 1024 * 1024:
                    raise PlatformError("invalid_inventory", "企业包文件清单超过更新器上限。")
                additions[CONNECTION_FILE] = encode(snapshot).encode("utf-8")
                for name, data in additions.items():
                    output.writestr(root + "/" + name, data)
                    expected_files[name] = {"size": len(data), "sha256": hashlib.sha256(data).hexdigest()}
        self.stage(release_id, generation, "recheck")
        with zipfile.ZipFile(candidate) as output:
            files = inspect_archive(output, self.settings, enterprise=True, layout=layout, version=version)
            if set(files) != set(expected_files):
                raise PlatformError("output_changed", "封装结果的文件集合不一致。")
            for name, expected in expected_files.items():
                hasher = hashlib.sha256()
                with output.open(files[name]) as reader:
                    for block in iter(lambda: reader.read(1024 * 1024), b""):
                        hasher.update(block)
                if hasher.hexdigest() != expected["sha256"] or files[name].file_size != expected["size"]:
                    raise PlatformError("output_changed", "封装改变了标准文件内容。")

    def _package_bundles(self, source_path, candidate, release_id, generation, version, additions, report):
        packages = {}
        self.stage(release_id, generation, "package")
        with zipfile.ZipFile(source_path) as archive:
            source = bundle.Bundle(archive)
            inventory = source.inventory
            if (source.kind != "full" or source.identity["version"] != version
                    or not DESKTOP_REQUIRED_FILES <= inventory.keys()
                    or sum(row["size"] for row in inventory.values()) > self.settings.max_unpacked_bytes):
                raise PlatformError("incompatible_archive", "请选择对应版本的标准完整包。")
            if any(bundle.is_brand(name) for name in inventory):
                raise PlatformError("already_enterprise", "请上传不含企业配置的标准安装包。")
            self._inspect_blocks(source, candidate.parent, release_id, generation)
            kinds = ["full", "incremental"] if source.index["delta"] else ["full"]
            if set(report.get("packages", {})) != set(kinds):
                raise PlatformError("incompatible_report", "标准包与清单列出的发行包不一致。")
            for kind in kinds:
                incremental = kind == "incremental"
                path = candidate if not incremental else candidate.parent / (generation + ".incremental.zip")
                self.stage(release_id, generation, "package")
                bundle.rewrite(archive, path, incremental=incremental, additions=additions)
                self.stage(release_id, generation, "recheck")
                with zipfile.ZipFile(path) as output:
                    branded = bundle.Bundle(output)
                    expected = bundle.reduced(source.index) if incremental else source.index
                    if (branded.index != expected or branded.direct != {**source.direct, **additions}
                            or any(bundle.sha(branded.read(key, bundle.MAX_GROUP + bundle.MIB)) != row[0]
                                   for key, row in expected["groups"].items())):
                        raise PlatformError("output_changed", "封装改变了程序文件或品牌配置。")
                entry = packages[kind] = {"filename": bundle.filename(version, kind),
                                           "size": path.stat().st_size, "sha256": sha256(path)}
                if incremental:
                    entry.update(minimum_version=bundle.FIRST, baseline_id=source.index["baseline_id"])
                    if report["packages"][kind].get("baseline_id") != entry["baseline_id"]:
                        raise PlatformError("invalid_inventory", "标准增量包与完整包的数据块清单不一致。")
        return packages

    def _inspect_blocks(self, source, folder, release_id, generation):
        # Inspect raw bytes in one anonymous file. No uploaded paths are written or executed.
        config = "resources/service/_internal/config.json"
        capability = "resources/service/_internal/enterprise_capabilities.json"
        if capability not in source.inventory:
            raise PlatformError("incompatible_archive", "缺少企业接入能力声明。")
        with tempfile.TemporaryFile(dir=folder) as cache:
            offsets = source._load(cache, lambda: self.stage(release_id, generation, "validate"), lambda *_: None)
            for name, row in source.index["files"].items():
                if name != config and (set(name.casefold().split("/")) & FORBIDDEN_ROOTS
                                       or PurePosixPath(name).name.casefold() in FORBIDDEN_FILES):
                    raise PlatformError("private_archive", "标准包包含用户数据或本机配置。")
                if len(row) == 2:
                    continue
                size, hasher, small = 0, hashlib.sha256(), bytearray()
                for ref in row[2]:
                    offset, length = offsets[ref.removeprefix("-")]
                    size += length
                    if size > row[0]:
                        raise PlatformError("invalid_inventory", "程序文件大小与索引不符。")
                    cache.seek(offset)
                    data = cache.read(length)
                    hasher.update(data)
                    if name in (config, capability):
                        if size > MAX_DEFAULT_CONFIG_BYTES:
                            raise PlatformError("invalid_inventory", "程序配置过大。")
                        small.extend(data)
                if size != row[0] or hasher.hexdigest() != row[1]:
                    raise PlatformError("invalid_inventory", "程序文件与索引不符。")
                if name == config:
                    validate_default_config(small)
                if name == capability and json.loads(small) != {
                        "supported_connection_schemas": [1], "supported_platform_api_versions": [1]}:
                    raise PlatformError("incompatible_archive", "企业接入能力不兼容。")
            for _, size, refs in source.index["inner"]:
                if sum(offsets[d][1] for d in refs) != size:
                    raise PlatformError("invalid_inventory", "内置引擎文件与索引不符。")

    def cancel(self, release_id, actor):
        with self.database.transaction() as db:
            receiving = db.get(ClientRelease, release_id)
            if receiving and receiving.stage in {"receive", "import_pending"}:
                receiving.generation = uid()
                receiving.stage, receiving.state, receiving.error = "cancelled", "draft", "上次导入已取消。"
                self.database.audit(db, "release.cancelled", member_id=actor, target=release_id)
                return {"state": "draft"}
            changed = db.execute(update(ClientRelease).where(ClientRelease.id == release_id,
                ClientRelease.state == "processing").values(state="draft", stage="cancelled", error="上次处理已取消。")).rowcount
            if not changed:
                raise PlatformError("not_processing", "此发布记录当前未在处理。", 409)
            self.database.audit(db, "release.cancelled", member_id=actor, target=release_id)
        return {"state": "draft"}

    def mutate(self, release_id, action, payload, actor):
        operation_id = payload.get("operation_id", "")
        if not re.fullmatch(r"[A-Za-z0-9_-]{16,128}", operation_id):
            raise PlatformError("invalid_operation", "缺少稳定操作标识。")
        request_hash = digest(encode([release_id, action, payload]))
        with self.database.transaction() as db:
            platform = db.scalar(select(Platform).where(Platform.id == 1).with_for_update())
            old = db.get(Operation, operation_id)
            if old:
                if old.member_id != actor or old.request_hash != request_hash:
                    raise PlatformError("operation_conflict", "同一操作标识不能用于不同请求。", 409)
                return old.result
            if payload.get("catalog_revision") != platform.catalog_revision:
                raise PlatformError("catalog_conflict", "发布目录已变化，请刷新后核对。", 409)
            item = db.scalar(select(ClientRelease).where(ClientRelease.id == release_id).with_for_update())
            if not item:
                raise PlatformError("not_found", "发布记录不存在。", 404)
            if item.app_layout != "electron":
                raise PlatformError("retired_release", "旧版客户端已停止分发。", 410)
            target = (ClientRelease.target_os == item.target_os, ClientRelease.arch == item.arch, ClientRelease.app_layout == item.app_layout)
            if action in {"delete", "restore"}:
                if payload.get("revision") != item.revision:
                    raise PlatformError("release_changed", "发布记录已变化，请刷新后核对。", 409)
                if action == "delete":
                    if item.state == "published" or item.recommended:
                        raise PlatformError("release_published", "请先撤下已发布版本，再删除记录。", 409)
                    if item.state == "processing" or (item.stage in {"receive", "import_pending"} and item.state != "failed"):
                        raise PlatformError("release_busy", "正在上传或生成安装包，请先取消或等待完成。", 409)
                    if item.state not in {"draft", "failed", "ready", "withdrawn"}:
                        raise PlatformError("release_deleted", "此记录已删除，请刷新列表。", 409)
                    item.stage, item.state = "deleted:" + item.state, "deleted"
                else:
                    previous = item.stage.removeprefix("deleted:")
                    if item.state != "deleted" or previous not in {"draft", "failed", "ready", "withdrawn"}:
                        raise PlatformError("not_deleted", "只能恢复已删除的发布记录。", 409)
                    item.state, item.stage = previous, ""
                item.recommended = False
            elif action == "publish":
                if (item.state != "ready" or not self.download_path(item).is_file()
                        or ("incremental" in (item.report or {}).get("enterprise_packages", {})
                            and not self.download_path(item, "incremental").is_file())):
                    raise PlatformError("not_publishable", "最终包尚未就绪。", 409)
                item.state, item.published_at = "published", time.time()
                if payload.get("recommended"):
                    db.execute(update(ClientRelease).where(*target).values(recommended=False))
                    item.recommended = True
            elif action == "recommend":
                if item.state != "published":
                    raise PlatformError("not_published", "只能推荐已发布版本。", 409)
                db.execute(update(ClientRelease).where(*target).values(recommended=False))
                item.recommended = True
            elif action == "withdraw":
                if item.state != "published":
                    raise PlatformError("not_published", "只能撤下已发布版本。", 409)
                reason = str(payload.get("reason", "")).strip()
                if not reason or len(reason) > 1000:
                    raise PlatformError("reason_required", "请填写撤下原因。")
                if item.recommended:
                    if "replacement_id" not in payload:
                        raise PlatformError("replacement_required", "请明确选择替代版本或清空推荐。")
                    replacement_id = payload["replacement_id"]
                    if replacement_id:
                        replacement = db.get(ClientRelease, replacement_id)
                        if (not replacement or replacement.id == item.id or replacement.state != "published"
                                or (replacement.target_os, replacement.arch, replacement.app_layout) != (item.target_os, item.arch, item.app_layout)):
                            raise PlatformError("invalid_replacement", "替代版本必须是同系统架构的另一已发布版本。")
                        replacement.recommended = True
                item.state, item.recommended, item.error = "withdrawn", False, reason
            else:
                raise PlatformError("invalid_operation", "发布操作无效。")
            platform.catalog_revision += 1
            item.revision += 1
            db.flush()
            result = {"release": public_release(item, admin=True), "catalog_revision": platform.catalog_revision}
            db.add(Operation(id=operation_id, member_id=actor, request_hash=request_hash, result=result))
            self.database.audit(db, "release." + action, member_id=actor, target=release_id)
            log.info("release.mutated release=%s action=%s actor=%s", release_id, action, actor)
            return result

    def download_path(self, item, kind="full"):
        suffix = ".incremental.zip" if kind == "incremental" else ".enterprise.zip"
        return self.directory(item.id) / (item.generation + suffix)
