"""One live Windows observation per authorized conversation run."""
from __future__ import annotations

from collections import Counter
import logging
import os
from pathlib import Path
import re
import threading
import uuid

from .computer_use_driver import DesktopError, WinApp
from .execution_authorization import current_authorization, invocation_authorized
from .platform_capabilities import require_windows_capability
from .process_utils import acquire_process_singleton
from .tool_cancellation import abort_requested
from .tool_images import persist_tool_image_bytes

log = logging.getLogger("computer_use")
_lock = threading.RLock()
_PAGE = 100
_PATTERN = {"invoke", "select", "toggle", "expand", "collapse"}
_CLICK = {"click", "double_click", "right_click"}
_PHYSICAL = _CLICK | {"click_at", "drag", "type", "key"}
_KEYS = re.compile(r"(?:(?:ctrl|shift|alt)\+){0,3}(?:[a-z0-9]|f(?:[1-9]|1[0-2])|left|right|up|down|enter|tab|space|esc|home|end|backspace|delete|pageup|pagedown)")


def _check(valid, reason="参数与当前操作不匹配，请按工具说明提供。"):
    if not valid:
        raise DesktopError("invalid_arguments", reason)


def _token(prefix):
    return prefix + uuid.uuid4().hex[:12]


def approval_summary(auth, name, args):
    session = get_session(auth)
    if name == "computer_windows":
        query = str(args.get("query") or "").strip()
        return f"读取与“{query}”匹配的应用名称和窗口标题。" if query else "读取当前桌面上打开的应用名称和窗口标题。"
    window = session.windows.get(args.get("window_id"))
    if not window:
        raise ValueError("窗口标识已失效，请重新获取窗口。")
    label = f"“{window['title']}”（{window['processName']}）"
    if name == "computer_observe":
        suffix = "并保存窗口截图，将图片提供给当前模型" if args.get("include_screenshot") else ""
        return f"读取{label}的控件和文字{suffix}。"
    state = session.observation
    if not state or state["id"] != args.get("observation_id") or state["window_id"] != args.get("window_id"):
        raise ValueError("观察记录已失效，请重新观察窗口。")
    node = state["elements"].get(args.get("element_id")) or {}
    target = str(node.get("name") or node.get("type") or "")[:100]
    action = args.get("action")
    verb = {"invoke":"按下按钮", "select":"选中", "toggle":"切换", "expand":"展开", "collapse":"收起",
            "click":"点击", "double_click":"双击", "right_click":"右键点击", "focus":"聚焦",
            "scroll":"滚动", "key":"按键", "type":"输入文字", "set_value":"替换内容",
            "drag":"拖动", "click_at":"按坐标点击"}.get(action, "操作")
    if action in {"click_at", "drag"}:
        target = f"({args.get('x')}, {args.get('y')})"
        if action == "drag":
            target += f" → ({args.get('to_x')}, {args.get('to_y')})"
    elif action == "key":
        target = str(args.get("key"))
    prefix = "切到前台后" if action in _PHYSICAL else ""
    suffix = "保存操作后的窗口截图并提供给模型" if action in {"click_at", "drag"} else "读取更新后的窗口"
    return f"在{label}中{prefix}{verb}" + (f"“{target}”" if target else "") + f"，然后{suffix}。"


def _nodes(roots):
    for node in roots:
        yield node
        yield from _nodes(node.get("children") or [])


def _bounds(node):
    return tuple(node.get(k) for k in ("x", "y", "width", "height"))


def _identity(node):
    return tuple(node.get(k) for k in ("type", "className", "automationId", "name", "value",
                                       "isEnabled", "isOffscreen", "toggleState", "expandState",
                                       "isSelected", "isPassword")) + _bounds(node)


def _preview(node):
    fields = ("type", "name", "value", "isEditable", "isEnabled", "isInvokable", "isSelected",
              "toggleState", "expandState", "canScrollHorizontally", "canScrollVertically")
    return {k: str(node[k])[:300] if isinstance(node[k], str) else node[k] for k in fields
            if node.get(k) is not None and not (node.get("isPassword") and k == "value")}


