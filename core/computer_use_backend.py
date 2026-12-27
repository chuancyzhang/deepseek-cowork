"""Desktop observations, application grants and input belong to one authorized run."""
from __future__ import annotations

from collections import Counter
import base64
from io import BytesIO
import logging
import os
from pathlib import Path
import re
import threading
import time
import uuid

from PIL import Image

from .computer_use_driver import DesktopError, same_window
from .computer_use_native import DesktopDriver
from .execution_authorization import current_authorization, invocation_authorized
from .platform_capabilities import require_desktop_control
from .process_utils import acquire_process_singleton
from .tool_cancellation import abort_requested
from .tool_images import persist_tool_image_bytes

log = logging.getLogger("computer_use")
_lock = threading.RLock()
_PAGE = 100
_PATTERN = {"invoke", "select", "toggle", "expand", "collapse"}
_CLICK = {"click", "double_click", "right_click"}
_PHYSICAL = _CLICK | {"click_at", "drag", "type", "key"}
_KEYS = re.compile(r"(?:(?:ctrl|shift|alt|command|option)\+){0,3}(?:[a-z0-9]|f(?:[1-9]|1[0-2])|left|right|up|down|enter|tab|space|esc|home|end|backspace|delete|pageup|pagedown)")


def _check(valid, reason="参数与当前操作不匹配，请按工具说明提供。"):
    if not valid:
        raise DesktopError("invalid_arguments", reason)


def _token(prefix):
    return prefix + uuid.uuid4().hex[:12]


def approval_summary(auth, name, args):
    session = get_session(auth)
    if name == "computer_windows":
        query = str(args.get("query") or "").strip()
        if args.get("scope") == "apps":
            return f"查找已安装的应用“{query}”。"
        return f"读取与“{query}”匹配的应用名称和窗口标题。" if query else "读取当前桌面上打开的应用名称和窗口标题。"
    if name == "computer_action" and args.get("action") == "launch":
        app = session.catalog.get(args.get("app_id"))
        if not app:
            raise ValueError("应用标识已失效，请重新查找应用。")
        return f"启动应用“{app['displayName']}”（{app['id']}），可能切换前台窗口。"
    window = session.windows.get(args.get("window_id"))
    if not window:
        raise ValueError("窗口标识已失效，请重新获取窗口。")
    label = f"“{window['title']}”（{window['processName']}）"
    if name == "computer_observe":
        suffix = "并保存窗口截图，将图片提供给当前模型" if args.get("include_screenshot") else ""
        if args.get("receipt_id"):
            suffix += "，核实上一动作并解除待核实状态"
        return f"读取{label}的控件和文字{suffix}。"
    state = session.observation
    if not state or state["id"] != args.get("observation_id") or state["window_id"] != args.get("window_id"):
        raise ValueError("观察记录已失效，请重新观察窗口。")
    node = state["elements"].get(args.get("element_id")) or {}
    target = str(node.get("name") or node.get("type") or "")[:100]
    action = args.get("action")
    if action == "fill":
        names = [state["elements"].get(f.get("element_id"), {}).get("name") or f.get("element_id")
                 for f in args["fields"]]
        return f"在{label}中填写以下字段并逐项核对，未完成时保留已填写的内容。"+ "、".join(names)
    verb = {"invoke":"按下按钮", "select":"选中", "toggle":"切换", "expand":"展开", "collapse":"收起",
            "click":"点击", "double_click":"双击", "right_click":"右键点击", "focus":"聚焦",
            "scroll":"滚动", "key":"按键", "type":"输入文字", "set_value":"替换内容",
            "drag":"拖动", "click_at":"按坐标点击", "show":"还原窗口"}.get(action, "操作")
    if action in {"click_at", "drag"}:
        target = f"({args.get('x')}, {args.get('y')})"
        if action == "drag":
            target += f" → ({args.get('to_x')}, {args.get('to_y')})"
    elif action == "key":
        target = str(args.get("key"))
    prefix = ("使用系统键鼠" if args.get("input_mode") == "system" else "在后台") if action in _PHYSICAL else ""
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
                                       "isSelected", "isPassword", "isEditable")) + _bounds(node)


