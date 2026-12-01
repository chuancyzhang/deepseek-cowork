"""Inspect the files needed by a suspended desktop update and serialize its retirement."""
from contextlib import contextmanager
import ctypes
from ctypes import wintypes
import hashlib
import json
import logging
import os
from pathlib import Path
import re
import stat
import uuid

from core import updater

native_path = updater.platform_runtime.filesystem_path


def same_update_path(left, right):
    if not isinstance(left, (str, Path)) or not os.path.isabs(left):
        return False
    a, b = native_path(left), native_path(right)
    if a == b:
        return True
    try:
        return a.samefile(b)
    except FileNotFoundError:
        # opened.json commonly does not exist yet; its transaction directory does.
        return bool(a.name) and Path(a.name) == Path(b.name) and same_update_path(a.parent, b.parent)


def local_update_file(base, path):
    """Accept redirected roots, but do not follow links within the owned tree."""
    current = native_path(base)
    for part in path.relative_to(base).parts:
        if part == "..":
            raise ValueError("更新路径超出所属目录。")
        current /= part
        try:
            entry = current.lstat()
        except FileNotFoundError:
            continue
        if stat.S_ISLNK(entry.st_mode) or getattr(entry, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError("更新路径包含链接，请核对原目录。")
    return current


def read_active_index(path):
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        return None
    if not isinstance(data, dict) or not isinstance(data.get("root"), str):
        raise ValueError("活动更新索引格式无效。")
    root = Path(data["root"])
    if (not root.is_absolute() or not re.fullmatch(r"[0-9a-f]{32}", root.name)
            or root.parent.name != "transactions" or data.get("id") != root.name):
        raise ValueError("活动更新索引的事务位置无效。")
    return data


def reconcile_active_index(path, install):
    """Called only with the installer mutex and file lease held."""
    try:
        active = read_active_index(path)
        if active:
            root = Path(active["root"])
            for filename in ("config.json", "transaction.json"):
                record = json.loads(local_update_file(root.parent.parent, root / filename).read_text(encoding="utf-8-sig"))
                if not isinstance(record, dict) or record.get("id") != root.name:
                    raise ValueError("活动更新索引与事务不匹配。")
                if filename == "config.json" and not same_update_path(record.get("install_dir"), install):
                    raise ValueError("活动更新属于另一份安装。")
        return active
    except (ValueError, FileNotFoundError, NotADirectoryError) as error:
        saved = path.with_name("active.invalid-" + uuid.uuid4().hex + ".json")
        path.rename(saved)
        logging.getLogger("desktop.updates").info("install_index_quarantined file=%s reason=%s", saved.name, error)
        return None
    except PermissionError as error:
        raise PermissionError("暂时无法读取活动更新记录，请关闭占用程序或检查读取权限后重试。") from error


def recovery_issue(install, directory, config, journal):
    """An empty reason means the launcher can take this transaction."""
    if not config.get("same_volume"):
        return "当前启动器无法独立恢复这笔旧版更新。"
    from core.desktop_update_payload import stage_dir
    try:
        plan_path = Path(config["plan_path"])
        stage = stage_dir(install, plan_path.parent.name)
        if not same_update_path(plan_path, stage / "plan.json"):
            return "更新计划的位置已改变。"
        raw = local_update_file(install, stage / "plan.json").read_bytes()
        if hashlib.sha256(raw).hexdigest() != config["plan_digest"]:
            return "更新计划已损坏。"
        index = local_update_file(install, install / ".cowork-update" / "active.json")
        try:
            active = read_active_index(index)
        except ValueError:
            active = None  # The journal and plan can still be used without the index.
        if active:
            if active.get("id") == directory.name and same_update_path(active.get("root"), directory):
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
                    try:
                        digest = updater._hash_file(local_update_file(install, path))
                    except (FileNotFoundError, NotADirectoryError):
                        continue
                    if digest == expected:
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
