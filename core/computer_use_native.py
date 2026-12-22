"""A run-owned, serial connection to the pinned DSH CUA protocol 1 helper.

Only host code constructs native requests. No model code, network listener,
persistent application permissions or DSH session is involved.
"""
from __future__ import annotations

import base64
from contextlib import suppress
import ctypes
from ctypes import wintypes
import hashlib
from io import BytesIO
import json
import logging
import os
from pathlib import Path
import queue
import re
import socket
import subprocess
import sys
import threading
import time
import uuid

from PIL import Image

from .computer_use_component import native_executable
from .computer_use_driver import DesktopError, WinApp, _stale, same_window, verify_foreground
from .process_utils import popen_external_program, subprocess_kwargs_no_window

log = logging.getLogger("computer_use.native")
_LIMIT = 32 * 1024 * 1024


def _read(stream, inbox):
    try:
        while True:
            raw = stream.readline(_LIMIT + 2)
            if not raw or len(raw) > _LIMIT + 1 or not raw.endswith(b"\n"):
                break
            frame = json.loads(raw)
            if not isinstance(frame, dict):
                break
            if frame.get("type") != "diagnostic":
                inbox.put_nowait(frame)
    except (OSError, ValueError, queue.Full):
        pass
    finally:
        if not inbox.full():
            inbox.put_nowait(None)


