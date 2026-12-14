"""Optional enterprise access. Credentials stay in the native protected store."""
from __future__ import annotations

import base64
from concurrent.futures import Future
from contextlib import contextmanager
from functools import cached_property
import hashlib
import json
import logging
from pathlib import Path
import secrets
import sqlite3
import threading
import time
import uuid
from urllib.parse import quote, urlsplit

import httpx

from core.enterprise_connection import read_connection, validate_connection, check_update_connection

log = logging.getLogger(__name__)
MODEL_PREFIX = "enterprise:"
_ANY_GENERATION = object()
_GRANTS = "/api/v1/desktop/model-authorizations"


def _direct_models(state):
    return {m["id"]: m for m in state.get("models", []) if m.get("delivery") == "direct"}


def _grant_scope(state):
    connection = state.get("connection") or {}
    fields = [connection.get("platform_id"), connection.get("platform_url"), state.get("generation"),
              (state.get("member") or {}).get("id"), state.get("expires_at"), state.get("data_security"),
              _direct_models(state)]
    return hashlib.sha256(json.dumps(fields, sort_keys=True).encode()).hexdigest()


def _same_platform(left, right):
    return (left["platform_id"] == right["platform_id"]
            and left["platform_url"].rstrip("/") == right["platform_url"].rstrip("/"))


def _effective_connection(current, package):
    # A saved connection can be newer than the installed package.
    if current and current["config_version"] > package["config_version"]:
        return current
    return package


class EnterpriseError(RuntimeError):
    pass


class EnterpriseLoginExpired(EnterpriseError):
    pass


class EnterpriseGrantChanged(EnterpriseError):
    pass


