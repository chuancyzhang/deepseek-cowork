"""Cowork platform HTTP application. Start via the documented server module."""
from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import html
import json
import logging
import os
from pathlib import Path
from string import Template
import time
import uuid
from urllib.parse import parse_qs

from fastapi import FastAPI, Request, Response
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.background import BackgroundTask
import httpx
from sqlalchemy import delete, select, update

from . import branding
from .database import BrandImage
from .auth import Authentication, oauth_compatibility_preset
from .administrator import AdministratorAccess
from .capabilities import Capabilities, capability_router
from . import data_security
from .chat_audit import ChatAudit, chat_audit_router
from .config import Settings
from .database import (AuditEvent, AuthSource, ClientRelease, Database, LoginSession, LoginTransaction,
                       LocalAdministrator, LoginEntry, Member, Model, Platform, Question)
from .management import Management, member_view, model_view, super_admin_id
from .releases import Releases, public_release, desktop_manifest, normalize_report
from .security import PlatformError, Vault, digest
from .team_spaces import TeamSpaces
from .team_space_routes import team_space_router

log = logging.getLogger(__name__)
UI = Path(__file__).resolve().parent.parent / "ui"
PROTOCOL_PATHS = {"chat_completions": "chat/completions", "responses": "responses", "anthropic": "v1/messages"}


async def read_json(request, maximum=1024 * 1024):
    if request.headers.get("content-type", "").split(";", 1)[0].strip() != "application/json":
        raise PlatformError("json_required", "此接口需要 JSON 请求。", 415)
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > maximum:
            raise PlatformError("request_too_large", "请求内容超过允许大小。", 413)
    try:
        payload = json.loads(data)
        if not isinstance(payload, dict):
            raise ValueError()
        return payload
    except (ValueError, UnicodeDecodeError):
        raise PlatformError("invalid_json", "请求内容不是有效的 JSON 对象。") from None


