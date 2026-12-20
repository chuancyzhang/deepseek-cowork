"""Windows-only WinApp UI adapter. All commands are constructed by the host."""
from __future__ import annotations

import ctypes
from ctypes import wintypes
from io import BytesIO
import json
import logging
import os
from pathlib import Path
import subprocess
import tempfile
import time

from PIL import Image

from .computer_use_component import executable
from .process_utils import popen_external_program, subprocess_kwargs_no_window
from .tool_cancellation import stop_tool_process

log = logging.getLogger("computer_use.driver")


class DesktopError(RuntimeError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def _stale():
    raise DesktopError("stale_target", "目标窗口或控件已变化，请重新获取窗口并观察。")


def physical_frame(hwnd):
    # UIA bounds include invisible resize borders. WGC returns the visible DWM frame.
    rect = wintypes.RECT()
    if ctypes.windll.dwmapi.DwmGetWindowAttribute(
        wintypes.HWND(hwnd), 9, ctypes.byref(rect), ctypes.sizeof(rect)
    ) != 0:
        raise DesktopError("frame_unavailable", "无法核实窗口可见边界，请使用控件操作。")
    return rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top


def verify_foreground(hwnd, points):
    user = ctypes.WinDLL("user32", use_last_error=True)
    user.GetForegroundWindow.restype = wintypes.HWND
    user.WindowFromPhysicalPoint.restype = wintypes.HWND
    user.GetAncestor.restype = wintypes.HWND
    if user.GetForegroundWindow() != hwnd:
        raise DesktopError("focus_changed", "目标窗口不在前台，请先聚焦目标窗口再重新观察。")
    if not points:
        return
    # The Python service can be DPI-unaware. Use physical coordinates only on
    # this thread, with a pointer-sized DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2.
    user.SetThreadDpiAwarenessContext.restype = ctypes.c_void_p
    old = user.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))
    if not old:
        raise DesktopError("dpi_unavailable", "无法验证显示缩放，请使用控件操作。")
    try:
        for x, y in points:
            child = user.WindowFromPhysicalPoint(wintypes.POINT(x, y))
            if not child or user.GetAncestor(wintypes.HWND(child), 2) != hwnd:
                raise DesktopError("target_covered", "操作位置已被遮挡，请移开遮挡后重新观察。")
    finally:
        user.SetThreadDpiAwarenessContext(ctypes.c_void_p(old))


def same_window(previous, current):
    return all(previous.get(k) == current.get(k) for k in ("hwnd", "processId", "processName", "className"))