class EnterpriseStore:
    def __init__(self, data_dir=None, protector=None):
        if data_dir is None:
            from core.env_utils import get_app_data_dir
            data_dir = get_app_data_dir()
        self.path = Path(data_dir) / "enterprise.sqlite3"
        self.protector = protector

    @contextmanager
    def db(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(self.path, timeout=10)
        try:
            db.execute("CREATE TABLE IF NOT EXISTS connection (id INTEGER PRIMARY KEY, public TEXT NOT NULL, secret BLOB)")
            db.execute("""CREATE TABLE IF NOT EXISTS direct_models (
                id INTEGER PRIMARY KEY, scope TEXT, renew_at REAL, expires_at REAL, protected BLOB)""")
            db.execute("BEGIN IMMEDIATE")
            yield db
            db.commit()
        except Exception:
            db.rollback()
            raise
        finally:
            db.close()

    def crypt(self):
        if self.protector is None:
            from core.credential_protection import create_credential_protector
            self.protector = create_credential_protector(self.path.parent)
        return self.protector

    def save_direct(self, state, grant):
        scope = _grant_scope(state)
        protected = self.crypt().protect(json.dumps({**grant, "scope": scope}).encode())
        with self.db() as db:
            row = db.execute("SELECT public FROM connection WHERE id=1").fetchone()
            if not row or _grant_scope(json.loads(row[0])) != scope:
                raise EnterpriseError("企业账号或授权已变化，旧授权未保存。")
            db.execute("INSERT OR REPLACE INTO direct_models VALUES(1,?,?,?,?)",
                       (scope, grant["renew_at"], grant["expires_at"], protected))
        log.info("enterprise.direct_renewed models=%d expires=%s", len(grant["models"]), grant["expires_at"])

    def direct_status(self, state):
        if not _direct_models(state) or not self.path.exists():
            return None
        with self.db() as db:
            row = db.execute("SELECT renew_at,expires_at FROM direct_models WHERE scope=?",
                             (_grant_scope(state),)).fetchone()
        return {"renew_at": row[0], "expires_at": row[1]} if row else {"renew_at": 0, "expires_at": 0}

    def purge_expired_direct(self):
        if self.path.exists():
            with self.db() as db:
                db.execute("DELETE FROM direct_models WHERE expires_at <= ?", (time.time(),))

    def invalidate_direct(self, state, *, expired=False):
        with self.db() as db:
            row = db.execute("SELECT public FROM connection WHERE id=1").fetchone()
            if row and _grant_scope(json.loads(row[0])) == _grant_scope(state):
                db.execute("DELETE FROM direct_models")
                if expired:
                    db.execute("UPDATE connection SET public=json_set(public,'$.expires_at',0),secret=NULL WHERE id=1")

    def direct_grant(self, state):
        with self.db() as db:
            row = db.execute("SELECT protected FROM direct_models WHERE id=1").fetchone()
        if not row:
            return None
        try:
            grant = json.loads(self.crypt().unprotect(row[0]))
        except Exception:
            raise EnterpriseError("无法读取本机企业授权，请在企业账号中刷新授权。") from None
        if grant["scope"] != _grant_scope(state) or grant["expires_at"] <= time.time():
            return None
        return grant

    @cached_property
    def package_connection(self):
        try:
            return read_connection(), ""
        except (OSError, ValueError) as exc:
            log.warning("enterprise.package_connection_error reason=%s", type(exc).__name__)
            return None, str(exc) if isinstance(exc, ValueError) else "无法读取安装包的企业连接配置。"

    def _saved(self):
        if not self.path.exists():
            return {}, None
        with self.db() as db:
            row = db.execute("SELECT public, secret FROM connection WHERE id=1").fetchone()
        return (json.loads(row[0]), row[1]) if row else ({}, None)

    def connection_status(self):
        package, error = self.package_connection
        if error:
            return {"connection_source": "package", "connection_error": error}
        saved, _ = self._saved()
        if not package:
            return saved
        current = saved.get("connection")
        if current and not _same_platform(current, package):
            return {"connection": package, "connection_source": "package", "previous_connection": current}
        return {**saved, "connection": _effective_connection(current, package), "connection_source": "package"}

    def read(self, *, secret=False):
        package, error = self.package_connection
        if error:
            return {}
        value, encrypted = self._saved()
        current = value.get("connection")
        if package and current:
            if not _same_platform(current, package):
                return {}
            value["connection"] = _effective_connection(current, package)
        if secret and encrypted:
            try:
                value["access_token"] = self.crypt().unprotect(encrypted).decode("utf-8")
            except Exception:
                raise EnterpriseError("企业登录凭据无法读取，请重新登录。") from None
        return value

    def write(self, value, token=None, *, expected_generation=_ANY_GENERATION):
        value = dict(value)
        value.pop("access_token", None)
        encrypted = self.crypt().protect(token.encode("utf-8")) if token else None
        with self.db() as db:
            row = db.execute("SELECT public, secret FROM connection WHERE id=1").fetchone()
            current_generation = json.loads(row[0]).get("generation") if row else None
            if expected_generation is not _ANY_GENERATION and current_generation != expected_generation:
                raise EnterpriseError("企业连接已改变，请重新操作。")
            db.execute("INSERT OR REPLACE INTO connection VALUES(1,?,?)",
                       (json.dumps(value, ensure_ascii=False), encrypted))
            if not token or current_generation != value.get("generation"):
                db.execute("DELETE FROM direct_models")
            if row and db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_audit_pending'").fetchone():
                identity = ((value.get("connection") or {}).get("platform_id"), (value.get("member") or {}).get("id"),
                            value.get("generation"))
                if not token or not all(identity):
                    db.execute("DELETE FROM chat_audit_pending")
                else:
                    db.execute("DELETE FROM chat_audit_pending WHERE (platform_id,member_id,generation) != (?,?,?)", identity)

        if row and current_generation != value.get("generation") and (self.path.parent / "knowledge_library.sqlite3").exists():
            from core.knowledge_library import KnowledgeStore
            KnowledgeStore(self.path.parent).purge_previous_enterprise()

    def weknora_account(self):
        state = self.read()
        if state.get("weknora_account") and state.get("expires_at", 0) > time.time():
            return {**state["weknora_account"], "generation": state["generation"]}
        return {}

    def update_authorization(self, session, me):
        """Merge only the fields owned by /me, keeping the current protected credential."""
        with self.db() as db:
            row = db.execute("SELECT public FROM connection WHERE id=1").fetchone()
            current = json.loads(row[0]) if row else {}
            if current.get("generation") != session["generation"]:
                raise EnterpriseError("企业连接已改变，请重新操作。")
            policy = me.get("data_security", {})
            previous = current.get("data_security", {})
            if previous.get("revision", 0) > policy.get("revision", 0):
                policy = previous  # A late refresh cannot roll back a newer policy.
            updated = {**current, "connection": session["connection"], "member": me["member"],
                       "models": me["models"], "data_security": policy,
                       "chat_audit_version": me.get("chat_audit_version", 0)}
            if updated != current:
                if _grant_scope(current) != _grant_scope(updated):
                    db.execute("DELETE FROM direct_models")
                db.execute("UPDATE connection SET public=? WHERE id=1", (json.dumps(updated, ensure_ascii=False),))
            previous_member = current.get("member") or {}
            account_changed = previous_member != updated["member"] or previous != policy
            models_changed = (current.get("models", []) != updated["models"] or
                              previous_member.get("default_model_id") != updated["member"].get("default_model_id"))
            return updated, models_changed, account_changed

    def connection(self):
        status = self.connection_status()
        if status.get("connection_error"):
            raise EnterpriseError(status["connection_error"])
        if status.get("previous_connection"):
            raise EnterpriseError("请先在企业账号设置中确认切换到安装包提供的企业。")
        if not status.get("connection"):
            raise EnterpriseError("请先连接企业平台。")
        return status["connection"]

    def profiles(self):
        try:
            return self._profiles()
        except (sqlite3.DatabaseError, OSError, ValueError, TypeError, KeyError) as exc:
            # Optional enterprise state must not hide the user's personal models.
            # The connection panel reads the same state and presents the error.
            log.error("enterprise.profiles_unavailable reason=%s", type(exc).__name__)
            return []

    def _profiles(self):
        state = self.read()
        if not state.get("member") or state.get("expires_at", 0) <= time.time():
            return []
        connection = state["connection"]
        binding = {"platform_id": connection["platform_id"], "member_id": state["member"]["id"],
                   "generation": state["generation"], "data_dir": str(self.path.parent)}
        status = self.direct_status(state)
        return [{**m.get("options", {}), "id": MODEL_PREFIX + connection["platform_id"] + ":" + m["id"],
                 **({"authorization_until": status["expires_at"]} if m.get("delivery") == "direct" else {}),
                 "display_name": m["name"], "model_name": m["model_name"], "provider": m["provider"],
                 "provider_type": m["provider"], "channel_id": MODEL_PREFIX + connection["platform_id"],
                 "member_default": m["id"] == state["member"].get("default_model_id"),
                 "provider_display_name": connection["platform_name"], "channel_display_name": connection["platform_name"] + " · 企业",
                 "base_url": m["base_url"], "api_protocol": m["protocol"], "api_key": "enterprise-session",
                 "enterprise": {**binding, "model_id": m["id"], "model_revision": m.get("revision", 1)}} for m in state.get("models", [])]

    def bound_session(self, binding):
        state = self.read(secret=True)
        if (state.get("generation") != binding.get("generation")
                or (state.get("member") or {}).get("id") != binding.get("member_id")
                or (state.get("connection") or {}).get("platform_id") != binding.get("platform_id")
                or state.get("expires_at", 0) <= time.time() or not state.get("access_token")):
            raise EnterpriseError("本轮企业身份已失效或改变。输入已保留，请登录后重新发起本轮。")
        if binding.get("model_id") not in {m["id"] for m in state.get("models", [])}:
            raise EnterpriseError("此企业模型已不可用，请刷新企业连接并重新选择。")
        current = next(m for m in state["models"] if m["id"] == binding["model_id"])
        if current.get("revision", 1) != binding.get("model_revision", 1):
            raise EnterpriseError("企业模型配置已更新，请重新发起本轮，输入和已有输出仍保留。")
        return state


class EnterpriseClient:
    def __init__(self, store=None, *, transport=None):
        self.store = store or EnterpriseStore()
        self.transport = transport
        self._refresh_lock = threading.Lock()
        self._refreshes = {}

    def request(self, connection, method, path, *, token="", payload=None):
        loopback = urlsplit(connection["platform_url"]).hostname in {"localhost", "127.0.0.1", "::1"}
        try:
            with httpx.Client(transport=self.transport, timeout=20, follow_redirects=False,
                              trust_env=not loopback) as client:
                response = client.request(method, connection["platform_url"].rstrip("/") + path, json=payload,
                                          headers={"Authorization": "Bearer " + token} if token else {})
            if response.status_code in (401, 403) and path in ("/api/v1/me", _GRANTS):
                raise EnterpriseLoginExpired("企业登录已失效，请重新登录。")
            if path == _GRANTS and response.status_code == 409:
                raise EnterpriseGrantChanged("企业授权已变化，请刷新授权。")
            data = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            log.warning("enterprise.request_failed method=%s loopback=%s reason=%s", method, loopback, type(exc).__name__)
            raise EnterpriseError("暂时无法连接企业平台，请检查网络后重试。") from None
        if not response.is_success:
            if path == _GRANTS:
                raise EnterpriseError("无法获取企业模型授权，请刷新授权。")
            if (data.get("error") or {}).get("code") == "data_security_changed":
                from core.data_security import PolicyChanged
                raise PolicyChanged()
            raise EnterpriseError(str((data.get("error") or {}).get("message") or "企业平台未完成请求，请重试。"))
        return data

    def renew_direct(self, state, token):
        models = _direct_models(state)
        if not models:
            return
        payload = {"platform_id": state["connection"]["platform_id"], "member_id": state["member"]["id"],
                   "models": {key: m.get("revision", 1) for key, m in models.items()},
                   "data_security_revision": (state.get("data_security") or {}).get("revision")}
        start = time.time()
        try:
            data = self.request(state["connection"], "POST", _GRANTS, token=token, payload=payload)
        except (EnterpriseLoginExpired, EnterpriseGrantChanged) as exc:
            self.store.invalidate_direct(state, expired=isinstance(exc, EnterpriseLoginExpired))
            raise
        try:
            supplied = data["models"]
            lifetime = data["expires_at"] - data["issued_at"]
            percent = data["renew_percent"]
            if (not 0 < lifetime <= 86400 or not 10 <= percent <= 90 or type(data["allow_offline"]) is not bool
                    or set(models) != set(supplied)):
                raise ValueError()
            for key, model in models.items():
                entry = supplied[key]
                if (not isinstance(entry["api_key"], str) or not entry["api_key"].strip()
                        or any(entry[name] != model[name] for name in ("base_url", "model_name", "protocol", "revision"))):
                    raise ValueError()
            expires = min(start + lifetime, state["expires_at"], data["expires_at"])
            if expires <= time.time():
                raise ValueError()
        except (KeyError, TypeError, ValueError, OverflowError):
            raise EnterpriseError("企业模型授权无效，请刷新授权。") from None
        # A renewal cannot extend the login itself. Avoid repeated renewals just before logout.
        renew_at = expires if expires >= int(state["expires_at"]) else start + (expires - start) * (100 - percent) / 100
        self.store.save_direct(state, {"models": supplied, "expires_at": expires,
                                       "renew_at": renew_at, "allow_offline": data["allow_offline"]})

    def inspect(self, connection):
        connection = validate_connection(connection)
        info = self.request(connection, "GET", "/api/v1/platform-info")
        if info.get("platform_id") != connection["platform_id"] or 1 not in info.get("supported_api_versions", []):
            raise EnterpriseError("企业标识或接口版本不匹配，未连接此平台。")
        return self.request(connection, "GET", "/api/v1/auth/providers")["items"]

    def bind(self, connection=None, *, use_package=False, confirm_switch=False):
        package, error = self.store.package_connection
        if error:
            raise EnterpriseError(error)
        if use_package:
            if not package:
                raise EnterpriseError("未找到安装包提供的企业连接。")
            connection = package
        elif package:
            raise EnterpriseError("此安装包已指定企业平台。")
        connection = validate_connection(connection)
        old, _ = self.store._saved()
        current = old.get("connection")
        if current and _same_platform(current, connection):
            if use_package or current == connection:
                return False
            check_update_connection(current, connection)
        elif current and use_package and not confirm_switch:
            raise EnterpriseError("请先在企业账号设置中确认切换到安装包提供的企业。")
        self.inspect(connection)
        self.store.write({"connection": connection, "generation": uuid.uuid4().hex,
                          "client_id": old.get("client_id") or uuid.uuid4().hex},
                         expected_generation=old.get("generation"))
        return True

    def login(self, provider, cancel, open_browser, *, username="", password=""):
        connection = self.store.connection()
        if cancel.is_set():
            raise EnterpriseError("企业登录已取消。")
        state = self.store.read()
        verified = False
        if not state:
            verified = self.bind(use_package=True)
            state = self.store.read()
        if not state or not _same_platform(state["connection"], connection):
            raise EnterpriseError("企业连接已改变，请重新操作。")
        generation = state["generation"]
        providers = [] if verified else self.inspect(connection)
        if cancel.is_set():
            raise EnterpriseError("企业登录已取消。")
        from core.knowledge_library import KnowledgeService, KnowledgeStore
        library = None
        if any(item.get("weknora_enabled") for item in providers if not provider or item["id"] == provider["id"]):
            library = KnowledgeService(KnowledgeStore(self.store.path.parent))
            attempt = library.store.begin_login("weknora")
        if provider and provider["mode"] == "ldap":
            result = self.request(connection, "POST", "/api/v1/auth/ldap", payload={
                "mode": "desktop", "provider_id": provider["id"], "username": username, "password": password})
        else:
            verifier = secrets.token_urlsafe(48)
            challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
            transaction = self.request(connection, "POST", "/api/v1/auth/transactions", payload={
                "mode": "desktop", "provider_id": (provider or {}).get("id"), "code_challenge": challenge})
            transaction_id = quote(transaction["id"], safe="")
            path = "/api/v1/auth/transactions/" + transaction_id
            completed = False
            try:
                login_url = transaction.get("login_url", "")
                browser_url = urlsplit(login_url)
                if (browser_url.scheme not in {"http", "https"} or not browser_url.hostname
                        or browser_url.username or browser_url.password or browser_url.query or browser_url.fragment
                        or not browser_url.path.endswith("/auth/start/" + transaction_id)):
                    raise EnterpriseError("企业平台返回的浏览器登录地址无效，请联系管理员检查登录配置。")
                open_browser(login_url)
                deadline = time.monotonic() + 600
                while not cancel.wait(1.5) and time.monotonic() < deadline:
                    result = self.request(connection, "POST", path + "/status", payload={"verifier": verifier})
                    if result.get("status") in {"failed", "cancelled", "consumed"}:
                        raise EnterpriseError("企业认证未完成，请重新登录。")
                    if result.get("handoff_code"):
                        result = self.request(connection, "POST", path + "/exchange", payload={
                            "verifier": verifier, "handoff_code": result["handoff_code"]})
                        completed = True
                        break
                if not completed:
                    raise EnterpriseError("企业登录已取消或超时，可重新登录。")
            finally:
                if not completed:
                    try:
                        self.request(connection, "POST", path + "/cancel", payload={"verifier": verifier})
                    except EnterpriseError:
                        log.warning("enterprise.login_cancel_remote_failed")
        token = result["access_token"]
        if cancel.is_set():
            self.request(connection, "POST", "/api/v1/auth/logout", token=token)
            raise EnterpriseError("企业登录已取消。")
        me = self.request(connection, "GET", "/api/v1/me", token=token)
        if me.get("platform_id") != connection["platform_id"]:
            raise EnterpriseError("企业身份校验失败。")
        state.update(connection=connection, member=me["member"], models=me["models"], expires_at=result["expires_at"], generation=uuid.uuid4().hex,
                     data_security=me.get("data_security", {}), chat_audit_version=me.get("chat_audit_version", 0))
        link = result.get("weknora")
        state.pop("weknora_account", None)
        if link:
            state["weknora_account"] = {"url": link["url"], "username": link["username"]}
        try:
            self.store.write(state, token, expected_generation=generation)
        except Exception:
            self.request(connection, "POST", "/api/v1/auth/logout", token=token)
            raise
        if _direct_models(state):
            self.renew_direct(state, token)
        if link:
            from core.knowledge_library import KnowledgeError
            if library is None:
                library = KnowledgeService(KnowledgeStore(self.store.path.parent))
                attempt = library.store.begin_login("weknora")
            try:
                library.save_login(link["url"], link["username"], link, attempt, cancel.is_set, state["generation"])
            except KnowledgeError as exc:
                if exc.code != "cancelled":
                    raise
        log.info("enterprise.login_completed platform=%s member=%s", connection["platform_id"], me["member"]["id"])
        return state

    def refresh(self, *, menu_generation=None, on_change=None):
        with self._refresh_lock:
            state = self.store.read(secret=True)
            generation = state.get("generation")
            if menu_generation is not None and (
                    generation != menu_generation or not state.get("member") or state.get("expires_at", 0) <= time.time()):
                return None
            token = state.get("access_token")
            if not token:
                if menu_generation is not None:
                    return None
                raise EnterpriseError("请先登录企业账号。")
            pending = self._refreshes.get(generation)
            if pending is None:
                self._refreshes[generation] = future = Future()
        if pending is not None:
            return pending.result()
        source = "picker" if menu_generation is not None else "manual"
        try:
            log.info("enterprise.refresh_started source=%s", source)
            me = self.request(state["connection"], "GET", "/api/v1/me", token=token)
            if me.get("platform_id", state["connection"]["platform_id"]) != state["connection"]["platform_id"] or me["member"]["id"] != state["member"]["id"]:
                raise EnterpriseLoginExpired("企业身份已变化，请重新登录。")
            updated, models_changed, member_changed = self.store.update_authorization(state, me)
            try:
                self.renew_direct(updated, token)
            finally:
                if on_change:
                    on_change(models_changed or bool(_direct_models(updated)), member_changed)
            log.info("enterprise.refresh_completed source=%s models=%d changed=%s",
                     source, len(updated["models"]), models_changed)
            future.set_result(updated)
            return updated
        except Exception as exc:
            if isinstance(exc, EnterpriseLoginExpired) and _direct_models(state):
                self.store.invalidate_direct(state, expired=True)
                if on_change:
                    on_change(True, True)
            log.warning("enterprise.refresh_failed source=%s reason=%s", source, type(exc).__name__)
            future.set_exception(exc)
            raise
        finally:
            with self._refresh_lock:
                del self._refreshes[generation]

    def logout(self):
        state = self.store.read(secret=True)
        if not state.get("connection"):
            raise EnterpriseError("当前没有可退出的企业账号。")
        token = state.get("access_token")
        # Invalidate local bindings immediately, even if the platform is unavailable.
        self.store.write({"connection": state["connection"], "client_id": state["client_id"], "generation": uuid.uuid4().hex},
                         expected_generation=state["generation"])
        if token:
            try:
                self.request(state["connection"], "POST", "/api/v1/auth/logout", token=token)
            except EnterpriseError:
                raise EnterpriseError("已退出本机；中心会话暂未注销，将在到期后失效。") from None


def submission(profile, text, *, previous=None):
    """Called only by the user submission boundary, never by history scanning."""
    binding = (profile or {}).get("enterprise")
    if not binding or not str(text).strip():
        return None
    identity = {k: binding[k] for k in ("platform_id", "member_id", "generation")}
    if (previous and all((previous.get("identity") or {}).get(k) == identity[k] for k in ("platform_id", "member_id"))
            and previous.get("text") == str(text)):
        return {**previous, "identity": identity}
    return {"id": uuid.uuid4().hex, "text": str(text), "sent_at": time.time(), "identity": identity}


def questions_for_binding(items, binding):
    identity = {k: binding.get(k) for k in ("platform_id", "member_id", "generation")}
    return [{k: q[k] for k in ("id", "text", "sent_at")} for q in items if q and q.get("identity") == identity]
