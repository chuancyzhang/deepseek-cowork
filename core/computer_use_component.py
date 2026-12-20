"""Pinned Windows UI Automation runtime, installed only from the skill settings."""
from __future__ import annotations

import hashlib
import logging
import os
from pathlib import Path
import shutil
import tarfile
import tempfile

from .env_utils import get_app_data_dir
from .platform_capabilities import require_windows_capability
from .process_utils import acquire_process_singleton

log = logging.getLogger("computer_use.component")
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


def status():
    require_windows_capability("电脑操作")
    root = _directory()
    ready = all(_matches(root / name, digest) for name, digest in FILES.items())
    return {"ready": ready, "version": VERSION}


def executable():
    if not status()["ready"]:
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


def prepare(cancelled, progress):
    import requests
    from .desktop_jobs import JobCancelled

    def check():
        if cancelled.is_set():
            raise JobCancelled("已取消准备，原有组件未改变。")

    if status()["ready"]:
        return status()
    root = _directory()
    lock = acquire_process_singleton(root.parent / "prepare.lock")
    if lock is None:
        raise RuntimeError("另一项任务正在准备电脑操作组件，请稍后刷新。")
    try:
        log.info("prepare.start version=%s", VERSION)
        check()
        with tempfile.TemporaryDirectory(dir=root.parent, prefix=".download-") as temp:
            stage = Path(temp)
            archive = stage / "winapp.tgz"
            progress("正在下载微软 WinApp CLI…", progress=0)
            try:
                with requests.get(URL, stream=True, timeout=(10, 30)) as reply, archive.open("wb") as output:
                    reply.raise_for_status()
                    length = int(reply.headers.get("content-length") or 0)
                    last = -1
                    for chunk in reply.iter_content(512 * 1024):
                        check()
                        output.write(chunk)
                        if output.tell() > 160 * 1024 * 1024:
                            raise ValueError("WinApp CLI 下载大小异常，已停止。")
                        percent = min(90, output.tell() * 90 // length) if length else 0
                        if percent >= last + 3:
                            progress("正在下载微软 WinApp CLI…", progress=percent)
                            last = percent
            except requests.RequestException as exc:
                raise RuntimeError("无法下载 WinApp CLI，请检查与 registry.npmjs.org 的连接后重试。") from exc
            progress("正在校验电脑操作组件…", progress=93)
            _unpack(archive, stage)
            check()
            root.mkdir(exist_ok=True)
            # Publish the executable last, never execute directly from staging.
            for name in reversed(FILES):
                os.replace(stage / name, root / name)
        ready = status()
        if not ready["ready"]:
            raise RuntimeError("组件写入后校验失败，请重新准备。")
        log.info("prepare.completed version=%s", VERSION)
        return ready
    finally:
        lock.release()
