"""Inspect the files needed by a suspended desktop update and serialize its retirement."""
from contextlib import contextmanager
import ctypes
from ctypes import wintypes
import hashlib
import json
from pathlib import Path

from core import updater


def recovery_issue(install, directory, config, journal):
    """An empty reason means the launcher can take this transaction."""
    if not config.get("same_volume"):
        return "当前启动器无法独立恢复这笔旧版更新。"
    from core.desktop_update_payload import stage_dir
    try:
        plan_path = Path(config["plan_path"])
        stage = stage_dir(install, plan_path.parent.name)
        if plan_path != stage / "plan.json" or plan_path.resolve() != plan_path:
            return "更新计划的位置已改变。"
        raw = plan_path.read_bytes()
        if hashlib.sha256(raw).hexdigest() != config["plan_digest"]:
            return "更新计划已损坏。"
        index = install / ".cowork-update" / "active.json"
        if index.is_file():
            active = json.loads(index.read_text(encoding="utf-8-sig"))
            if active.get("id") == directory.name and Path(active.get("root", "")) == directory:
                if active.get("stage_id") != stage.name or active.get("plan_sha256") != config["plan_digest"]:
                    return "旧更新索引与恢复计划不匹配。"
        if journal["phase"] in {"installed", "installed_not_opened"}:
            return ""
        plan = json.loads(raw.decode("utf-8-sig"))
        operations = plan["added"] + plan["modified"] + plan["deleted"]
        cursor = journal["cursor"]
        if plan["format_version"] != 1 or not 0 <= cursor <= len(operations):
            return "更新恢复进度无效。"
        for item in operations[:cursor]:
            expected = item.get("before_sha256")
            if expected:
                relative = updater._normalized_relative_path(item["path"])
                for root in (stage / "backup", install):
                    path = root / relative
                    if path.resolve() == path and path.is_file() and updater._hash_file(path) == expected:
                        break
                else:
                    return "恢复所需的原版文件缺失或已改变。"
    except (FileNotFoundError, NotADirectoryError):
        return "上次更新的恢复文件已丢失。"
    except (KeyError, TypeError, ValueError, updater.UpdaterError):
        return "上次更新的恢复记录已损坏。"
    return ""


@contextmanager
def retirement_lock(install):
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateMutexW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
    kernel.CreateMutexW.restype = wintypes.HANDLE
    kernel.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p,
                                   wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    kernel.CreateFileW.restype = wintypes.HANDLE
    kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel.ReleaseMutex.argtypes = kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    key = hashlib.sha256(str(install).rstrip("\\").lower().encode()).hexdigest().upper()
    handle = kernel.CreateMutexW(None, False, "Local\\CoworkUpdate" + key)
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    owned = False
    lease = None
    busy = "安装器正在运行，请在更新窗口关闭后重试。"
    try:
        status = kernel.WaitForSingleObject(handle, 0)
        if status == 258:
            raise ValueError(busy)
        if status not in (0, 0x80):
            raise ctypes.WinError(ctypes.get_last_error())
        owned = True
        path = updater.platform_runtime.filesystem_path(install / ".cowork-update" / "active.lock")
        # OPEN_EXISTING, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE.
        lease = kernel.CreateFileW(str(path), 0x80000000, 3, None, 3, 0, None)
        if lease == wintypes.HANDLE(-1).value:
            error = ctypes.get_last_error()
            lease = None
            if error in (32, 33):
                raise ValueError(busy)
            if error not in (2, 3):
                raise ctypes.WinError(error)
        yield
    finally:
        if lease:
            kernel.CloseHandle(lease)
        if owned:
            kernel.ReleaseMutex(handle)
        kernel.CloseHandle(handle)