def _selector(node):
    selector = node.get("selector") or ""
    _check(selector and not selector.startswith(("-", "@", "/")) and "\x00" not in selector,
           "该控件没有可安全定位的标识，请重新观察或使用截图。")
    _check(node.get("isEnabled", True) and not node.get("isOffscreen") and not node.get("isPassword"),
           "该控件不可用、不可见或需要用户手动输入。")
    return selector


def _validate_action(args):
    action = args["action"]
    element = args.get("element_id")
    _check(isinstance(action, str) and action in _PHYSICAL | _PATTERN | {"focus", "scroll", "set_value"})
    expected = {"action"}
    if action in _PATTERN | _CLICK | {"scroll", "set_value", "type"} or (action in {"focus", "key"} and element):
        expected.add("element_id")
    expected.update({"key": {"key"}, "set_value": {"text"}, "type": {"text"}, "scroll": {"direction"},
                     "click_at": {"x", "y"}, "drag": {"x", "y", "to_x", "to_y"}}.get(action, set()))
    _check(set(args) == expected, f"{action} 需要参数 {', '.join(sorted(expected))}，请勿附带其他参数。")
    if "element_id" in expected:
        _check(isinstance(element, str) and element, "请指定最新观察中的 element_id。")
    if action == "key":
        _check(isinstance(args["key"], str) and _KEYS.fullmatch(args["key"].lower()), "只支持单个应用内按键或组合键。")
    if action == "scroll":
        _check(args["direction"] in {"up", "down", "left", "right"})
    if action in {"click_at", "drag"}:
        _check(all(type(args[k]) is int and args[k] >= 0 for k in expected - {"action"}), "截图坐标必须是非负整数。")
    if action in {"set_value", "type"}:
        text = args["text"]
        _check(isinstance(text, str) and len(text) <= 6000 and "\x00" not in text,
               "请输入不超过 6000 字符且不含空字符的文本。")


