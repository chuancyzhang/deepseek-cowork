"""Project home preferences. Only a human applying a preview can change them."""
import hashlib
import json
import logging
import re
import time

from core.desktop_jobs import JobCancelled


log = logging.getLogger("desktop.home")
MODULES = {"tasks", "recent", "pinned", "actions", "shortcuts", "projects"}
COLORS = {"neutral", "forest", "ocean", "sunset"}
LAYOUTS = {"cards", "compact", "list"}
BRIEF = """请把用户对 DeepSeek Cowork 首页的想法整理为一份可预览的配置。
只返回一个 JSON 对象，含 title（标题，最多 32 字，空串为默认）、tone（neutral 灰白、forest 松石绿、ocean 靛蓝、sunset 杏桃）、
layout（cards 卡片、compact 紧凑、list 单列）、modules（按展示顺序排列的模块标识数组）。
可用模块 tasks 常用任务和保存的做法，recent 最近聊天，pinned 置顶聊天，actions 已安装的快捷能力，
shortcuts 资料库、专家和团队入口，projects 项目。输入框始终保留。不要编造内容或添加模块类型。
保留未要求改变的设置，除非明确要求极简空白，否则至少选一个模块。
另附 reason（一句话说明具体取舍，不超过 100 字）。不输出代码、脚本或其他文字。"""


def check_layout(value):
    if not isinstance(value, dict):
        raise ValueError("没有可预览的首页布局。")
    title, tone, layout, modules = (value.get(k) for k in ("title", "tone", "layout", "modules"))
    if not isinstance(title, str) or len(title) > 32 or "\n" in title or "\r" in title:
        raise ValueError("请使用 32 字以内的单行标题。")
    if (not isinstance(layout, str) or layout not in LAYOUTS
            or not isinstance(tone, str) or tone not in COLORS):
        raise ValueError("首页配色或布局不可用。")
    if (not isinstance(modules, list) or len(modules) > len(MODULES)
            or any(not isinstance(item, str) or item not in MODULES for item in modules)
            or len(set(modules)) != len(modules)):
        raise ValueError("首页包含重复或未知的内容，请调整后重试。")
    return {"title": title.strip(), "tone": tone, "layout": layout, "modules": modules}


def model_object(raw):
    """Allow prose or Markdown around one object. Reject arrays and competing answers."""
    start = re.search(r"[\[{]", raw)
    if not start or start[0] != "{":
        raise ValueError("missing object")
    value, end = json.JSONDecoder().raw_decode(raw, start.start())
    if re.search(r"[\[{]", raw[end:]):
        raise ValueError("ambiguous answer")
    return value


def _failure_reason(error, event):
    # Never put exception text, response bodies, endpoints or credentials in the log.
    code = event.get("status_code") or getattr(error, "status_code", None)
    kind = str(event.get("error_type") or type(error).__name__).lower()
    if code in (401, 403) or "authentication" in kind or "permissiondenied" in kind:
        return "auth", "请检查模型密钥和访问权限"
    if code == 429 or "ratelimit" in kind:
        return "rate_limit", "模型请求过于频繁，请稍后重试"
    if code in (408, 504) or "timeout" in kind:
        return "timeout", "模型响应超时，请稍后重试"
    if "connection" in kind:
        return "connection", "无法连接模型，请检查网络和服务地址"
    if isinstance(code, int) and 500 <= code < 600:
        return "server", "模型服务暂时不可用，请稍后重试"
    if isinstance(error, ValueError) and error.args == ("empty",):
        return "empty", "模型没有返回内容，请重试"
    return "provider", "请检查模型和连接后重试"


def _request(profile, message, cancelled, purpose):
    from core.data_security import close_provider_run
    from core.llm.factory import LLMFactory
    # These are explicit, tool-free operations, never added to chat history.
    if cancelled.is_set():
        raise JobCancelled("已停止，原版未改变。")
    provider = None
    parts = []
    failure = {}
    try:
        provider = LLMFactory.create_provider_from_profile(profile)
        for event in provider.chat_stream([{"role": "user", "content": message}], tools=None,
                                          request_context={"abort_check": cancelled.is_set}):
            if cancelled.is_set():
                break
            if event["type"] == "error":
                failure = event
                raise RuntimeError("provider error")
            if event["type"] == "content":
                parts.append(event.get("content") or "")
        if not "".join(parts).strip():
            raise ValueError("empty")
    except Exception as error:
        if cancelled.is_set():
            raise JobCancelled("已停止，原版未改变。") from None
        reason, advice = _failure_reason(error, failure)
        log.warning("preview_failed operation=%s reason=%s error_type=%s", purpose, reason, type(error).__name__)
        raise ValueError(f"{purpose}失败。{advice}，原版未改变。") from None
    finally:
        if provider is not None:
            close_provider_run(provider)
            provider.client.close()
    if cancelled.is_set():
        raise JobCancelled("已停止，原版未改变。")
    return "".join(parts).strip()


def selected_profile(service, model_id):
    model = model_id or service.config.get_selected_model_id()
    profile = service.config.get_model_profile(model)
    if not profile or profile.get("id") != model or not (profile.get("api_key") or profile.get("enterprise")):
        raise ValueError("当前模型不可用，请在模型与服务中确认配置。")
    return profile


def propose(profile, base, request, cancelled):
    message = BRIEF + "\n当前布局：" + json.dumps(base, ensure_ascii=False) + "\n用户要求：" + request
    raw = _request(profile, message, cancelled, "生成首页")
    try:
        value = model_object(raw)
    except ValueError:
        raise ValueError("模型返回的首页格式不正确。当前草稿已保留，请重试或手动调整。") from None
    layout = check_layout(value)
    reason = value.get("reason")
    return {"layout": layout, "reason": reason[:160] if isinstance(reason, str) else ""}


class DesktopHome:
    methods = frozenset({"home.get", "home.apply", "home.propose"})

    def __init__(self, service):
        self.service = service

    def dispatch(self, method, p):
        if method == "home.propose":
            base = check_layout(p.get("layout"))
            request = str(p.get("request") or "").strip()
            if not request or len(request) > 800:
                raise ValueError("请用 800 字以内描述希望调整的首页。")
            profile = selected_profile(self.service, p.get("model_id"))

            def run(cancelled, progress):
                progress("正在根据你的描述调整布局…")
                return propose(profile, base, request, cancelled)

            return self.service.jobs.submit("生成首页草稿", run)

        scope = p.get("scope")
        if not isinstance(scope, str) or not scope or len(scope) > 32768:
            raise ValueError("请选择首页所属的项目。")
        # Use the existing optimistic view-state store. No migration of old records.
        key = "home_layout:v1:" + hashlib.sha256(scope.encode()).hexdigest()
        record = self.service.store.versioned_state(key, [])
        if method == "home.get":
            return record
        if type(p.get("revision")) is not int:
            raise ValueError("缺少首页版本，请重新打开首页。")
        layout = check_layout(p.get("layout"))
        entries = [{"layout": layout, "at": time.time()}, *record["value"][:9]]
        saved = self.service.store.put_state(key, entries, p["revision"])
        log.info("home_layout_applied revision=%s modules=%d", saved["revision"], len(layout["modules"]))
        return {"revision": saved["revision"], "value": entries}