def _editable(node):
    return bool(node and node.get("type") in {"Edit", "Document", "TextField", "TextArea", "ComboBox"}
                and node.get("isEditable") is not False and not node.get("isPassword"))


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
    _check(isinstance(action, str) and action in _PHYSICAL | _PATTERN | {"focus", "scroll", "set_value", "show", "fill"})
    expected = {"action"}
    if action in _PATTERN | _CLICK | {"scroll", "set_value", "type"} or (action in {"focus", "key"} and element):
        expected.add("element_id")
    expected.update({"key": {"key"}, "set_value": {"text"}, "type": {"text"}, "scroll": {"direction"}, "fill":{"fields"},
                     "click_at": {"x", "y"}, "drag": {"x", "y", "to_x", "to_y"}}.get(action, set()))
    _check(set(args) == expected, f"{action} 需要参数 {', '.join(sorted(expected))}，请勿附带其他参数。")
    if "element_id" in expected:
        _check(isinstance(element, str) and element, "请指定最新观察中的 element_id。")
    if action == "fill":
        fields = args["fields"]
        _check(isinstance(fields, list) and 1 <= len(fields) <= 12)
        for item in fields:
            _check(isinstance(item, dict) and set(item) == {"element_id", "text"})
            _validate_action({"action":"set_value", **item})
        _check(len({f["element_id"] for f in fields}) == len(fields), "同一批不能重复填写同一控件。")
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
    if action == "show":
        return ["show"], None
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
            _check(args["text"] and _editable(live))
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
    width, height = state["size"]
    _check(all(x < width and y < height for x, y in coords), "坐标超出当前截图。")
    frame = state["capture"][0]
    coords = [((2*x+1)*frame[2]//(2*width), (2*y+1)*frame[3]//(2*height)) for x,y in coords]
    points = api.verify_points(window, state["capture"], coords)
    values = [f"{x},{y}" for x, y in points]
    return (["drag", *values] if action == "drag" else ["click", "--at", *values]), points


def _app_key(window):
    return (window["processId"], window.get("instance"), window["processName"])


def app_scope(auth, name, args):
    """Only text reads and edit-field replacement can share an explicit app grant."""
    if not ((name == "computer_observe" and not args.get("include_screenshot") and not args.get("receipt_id"))
            or (name == "computer_action" and args.get("action") in {"fill", "set_value"})):
        return None
    session = get_session(auth)
    window = session.windows.get(args.get("window_id"))
    if name == "computer_action":
        elements = (session.observation or {}).get("elements", {})
        fields = args.get("fields") if args.get("action") == "fill" else [args]
        if not fields or not all(_editable(elements.get(f.get("element_id"))) for f in fields):
            return None
    if window and window.get("instance"):
        return _app_key(window)
    return None


def _thumbnail(raw, edge):
    with Image.open(BytesIO(raw)) as img:
        if max(img.size) <= edge:
            return raw, img.size
        img.thumbnail((edge, edge), Image.Resampling.LANCZOS)
        out = BytesIO()
        img.save(out, format="PNG")
        return out.getvalue(), img.size


def _validate_wait(spec):
    if spec is None:
        return
    _check(isinstance(spec, dict) and set(spec) <= {"text", "state", "timeout_ms"})
    _check(isinstance(spec.get("text"), str) and 0 < len(spec["text"].strip()) <= 250)
    _check(spec.get("state", "present") in ("present", "gone"))
    _check(type(spec.get("timeout_ms", 4000)) is int and 100 <= spec.get("timeout_ms", 4000) <= 10000)


def _contains(node, text):
    return any(text.casefold() in str(node.get(k) or "").casefold() for k in ("name", "value")
               if k != "value" or not node.get("isPassword"))


def _visible_text(nodes):
    return {str(n[k]) for n in nodes for k in ("name","value")
            if n.get(k) and not n.get("isPassword")}


def _can_capture(context):
    return bool(context.get("model_supports_vision")
                and context.get("model_api_protocol") in {"responses", "chat_completions", "anthropic"})


def _wait(api, window, spec):
    deadline = time.monotonic() + spec.get("timeout_ms", 4000)/1000
    while True:
        api.check()
        latest = api.verify(window)
        if latest["title"] != window["title"]:
            raise DesktopError("stale_window", "等待时窗口已改变，请重新选择并核对。")
        roots = api.inspect(latest)
        present = any(_contains(n, spec["text"]) for n in _nodes(roots))
        if present == (spec.get("state") != "gone") and (present or api.truncated is not True):
            return latest, roots
        if time.monotonic() >= deadline:
            raise DesktopError("wait_timeout", "在指定时间内没有观察到预期变化。请只读核实。")
        time.sleep(.12)


class ComputerSession:
    def __init__(self):
        self.serial = threading.Lock()
        self.human = self.closed = False
        self.revision = 0
        self.windows = {}
        self.catalog = {}
        self.catalog_id = None
        self.grants = set()
        self.observation = self.lease = self.driver = self.pending = None
        self.target = self.pointer = None
        self.completed = []
        self.attempt = None
        self.activity = ""
        self.before = set()

    def transfer(self, human):
        with _lock:
            if self.closed:
                raise ValueError("电脑操作已结束。")
            if self.human != human:
                self.human = human
                self.revision += 1
                self.observation = self.pointer = self.target = None
                self.catalog.clear()
                self.activity = ""

    def close(self):
        with _lock:
            self.closed = True
            self.revision += 1
        with self.serial:
            self.windows.clear()
            self.catalog.clear()
            self.grants.clear()
            self.before.clear()
            self.observation = self.target = self.pending = None
            try:
                if self.driver:
                    self.driver.close()
            finally:
                self.driver = None
                if self.lease:
                    self.lease.release()
                    self.lease = None

    def reserve(self):
        if self.lease:
            return
        base = os.environ.get("LOCALAPPDATA")
        folder = Path(base) / "DeepSeekCowork" if base else Path.home() / "Library/Application Support/DeepSeekCowork"
        self.lease = acquire_process_singleton(folder / "desktop-input.lock")
        if not self.lease:
            raise DesktopError("desktop_busy", "另一项任务正在操作电脑，请在该任务完成或停止后重新观察。")

    def _observe(self, api, window_id, window, context, *, include_screenshot=False, offset=0, query="",
                 show_diff=False, previous=None, priority=(), wait_for=None, receipt_id=None, evidence=None,
                 resolution=None):
        _check(type(offset) is int and offset >= 0 and isinstance(query, str)
               and type(include_screenshot) is bool and type(show_diff) is bool)
        _validate_wait(wait_for)
        if include_screenshot and not _can_capture(context):
            raise DesktopError("vision_not_supported", "当前模型或协议不支持接收工具截图，请使用控件信息或切换到支持图片的模型。")
        pending = self.pending
        if receipt_id is not None or evidence is not None or resolution is not None:
            _check(pending and pending["receipt_id"] == receipt_id and pending.get("target")
                   and same_window(pending["target"], window)
                   and _app_key(pending["target"]) == _app_key(window)
                   and previous and previous["window_id"] == window_id and previous.get("pending") == receipt_id
                   and resolution in ("applied", "not_applied") and isinstance(evidence, str)
                   and 2 <= len(evidence.strip()) <= 250, "请先重新观察原窗口，再提供回执、结论与界面上可核对的证据。")
        api.watch(window)
        if wait_for:
            window, roots = _wait(api, window, wait_for)
        warnings = []
        try:
            if not wait_for:
                roots = api.inspect(window)
            focus = api.focused(window)
        except DesktopError as exc:
            if wait_for or not include_screenshot or exc.code in {"cancelled","control_changed","disabled","stale_target","user_active"}:
                raise
            roots, focus = [], None
            warnings.append(f"控件读取失败（{exc.code}），本次仅提供窗口截图。")
        nodes = list(_nodes(roots))
        unique = Counter(n.get("selector") for n in nodes)
        indexed = {n["selector"]:n for n in nodes if n.get("selector") and unique[n["selector"]] == 1
                   and not n.get("isPassword")}
        unindexed = [_identity(n) for n in nodes if n.get("selector") not in indexed and not n.get("isPassword")]
        state = {"id": _token("o"), "window_id": window_id, "window": window, "elements": {},
                 "focus": focus, "capture": None, "indexed": indexed, "unindexed":unindexed,
                 "texts":_visible_text(nodes),
                 "observed_at": time.monotonic()}
        result = {"window_id": window_id, "title": window["title"], "observation_id": state["id"],
                  "foreground": bool(window.get("isForeground")), "elements": []}
        first = [indexed[ref] for ref in priority if ref in indexed]
        if wait_for and wait_for.get("state") != "gone":
            first.extend(n for n in nodes if _contains(n,wait_for["text"]))
        if focus and focus.get("selector") in indexed and focus.get("selector") not in priority:
            first.append(indexed[focus["selector"]])
        rows = [n for n in nodes if not query or query.casefold() in str(_preview(n)).casefold()]
        selected = rows[offset:offset+_PAGE]
        if offset + _PAGE < len(rows):
            result["next_offset"] = offset + _PAGE
        comparable = (previous and previous["window_id"] == window_id and not warnings
                      and not previous.get("incomplete") and api.truncated is not True)
        if comparable and show_diff:
            old = previous["indexed"]
            changed = [n for ref,n in indexed.items() if ref not in old or _identity(n) != _identity(old[ref])]
            removed = [_preview(n) for ref,n in old.items() if ref not in indexed]
            if (len(changed)+len(removed) < min(len(nodes), 50) and not query and not offset
                    and previous["unindexed"] == unindexed):
                selected = changed
                result.update(view="changes", removed=removed, base_observation_id=previous["id"])
                result.pop("next_offset", None)
            else:
                first.extend(changed)
                result["view"] = "page"
        if (show_diff or priority or wait_for) and not query and not offset:
            # next_offset always refers to the full tree. A promoted result
            # from a later page must not push an unseen row past that offset.
            selected = list({id(n):n for n in first[:_PAGE//2]+selected}.values())
            if len(selected) > _PAGE:
                visible = {id(n) for n in selected[:_PAGE]}
                result["next_offset"] = next(i for i,n in enumerate(rows) if id(n) not in visible)
        for i, node in enumerate(selected[:_PAGE], start=1):
            entry = _preview(node)
            if node.get("selector") in indexed:
                ref = "e" + str(i)
                entry["element_id"] = ref
                state["elements"][ref] = node
                if focus and _identity(focus) == _identity(node):
                    entry["focused"] = True
                if node["selector"] in priority:
                    entry["target"] = True
            result["elements"].append(entry)
        if wait_for:
            result["wait_matched"] = True
        if include_screenshot:
            frame, raw = state["capture"] = api.capture(window)
            image, state["size"] = _thumbnail(raw, 1600)
            part = persist_tool_image_bytes(image, context["config_manager"].get_chat_history_dir(),
                                            context["session_id"], name="window.png", detail="high")
            result.update(content_parts=[part], screenshot_size=list(state["size"]))
        if api.truncated is True:
            warnings.append("系统未返回完整控件树，请缩小范围或检查窗口截图。")
        if warnings:
            result["warnings"] = warnings
            state["incomplete"] = True
        if receipt_id:
            new_texts = state["texts"].intersection(previous["texts"]).difference(self.before)
            _check(any(evidence in text for text in new_texts) and not any(evidence in text for text in self.before),
                   "需要两次观察中一致、区别于操作前的界面证据，无法确认时请用户接管核实。")
        with _lock:
            api.check()
            if receipt_id:
                _check(self.pending is pending)
                self.pending = None
                self.before.clear()
                result.update(resolved_receipt=receipt_id, resolution=resolution)
                log.info("computer.resolved receipt=%s resolution=%s", receipt_id, resolution)
            if self.pending:
                state["pending"] = self.pending["receipt_id"]
                result["unresolved"] = self.receipt()
            if not self.target or not same_window(self.target,window):
                self.pointer = None
            self.target = window
            self.windows[window_id] = window
            self.observation = state
            self.activity = ""
        return result

    def receipt(self):
        pending = self.pending
        return {k:v for k,v in pending.items() if k != "target"} if pending else None

    def preview(self):
        if not self.serial.acquire(blocking=False):
            return {"busy": True}
        try:
            window, api = self.target, self.driver
            if self.human or self.closed or not window or not api:
                return {"message": "等待 AI 观察目标窗口。"}
            api.check()
            current = api.verify(window)
            if current["title"] != window["title"]:
                return {"message":"窗口已变化，等待重新观察。"}
            frame, raw = api.capture(current)
            image, _ = _thumbnail(raw, 720)
            api.check()
            pointer = None
            if self.pointer:
                x, y = self.pointer
                if frame[0] <= x < frame[0]+frame[2] and frame[1] <= y < frame[1]+frame[3]:
                    pointer = [(x-frame[0])/frame[2], (y-frame[1])/frame[3]]
            return {"image":"data:image/png;base64,"+base64.b64encode(image).decode(),
                    "pointer":pointer, "title":window["title"][:100]}
        except DesktopError as exc:
            if exc.code in {"control_changed", "cancelled", "disabled"}:
                return {"message":"操作已暂停，等待重新观察。"}
            raise
        finally:
            self.serial.release()

    def _discover(self, api, args, context):
        query = args.pop("query", "")
        scope = args.pop("scope", "windows")
        _check(not args and isinstance(query, str) and scope in ("apps","windows"))
        query = query.strip()
        self.windows.clear()
        self.target = self.pointer = None
        self.catalog.clear()
        if scope == "apps":
            _check(query and not any(c in query for c in "\\/:") and len(query) <= 100,
                   "请按开始菜单或应用目录中的名称搜索，不能传路径或命令。")
            self.catalog = {_token("a"): app for app in api.find_apps(query)[:20]}
            self.catalog_id = _token("o")
            return {"observation_id":self.catalog_id,
                    "apps":[{"app_id":key, "name":app["displayName"], "running":app["isRunning"]}
                            for key,app in self.catalog.items()]}
        rows = [w for w in api.windows() if query.casefold() in (w["processName"] + " " + w["title"]).casefold()]
        self.windows = {_token("w"): w for w in rows[:50]}
        return {"windows":[{"window_id":k, "app":w["processName"], "title":w["title"][:250],
                            "foreground":bool(w.get("isForeground"))} for k,w in self.windows.items()],
                "screenshot_available": _can_capture(context),
                "system_input_allowed": context["config_manager"].config.get("computer_system_input") is True,
                "truncated":len(rows)>50}

    def _point_to(self, node):
        x, y, w, h = _bounds(node)
        if all(isinstance(k, (int, float)) for k in (x, y, w, h)) and w > 0 and h > 0:
            self.pointer = (x + w/2, y + h/2)

    def _fill(self, api, window, state, fields):
        targets = []
        for field in fields:
            node = state["elements"].get(field["element_id"])
            _check(_editable(node), "填表仅支持可编辑的文本字段。")
            targets.append(_selector(node))
        _check(len(set(targets)) == len(fields))
        for i, (field, selector) in enumerate(zip(fields, targets)):
            api.check()
            latest = api.verify(window)
            if latest["title"] != window["title"]:
                raise DesktopError("stale_window", "填表期间窗口发生变化，剩余字段未执行。")
            step = {"action":"set_value", **field}
            command, points = _compile_action(api, latest, state, step)
            api.check_activity(window)
            self.attempt = {"action":"fill","field":field["element_id"], "target":window}
            api.act(latest, command, points)
            current = api.verify(window)
            if current["title"] != window["title"]:
                raise DesktopError("stale_window", "填表后窗口发生变化。")
            found = [n for n in _nodes(api.inspect(current)) if n.get("selector") == selector]
            if len(found) != 1 or found[0].get("isPassword") or found[0].get("value") != field["text"]:
                raise DesktopError("not_verified", "未能核对字段新值，已停止填写后续字段。")
            self.completed.append({"input_id":field["element_id"], "name":str(found[0].get("name") or "")[:100],
                                   "value":field["text"][:300], "exact_match":True})
            self._point_to(found[0])
            api.dispatched = False
            log.info("computer.fill step=%s total=%s verified=true", i+1, len(fields))
        return targets

    def execute(self, api, name, context, args):
        state, self.observation = self.observation, None
        config = context["config_manager"]
        if name == "computer_windows":
            return self._discover(api, args, context)
        if name == "computer_action" and self.pending:
            raise DesktopError("unresolved", "前一次操作结果待核实，请先只读核对回执，禁止重复执行。")
        if name == "computer_action" and args.get("action") == "launch":
            app = self.catalog.get(args.get("app_id"))
            _check(set(args) == {"app_id","action","observation_id"} and app and args["observation_id"] == self.catalog_id,
                   "请先按名称查找应用，再使用返回的 app_id 和 observation_id。")
            self.reserve()
            self.catalog.clear()
            self.attempt = {"action":"launch", "target":None}
            launched = api.launch(app)
            return {"executed":launched, "app":app["displayName"],
                    "content":"已请求启动，请重新查找窗口。" if launched else "应用已运行，请查找窗口。"}
        window_id = args.pop("window_id", None)
        previous = self.windows.get(window_id)
        _check(previous, "窗口标识无效，请重新调用 computer_windows。")
        window = api.verify(previous)
        if name == "computer_observe":
            _check(set(args) <= {"include_screenshot","offset","query","wait_for","show_diff","receipt_id","resolution","evidence"})
            if window["title"] != previous["title"]:
                raise DesktopError("stale_window", "窗口标题已变化，请重新获取窗口并核对目标。")
            return self._observe(api, window_id, window, context, previous=state, **args)
        token = args.pop("observation_id", None)
        if not state or token != state["id"] or state["window_id"] != window_id or window["title"] != state["window"]["title"]:
            raise DesktopError("stale_observation", "当前窗口没有匹配的最新观察，请先重新观察。")
        wait = args.pop("wait_for", None)
        _validate_wait(wait)
        mode = args.pop("input_mode", None)
        _check("action" in args)
        _validate_action(args)
        action = args["action"]
        physical = action in _PHYSICAL
        _check(mode is None or (physical and mode in ("background","system")))
        system = mode == "system"
        if system and config.config.get("computer_system_input") is not True:
            raise DesktopError("input_disabled", "系统键鼠已关闭。请使用控件操作，或由用户在技能详情中开启。")
        if "element_id" in args:
            _check(args["element_id"] in state["elements"], "请使用当前观察返回的 element_id。")
        if action in {"click_at","drag"}:
            _check(state["capture"], "坐标操作需要当前观察的窗口截图。")
        if action in {"type","key"} and not state["focus"] and not (action == "key" and not system):
            raise DesktopError("focus_changed", "请先聚焦目标控件并重新观察。")
        if action == "type" and not system and not api.mac:
            raise DesktopError("input_required", "逐字输入需明确选择系统键鼠，请优先使用 set_value。")
        if action == "type" and system and api.mac:
            raise DesktopError("invalid_arguments", "Mac 使用应用内文字输入，请移除 input_mode=system。")
        if time.monotonic() - state["observed_at"] >= 30:
            raise DesktopError("stale_observation", "观察已超过活动监测期限，请重新观察。")
        auth = current_authorization(context)
        if state["window"].get("isForeground") and not window.get("isForeground") and auth.god_mode and not api.mac:
            raise DesktopError("focus_changed", "前台窗口已改变，操作已暂停。请重新观察并核对目标。")
        self.reserve()
        self.before = state["texts"].copy()
        self.attempt = {"action":action, "target":window}
        api.check_activity(window)
        if system and not window.get("isForeground") and not api.mac:
            if auth.god_mode:
                raise DesktopError("focus_changed", "目标不在前台，请明确聚焦后重新观察。")
            api.act(window, ["focus"])
            api.dispatched = False
            window = api.verify(window)
            if not window.get("isForeground") or window["title"] != state["window"]["title"]:
                raise DesktopError("focus_changed", "无法确认前台窗口，请重新观察。")
        self.pointer = None
        if action == "fill":
            priority = self._fill(api, window, state, args["fields"])
        else:
            priority = []
            if action == "key" and not system and "element_id" not in args and not state["focus"]:
                if api.focused(window):
                    raise DesktopError("focus_changed", "输入焦点已改变，请重新观察。")
                command, points = ["send-keys",args["key"].lower()], []
            else:
                command, points = _compile_action(api, window, state, args)
            if "element_id" in args:
                node = state["elements"][args["element_id"]]
                priority = [node["selector"]]
                self._point_to(node)
            if points:
                self.pointer = points[-1]
            api.check()
            api.check_activity(window)
            if physical and not system:
                api.act(window, command, points, background=True)
            else:
                api.act(window, command, points)
        after = api.verify(window)
        result = self._observe(api,window_id,after,context,include_screenshot=action in {"click_at","drag"},
                               previous=state, show_diff=len(state["indexed"])>20, priority=priority, wait_for=wait)
        if self.completed:
            result["verified_fields"] = list(self.completed)
            result["verification"] = "已逐项读回并核实所有输入值。使用 elements 中的新标识继续，不需要重复查询这些字段。"
        return {"executed":True, "action":action, **result}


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
    unknown, extra = False, {}
    run = context.get("run_id")
    log.info("computer.start session=%s run=%s tool=%s call=%s", context.get("session_id"), run, name, context.get("tool_call_id"))
    try:
        require_desktop_control()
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
            api = session.driver
            if api is None or api.client.closed is True:
                if api is not None:
                    session.windows.clear()
                    session.catalog.clear()
                    session.observation = session.target = None
                session.driver = api = DesktopDriver(check, context)
            api.begin(check, context)
            api.dispatched = False
            session.completed, session.attempt = [], None
            try:
                result = session.execute(api, name, context, dict(arguments))
                check()
            except Exception as exc:
                unknown = bool(api.dispatched)
                if unknown:
                    session.pending = {**(session.attempt or {}), "receipt_id":_token("r")}
                if getattr(exc,"code",None) == "user_active":
                    session.activity = "检测到用户操作，等待重新观察"
                    session.observation = None
                if session.pending:
                    extra["unresolved"] = session.receipt()
                if session.completed:
                    extra["verified_fields"] = list(session.completed)
                raise
        log.info("computer.completed run=%s tool=%s", run, name)
        return {"ok": True, "status": "completed", **result}
    except Exception as exc:
        code = getattr(exc, "code", type(exc).__name__)
        message = str(exc) if isinstance(exc, (DesktopError, RuntimeError)) else "无法读取或操作目标窗口，请检查应用与组件状态。"
        log.warning("computer.failed run=%s tool=%s code=%s dispatched=%s", run, name, code, unknown)
        if unknown:
            message += " 操作可能已经生效，结果未确认。请只读核实，禁止重复操作。"
        cancelled = code in {"cancelled", "control_changed"}
        partial = bool(extra.get("verified_fields"))
        if partial:
            message += f" 已核实 {len(extra['verified_fields'])} 个字段，不要重复填写。"
        return {**extra, "ok":False, "status":"unknown" if unknown else "cancelled" if cancelled else "error",
                "executed":None if unknown else partial, "error":{"code":code,"message":message}, "content":message}
