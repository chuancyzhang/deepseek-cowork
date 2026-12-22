"""Pinned UI Automation and DSH CUA helpers. Only settings may install them."""
from __future__ import annotations

import hashlib
import logging
import os
from pathlib import Path
import shutil
import tarfile
import tempfile

from .env_utils import get_app_data_dir
from .platform_capabilities import is_windows, require_desktop_control
from .process_utils import acquire_process_singleton

log = logging.getLogger("computer_use.component")
CUA_VERSION = "0.3.0-rc.4"
_MAC_BUILD = "6fffcde2fce1d9d39b1e81564a053c34c3065540f7ad8e95829cbd8a70d59172"
# Published archive SHA-256, then the digest of the selected native files and licenses.
_CUA = {
    "windows": ("win-x64", "dsh-cua-windows.exe",
                "a0f56725e44c9214d22dfcc72df36de8bbc3b5d3b605e61a4187d2df2ccaa5c1",
                "6a300329269c87617c6c3d2bb6e7280f7d83736c8265adb57f0bdda170301479"),
    "macos": ("darwin-arm64/" + _MAC_BUILD, "DSH Computer Use.app/Contents/MacOS/dsh-cua-native",
              "3b527b14d6a9a3df05cbaedfee02c4ffa0d4a9c26d7befd52aad00e86c30d246",
              "ef17fceb77dda0876772a36b0820b5e807cb7a59301b6b5d58d355b837243153"),
}
VERSION = "0.8.0"
URL = f"https://registry.npmjs.org/@microsoft/winappcli/-/winappcli-{VERSION}.tgz"
ARCHIVE_SHA256 = "e782ffdf353290e169bf72580c53e65ebc0cc67f65f1c9a3745d5bfce0456d57"
# Only the UI commands are used. No npm hooks, DevTools injection or recording.
FILES = {
    "winapp.exe": "2f39de49b8ae37017d1c7b168883834f7a7eb607facc8c1de62ab114454892e7",
    "libSkiaSharp.dll": "a0cca85ef884bbda819db7a532ee93499d282efc2ae0ebe373241476fe66ae40",
    "libHarfBuzzSharp.dll": "9a5ae7eefc92a2d53f9a394a5b77280c9f4482cf9aee65a5aca2d2a775c03d76",
    "LICENSE": "14b8a988ea1a64b73b748dc12552d4b5f1d9cba3da668a485f965a2b98e5bbe8",
}


def _directory():
    return Path(get_app_data_dir()) / "components" / "winapp" / VERSION


def _matches(path, expected):
    if not path.is_file() or path.is_symlink():
        return False
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest() == expected


def _native():
    system = "windows" if is_windows() else "macos"
    return Path(get_app_data_dir()) / "components" / "dsh-cua" / CUA_VERSION / system


def _valid_native(root):
    if not root.is_dir() or root.is_symlink():
        return False
    hashes = {}
    for file in root.rglob("*"):
        if file.is_symlink():
            return False
        if not file.is_file() or file.name == "dsh-cua-windows.log":
            continue
        with file.open("rb") as source:
            hashes[file.relative_to(root).as_posix()] = hashlib.file_digest(source, "sha256").hexdigest()
    return hashlib.sha256(str(sorted(hashes.items())).encode()).hexdigest() == _CUA[_native().name][3]


def native_executable():
    require_desktop_control()
    root = _native()
    exe = root / _CUA[root.name][1]
    if not _valid_native(root) or not os.access(exe, os.X_OK):
        raise RuntimeError("请在电脑操作技能详情中准备或修复原生组件。")
    return exe


def _winapp_ready():
    return all(_matches(_directory() / name, digest) for name, digest in FILES.items())


def status():
    require_desktop_control()
    root = _native()
    ready = _valid_native(root) and os.access(root / _CUA[root.name][1], os.X_OK)
    return {"ready": ready and (not is_windows() or _winapp_ready()), "platform": root.name,
            "version": CUA_VERSION, "winapp": VERSION if is_windows() else ""}


def executable():
    if not _winapp_ready():
        raise RuntimeError("电脑操作组件未就绪或校验失败。请在“能力 → 技能 → 电脑操作”中准备或修复组件。")
    return _directory() / "winapp.exe"


