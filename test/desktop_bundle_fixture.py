"""Tiny portable releases with real v2 recipes and a deterministic embedded ZIP."""
import json
from pathlib import Path
import random
import zipfile

from scripts import desktop_blocks
from web.platform.server import desktop_bundle as fmt


def release(root, version, *, previous=None, edit=False):
    root = Path(root)
    build = root / version
    build.mkdir()
    content = random.Random(2).randbytes(600000)
    files = {
        "cowork-prepare.exe": b"bootstrap",
        fmt.LAUNCHER: b"launcher",
        fmt.IDENTITY: fmt.encode(dict(schema_version=1, app_layout="electron", target="windows-x64",
                                      runtime_exe="cowork-app.exe", version=version)),
        "cowork-app.exe": b"runtime",
        "resources/service/cowork-service.exe": b"service",
        "resources/service/_internal/python_env/python.exe": b"python",
        "resources/service/_internal/enterprise_capabilities.json": fmt.encode({
            "supported_connection_schemas": [1], "supported_platform_api_versions": [1]}),
        "resources/web/editors/dist/terminal.html": b"terminal",
        "resources/app.asar": content[:90000] + b"insertion" + content[90000:] if edit else content,
        fmt.DSH_META: fmt.encode({"fixture": version}),
        "removed.txt" if edit else "original.txt": b"restored on third release",
        "version.txt": version.encode(),
    }
    for name, data in files.items():
        path = build / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    with zipfile.ZipFile(build / fmt.DSH, "w") as inner:
        item = zipfile.ZipInfo("bridge/fixture.js", fmt.FIXED)
        item.create_system = 0
        item.compress_type = zipfile.ZIP_DEFLATED
        inner.writestr(item, version)
    full = root / fmt.filename(version, "full")
    desktop_blocks.write(build, [*files, fmt.DSH], full, version, previous)
    packages = {"full": desktop_blocks.package_info(full, version, "full")}
    with zipfile.ZipFile(full) as archive:
        index = fmt.Bundle(archive).index
        if previous:
            delta = root / fmt.filename(version, "incremental")
            fmt.rewrite(archive, delta, incremental=True)
            packages["incremental"] = desktop_blocks.package_info(delta, version, "incremental", index["baseline_id"])
    metadata = dict(schema_version=2, version=version, app_layout="electron", target_os="windows",
                    arch="x64", packages=packages, notes="本地更新测试")
    (root / fmt.MANIFEST).write_text(json.dumps(metadata), encoding="utf-8")
    return index, metadata