class WinApp:
    def __init__(self, check, context):
        self.exe = executable()
        self.check = check
        self.context = context
        self.dispatched = False

    def call(self, verb, *args, hwnd=None, write=False, guard=None):
        # Place user text after the option terminator. Values like "-v" and
        # "--help" must reach the field verbatim, never alter CLI behavior.
        positional = []
        if verb == "set-value":
            positional, args = args, []
        elif verb == "send-keys":
            positional, args = args[:1], args[1:]
        command = [str(self.exe), "ui", verb, *args]
        if hwnd is not None:
            command.extend(["-w", str(hwnd)])
        command.append("--json")
        if positional:
            command.extend(["--", *positional])
        self.check()
        if guard:
            guard()
        start = time.monotonic()
        proc = popen_external_program(
            command, cwd=self.exe.parent, stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            **subprocess_kwargs_no_window(env={**os.environ, "WINAPP_CLI_TELEMETRY_OPTOUT": "1"}),
        )
        if write:
            self.dispatched = True
        try:
            while True:
                self.check()
                if time.monotonic() - start > 15:
                    raise DesktopError("timeout", "窗口响应超时，请检查是否有弹窗或应用无响应。")
                try:
                    out, err = proc.communicate(timeout=.08)
                    break
                except subprocess.TimeoutExpired:
                    continue
        finally:
            if proc.poll() is None:
                if stop_tool_process(proc, self.context)["status"] == "unknown":
                    log.error("stop_failed pid=%s verb=%s", proc.pid, verb)
            log.info("cli.finish run=%s verb=%s exit=%s ms=%d", self.context.get("run_id"),
                     verb, proc.returncode, (time.monotonic() - start) * 1000)
        self.check()
        if proc.returncode:
            try:
                error = json.loads(err)["error"]
                code = str(error.get("code") or "winapp_error")
            except (ValueError, KeyError, AttributeError, TypeError):
                code = "winapp_error"
            raise DesktopError(code, f"Windows 未能完成 {verb}（{code}），请检查控件是否支持该操作、窗口权限和前台状态。")
        try:
            return json.loads(out)
        except ValueError as exc:
            raise DesktopError("invalid_response", "无法解析 WinApp 返回的数据，请检查或修复组件。") from exc

    def windows(self, pid=None):
        rows = self.call("list-windows", *(["-a", str(pid)] if pid else []))
        if not isinstance(rows, list):
            raise DesktopError("invalid_response", "未能读取窗口列表。")
        return [w for w in rows if w.get("hwnd") and w.get("processId") and w.get("title")]

    def verify(self, window):
        matches = [w for w in self.windows(window["processId"]) if same_window(window, w)]
        if len(matches) != 1:
            _stale()
        return matches[0]

    def inspect(self, window):
        result = self.call("inspect", "--depth", "12", "--hide-offscreen", hwnd=window["hwnd"])
        roots = [w for w in result["windows"] if w["hwnd"] == window["hwnd"]]
        if len(roots) != 1 or roots[0]["title"] != window["title"]:
            _stale()
        return roots[0]["elements"]

    def focused(self, window):
        result = self.call("get-focused", hwnd=window["hwnd"])
        return result.get("element") if result.get("hasFocus") else None

    def capture(self, window):
        hwnd = window["hwnd"]
        frame = physical_frame(hwnd)
        with tempfile.TemporaryDirectory(prefix="cowork-winapp-") as tmp:
            path = Path(tmp) / "window.png"
            info = self.call("screenshot", "-o", str(path), hwnd=hwnd)
            if info.get("hwnd") != hwnd or info.get("processId") != window["processId"] or physical_frame(hwnd) != frame:
                raise DesktopError("ambiguous_capture", "窗口发生变化或存在多个窗口，请重新选择单个窗口。")
            data = path.read_bytes()
        with Image.open(BytesIO(data)) as image:
            if image.size != frame[2:]:
                raise DesktopError("frame_mismatch", "截图尺寸与窗口边界不一致，请还原窗口或使用控件操作。")
        return frame, data

    def verify_points(self, window, capture, points):
        if not capture:
            raise DesktopError("screenshot_required", "坐标操作需要当前观察的窗口截图。")
        frame, data = capture
        if any(type(x) is not int or type(y) is not int or not (0 <= x < frame[2] and 0 <= y < frame[3])
               for x, y in points):
            raise DesktopError("invalid_coordinates", "坐标超出了目标截图。")
        current, fresh = self.capture(window)
        if frame != current:
            _stale()
        with Image.open(BytesIO(data)) as before, Image.open(BytesIO(fresh)) as after:
            for x, y in points:
                region = (max(0, x-24), max(0, y-24), min(frame[2], x+25), min(frame[3], y+25))
                if before.crop(region).tobytes() != after.crop(region).tobytes():
                    _stale()
        return [(frame[0]+x, frame[1]+y) for x, y in points]

    def act(self, window, command, points=None):
        hwnd = window["hwnd"]

        def guard():
            pid = wintypes.DWORD()
            user = ctypes.windll.user32
            user.GetWindowThreadProcessId(wintypes.HWND(hwnd), ctypes.byref(pid))
            if pid.value != window["processId"] or not user.IsWindowEnabled(wintypes.HWND(hwnd)):
                _stale()
            if points is not None:
                verify_foreground(hwnd, points)
            self.check()

        return self.call(*command, hwnd=hwnd, write=True, guard=guard)