def _unpack(archive, stage):
    if not _matches(archive, ARCHIVE_SHA256):
        raise ValueError("下载的 WinApp CLI 校验失败，请重新准备。")
    with tarfile.open(archive, "r:gz") as package:
        for name, digest in FILES.items():
            member = package.getmember("package/" + ("LICENSE" if name == "LICENSE" else "bin/win-x64/" + name))
            if not member.isfile():
                raise ValueError("WinApp CLI 包内容无效。")
            with package.extractfile(member) as source, (stage / name).open("xb") as dest:
                shutil.copyfileobj(source, dest)
            if not _matches(stage / name, digest):
                raise ValueError(f"WinApp CLI 文件校验失败，{name} 未安装。")


def _extract_native(archive, target, system):
    prefix, _, digest, _ = _CUA[system]
    if not _matches(archive, digest):
        raise ValueError("原生组件下载校验失败，请重新准备。")
    prefix = "package/native/bin/" + prefix + "/"
    with tarfile.open(archive, "r:gz") as package:
        for member in package:
            if member.name == "package/LICENSE":
                name = "LICENSE"
            elif member.name.startswith(prefix) and member.isfile() and not member.name.endswith(".pdb"):
                name = member.name[len(prefix):]
            else:
                continue
            if not member.isfile() or not (target / name).resolve().is_relative_to(target.resolve()):
                raise ValueError("原生组件文件异常。")
            output = target / name
            output.parent.mkdir(exist_ok=True, parents=True)
            with package.extractfile(member) as source, output.open("xb") as out:
                shutil.copyfileobj(source, out)
            if member.mode & 0o111:
                output.chmod(0o755)
    if not _valid_native(target):
        raise ValueError("原生组件解包校验失败。")


def prepare(cancelled, progress):
    import requests
    from .desktop_jobs import JobCancelled

    def check():
        if cancelled.is_set():
            raise JobCancelled("已取消准备，已校验的组件保留。")

    def download(url, name, path, start, end):
        progress("正在下载" + name + "…", progress=start)
        try:
            with requests.get(url, stream=True, timeout=(10, 30)) as reply, path.open("wb") as output:
                reply.raise_for_status()
                length = int(reply.headers.get("content-length") or 0)
                last = start
                for chunk in reply.iter_content(512 * 1024):
                    check()
                    output.write(chunk)
                    if output.tell() > 160 * 1024 * 1024:
                        raise ValueError("组件下载大小异常，已停止。")
                    percent = start + min(end-start, output.tell() * (end-start) // length) if length else start
                    if percent >= last + 3:
                        progress("正在下载" + name + "…", progress=percent)
                        last = percent
        except requests.RequestException as exc:
            raise RuntimeError("无法下载" + name + "，请检查与 registry.npmjs.org 的连接后重试。") from exc

    require_desktop_control()
    root = _native()
    lock = acquire_process_singleton(root.parent / "prepare.lock")
    if lock is None:
        raise RuntimeError("另一项任务正在准备电脑操作组件，请稍后刷新。")
    try:
        log.info("prepare.start version=%s platform=%s", CUA_VERSION, root.name)
        check()
        with tempfile.TemporaryDirectory(dir=root.parent, prefix=".download-") as temp:
            stage = Path(temp)
            if is_windows() and not _winapp_ready():
                download(URL, "微软 WinApp CLI", stage / "winapp.tgz", 0, 75)
                _unpack(stage / "winapp.tgz", stage)
                check()
                _directory().mkdir(parents=True, exist_ok=True)
                for name in reversed(FILES):
                    os.replace(stage / name, _directory() / name)
            if not status()["ready"]:
                package = "dsh-cua-" + root.name
                url = f"https://registry.npmjs.org/@deepseek-ai/{package}/-/{package}-{CUA_VERSION}.tgz"
                download(url, "DSH 原生组件", stage / "native.tgz", 76 if is_windows() else 0, 94)
                progress("正在校验电脑操作组件…", progress=95)
                _extract_native(stage / "native.tgz", stage / "native", root.name)
                check()
                previous = stage / "previous"
                if root.exists():
                    os.replace(root, previous)
                try:
                    os.replace(stage / "native", root)
                except OSError:
                    if previous.exists():
                        os.replace(previous, root)
                    raise
        ready = status()
        if not ready["ready"]:
            raise RuntimeError("组件写入后校验失败，请重新准备。")
        log.info("prepare.completed version=%s", CUA_VERSION)
        return ready
    finally:
        lock.release()
