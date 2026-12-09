"""Enterprise policy binding and lazy local data protection."""
from __future__ import annotations

import hashlib
import json
import logging
import time
from contextvars import ContextVar
from pathlib import Path
import threading
import uuid
from collections import deque

log = logging.getLogger(__name__)
CATEGORIES = {
    "id_card": "身份证", "phone": "手机号", "bank_card": "银行卡",
    "email": "邮箱", "landline": "固定电话", "passport": "护照号",
    "credit_code": "统一社会信用代码", "ip": "IP 地址",
}
FEATURES = {
    "skill_check": "Skill 本地风险检查", "mcp_check": "MCP 配置与工具描述检查",
    "credential_warning": "模型请求文本中的疑似凭证提醒", "tokenize": "模型请求文本自动令牌化",
}
_events = deque(maxlen=200)
_event_lock = threading.Lock()
TOKEN_PREFIX = "[[CW:"


def normalize_config(value=None):
    value = value if isinstance(value, dict) else {}
    categories = value.get("categories") if isinstance(value.get("categories"), dict) else {}
    return {"enabled": value.get("enabled") is True,
            "revision": value.get("revision"),
            "custom_rules": [dict(rule) for rule in value.get("custom_rules", [])],
            **{name: value.get(name) is True for name in FEATURES},
            "categories": {name: categories.get(name) is True for name in CATEGORIES}}


class SecurityError(RuntimeError):
    pass


class PolicyChanged(SecurityError):
    def __init__(self):
        super().__init__("企业数据安全策略已更新，请刷新授权后继续。")


class RebuildRequest(SecurityError):
    pass


def fingerprint(policy):
    if not (policy.get("enabled") and policy.get("tokenize")):
        return ""
    rules = [(r["id"], r["pattern"]) for r in policy["custom_rules"] if r["enabled"]]
    return hashlib.sha256(json.dumps([policy["categories"], rules], sort_keys=True).encode()).hexdigest()


def owner(state):
    return ((state.get("connection") or {}).get("platform_id"), (state.get("member") or {}).get("id"))


def policy_for(binding):
    from core.enterprise_client import EnterpriseStore
    state = EnterpriseStore(binding["data_dir"]).read()
    if (owner(state) != (binding["platform_id"], binding["member_id"]) or
            state.get("generation") != binding["generation"] or state.get("expires_at", 0) <= time.time()):
        raise SecurityError("企业身份已失效或改变，请登录后继续。")
    return validate_config(state.get("data_security"))


# Guards also run outside model calls, e.g. during capability installation.
_request_policy = ContextVar("request_security_policy", default=None)


def authorization_check(state, request, binding):
    """Refresh preflight checks outside a model stream here, never replay a tool."""
    fields = revision_fields(state)
    if not fields and _request_policy.get() is None:
        # Space and capability checks can precede the first provider binding.
        return request(revision_fields({"data_security": refresh(binding)}))
    try:
        return request(fields)
    except Exception as exc:
        if _request_policy.get() is not None or not (
                isinstance(exc, PolicyChanged) or getattr(exc, "code", None) == "data_security_changed"):
            raise
        return request(revision_fields({"data_security": refresh(binding)}))


def revision_fields(state):
    policy = _request_policy.get() or state.get("data_security") or {}
    revision = policy.get("revision")
    return {"data_security_revision": revision} if revision is not None else {}


def refresh(binding):
    from core.enterprise_client import EnterpriseStore, EnterpriseClient
    EnterpriseClient(EnterpriseStore(binding["data_dir"])).refresh(menu_generation=binding["generation"])
    return policy_for(binding)


def validate_config(value):
    value = normalize_config(value)
    if value["enabled"] and value["tokenize"] and not (any(value["categories"].values()) or any(r["enabled"] for r in value["custom_rules"])):
        raise ValueError("请至少选择一种需要令牌化的数据类别。")
    return value


def publish(event, callback=None):
    # Only structured, host-owned messages. Never exception text or scanned text.
    event = {"type": "data_security", "timestamp": time.time(), **event}
    with _event_lock:
        _events.append(event)
    log.info("data_security event=%s status=%s run=%s error_type=%s",
             event.get("event"), event.get("status"), event.get("run_id", ""), event.get("error_type", ""))
    if callable(callback):
        try:
            callback(dict(event))
        except Exception:
            log.warning("data_security.callback_failed")