def create_app(settings=None, *, transport=None):
    settings = settings or Settings.from_env()
    settings.data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    database = Database(settings)
    administrator = AdministratorAccess(settings, database)
    vault = Vault(settings.encryption_key)
    management = Management(settings, database, vault)
    capabilities = Capabilities(settings, database)
    chat_audit = ChatAudit(settings, database, vault, management)
    releases = Releases(settings, database)
    team_spaces = TeamSpaces(settings, database)
    cleanup_state = {"last_success_at": None, "chats_deleted": 0, "error": ""}
    jobs = set()
    brand_upload_slots = asyncio.Semaphore(2)

    def cleanup():
        now = time.time()
        with database.transaction() as db:
            # Existing question records still expire on their original schedule.
            count = db.execute(delete(Question).where(Question.expires_at <= now)).rowcount
            chat_count = chat_audit.cleanup(db, now)
            branding.cleanup(db, now)
            db.execute(delete(LoginSession).where(LoginSession.expires_at <= now))
            db.execute(delete(LoginTransaction).where(LoginTransaction.expires_at <= now))
            if count:
                database.audit(db, "questions.expired", target=str(count))
        team_spaces.cleanup_uploads()
        cleanup_state.update(last_success_at=now, chats_deleted=chat_count, error="")
        return count

    async def cleanup_loop():
        while True:
            await asyncio.sleep(settings.cleanup_seconds)
            try:
                await asyncio.to_thread(cleanup)
            except Exception as exc:
                cleanup_state["error"] = "到期清理未完成，后台将重试。"
                log.error("audit.cleanup_failed reason=%s", type(exc).__name__)

    @asynccontextmanager
    async def lifespan(app):
        database.migrate(settings)
        administrator.prepare()
        team_spaces.recover_uploads()
        # Interrupted processing cannot be inferred complete from temporary files.
        with database.transaction() as db:
            db.execute(update(ClientRelease).where(ClientRelease.state == "processing")
                       .values(state="failed", error="服务中断，处理未完成；可重新处理完整源文件。"))
            db.execute(update(ClientRelease).where(ClientRelease.state == "draft", ClientRelease.stage.in_(["receive", "import_pending"]))
                       .values(state="failed", error="上传或导入中断，请重新上传或导入。"))
        cleanup()
        async with httpx.AsyncClient(transport=transport, follow_redirects=False,
                timeout=httpx.Timeout(connect=15, read=settings.model_read_timeout, write=60, pool=15),
                limits=httpx.Limits(max_connections=settings.max_model_concurrency + 20, max_keepalive_connections=20)) as client:
            app.state.http = client
            app.state.auth = Authentication(settings, database, vault, client)
            app.state.model_slots = asyncio.Semaphore(settings.max_model_concurrency)
            cleaner = asyncio.create_task(cleanup_loop())
            try:
                yield
            finally:
                cleaner.cancel()
                await asyncio.gather(cleaner, return_exceptions=True)
                with database.transaction() as db:
                    db.execute(update(ClientRelease).where(ClientRelease.state == "processing")
                               .values(state="failed", error="服务正在停止，处理未完成。"))
                if jobs:
                    await asyncio.gather(*jobs, return_exceptions=True)
        database.close()

    app = FastAPI(title="Cowork 企业平台", version="1.0", lifespan=lifespan,
                  docs_url=None, redoc_url=None, openapi_url=None, root_path=settings.path_prefix)
    app.state.settings, app.state.database, app.state.vault = settings, database, vault
    app.state.management, app.state.releases, app.state.cleanup = management, releases, cleanup
    app.state.team_spaces = team_spaces
    app.state.capabilities = capabilities

    def principal(request, *, admin=False):
        authorization = request.headers.get("authorization", "")
        bearer = authorization[7:] if authorization.lower().startswith("bearer ") else ""
        # Anthropic SDK uses x-api-key for the Cowork session on the local gateway.
        bearer = bearer or (request.headers.get("x-api-key", "") if "/gateway/models/" in request.url.path else "")
        raw = bearer or request.cookies.get("cowork_session", "")
        user = management.principal(raw, cookie=not bool(bearer),
                                    csrf=request.headers.get("x-csrf-token"), writing=request.method not in {"GET", "HEAD"})
        return management.administrator(user) if admin else user

    def set_session(response, session):
        options = dict(secure=settings.secure_cookie, samesite="lax", path=settings.path_prefix or "/",
                       max_age=session["expires_in"])
        response.set_cookie("cowork_session", session["access_token"], httponly=True, **options)
        response.set_cookie("cowork_csrf", session["csrf_token"], httponly=False, **options)
        return response

    app.include_router(team_space_router(team_spaces, principal, read_json))
    app.include_router(capability_router(capabilities, principal, read_json))
    app.include_router(data_security.router(database, principal, read_json))
    app.include_router(chat_audit_router(chat_audit, principal, read_json, team_spaces, lambda: app.state.capabilities))

    @app.exception_handler(PlatformError)
    async def platform_error(request, exc):
        return JSONResponse({"error": {"code": exc.code, "type": exc.code, "message": exc.message},
                             "request_id": getattr(request.state, "request_id", "")}, status_code=exc.status)

    @app.exception_handler(Exception)
    async def unexpected_error(request, exc):
        log.error("request.failed request=%s reason=%s", getattr(request.state, "request_id", ""), type(exc).__name__)
        return JSONResponse({"error": {"code": "server_error", "message": "服务器未完成此操作；内容未被确认保存，请重试或联系管理员。"},
                             "request_id": getattr(request.state, "request_id", "")}, status_code=500)

    @app.middleware("http")
    async def security_headers(request, call_next):
        request.state.request_id = uuid.uuid4().hex
        origin = request.headers.get("origin")
        if request.method not in {"GET", "HEAD", "OPTIONS"} and origin and origin != settings.origin:
            log.warning("request.origin_rejected request=%s method=%s reason=%s",
                        request.state.request_id, request.method,
                        "opaque_origin" if origin == "null" else "origin_mismatch")
            return JSONResponse({"error": {"code": "origin_rejected", "message": "请求来源不匹配，请从平台页面重新操作。"}}, status_code=403)
        response = await call_next(request)
        response.headers["X-Request-ID"] = request.state.request_id
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        response.headers["Content-Security-Policy"] = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
        response.headers["Cache-Control"] = "no-store"
        if getattr(request.state, "brand_image", False) and response.status_code == 200:
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
            response.headers["Content-Security-Policy"] = "sandbox"
        return response

    def current_brand():
        with database.transaction() as db:
            return branding.describe(branding.published(db))

    @app.get("/api/v1/admin/branding")
    def get_brand(request: Request):
        principal(request, admin=True)
        return branding.with_asset_urls(current_brand(), settings.path_prefix)

    @app.put("/api/v1/admin/branding")
    async def update_brand(request: Request):
        actor = principal(request, admin=True)["id"]
        async with brand_upload_slots:
            payload = await read_json(request, 6 * 1024 * 1024)
            saved = await asyncio.to_thread(branding.publish, database, actor, payload)
        return branding.with_asset_urls(saved, settings.path_prefix)

    @app.get("/api/v1/branding/assets/{digest}.png")
    def brand_image(digest: str, request: Request):
        with database.transaction() as db:
            if digest not in branding.published(db).images.values():
                raise PlatformError("not_found", "品牌资源不存在。", 404)
            asset = db.get(BrandImage, digest)
            if not asset:
                raise PlatformError("not_found", "品牌资源不存在。", 404)
            request.state.brand_image = True
            return Response(content=asset.png, media_type="image/png")

    def auth_page(markup, **kwargs):
        brand = current_brand()
        favicon, picture = branding.chrome(brand, settings.path_prefix)
        name = html.escape(brand["name"])
        markup = markup.replace("</title>", " · " + name + "</title>" + favicon, 1)
        markup = markup.replace("<h1>", picture + "<h1>", 1) if "<h1>" in markup else markup.replace("<p>", picture + "<p>", 1)
        return HTMLResponse(markup, **kwargs)

    @app.get("/healthz")
    def health():
        with database.transaction() as db:
            platform = db.get(Platform, 1)
            return {"status": "ok", "schema_version": platform.schema_version}

    @app.get("/api/v1/platform-info")
    def platform_info():
        with database.transaction() as db:
            platform = db.get(Platform, 1)
            return {"branding": branding.with_asset_urls(branding.describe(branding.published(db)), settings.path_prefix),
                    "platform_id": platform.platform_id, "platform_name": platform.name,
                    "config_version": platform.config_version, "supported_api_versions": [1],
                    "client_distribution": {"app_layouts": ["electron"], "target_os": ["windows"], "arch": ["x64"]},
                    "build": {"version": os.environ.get("COWORK_BUILD_VERSION", "source"),
                              "source_sha256": os.environ.get("COWORK_BUILD_SOURCE", "")},
                    "team_spaces": {"version": 1, "minimum_client_version": 1},
                    "enterprise_capabilities": {"version": 1},
                    "chat_audit": {"version": 1, "retention_days": 30, "platform_events_days": 90}}

    @app.get("/api/v1/auth/providers")
    def providers():
        return {"items": app.state.auth.public_sources()}

    @app.get("/api/v1/setup")
    def setup_status():
        return administrator.status()

    @app.post("/api/v1/setup")
    async def setup_administrator(request: Request):
        payload = await read_json(request, 8192)
        member_id = await asyncio.to_thread(administrator.initialize, payload)
        return set_session(JSONResponse({"status": "completed"}), app.state.auth.session(member_id, "web"))

    @app.post("/api/v1/auth/administrator")
    async def administrator_login(request: Request):
        payload = await read_json(request, 8192)
        member_id = await asyncio.to_thread(administrator.login, payload)
        return set_session(JSONResponse({"status": "completed"}), app.state.auth.session(member_id, "web"))

    @app.post("/api/v1/auth/transactions")
    async def begin_login(request: Request):
        payload = await read_json(request, 8192)
        test_actor = principal(request, admin=True)["id"] if payload.get("test") else ""
        return await app.state.auth.begin(payload.get("provider_id"), payload.get("mode", "web"),
                                          payload.get("code_challenge", ""), test_actor=test_actor)

    @app.get("/auth/start/{transaction_id}")
    def launch_login(transaction_id: str):
        url, browser_token = app.state.auth.launch(transaction_id)
        response = RedirectResponse(url, status_code=302)
        response.set_cookie("cowork_login_" + transaction_id, browser_token, secure=settings.secure_cookie,
                            httponly=True, samesite="lax", path=(settings.path_prefix or "") + "/auth", max_age=600)
        return response

    @app.get("/auth/callback/{provider_id}")
    async def login_callback(provider_id: str, request: Request):
        try:
            result = await app.state.auth.callback(provider_id, request.query_params.get("state", ""),
                                                   request.query_params.get("code", ""), request.cookies,
                                                   upstream_error="error" in request.query_params)
        except PlatformError as exc:
            return auth_page("<!doctype html><html lang='zh-CN'><meta charset='utf-8'><title>登录未完成</title>"
                "<h1>登录未完成</h1><p>" + html.escape(exc.message) + "</p><p>客户端输入和本机历史仍保留。"
                "桌面用户请返回客户端重新登录。</p><a href='" + html.escape(settings.public_url + "/app", quote=True) + "'>返回企业平台</a></html>", status_code=exc.status)
        return login_completed(result)

    def login_completed(result):
        if result["mode"] == "web":
            response = set_session(RedirectResponse(settings.public_url + "/app", status_code=303), result)
        else:
            message = "认证配置已验证，可返回管理页面启用。" if result["mode"] == "test" else "登录已完成，请返回客户端。"
            response = auth_page("<!doctype html><html lang='zh-CN'><meta charset='utf-8'><title>登录完成</title><p>" + message + "</p></html>")
        response.delete_cookie("cowork_login_" + result["transaction_id"], path=(settings.path_prefix or "") + "/auth")
        return response

    def directory_form(transaction_id, cookies, *, username="", error="", status=200):
        transaction = app.state.auth.directory_transaction(transaction_id, cookies)
        action = html.escape(settings.public_url + "/auth/directory/" + transaction_id, quote=True)
        stylesheet = html.escape(settings.path_prefix + "/assets/platform.css", quote=True)
        return auth_page("<!doctype html><html lang='zh-CN'><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'>"
            "<title>企业账号登录</title><link rel='stylesheet' href='" + stylesheet + "'><main><section class='login'><h1>登录"
            + html.escape(current_brand()["name"]) + "</h1><p>请输入企业账号密码，登录后返回客户端。</p>"
            + ("<p role='alert'>" + html.escape(error) + "</p>" if error else "")
            + "<form class='form' method='post' action='" + action + "'><input type='hidden' name='state' value='"
            + html.escape(transaction["state"], quote=True) + "'><label>账号<input name='username' autocomplete='username' required maxlength='512' value='"
            + html.escape(username, quote=True) + "'></label><label>密码<input name='password' type='password' autocomplete='current-password' required maxlength='4096'></label>"
            "<button class='primary'>登录</button></form></section></main></html>", status_code=status,
            # no-referrer makes native form POSTs send Origin: null. Keep the
            # origin for CSRF validation without disclosing transaction paths.
            headers={"Referrer-Policy": "strict-origin"})

    @app.get("/auth/directory/{transaction_id}")
    def directory_login_page(transaction_id: str, request: Request):
        return directory_form(transaction_id, request.cookies)

    @app.post("/auth/directory/{transaction_id}")
    async def directory_login_submit(transaction_id: str, request: Request):
        if request.headers.get("content-type", "").split(";", 1)[0] != "application/x-www-form-urlencoded":
            raise PlatformError("form_required", "请通过登录页面提交。", 415)
        data = bytearray()
        async for chunk in request.stream():
            data.extend(chunk)
            if len(data) > 32768:
                raise PlatformError("request_too_large", "登录内容过长。", 413)
        try:
            fields = parse_qs(data.decode("utf-8"), max_num_fields=3)
            if any(len(v) != 1 for v in fields.values()):
                raise ValueError()
        except (ValueError, UnicodeDecodeError):
            raise PlatformError("invalid_login", "登录表单无效，请重新打开。") from None
        transaction = app.state.auth.directory_transaction(transaction_id, request.cookies)
        username = fields.get("username", [""])[0]
        if fields.get("state", [""])[0] != transaction["state"]:
            raise PlatformError("login_binding_failed", "登录表单已失效，请在原窗口重试。", 403)
        try:
            result = await app.state.auth.callback(transaction["provider_id"], fields.get("state", [""])[0], "", request.cookies,
                                                   credentials=(username, fields.get("password", [""])[0]))
        except PlatformError as exc:
            if exc.code in {"ldap_failed", "invalid_credentials"}:
                try:
                    return directory_form(transaction_id, request.cookies, username=username, error=exc.message, status=exc.status)
                except PlatformError:
                    return auth_page("<!doctype html><html lang='zh-CN'><meta charset='utf-8'><title>登录未完成</title>"
                        "<h1>登录未完成</h1><p>本次登录尝试已结束。请返回客户端重新登录，或联系管理员检查账号与认证配置。</p></html>", status_code=401)
            if exc.code in {"account_locked", "account_changed", "member_disabled", "source_changed", "source_disabled", "web_admin_required"}:
                return auth_page("<!doctype html><html lang='zh-CN'><meta charset='utf-8'><title>登录未完成</title>"
                    "<h1>登录未完成</h1><p>" + html.escape(exc.message) + "</p><p>客户端输入和本机历史仍保留。"
                    "请按提示处理后返回客户端重新登录。</p><a href='" + html.escape(settings.public_url + "/app", quote=True)
                    + "'>返回企业平台</a></html>", status_code=exc.status)
            raise
        return login_completed(result)

    @app.post("/api/v1/auth/transactions/{transaction_id}/status")
    async def login_status(transaction_id: str, request: Request):
        payload = await read_json(request, 8192)
        return app.state.auth.desktop_status(transaction_id, payload.get("verifier", ""))

    @app.post("/api/v1/auth/transactions/{transaction_id}/exchange")
    async def exchange(transaction_id: str, request: Request):
        payload = await read_json(request, 8192)
        return app.state.auth.desktop_status(transaction_id, payload.get("verifier", ""), handoff=payload.get("handoff_code", ""))

    @app.post("/api/v1/auth/transactions/{transaction_id}/cancel")
    async def cancel_login(transaction_id: str, request: Request):
        payload = await read_json(request, 8192)
        return app.state.auth.desktop_status(transaction_id, payload.get("verifier", ""), cancel=True)

    @app.post("/api/v1/auth/ldap")
    async def ldap_login(request: Request):
        payload = await read_json(request, 16384)
        kind = payload.get("mode", "web")
        if kind not in {"web", "desktop"}:
            raise PlatformError("invalid_login", "登录方式无效。")
        actor = principal(request, admin=True)["id"] if payload.get("test") else ""
        result = await app.state.auth.ldap_login(payload.get("provider_id"), payload.get("username", ""),
                                                payload.get("password", ""), kind=kind, test_actor=actor)
        if actor:
            return result
        return set_session(JSONResponse({"status": "completed"}), result) if kind == "web" else result

    @app.get("/api/v1/me")
    def me(request: Request):
        user = principal(request)
        with database.transaction() as db:
            founder = db.get(LocalAdministrator, 1)
            can_assign_admin = user["id"] == super_admin_id(db, settings, founder)
        models = management.models(user["id"])
        if user["default_model_id"] not in {m["id"] for m in models}:
            user["default_model_id"] = next((m["id"] for m in models if m["enterprise_default"]),
                                            models[0]["id"] if models else "")
        return {"member": user, "models": models, "platform_id": settings.platform_id,
                "can_assign_admin": can_assign_admin, "data_security": data_security.policy(database),
                "can_use_team_spaces": not founder or founder.member_id != user["id"], "chat_audit_version": 1}

    @app.post("/api/v1/auth/logout")
    def logout(request: Request):
        user = principal(request)
        authorization = request.headers.get("authorization", "")
        raw = authorization[7:] if authorization.lower().startswith("bearer ") else request.cookies.get("cowork_session", "")
        with database.transaction() as db:
            db.execute(delete(LoginSession).where(LoginSession.token_hash == digest(raw)))
            database.audit(db, "logout.completed", member_id=user["id"])
        response = JSONResponse({"status": "logged_out", "upstream_logout": "not_enabled"})
        response.delete_cookie("cowork_session", path=settings.path_prefix or "/")
        response.delete_cookie("cowork_csrf", path=settings.path_prefix or "/")
        return response

    @app.get("/api/v1/admin/model-usage")
    def model_usage(request: Request):
        principal(request, admin=True)
        return {"items": management.model_usage_week()}

    @app.get("/api/v1/admin/departments")
    def departments(request: Request):
        principal(request, admin=True)
        return {"items": management.departments()}

    @app.post("/api/v1/admin/departments")
    async def create_department(request: Request):
        actor = principal(request, admin=True)
        return management.create_department(await read_json(request, 2048), actor["id"])

    @app.get("/api/v1/admin/members")
    def members(request: Request):
        principal(request, admin=True)
        return {"items": management.members()}

    @app.put("/api/v1/admin/members/{member_id}")
    async def update_member(member_id: str, request: Request):
        actor = principal(request, admin=True)
        return management.update_member(member_id, await read_json(request, 32768), actor["id"])

    @app.get("/api/v1/admin/models")
    def models(request: Request):
        principal(request, admin=True)
        return {"items": management.models(), "authorization": management.model_authorization()}

    @app.put("/api/v1/admin/settings/model-authorization")
    async def set_model_authorization(request: Request):
        actor = principal(request, admin=True)
        return management.set_model_authorization(await read_json(request, 4096), actor["id"])

    @app.post("/api/v1/desktop/model-authorizations")
    async def desktop_authorizations(request: Request):
        authorization = request.headers.get("authorization", "")
        token = authorization[7:] if authorization.lower().startswith("bearer ") else ""
        payload = await read_json(request)
        result = await asyncio.to_thread(management.desktop_authorizations, token, payload)
        return JSONResponse(result, headers={"Cache-Control": "no-store"})

    @app.post("/api/v1/admin/models")
    async def create_model(request: Request):
        actor = principal(request, admin=True)
        return management.save_model(await read_json(request, 65536), actor["id"])

    @app.put("/api/v1/admin/models/default")
    async def set_default_model(request: Request):
        actor = principal(request, admin=True)
        payload = await read_json(request, 512 * 1024)
        return management.set_employee_models(payload, actor["id"])

    @app.put("/api/v1/admin/models/{model_id}")
    async def update_model(model_id: str, request: Request):
        actor = principal(request, admin=True)
        return management.save_model(await read_json(request, 65536), actor["id"], model_id)

    @app.put("/api/v1/admin/models/{model_id}/grants")
    async def update_model_grants(model_id: str, request: Request):
        actor = principal(request, admin=True)
        payload = await read_json(request, 512 * 1024)
        return await asyncio.to_thread(management.update_model_grants, model_id, payload, actor["id"])

    def upstream_parts(model):
        headers = {"Content-Type": "application/json"}
        if model["protocol"] == "anthropic":
            headers["anthropic-version"] = "2023-06-01"
            if model["options"].get("anthropic_auth") == "bearer":
                headers["Authorization"] = "Bearer " + model["api_key"].removeprefix("Bearer ")
            else:
                headers["x-api-key"] = model["api_key"]
        else:
            headers["Authorization"] = "Bearer " + model["api_key"].removeprefix("Bearer ")
        base = model["base_url"].rstrip("/")
        path = PROTOCOL_PATHS[model["protocol"]]
        if model["protocol"] == "anthropic" and base.endswith("/v1"):
            path = "messages"
        return base + "/" + path, headers

    @app.post("/api/v1/admin/models/{model_id}/test")
    async def test_model(model_id: str, request: Request):
        actor = principal(request, admin=True)
        with database.transaction() as db:
            model = db.get(Model, model_id)
            if not model:
                raise PlatformError("not_found", "模型不存在。", 404)
            config = {**model_view(model, admin=True), "api_key": vault.open(model.secret)["api_key"]}
        body = {"model": config["model_name"], "stream": False}
        if config["protocol"] == "responses":
            body.update(input="Reply with OK.", max_output_tokens=32)
        else:
            body.update(messages=[{"role": "user", "content": "Reply with OK."}], max_tokens=32)
        address, headers = upstream_parts(config)
        started = time.monotonic()
        try:
            response = await app.state.http.post(address, json=body, headers=headers, timeout=60)
            data = response.json()
            field = {"responses": "output", "anthropic": "content", "chat_completions": "choices"}[config["protocol"]]
            if response.status_code != 200 or not isinstance(data, dict) or data.get("error") or field not in data:
                raise ValueError()
        except (httpx.HTTPError, ValueError):
            with database.transaction() as db:
                database.audit(db, "model.test_failed", member_id=actor["id"], target=model_id, outcome="upstream_failed")
            raise PlatformError("model_test_failed", "模型实际调用未通过，请核对地址、协议、标识和密钥。", 502) from None
        with database.transaction() as db:
            changed = db.execute(update(Model).where(Model.id == model_id, Model.revision == config["revision"])
                                 .values(tested_revision=config["revision"])).rowcount
            if not changed:
                raise PlatformError("model_changed", "测试期间模型配置已改变，请重新测试。", 409)
            database.audit(db, "model.tested", member_id=actor["id"], target=model_id)
        return {"tested": True, "latency_seconds": round(time.monotonic() - started, 3)}

    @app.post("/api/v1/gateway/models/{model_id}/{path:path}")
    async def proxy(model_id: str, path: str, request: Request):
        actor = principal(request)
        model = management.authorized_model(actor["id"], model_id)
        if path != PROTOCOL_PATHS[model["protocol"]]:
            raise PlatformError("protocol_mismatch", "请求协议与企业模型配置不匹配。", 400)
        body = await read_json(request, settings.max_request_bytes)
        # Older clients may include per-question metadata. It stays out of the supplier request and storage.
        metadata = body.pop("_cowork", None)
        if not isinstance(metadata, dict) or metadata.get("model_revision") != model["revision"]:
            raise PlatformError("model_changed", "企业模型配置已更新，请刷新企业连接后重新发起本轮。", 409)
        data_security.check_revision(database, metadata)
        space_binding = metadata.pop("team_space", None)
        if space_binding is not None:
            if (not isinstance(space_binding, dict) or set(space_binding) - {"space_id", "assets", "snapshots"}
                    or not isinstance(space_binding.get("space_id"), str)):
                raise PlatformError("invalid_space_binding", "空间调用归属无效，未继续外发。")
            team_spaces.policy(actor["id"], space_binding["space_id"], "enterprise", model_id,
                               assets=space_binding.get("assets", []), snapshots=space_binding.get("snapshots", []))
        if body.get("model") != model["model_name"]:
            raise PlatformError("model_mismatch", "请求模型与授权模型不一致，请刷新企业模型列表。", 409)
        if not isinstance(body.get("stream", False), bool):
            raise PlatformError("invalid_stream", "流式参数无效。")
        # No transformations of messages, system prefix, tools or option ordering.
        try:
            await asyncio.wait_for(app.state.model_slots.acquire(), timeout=0.05)
        except asyncio.TimeoutError:
            raise PlatformError("platform_busy", "企业模型当前繁忙，请稍后重试。", 429) from None
        upstream = None
        try:
            current = await asyncio.to_thread(management.authorized_model, actor["id"], model_id)
            if current["revision"] != model["revision"]:
                raise PlatformError("model_changed", "企业模型配置已更新，请刷新企业连接后重新发起本轮。", 409)
            address, headers = upstream_parts(current)
            for key in ("anthropic-version", "anthropic-beta"):
                if model["protocol"] == "anthropic" and key in request.headers:
                    headers[key] = request.headers[key]
            headers["X-Request-ID"] = request.state.request_id
            outgoing = app.state.http.build_request("POST", address, json=body, headers=headers)
            log.info("model.start request=%s member=%s model=%s", request.state.request_id, actor["id"], model_id)
            upstream = await app.state.http.send(outgoing, stream=True)
            if upstream.status_code < 200 or upstream.status_code >= 300:
                status = upstream.status_code
                # Do not expose a vendor error which may quote credentials or user input.
                raise PlatformError("model_upstream_error", "企业模型服务拒绝或未完成请求，请联系管理员或稍后重试。",
                                    status if status in {400, 401, 403, 408, 409, 429, 500, 502, 503, 504} else 502)
        except BaseException as exc:
            if upstream is not None:
                await upstream.aclose()
            app.state.model_slots.release()
            log.warning("model.failed request=%s reason=%s", request.state.request_id, type(exc).__name__)
            if isinstance(exc, httpx.HTTPError):
                raise PlatformError("model_unavailable", "无法连接企业模型服务，输入已保留，请稍后重试。", 502) from None
            raise

        async def stream_body():
            outcome = "completed"
            try:
                async for block in upstream.aiter_bytes():
                    yield block
            except asyncio.CancelledError:
                outcome = "cancelled"
                raise
            except Exception:
                outcome = "stream_failed"
                raise
            finally:
                await upstream.aclose()
                app.state.model_slots.release()
                log.info("model.%s request=%s member=%s model=%s", outcome, request.state.request_id, actor["id"], model_id)
        headers = {"X-Request-ID": request.state.request_id, "X-Accel-Buffering": "no"}
        if upstream.headers.get("x-request-id"):
            headers["X-Upstream-Request-ID"] = upstream.headers["x-request-id"][:256]
        def record_usage():
            try:
                management.count_model_request()
            except Exception:
                log.exception("model.usage_failed request=%s", request.state.request_id)

        return StreamingResponse(stream_body(), status_code=upstream.status_code, background=BackgroundTask(record_usage),
                                 media_type=upstream.headers.get("content-type", "application/json"), headers=headers)

    @app.get("/api/v1/admin/settings")
    def admin_settings(request: Request):
        principal(request, admin=True)
        with database.transaction() as db:
            sources = [{"id": s.id, "name": s.name, "mode": s.mode, "config": s.config, "enabled": s.enabled,
                        "revision": s.revision, "verified": s.verified_revision == s.revision,
                        "has_secret": bool(vault.open(s.secret))}
                       for s in db.scalars(select(AuthSource).order_by(AuthSource.name))]
            events = [{"id": e.id, "action": e.action, "target": e.target, "outcome": e.outcome, "created_at": e.created_at}
                      for e in db.scalars(select(AuditEvent).order_by(AuditEvent.created_at.desc()).limit(100))]
            entry = db.get(LoginEntry, 1)
            login_provider = entry.provider_id if entry else settings.login_provider
            login_revision = entry.revision if entry else 0
            session_seconds = app.state.auth.session_seconds(db)
        return {"sources": sources, "cleanup": cleanup_state, "events": events,
                "login_provider": login_provider, "login_revision": login_revision,
                "platform_id": settings.platform_id, "public_url": settings.public_url,
                "session_seconds": session_seconds, "refresh": "not_enabled", "global_logout": "not_enabled"}

    @app.put("/api/v1/admin/settings/session-duration")
    async def save_session_duration(request: Request):
        actor = principal(request, admin=True)
        payload = await read_json(request, 8192)
        seconds = payload.get("session_seconds")
        if type(seconds) is not int or seconds not in (8 * 3600, 86400, 7 * 86400, 30 * 86400):
            raise PlatformError("invalid_session_duration", "请选择 8 小时、1 天、7 天或 30 天。")
        with database.transaction() as db:
            db.execute(update(Platform).where(Platform.id == 1).values(session_seconds=seconds))
            database.audit(db, "session_duration.saved", member_id=actor["id"], target=str(seconds))
        return {"session_seconds": seconds}

    @app.get("/api/v1/admin/auth-preset")
    def auth_preset(request: Request):
        principal(request, admin=True)
        return {"mode": "oauth2", "config": oauth_compatibility_preset("https://identity.example.com")}

    @app.put("/api/v1/admin/auth-sources/{source_id}")
    async def save_source(source_id: str, request: Request):
        actor = principal(request, admin=True)
        payload = await read_json(request, 65536)
        payload["id"] = source_id
        return {"id": app.state.auth.save_source(payload, actor=actor["id"])}

    @app.delete("/api/v1/admin/auth-sources/{source_id}")
    async def delete_source(source_id: str, request: Request):
        actor = principal(request, admin=True)
        payload = await read_json(request, 8192)
        app.state.auth.delete_source(source_id, payload.get("revision"), actor=actor["id"])
        return {"status": "deleted"}

    @app.put("/api/v1/admin/login-entry")
    async def save_login_entry(request: Request):
        actor = principal(request, admin=True)
        payload = await read_json(request, 8192)
        with database.transaction() as db:
            db.scalar(select(Platform).where(Platform.id == 1).with_for_update())
            entry = db.get(LoginEntry, 1)
            if payload.get("revision") != (entry.revision if entry else 0):
                raise PlatformError("conflict", "登录入口已变更，请刷新后重试。", 409)
            source = db.get(AuthSource, payload.get("provider_id", ""))
            if not source or not source.enabled or source.verified_revision != source.revision:
                raise PlatformError("source_unavailable", "请选择已测试并启用的认证方式。", 409)
            if entry:
                entry.provider_id, entry.revision = source.id, entry.revision + 1
            else:
                db.add(LoginEntry(id=1, provider_id=source.id))
            database.audit(db, "login_entry.saved", member_id=actor["id"], target=source.id)
        return {"status": "saved"}

    @app.get("/api/v1/admin/auth-sources/{source_id}/accounts")
    def database_accounts(source_id: str, request: Request):
        principal(request, admin=True)
        return {"items": app.state.auth.accounts.list(source_id)}

    @app.post("/api/v1/admin/auth-sources/{source_id}/accounts")
    async def create_database_account(source_id: str, request: Request):
        actor = principal(request, admin=True)
        payload = await read_json(request, 8192)
        return await asyncio.to_thread(app.state.auth.accounts.save, source_id, payload, actor["id"])

    @app.put("/api/v1/admin/auth-sources/{source_id}/accounts/{member_id}")
    async def update_database_account(source_id: str, member_id: str, request: Request):
        actor = principal(request, admin=True)
        payload = await read_json(request, 8192)
        return await asyncio.to_thread(app.state.auth.accounts.save, source_id, payload, actor["id"], member_id)

    @app.get("/api/v1/admin/client-releases")
    def release_list(request: Request, deleted: bool = False):
        principal(request, admin=True)
        with database.transaction() as db:
            query = select(ClientRelease).where(ClientRelease.app_layout == "electron",
                ClientRelease.state == "deleted" if deleted else ClientRelease.state != "deleted")
            return {"items": [public_release(r, admin=True) for r in db.scalars(query.order_by(ClientRelease.created_at.desc()))],
                    "catalog_revision": db.get(Platform, 1).catalog_revision, "max_archive_bytes": settings.max_archive_bytes}

    @app.post("/api/v1/admin/client-releases")
    async def release_create(request: Request):
        actor = principal(request, admin=True)
        return releases.create(await read_json(request, 32768), actor["id"])

    @app.post("/api/v1/admin/client-releases/import-github", status_code=202)
    async def release_import_github(request: Request):
        actor = principal(request, admin=True)
        item, manifest = await releases.github_candidate(actor["id"])
        task = asyncio.create_task(releases.import_github(item["id"], manifest, actor["id"], item["generation"]))
        jobs.add(task)
        task.add_done_callback(jobs.discard)
        return {"id": item["id"], "state": "draft", "stage": "import_pending"}

    @app.get("/api/v1/admin/client-releases/{release_id}")
    def release_details(release_id: str, request: Request):
        principal(request, admin=True)
        with database.transaction() as db:
            item = db.get(ClientRelease, release_id)
            if not item:
                raise PlatformError("not_found", "发布记录不存在。", 404)
            if item.app_layout != "electron":
                raise PlatformError("retired_release", "旧版客户端已停止分发。", 410)
            return public_release(item, admin=True)

    @app.put("/api/v1/admin/client-releases/{release_id}/source")
    async def release_upload(release_id: str, request: Request):
        actor = principal(request, admin=True)
        length = request.headers.get("content-length", "")
        if length.isdecimal():
            releases.check_archive_size(int(length))
        # Report is a separate administrator JSON request, not a large header.
        with database.transaction() as db:
            item = db.get(ClientRelease, release_id)
            if not item or not item.report:
                raise PlatformError("report_required", "请先保存检查报告。")
            report = item.report
        return await releases.upload(release_id, request.stream(), report, actor["id"])

    @app.put("/api/v1/admin/client-releases/{release_id}/report")
    async def release_report(release_id: str, request: Request):
        principal(request, admin=True)
        report = normalize_report(await read_json(request, 1024 * 1024))
        releases.check_archive_size(report.get("zip_bytes"))
        with database.transaction() as db:
            item = db.scalar(select(ClientRelease).where(ClientRelease.id == release_id).with_for_update())
            if not item or item.app_layout != "electron" or item.state not in {"draft", "failed"} or (item.stage in {"receive", "import_pending"} and item.state != "failed"):
                raise PlatformError("release_busy", "此发布记录当前不能更换报告。", 409)
            item.report = report
        return {"saved": True}

    @app.post("/api/v1/admin/client-releases/{release_id}/prepare", status_code=202)
    async def release_prepare_async(release_id: str, request: Request):
        actor = principal(request, admin=True)
        generation = releases.prepare(release_id, actor["id"])
        task = asyncio.create_task(asyncio.to_thread(releases.process, release_id, generation))
        jobs.add(task)
        task.add_done_callback(jobs.discard)
        return {"state": "processing"}

    @app.post("/api/v1/admin/client-releases/{release_id}/cancel")
    def release_cancel(release_id: str, request: Request):
        actor = principal(request, admin=True)
        return releases.cancel(release_id, actor["id"])

    @app.post("/api/v1/admin/client-releases/{release_id}/test-link")
    def release_test_link(release_id: str, request: Request):
        return releases.create_test_link(release_id, principal(request, admin=True)["id"])

    @app.get("/api/v1/client-releases/{release_id}/test-download")
    def release_test_download(release_id: str, request: Request):
        with database.transaction() as db:
            item, path, filename = releases.test_package(db, release_id, query=request.query_params)
            return FileResponse(path, media_type="application/zip", filename=filename,
                                headers={"X-Content-SHA256": item.output_sha256})

    @app.post("/api/v1/admin/client-releases/{release_id}/{action}")
    async def release_mutate(release_id: str, action: str, request: Request):
        actor = principal(request, admin=True)
        return releases.mutate(release_id, action, await read_json(request, 16384), actor["id"])

    def download(release_id, *, preview=False, manifest=False, kind="full"):
        with database.transaction() as db:
            item = db.get(ClientRelease, release_id)
            if not item or item.app_layout != "electron" or item.state not in ({"ready", "published"} if preview else {"published"}):
                raise PlatformError("release_unavailable", "此版本尚未发布或已撤下。", 404)
            metadata = desktop_manifest(item)
            entry = metadata.get("packages", {"full": metadata}).get(kind)
            if entry is None:
                raise PlatformError("package_unavailable", "此版本未提供该安装包。", 404)
            path = releases.download_path(item, kind)
            if not path.is_file() or path.stat().st_size != entry["size"]:
                raise PlatformError("release_file_missing", "发布文件不完整，请联系管理员。", 503)
            if manifest:
                suffix = "-v2" if metadata["schema_version"] == 2 else ""
                return JSONResponse(metadata, headers={
                    "Content-Disposition": f'attachment; filename="latest-desktop-windows-x64{suffix}.json"'})
            return FileResponse(path, media_type="application/zip", filename=entry["filename"],
                                headers={"X-Content-SHA256": entry["sha256"]})

    @app.get("/api/v1/admin/client-releases/{release_id}/download")
    def preview_download(release_id: str, request: Request, kind: str = "full"):
        principal(request, admin=True)
        return download(release_id, preview=True, kind=kind)

    @app.get("/api/v1/admin/client-releases/{release_id}/manifest")
    def preview_manifest(release_id: str, request: Request):
        principal(request, admin=True)
        return download(release_id, preview=True, manifest=True)

    @app.get("/api/v1/client-releases/recommended")
    def recommended(target_os: str = "windows", arch: str = "x64", app_layout: str = "electron",
                    package_schema: int = 1):
        if app_layout != "electron":
            raise PlatformError("unsupported_client", "企业中心仅支持 Electron 工作台，请下载当前企业客户端。", 410)
        with database.transaction() as db:
            item = db.scalar(select(ClientRelease).where(ClientRelease.state == "published", ClientRelease.recommended,
                                                        ClientRelease.target_os == target_os, ClientRelease.arch == arch,
                                                        ClientRelease.app_layout == app_layout))
            if item and (item.report or {}).get("enterprise_packages") and package_schema != 2:
                return {"release": None}
            return {"release": public_release(item) if item else None}

    @app.get("/api/v1/client-releases/{release_id}/{kind}/download")
    def public_package(release_id: str, kind: str):
        return download(release_id, kind=kind)

    @app.get("/api/v1/client-releases/{release_id}/download")
    def public_download(release_id: str):
        return download(release_id)

    @app.get("/api/v1/client-releases/{release_id}/manifest")
    def public_manifest(release_id: str):
        return download(release_id, manifest=True)

    @app.get("/", response_class=HTMLResponse)
    @app.get("/app", response_class=HTMLResponse)
    @app.get("/app/{route:path}", response_class=HTMLResponse)
    @app.get("/downloads", response_class=HTMLResponse)
    def page():
        brand = current_brand()
        favicon, picture = branding.chrome(brand, settings.path_prefix)
        return Template((UI / "index.html").read_text(encoding="utf-8")).substitute(
            base=html.escape(settings.path_prefix, quote=True), brand=html.escape(brand["name"]),
            favicon=favicon, picture=picture)

    app.mount("/assets", StaticFiles(directory=str(UI), check_dir=False), name="assets")
    return app