def _compile_action(api, window, state, args):
    action = args["action"]
    element = args.get("element_id")
    selector, target = None, None
    if element:
        target = state["elements"].get(element)
        _check(target, "请使用当前观察返回的 element_id。")
        selector = _selector(target)
        matches = [n for n in _nodes(api.inspect(window)) if n.get("selector") == selector]
        if len(matches) != 1 or _identity(matches[0]) != _identity(target):
            raise DesktopError("stale_target", "操作对象已改变，请重新观察后核对目标。")
    if action in _PATTERN:
        return ["invoke", selector, "--action", action], None
    if action == "focus":
        return ["focus", *([selector] if selector else [])], None
    if action == "scroll":
        return ["scroll", selector, "--direction", args["direction"]], None
    if action == "set_value":
        return ["set-value", selector, args["text"]], None
    if action in {"key", "type"}:
        focus = state["focus"]
        live = api.focused(window)
        if (not focus or not live or _identity(focus) != _identity(live) or live.get("isPassword")
                or (target and _identity(target) != _identity(live))):
            raise DesktopError("focus_changed", "输入焦点已改变。请先聚焦目标控件并重新观察。")
        if action == "type":
            _check(args["text"] and (live.get("isEditable") or live.get("type") in {"Edit", "Document"}))
            return ["send-keys", args["text"], "--verbatim", "--via", "send-input"], []
        return ["send-keys", args["key"].lower(), "--via", "send-input"], []
    if action in _CLICK:
        x, y, w, h = _bounds(target)
        _check(w > 0 and h > 0)
        flag = {"click": [], "right_click": ["--right"], "double_click": ["--double"]}[action]
        return ["click", selector, *flag], [(x+w//2, y+h//2)]
    _check(action in {"click_at", "drag"})
    coords = [(args["x"], args["y"])]
    if action == "drag":
        coords.append((args["to_x"], args["to_y"]))
    points = api.verify_points(window, state["capture"], coords)
    values = [f"{x},{y}" for x, y in points]
    return (["drag", *values] if action == "drag" else ["click", "--at", *values]), points


class ComputerSession:
    def __init__(self):
        self.serial = threading.Lock()
        self.human = self.closed = False
        self.revision = 0
        self.windows = {}
        self.observation = None
        self.lease = None

    def transfer(self, human):
        with _lock:
            if self.closed:
                raise ValueError("电脑操作已结束。")
            if self.human != human:
                self.human = human
                self.revision += 1
                self.observation = None

    def close(self):
        with _lock:
            self.closed = True
            self.revision += 1
        with self.serial:
            self.windows.clear()
            self.observation = None
            if self.lease:
                self.lease.release()
                self.lease = None

    def _observe(self, api, window_id, window, context, *, include_screenshot=False, offset=0, query=""):
        _check(type(offset) is int and offset >= 0 and isinstance(query, str) and type(include_screenshot) is bool)
        if include_screenshot and (not context.get("model_supports_vision")
                                   or context.get("model_api_protocol") not in {"responses", "chat_completions"}):
            raise DesktopError("vision_not_supported", "当前模型或协议不支持接收工具截图，请使用控件信息或切换到支持图片的模型。")
        # A screenshot was explicitly requested. Weak or unresponsive UIA
        # providers should not prevent a window-only visual observation.
        warnings = []
        try:
            roots = api.inspect(window)
            focus = api.focused(window)
        except DesktopError as exc:
            if not include_screenshot or exc.code in {"cancelled", "control_changed", "disabled", "stale_target"}:
                raise
            roots, focus = [], None
            warnings.append(f"控件读取失败（{exc.code}），本次仅提供窗口截图。")
        nodes = list(_nodes(roots))
        counts = Counter(n.get("selector") for n in nodes)
        if query:
            nodes = [n for n in nodes if query.casefold() in str(_preview(n)).casefold()]
        state = {"id": _token("o"), "window_id": window_id, "window": window, "elements": {},
                 "focus": focus, "capture": None}
        result = {"window_id": window_id, "title": window["title"], "observation_id": state["id"],
                  "foreground": bool(window.get("isForeground")), "elements": []}
        for i, node in enumerate(nodes[offset:offset+_PAGE], start=offset+1):
            entry = _preview(node)
            if node.get("selector") and counts[node["selector"]] == 1 and not node.get("isPassword"):
                ref = "e" + str(i)
                entry["element_id"] = ref
                state["elements"][ref] = node
                if focus and _identity(focus) == _identity(node):
                    entry["focused"] = True
            result["elements"].append(entry)
        if offset + _PAGE < len(nodes):
            result["next_offset"] = offset + _PAGE
        if include_screenshot:
            frame, raw = state["capture"] = api.capture(window)
            part = persist_tool_image_bytes(raw, context["config_manager"].get_chat_history_dir(),
                                            context["session_id"], name="window.png", detail="high")
            result.update(content_parts=[part], screenshot_size=list(frame[2:]))
        if warnings:
            result["warnings"] = warnings
        with _lock:
            api.check()
            self.windows[window_id] = window
            self.observation = state
        return result

    def execute(self, api, name, context, args):
        state, self.observation = self.observation, None
        if name == "computer_windows":
            query = args.pop("query", "")
            _check(not args and isinstance(query, str))
            query = query.casefold().strip()
            rows = [w for w in api.windows() if query in (w["processName"] + " " + w["title"]).casefold()]
            self.windows = {_token("w"): w for w in rows[:50]}
            return {"windows": [{"window_id": k, "app": w["processName"], "title": w["title"][:250],
                                 "foreground": bool(w.get("isForeground"))} for k, w in self.windows.items()],
                    "truncated": len(rows) > 50}
        window_id = args.pop("window_id", None)
        previous = self.windows.get(window_id)
        _check(previous, "窗口标识无效，请重新调用 computer_windows。")
        window = api.verify(previous)
        if name == "computer_observe":
            _check(set(args) <= {"include_screenshot", "offset", "query"})
            if window["title"] != previous["title"]:
                raise DesktopError("stale_window", "窗口标题已变化，请重新获取窗口并核对目标。")
            return self._observe(api, window_id, window, context, **args)
        token = args.pop("observation_id", None)
        if not state or token != state["id"] or state["window_id"] != window_id or window["title"] != state["window"]["title"]:
            raise DesktopError("stale_observation", "当前窗口没有匹配的最新观察，请先重新观察。")
        _check("action" in args)
        _validate_action(args)
        if "element_id" in args:
            _check(args["element_id"] in state["elements"], "请使用当前观察返回的 element_id。")
        if args["action"] in {"click_at", "drag"}:
            _check(state["capture"], "坐标操作需要当前观察的窗口截图。")
        if args["action"] in {"type", "key"} and not state["focus"]:
            raise DesktopError("focus_changed", "请先聚焦目标控件并重新观察。")
        if state["window"].get("isForeground") and not window.get("isForeground") and current_authorization(context).god_mode:
            raise DesktopError("focus_changed", "前台窗口已改变，操作已暂停。请重新观察并核对目标。")
        if not self.lease:
            shared = Path(os.environ["LOCALAPPDATA"]) / "DeepSeekCowork" / "desktop-input.lock"
            self.lease = acquire_process_singleton(shared)
            if not self.lease:
                raise DesktopError("desktop_busy", "另一项任务正在操作电脑，请在该任务完成或停止后重新观察。")
        # Clicking Cowork's one-shot approval takes focus. Restore only when the
        # user explicitly approved a foreground operation, then revalidate.
        if args["action"] in _PHYSICAL and not window.get("isForeground"):
            if current_authorization(context).god_mode:
                raise DesktopError("focus_changed", "目标不在前台，请先观察并明确聚焦目标窗口。")
            api.act(window, ["focus"])
            window = api.verify(window)
            if not window.get("isForeground") or window["title"] != state["window"]["title"]:
                raise DesktopError("focus_changed", "无法确认前台窗口，请重新观察。")
        command, points = _compile_action(api, window, state, args)
        api.check()
        api.act(window, command, points)
        after = api.verify(window)
        return {"executed": True, "action": args["action"],
                **self._observe(api, window_id, after, context, include_screenshot=args["action"] in {"click_at", "drag"})}


def get_session(auth):
    with _lock:
        if "session" not in auth._computer_state:
            auth._computer_state["session"] = ComputerSession()
        return auth._computer_state["session"]


def finish_run(auth):
    session = auth._computer_state.get("session")
    if session:
        session.close()
        log.info("computer.finish session=%s run=%s", auth.session_id, auth.run_id)


def execute(name, context, arguments):
    auth = current_authorization(context)
    api = None
    run = context.get("run_id")
    log.info("computer.start session=%s run=%s tool=%s call=%s", context.get("session_id"), run, name, context.get("tool_call_id"))
    try:
        require_windows_capability("电脑操作")
        if (not invocation_authorized(context) or not auth or not auth.session_id
                or auth.session_id != context.get("session_id") or auth.run_id != run or context.get("is_subagent")):
            raise DesktopError("invalid_run", "电脑操作仅限当前已授权的主对话任务。")
        session = get_session(auth)
        revision = session.revision

        def check():
            if abort_requested(context) or session.closed:
                raise DesktopError("cancelled", "任务已停止。")
            if session.human or session.revision != revision:
                raise DesktopError("control_changed", "电脑控制权已变更，交还后请重新观察。")
            if not context["config_manager"].is_skill_enabled("computer-use", False):
                raise DesktopError("disabled", "电脑操作已停用，请在能力中启用后重新发起任务。")

        with session.serial:
            check()
            api = WinApp(check, context)
            result = session.execute(api, name, context, dict(arguments))
            check()
        log.info("computer.completed run=%s tool=%s", run, name)
        return {"ok": True, "status": "completed", **result}
    except Exception as exc:
        unknown = bool(api and api.dispatched)
        code = getattr(exc, "code", type(exc).__name__)
        message = str(exc) if isinstance(exc, (DesktopError, RuntimeError)) else "无法读取或操作目标窗口，请检查应用与组件状态。"
        log.warning("computer.failed run=%s tool=%s code=%s dispatched=%s", run, name, code, unknown)
        if unknown:
            message += " 操作可能已经生效，结果未确认。请只读核实，禁止重复操作。"
        cancelled = code in {"cancelled", "control_changed"}
        return {"ok": False, "status": "unknown" if unknown else "cancelled" if cancelled else "error",
                "executed": None if unknown else False, "error": {"code": code, "message": message}, "content": message}