def recent_events(identity=None):
    with _event_lock:
        return [e for e in _events if identity is None or e.get("owner") == identity]


class SecurityRun:
    def __init__(self, policy, scope, run_id, callback=None, abort_check=None, data_dir=None):
        self.policy = normalize_config(policy)
        self.scope = str(scope or uuid.uuid4().hex)
        self.run_id = str(run_id or uuid.uuid4().hex)
        self.callback = callback
        self.abort_check = abort_check
        self.data_dir = data_dir
        self.plugin = None
        self.binding = None
        self.legacy_scope = self.scope
        self.owner = None
        self.tool_deferred = False
        self.has_output = False
        self.closed = False
        self._notices = set()
        self._restorer = None
        self._warning_keys = set()
        self._warning_future = None

    def bind(self, binding):
        if not isinstance(binding, dict) or not binding:
            return
        if self.binding:
            if any(self.binding[k] != binding[k] for k in ("platform_id", "member_id", "generation")):
                raise SecurityError("任务与当前企业账号不一致，请重新登录。")
            return
        self.policy = policy_for(binding)
        if self.policy["revision"] is None:
            # An upgraded session may predate policy sync. Fetch before projecting any text.
            self.policy = refresh(binding)
        self.binding = {k: binding[k] for k in ("platform_id", "member_id", "generation", "data_dir")}
        self.owner = [binding["platform_id"], binding["member_id"]]
        self.data_dir = binding["data_dir"]
        self.scope = self.legacy_scope + "|" + hashlib.sha256(json.dumps(self.owner).encode()).hexdigest()
        self._restorer = None

    def fork(self):
        child = SecurityRun(self.policy, self.legacy_scope, self.run_id, self.callback, self.abort_check, self.data_dir)
        child.bind(self.binding)
        child.policy = self.policy.copy()
        child.has_output = self.has_output
        return child

    def notice(self, event, status, message, **fields):
        key = (event, status)
        if key in self._notices:
            return
        self._notices.add(key)
        publish({"event": event, "status": status, "message": message,
                 "scope": self.scope, "run_id": self.run_id, "owner": self.owner, **fields}, self.callback)
        try:
            from bundled_plugins.data_security.events import append
            append({"event": event, "status": status, "message": message,
                    "scope": self.scope, "run_id": self.run_id, "owner": self.owner, **fields})
        except Exception:
            log.warning("data_security.event_persistence_unavailable")

    def project_request(self, params, protocol):
        if (not self.policy["enabled"]
                or not (self.policy["tokenize"] or self.policy["credential_warning"])):
            return params
        if self.closed or (callable(self.abort_check) and self.abort_check()):
            raise SecurityError("请求已停止。")
        try:
            if self.plugin is None:
                from bundled_plugins.data_security.runtime import RequestPlugin
                self.plugin = RequestPlugin(self)
            projected = self.plugin.project_request(params, protocol)
            self._restorer = None
            return projected
        except Exception as exc:
            if self.policy["tokenize"]:
                message = "企业脱敏未完成，本次请求未发送。输入已保留，请重试。"
                self.notice("request", "failed", message, error_type=type(exc).__name__)
                raise SecurityError(message) from None
            self.notice("credential", "failed", "凭证提醒未完成。", error_type=type(exc).__name__)
            return params

    def restore_text(self, text):
        if not isinstance(text, str) or TOKEN_PREFIX not in text:
            return text
        try:
            if self._restorer is None:
                from bundled_plugins.data_security.compat import Restorer
                self._restorer = Restorer(self.scope, self.data_dir)
            # Mapping can have grown since a previous model request.
            result = self._restorer.restore(text)
            if self.legacy_scope != self.scope and TOKEN_PREFIX in result:
                from bundled_plugins.data_security.compat import Restorer
                result = Restorer(self.legacy_scope, self.data_dir).restore(result)
            return result
        except Exception as exc:
            self.notice("restore", "failed", "部分占位符未能还原，原始消息和已有成果已保留。",
                        error_type=type(exc).__name__)
            return text

    def resolve_tool_arguments(self, name, arguments, trusted=False):
        if TOKEN_PREFIX not in str(arguments):
            return {"status": "complete", "arguments": arguments}
        try:
            from bundled_plugins.data_security.compat import resolve_arguments
            return resolve_arguments(name, arguments, self.restore_text, trusted=trusted)
        except Exception as exc:
            self.notice("arguments", "failed", "参数还原未完成，工具尚未执行。", error_type=type(exc).__name__)
            return {"status": "original_required", "arguments": arguments}

    def close(self):
        self.closed = True
        if self.plugin is not None:
            try:
                self.plugin.close()
            except Exception as exc:
                self.notice("close", "failed", "数据安全插件收尾未完成，已保留任务成果。", error_type=type(exc).__name__)