class NativeClient:
    def __init__(self, exe, check):
        self.check = check
        self.proc = self.bridge = self.writer = self.reader = self.socket = None
        self.inbox = queue.Queue(8)
        self.activity_key = str(uuid.uuid4())
        self.closed = False
        self.mac = sys.platform == "darwin"
        try:
            key = hashlib.sha256(exe.read_bytes()).hexdigest()
            if self.mac:
                self._mac(exe, key)
                instance = None
            else:
                instance = self._windows(exe, key)
            threading.Thread(target=_read, args=(self.reader, self.inbox), daemon=True).start()
            config = dict(maxRequestBytes=1024**2, maxResponseBytes=_LIMIT, axTimeoutMs=4000,
                          textEventIntervalMs=0.25, screenshotTimeoutMs=5000, timeoutMs=15000,
                          graceMs=2000, maxClickHoldMs=5000, recentActivityWindowMs=30000,
                          activityReadKey=self.activity_key,
                          inputGap=dict(show=dict(quietForMs=500, maxWaitMs=2000, events="keyboard") if self.mac else "off",
                                        activate=dict(quietForMs=1000, maxWaitMs=4000, events="keyboard"),
                                        useSystemInput=dict(quietForMs=500, maxWaitMs=1000, events="all")))
            if not self.mac:
                config.update(pollIntervalMs=25, maxDiffNotifications=50)
            self._send(dict(type="hello", protocol=1, runtimeKey=key, config=config))
            self._ready(self._receive(self.inbox, 6), key, instance)
            log.info("native.connected platform=%s", sys.platform)
        except Exception:
            self.close()
            raise

    @staticmethod
    def _ready(frame, key, instance=None):
        if (frame.get("type") != "ready" or frame.get("protocol") != 1 or frame.get("runtimeKey") != key
                or (instance is not None and frame.get("instanceId") != instance)):
            raise DesktopError("native_handshake", "原生组件连接校验失败，请修复电脑操作组件。")

    def _windows(self, exe, key):
        launcher = uuid.uuid4().hex
        self.proc = popen_external_program(
            [str(exe), "--serve", "--instance-id", launcher, "--runtime-key", key,
             "--connect-timeout-ms", "10000", "--grace-ms", "2000"],
            cwd=exe.parent, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            **subprocess_kwargs_no_window())
        startup = queue.Queue(2)
        threading.Thread(target=_read, args=(self.proc.stdout, startup), daemon=True).start()
        ready = self._receive(startup, 12)
        self._ready(ready, key)
        endpoint = ready["endpoint"]
        if ready["launcherId"] != launcher or not endpoint.startswith("\\\\.\\pipe\\"):
            raise DesktopError("native_handshake", "原生组件启动信息无效。")
        # A blocking read on a synchronous Windows pipe also blocks writes
        # on that handle. The shipped bridge supplies independent directions.
        self.bridge = popen_external_program(
            [str(exe), "--bridge", "--runtime-key", key, "--connect-timeout-ms", "8000",
             "--grace-ms", "2000"], cwd=exe.parent, stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, **subprocess_kwargs_no_window())
        self.writer, self.reader = self.bridge.stdin, self.bridge.stdout
        return ready["instanceId"]

    def _mac(self, exe, key):
        folder = Path("/tmp") / f"dsh-cua-{os.getuid()}"
        folder.mkdir(mode=0o700, exist_ok=True)
        info = folder.lstat()
        if folder.is_symlink() or not folder.is_dir() or info.st_uid != os.getuid() or info.st_mode & 0o777 != 0o700:
            raise DesktopError("native_directory", "原生组件的本机连接目录权限不正确。")
        self.proc = popen_external_program(
            [str(exe), "--ensure-shared", "--runtime-key", key, "--runtime-directory", str(folder),
             "--startup-timeout-ms", "8000"], cwd=exe.parent, stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        deadline = time.monotonic()+10
        while self.proc.poll() is None and time.monotonic() < deadline:
            self.check()
            time.sleep(.05)
        if self.proc.returncode != 0:
            raise DesktopError("native_start", "无法启动 macOS 电脑操作组件，请检查系统权限。")
        self.socket = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.socket.settimeout(3)
        self.socket.connect(str(folder / (key + ".sock")))
        self.socket.settimeout(None)
        self.reader = self.socket.makefile("rb")
        self.writer = self.socket.makefile("wb")

    def _send(self, frame):
        raw = (json.dumps(frame, ensure_ascii=False, separators=(",", ":")) + "\n").encode()
        if len(raw) > 1024**2:
            raise DesktopError("request_limit", "电脑操作请求过大。")
        self.writer.write(raw)
        self.writer.flush()

    def _receive(self, inbox, seconds):
        until = time.monotonic() + seconds
        while time.monotonic() < until:
            self.check()
            try:
                frame = inbox.get(timeout=.06)
            except queue.Empty:
                continue
            if frame is None:
                raise DesktopError("native_closed", "电脑操作组件连接已结束，请重新获取窗口。")
            return frame
        raise DesktopError("native_timeout", "电脑操作组件响应超时，请检查窗口状态。")

    def request(self, method, **params):
        self.check()
        if self.closed:
            raise DesktopError("native_closed", "电脑操作组件连接已结束，请重新获取窗口。")
        rid = uuid.uuid4().hex
        try:
            self._send(dict(id=rid, method=method, params=params))
            reply = self._receive(self.inbox, 18)
            if reply.get("id") != rid:
                raise DesktopError("native_protocol", "电脑操作返回与当前操作不匹配。")
        except Exception:
            self.close(cancel=rid)
            raise
        if "error" in reply:
            code = reply["error"]["code"]
            log.warning("native.failed method=%s code=%s", method, code)
            if code in {"USER_ACTIVE", "INPUT_GAP_TIMEOUT", "DESKTOP_QUEUE_TIMEOUT"}:
                raise DesktopError("user_active", "用户正在操作电脑，已让出输入，请等待并重新观察。")
            raise DesktopError(code, f"原生组件无法完成 {method}（{code}），请检查应用、系统授权和窗口状态。")
        return reply["result"]

    def close(self, cancel=None):
        if self.closed:
            return
        self.closed = True
        if self.writer:
            try:
                if cancel:
                    self._send(dict(type="cancel", id=cancel))
                if self.mac:
                    self.socket.shutdown(socket.SHUT_RDWR)
                else:
                    self._send(dict(type="close"))
            except OSError:
                pass
        for proc in (self.bridge, self.proc):
            if not proc:
                continue
            if proc.stdin:
                with suppress(OSError):
                    proc.stdin.close()
            try:
                proc.wait(timeout=2.5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=2)
        for file in (self.writer, self.reader, self.socket, getattr(self.proc, "stdout", None)):
            if file:
                with suppress(OSError):
                    file.close()
        log.info("native.disconnected")


def _windows_process(pid):
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.restype = wintypes.HANDLE
    process = kernel.OpenProcess(0x1000, False, pid)
    if not process:
        return None
    handle = wintypes.HANDLE(process)
    try:
        path = ctypes.create_unicode_buffer(32768)
        size = wintypes.DWORD(len(path))
        times = [wintypes.FILETIME() for _ in range(4)]
        if (kernel.QueryFullProcessImageNameW(handle, 0, path, ctypes.byref(size))
                and kernel.GetProcessTimes(handle, *(ctypes.byref(t) for t in times))):
            return path.value, times[0].dwHighDateTime << 32 | times[0].dwLowDateTime
    finally:
        kernel.CloseHandle(handle)
    return None


def _quiet_before_focus(check):
    # WinApp activates windows outside DSH's input-gap policy. Conservatively
    # count both mouse and keyboard activity without recording keystrokes.
    class LastInput(ctypes.Structure):
        _fields_ = [("cbSize", wintypes.UINT), ("dwTime", wintypes.DWORD)]

    info = LastInput(ctypes.sizeof(LastInput), 0)
    deadline = time.monotonic() + 4
    while True:
        check()
        if not ctypes.windll.user32.GetLastInputInfo(ctypes.byref(info)):
            raise DesktopError("input_unavailable", "无法确认桌面空闲状态，请手动切换到目标窗口。")
        if (ctypes.windll.kernel32.GetTickCount() - info.dwTime) & 0xffffffff >= 1000:
            return
        if time.monotonic() >= deadline:
            raise DesktopError("user_active", "检测到用户正在使用电脑，未切换焦点。")
        time.sleep(.08)


def _mac_nodes(snapshot):
    # Only addressable nodes have structured records. Keep the tree order so
    # static labels and query results stay next to their corresponding fields.
    records = {row["elementId"]: row for row in snapshot["elements"]}
    result = []
    for line in snapshot["tree"].splitlines():
        match = re.match(r'^ *- (?:\[(\d+)\] )?(AX\w+)\b', line)
        if not match:
            continue
        index, role = match.groups()
        info = line.partition('"')[0]
        password = "SecureText" in info
        if index is None:
            if password or role not in {"AXStaticText", "AXHeading", "AXLabel", "AXCell", "AXTextField", "AXTextArea"}:
                continue
            texts = []
            for text in re.findall(r' (?:= |description=)?("(?:[^"\\]|\\.)*")', line):
                # Swift's debug string escapes can differ from JSON for control characters.
                try:
                    texts.append(json.loads(text))
                except ValueError:
                    texts.append(text[1:-1])
            if texts:
                result.append(dict(type=role[2:], name=texts[0], value=texts[1] if len(texts) > 1 else None))
            continue
        row = records.get(index)
        if not row or row["role"] != role:
            raise DesktopError("native_protocol", "辅助功能树与控件记录不匹配，请重新观察。")
        x, y, w, h = row.get("bounds") or (0, 0, 0, 0)
        result.append(dict(type=role.removeprefix("AX"), role=role, selector=index,
                           name=row.get("title") or row.get("description") or "",
                           automationId=row.get("identifier"), value=None if password else row.get("value"),
                           isSelected=row.get("selected"), isPassword=password, isEditable=row.get("valueWritable"),
                           isEnabled=row.get("enabled") is not False, focused=" focused" in info,
                           isInvokable=bool({"AXPress", "AXPick"}.intersection(row.get("actions", []))),
                           x=x, y=y, width=w, height=h))
    return result


class DesktopDriver(WinApp):
    """Keep WinApp's structured UIA data and use one native channel for the run."""

    def __init__(self, check, context):
        self.mac = sys.platform == "darwin"
        if not self.mac:
            super().__init__(check, context)
        self.client = NativeClient(native_executable(), check)
        self.apps = {}
        self.bound = {}
        self.begin(check, context)

    def begin(self, check, context):
        self.client.check = self.check = check
        self.context = context
        self.dispatched = False
        self.snapshot = None
        self.truncated = False

    def close(self):
        self.client.close()

    def _app(self, selector):
        if selector not in self.apps:
            self.apps[selector] = self.client.request("getApp", selector=selector)
        return self.apps[selector]

    def find_apps(self, query):
        return self.client.request("findApps", query=query, maxAppMatches=20)

    def launch(self, app):
        # A catalog ID, never a path or command supplied by the model.
        current = self.client.request("getApp", selector=app["id"])
        if current["running"]:
            return False
        self.dispatched = True
        try:
            self.client.request("launchApp", appHandle=current["appHandle"])
        except DesktopError as exc:
            if exc.code == "user_active":
                self.dispatched = False
            raise
        self.apps.clear()
        return True

    def windows(self, pid=None):
        if not self.mac:
            rows = super().windows(pid)
            processes = {}
            for w in rows:
                key = w["processId"]
                if key not in processes:
                    processes[key] = _windows_process(key)
                w["instance"] = processes[key]
            return rows
        rows = []
        for item in self.client.request("listApps"):
            if not item.get("pid") or (pid and pid != item["pid"]):
                continue
            try:
                app = self.client.request("getApp", selector=str(item["pid"]))
                windows = self.client.request("listWindows", appHandle=app["appHandle"])
            except DesktopError as error:
                if error.code not in {"APP_UNAVAILABLE", "STALE_APP"}:
                    raise
                continue
            for w in windows:
                if w.get("cacheOnly"):
                    continue
                label = item.get("name") or w["appName"] or str(item["pid"])
                rows.append(dict(hwnd=int(w["windowId"]), processId=item["pid"], processName=label,
                                 instance=app["appHandle"], title=w["title"] or label,
                                 handle=app["appHandle"], bounds=w["bounds"]))
        return rows

    def verify(self, window):
        found = super().verify(window)
        if window.get("instance") != found.get("instance"):
            _stale()
        return found

    def _target(self, window):
        hwnd = str(window["hwnd"])
        key = (hwnd, window["processId"], window.get("instance"))
        if key not in self.bound:
            if self.mac:
                handle = window["handle"]
            else:
                instance = window.get("instance")
                if not instance:
                    raise DesktopError("inaccessible", "无法核实目标程序身份，请检查窗口权限。")
                handle = self._app(instance[0])["appHandle"]
                admitted = self.client.request("listWindows", appHandle=handle)
                if not any(w["windowId"] == hwnd for w in admitted):
                    raise DesktopError("window_mismatch", "无法核实窗口与应用的关联，请重新选择目标窗口。")
            self.bound[key] = dict(appHandle=handle, windowId=hwnd)
        return self.bound[key]

    def _state(self, window):
        state = self.client.request("getState", **self._target(window), details=True,
                                    maxDepth=25 if self.mac else 1, maxElements=2000 if self.mac else 1)
        if state.get("windowId") != str(window["hwnd"]):
            _stale()
        return state

    def inspect(self, window):
        if not self.mac:
            return super().inspect(window)
        self.snapshot = self._state(window)
        self.truncated = bool(self.snapshot.get("truncated") or self.snapshot.get("hasUnreadableElements"))
        window["isForeground"] = self.snapshot.get("focusedWindowId") == str(window["hwnd"])
        self.mac_elements = _mac_nodes(self.snapshot)
        return self.mac_elements

    def focused(self, window):
        if not self.mac:
            return super().focused(window)
        if not self.snapshot or self.snapshot["windowId"] != str(window["hwnd"]):
            self.inspect(window)
        return next((n for n in self.mac_elements if n.get("focused")), None)

    def watch(self, window):
        self.client.request("takeWindowActivity", readKey=self.client.activity_key)
        if not self.mac:
            self._state(window)

    def check_activity(self, window):
        events = self.client.request("takeWindowActivity", readKey=self.client.activity_key)
        if any(str(event.get("windowId")) == str(window["hwnd"]) for event in events):
            raise DesktopError("user_active", "用户或其他程序操作过这个窗口，已暂停输入，请重新观察。")

    def capture(self, window):
        reply = self.client.request("screenshot", **self._target(window))
        if reply["windowId"] != str(window["hwnd"]):
            _stale()
        bounds = reply["bounds"]
        frame = tuple(bounds[k] for k in ("x", "y", "width", "height"))
        if self.mac:
            frame = tuple(round(v) for v in frame)
        data = base64.b64decode(reply["data"], validate=True)
        with Image.open(BytesIO(data)) as image:
            if image.size != (reply["pixelWidth"], reply["pixelHeight"]) or min(frame[2:]) <= 0:
                _stale()
            if image.size != frame[2:]:
                if not self.mac:
                    _stale()
                # macOS AX uses window points, including on Retina displays.
                out = BytesIO()
                image.resize(frame[2:], Image.Resampling.LANCZOS).save(out, format="PNG")
                data = out.getvalue()
        return frame, data

    def _dispatch(self, method, params):
        self.check()
        self.dispatched = True
        try:
            result = self.client.request(method, **params)
        except DesktopError as error:
            if error.code == "user_active":
                self.dispatched = False
            raise
        if not result.get("dispatched"):
            self.dispatched = False
            raise DesktopError("not_dispatched", "控件不支持该操作，没有发送输入。")
        return result

    def _element(self, window, selector):
        return {**self._target(window), "snapshotId": self.snapshot["snapshotId"], "elementId": selector}

    def _mac_action(self, window, command):
        selector = command[1]
        element = next(n for n in self.mac_elements if n.get("selector") == selector)
        params = self._element(window, selector)
        if command[0] == "set-value":
            return self._dispatch("setValue", {**params, "value": command[2]})
        action = command[-1] if command[0] == "invoke" else command[0]
        if action in {"invoke", "toggle"}:
            return self._dispatch("invoke", params)
        if action == "scroll":
            bounds = window["bounds"]
            x = element["x"] + element["width"]/2 - bounds["x"]
            y = element["y"] + element["height"]/2 - bounds["y"]
            dx, dy = {"up": (0, 3), "down": (0, -3), "left": (3, 0), "right": (-3, 0)}[command[-1]]
            return self._dispatch("scroll", dict(**self._target(window), x=x, y=y, deltaLinesX=dx, deltaLinesY=dy))
        attribute = {"focus":"AXFocused", "select":"AXSelected", "expand":"AXExpanded", "collapse":"AXExpanded"}[action]
        return self._dispatch("performAction", dict(**params, action=f"{element['role']}.{attribute}.Set",
                                                   argument=action != "collapse"))

    def act(self, window, command, points=None, *, background=False):
        target = self._target(window)
        verb = command[0]
        if verb == "show":
            return self._dispatch("show", target)
        if verb == "focus":
            if self.mac and len(command) == 1:
                return self._dispatch("activate", {"appHandle": target["appHandle"]})
            if not self.mac:
                _quiet_before_focus(self.check)
                self.check_activity(window)
                return super().act(window, command)
        if verb == "send-keys":
            self.check_activity(window)
            if self.mac and (not self.snapshot or self.snapshot.get("focusedWindowId") != target["windowId"]):
                raise DesktopError("focus_changed", "应用正在向其他窗口输入，请先聚焦目标并重新观察。")
            if not background and not self.mac:
                verify_foreground(window["hwnd"], [])
            if "--verbatim" in command:
                return self._dispatch("typeText", dict(**target, text=command[1]))
            *modifiers, key = command[1].split("+")
            return self._dispatch("pressKey", dict(**target, key=key, modifiers=modifiers, useSystemInput=not background))
        if verb in {"click", "drag"}:
            info = self.client.request("listWindows", appHandle=target["appHandle"])
            bounds = next((w["bounds"] for w in info if w["windowId"] == target["windowId"]), None)
            if not bounds or not points:
                _stale()
            params = dict(**target, useSystemInput=not background)
            offsets = [(x - bounds["x"], y - bounds["y"]) for x, y in points]
            if any(not (0 <= x < bounds["width"] and 0 <= y < bounds["height"]) for x, y in offsets):
                _stale()
            if verb == "drag":
                (x, y), (tx, ty) = offsets
                params.update(fromX=x, fromY=y, toX=tx, toY=ty, durationMs=400, steps=20)
            else:
                params.update(x=offsets[0][0], y=offsets[0][1], clickCount=2 if "--double" in command else 1,
                              mouseButton="right" if "--right" in command else "left")
            self.check_activity(window)
            if not background and not self.mac:
                verify_foreground(window["hwnd"], points)
            return self._dispatch(verb, params)
        if self.mac:
            return self._mac_action(window, command)
        return super().act(window, command, points)


def mac_permissions(permission):
    if sys.platform != "darwin" or permission not in (None, "accessibility", "screenRecording"):
        raise ValueError("不支持的系统权限。")
    exe = native_executable()
    client = NativeClient(exe, lambda: None)
    try:
        if permission:
            client.request("openPermissionSettings", permission=permission, settingsMessage="请打开系统设置中的隐私与安全性。")
        status = client.request("permissionStatus")
        return {"accessibility":status["accessibility"], "screenRecording":status["screenRecording"],
                "application":(status.get("launchApplication") or {}).get("path") or str(exe.parents[2])}
    finally:
        client.close()