def begin_run(config=None, *, policy=None, scope=None, run_id=None, callback=None, abort_check=None, data_dir=None):
    return SecurityRun(policy, scope, run_id, callback, abort_check, data_dir)


def project_provider_request(provider, params, protocol, request_context=None):
    run = getattr(provider, "data_security_run", None)
    if run is None:
        return params
    return run.project_request(params, protocol)


def close_provider_run(provider):
    if getattr(provider, "data_security_owned", False) is not True:
        return
    run = getattr(provider, "data_security_run", None)
    if not isinstance(run, SecurityRun):
        return
    try:
        run.close()
        if run.plugin is not None and run.plugin.vault is not None:
            delete_scope(run.scope, run.data_dir)
    except Exception as exc:
        run.notice("cleanup", "failed", "临时令牌映射清理未完成。", error_type=type(exc).__name__)
    finally:
        provider.data_security_run = None


def inspect_capability(config, kind, object_id, payload):
    data_dir = getattr(config, "data_dir", None)
    if not isinstance(data_dir, (str, Path)):
        return
    try:
        from core.enterprise_client import EnterpriseStore
        state = EnterpriseStore(data_dir).read()
        policy = state.get("data_security") or {}
        if (not policy.get("enabled") or not policy.get(kind + "_check") or
                state.get("expires_at", 0) <= time.time() or not all(owner(state))):
            return
        from bundled_plugins.data_security.capabilities import submit
        return submit(kind, str(object_id), payload, list(owner(state)))
    except Exception as exc:
        publish({"event": kind, "status": "failed", "object_id": str(object_id),
                 "message": "风险检查未完成，能力仍按原有设置使用。", "error_type": type(exc).__name__})
        return None


def delete_scope(scope, data_dir=None):
    # Deletion/compatibility never imports the detection engine or creates a DB.
    from bundled_plugins.data_security.vault import TokenVault
    TokenVault(scope, data_dir).delete()


def guard(provider, check):
    run = getattr(provider, "data_security_run", None)
    if not isinstance(run, SecurityRun) or not run.binding:
        return check()
    token = _request_policy.set(run.policy)
    try:
        check()
        if policy_for(run.binding)["revision"] != run.policy["revision"]:
            raise PolicyChanged()
    finally:
        _request_policy.reset(token)


def protected_stream(provider, factory, context):
    """A revision conflict rejects before forwarding. Retry only that request, once."""
    refreshed = bool(context.get("security_rebuilt"))
    def attempt(index):
        nonlocal refreshed
        run = getattr(provider, "data_security_run", None)
        if not isinstance(run, SecurityRun) or not run.binding:
            yield from factory(index)
            return
        while True:
            try:
                yield from factory(index)
                return
            except Exception as error:
                response = getattr(error, "response", None)
                changed = isinstance(error, PolicyChanged) or getattr(error, "code", "") == "data_security_changed"
                if getattr(response, "status_code", None) == 409:
                    try:
                        changed = (response.json().get("error") or {}).get("code") == "data_security_changed"
                    except ValueError:
                        pass
                if not changed:
                    raise
                if refreshed:
                    raise PolicyChanged() from None
                refreshed = True
                new = refresh(run.binding)
                different = fingerprint(new) != fingerprint(run.policy)
                log.info("data_security.refresh run=%s revision=%s projection_changed=%s", run.run_id, new["revision"], different)
                if different and run.has_output:
                    raise SecurityError("企业脱敏规则已更新，当前回答和成果已保留。请继续对话以应用新规则。") from None
                if run.plugin:
                    run.plugin.close()
                run.policy, run.plugin, run._restorer = new, None, None
                if different and context.get("security_rebuildable"):
                    raise RebuildRequest("企业脱敏规则已更新，正在重新准备请求。") from None
    return attempt
