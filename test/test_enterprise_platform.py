"""Behavioral contracts for the enterprise server, without real user data."""
import asyncio
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import tempfile
import time
import unittest
import zipfile
from urllib.parse import parse_qs, urlencode, urlsplit

from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
import httpx
from sqlalchemy import select

from web.platform.server.app import create_app
from web.platform.server.config import Settings
from web.platform.server.database import AuthSource, ClientRelease, LoginSession, LoginTransaction, Member, Model, Question
from web.platform.server.releases import DESKTOP_ROOT
from web.platform.server.security import challenge, digest


class PlatformTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.requests = []
        self.upstream_failure = False
        self.oauth_subject = "admin-subject"
        self.oauth_error = False
        self.token_requests = []

        def upstream(request):
            if request.url.path == "/api/v1/auth/ldap/login":
                self.requests.append((request, json.loads(request.content)))
                if self.upstream_failure:
                    return httpx.Response(401)
                return httpx.Response(200, json={"success": True, "user": {"id": "library-user", "email": "a@example.invalid"},
                    "active_tenant": {"id": 17}, "token": "library-access", "refresh_token": "library-refresh"})
            if request.url.path == "/token":
                self.token_requests.append(parse_qs(request.content.decode()))
                body = {"access_token": "upstream-token", "uid": self.oauth_subject, "expires_in": "3600"}
                if self.oauth_error:
                    body["errcode"] = 1001
                return httpx.Response(200, json=body)
            if request.url.path == "/userinfo":
                self.assertEqual(request.url.params["access_token"], "upstream-token")
                return httpx.Response(200, json={"displayName": "测试员工", "mail": "test@example.invalid"})
            self.requests.append((request, json.loads(request.content)))
            if self.upstream_failure:
                return httpx.Response(503, json={"error": "vendor secret should never be exposed"})
            if json.loads(request.content).get("stream"):
                return httpx.Response(200, content=b'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":null}]}\n\ndata: [DONE]\n\n',
                                      headers={"Content-Type": "text/event-stream"})
            return httpx.Response(200, json={"choices": [{"message": {"content": "OK"}}]})

        database_url = "sqlite:///" + str(Path(self.temp.name) / "platform.sqlite3")
        self.pg_schema = None
        if os.environ.get("COWORK_TEST_DATABASE_URL"):
            from sqlalchemy import create_engine, text
            import uuid
            self.pg_schema = "cowork_test_" + uuid.uuid4().hex
            self.pg_engine = create_engine(os.environ["COWORK_TEST_DATABASE_URL"])
            with self.pg_engine.begin() as db:
                db.execute(text('CREATE SCHEMA "' + self.pg_schema + '"'))
            separator = "&" if "?" in os.environ["COWORK_TEST_DATABASE_URL"] else "?"
            database_url = os.environ["COWORK_TEST_DATABASE_URL"] + separator + urlencode({"options": "-csearch_path=" + self.pg_schema})

            def clean_schema():
                with self.pg_engine.begin() as db:
                    db.execute(text('DROP SCHEMA "' + self.pg_schema + '" CASCADE'))
                self.pg_engine.dispose()
            self.addCleanup(clean_schema)
        self.settings = Settings(database_url=database_url, data_dir=Path(self.temp.name), platform_id="test-company",
                                 platform_name="测试企业", public_url="http://testserver.invalid".replace("testserver.invalid", "localhost"),
                                 encryption_key=Fernet.generate_key().decode(), development=True,
                                 bootstrap_provider="company", bootstrap_subject="admin-subject")
        self.app = create_app(self.settings, transport=httpx.MockTransport(upstream))
        self.client = self.enterContext(TestClient(self.app, base_url="http://localhost"))
        self.auth = self.app.state.auth
        self.db = self.app.state.database
        self.source = {"id": "company", "name": "企业认证", "mode": "oauth2", "enabled": True,
                       "config": {"authorize_url": "http://localhost/authorize", "token_url": "http://localhost/token",
                                  "userinfo_url": "http://localhost/userinfo", "client_id": "cowork",
                                  "client_auth": "client_secret_post", "pkce": "S256", "include_redirect_uri": False,
                                  "userinfo_token_delivery": "query", "userinfo_client_id": True,
                                  "subject_token_path": "uid", "name_path": "displayName", "email_path": "mail",
                                  "error_field": "errcode", "success_values": []}, "secrets": {"client_secret": "test-secret"}}
        self.auth.save_source(self.source, bootstrap=True)

    def federated_callback(self, subject, *, desktop_verifier=""):
        self.oauth_subject = subject
        payload = {"provider_id": "company", "mode": "web"}
        if desktop_verifier:
            payload.update(mode="desktop", code_challenge=challenge(desktop_verifier))
        response = self.client.post("/api/v1/auth/transactions", json=payload)
        self.assertEqual(response.status_code, 200, response.text)
        started = response.json()
        launch = self.client.get(started["login_url"], follow_redirects=False)
        self.assertEqual(launch.status_code, 302, launch.text)
        params = parse_qs(urlsplit(launch.headers["location"]).query)
        response = self.client.get("/auth/callback/company", params={"state": params["state"][0], "code": "one-use-code"}, follow_redirects=False)
        self.assertEqual(challenge(self.token_requests[-1]["code_verifier"][0]), params["code_challenge"][0])
        self.assertNotIn("redirect_uri", self.token_requests[-1])
        return started, response

    def web_login(self, subject="admin-subject"):
        _, response = self.federated_callback(subject)
        self.assertEqual(response.status_code, 303, response.text)
        return self.client.get("/api/v1/me").json()

    def desktop_exchange(self, transaction_id, verifier):
        path = f"/api/v1/auth/transactions/{transaction_id}"
        handoff = self.client.post(path + "/status", json={"verifier": verifier}).json()["handoff_code"]
        session = self.client.post(path + "/exchange", json={"verifier": verifier, "handoff_code": handoff})
        self.assertEqual(session.status_code, 200, session.text)
        return {"Authorization": "Bearer " + session.json()["access_token"]}

    def desktop_login(self, subject):
        verifier = "v" * 48
        tx, response = self.federated_callback(subject, desktop_verifier=verifier)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertNotIn("cowork_session=", response.headers.get("set-cookie", ""))
        return self.desktop_exchange(tx["id"], verifier)

    def headers(self):
        return {"X-CSRF-Token": self.client.cookies.get("cowork_csrf", "")}

    def test_admin_session_duration_applies_at_login(self):
        path = "/api/v1/admin/settings/session-duration"
        self.web_login()
        original = digest(self.client.cookies["cowork_session"])
        def expiry(session_hash):
            with self.db.transaction() as db:
                return db.get(LoginSession, session_hash).expires_at

        original_expiry = expiry(original)
        self.assertAlmostEqual(original_expiry - time.time(), 30 * 86400, delta=5)
        self.assertEqual(self.client.put(path, headers=self.headers(), json={"session_seconds": 0}).status_code, 400)
        for seconds in (28800, 86400, 2592000, 604800):
            response = self.client.put(path, headers=self.headers(), json={"session_seconds": seconds})
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(self.client.get("/api/v1/admin/settings").json()["session_seconds"], seconds)

        self.db.migrate(self.settings)
        _, login = self.federated_callback("admin-subject")
        for name in ("cowork_csrf", "cowork_session"):
            cookie = next(value for value in login.headers.get_list("set-cookie") if value.startswith(name + "="))
            self.assertIn("Max-Age=604800", cookie)
        self.assertAlmostEqual(expiry(digest(self.client.cookies["cowork_session"])) - time.time(), 604800, delta=5)
        staff = self.desktop_login("staff")
        staff_token = staff["Authorization"].removeprefix("Bearer ")
        self.assertAlmostEqual(expiry(digest(staff_token)) - time.time(), 604800, delta=5)
        self.assertEqual(self.client.put(path, headers=staff, json={"session_seconds": 86400}).status_code, 403)
        self.assertEqual(expiry(original), original_expiry)

    def test_upgrade_preserves_legacy_login_duration(self):
        from dataclasses import replace
        from sqlalchemy import text
        for deployment_seconds in (1800, None):
            with self.db.engine.begin() as connection:
                connection.execute(text("ALTER TABLE platform DROP COLUMN session_seconds"))
                connection.execute(text("UPDATE platform SET schema_version = 7"))
            settings = replace(self.settings, session_seconds=deployment_seconds)
            self.db.migrate(settings)
            with TestClient(create_app(settings), base_url="http://localhost") as client:
                with client.app.state.database.transaction() as db:
                    self.assertEqual(client.app.state.auth.session_seconds(db), deployment_seconds or 28800)

    def test_enterprise_capabilities_publish_and_check_versioned_member_grants(self):
        admin_path = "/api/v1/admin/capabilities"
        catalog_path = "/api/v1/capabilities"
        self.assertEqual(self.client.get(catalog_path).status_code, 401)
        self.web_login()
        with self.db.transaction() as db:
            alice = Member(provider_id="company", subject="alice", name="张晨")
            bob = Member(provider_id="company", subject="bob", name="李阳")
            db.add_all([alice, bob])
        alice_header = {"Authorization": "Bearer " + self.auth.session(alice.id, "desktop")["access_token"]}
        bob_header = {"Authorization": "Bearer " + self.auth.session(bob.id, "desktop")["access_token"]}

        def create(kind, name, config):
            response = self.client.post(admin_path, headers=self.headers(),
                                        json={"kind": kind, "name": name, "description": "经营分析", "config": config})
            self.assertEqual(response.status_code, 201, response.text)
            return response.json()

        def change(item, action, status=200, **values):
            response = self.client.post(f"{admin_path}/{item['id']}/{action}", headers=self.headers(),
                                        json={"revision": item["revision"], **values})
            self.assertEqual(response.status_code, status, response.text)
            return response.json()

        def ref(item, version=None):
            return {"id": item["id"], "kind": item["kind"], "version": version or item["version"]}

        self.assertEqual(self.client.get(admin_path, headers=alice_header).status_code, 403)
        skill = create("skill", "经营分析", {"instructions": "按月汇总销售。", "policy": "required",
                       "files": {"references/input.md": "首行是标题。", "scripts/report.py": "total = sum([1, 2])"}})
        expert = create("expert", "经营顾问", {"instructions": "生成经营报告。", "skill_ids": [skill["id"]]})
        change(expert, "test", status=400)
        change(skill, "publish", status=400)
        skill = change(change(skill, "test"), "publish")
        self.assertEqual(self.client.get(catalog_path, headers=alice_header).json(), {"items": []})
        skill = change(skill, "grant", all_members=False, member_ids=[alice.id])
        expert = change(change(expert, "test"), "publish")
        expert = change(expert, "grant", all_members=True, member_ids=[])
        self.assertEqual({item["name"] for item in self.client.get(catalog_path, headers=alice_header).json()["items"]},
                         {"经营分析", "经营顾问"})
        published = self.client.get(catalog_path, headers=alice_header).json()["items"]
        self.assertEqual(next(row for row in published if row["id"] == skill["id"])["policy"], "required")
        bob_items = self.client.get(catalog_path, headers=bob_header).json()["items"]
        self.assertEqual([item["id"] for item in bob_items], [expert["id"]])
        self.assertFalse(bob_items[0]["available"])
        self.assertEqual(bob_items[0]["config"], {})
        self.assertEqual(self.client.post(catalog_path + "/check", headers=bob_header,
                                         json={"items": [ref(expert)]}).status_code, 403)

        path = f"{admin_path}/{skill['id']}"
        update = {"name": "季度经营分析", "description": "新版", "config": {"instructions": "按季度汇总销售。"}}
        stale = self.client.put(path, headers=self.headers(), json={**update, "revision": skill["revision"] - 1})
        self.assertEqual(stale.status_code, 409)
        saved = self.client.put(path, headers=self.headers(), json={**update, "revision": skill["revision"]})
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertIn("经营分析", {item["name"] for item in self.client.get(catalog_path, headers=alice_header).json()["items"]})
        skill = change(change(saved.json(), "test"), "publish")
        self.assertEqual(skill["version"], 2)
        self.assertEqual([entry["version"] for entry in self.client.get(path).json()["versions"]], [2, 1])
        checked = self.client.post(catalog_path + "/check", headers=alice_header,
                                   json={"items": [ref(skill, 1), ref(expert)], "include_config": True})
        self.assertEqual(checked.status_code, 200, checked.text)
        self.assertEqual({item["name"] for item in checked.json()["items"]}, {"经营分析", "经营顾问"})
        self.assertEqual(next(item for item in checked.json()["items"] if item["kind"] == "skill")["config"]["instructions"],
                         "按月汇总销售。")
        change(skill, "disable")
        after_disable = self.client.get(catalog_path, headers=alice_header).json()["items"]
        self.assertEqual([item["id"] for item in after_disable], [expert["id"]])
        self.assertFalse(after_disable[0]["available"])
        self.assertEqual(self.client.post(catalog_path + "/check", headers=alice_header,
                                         json={"items": [ref(skill, 1)]}).status_code, 403)

    def test_enterprise_capability_configuration_checks_do_not_execute_scripts_or_probe_mcp(self):
        self.web_login()
        route = "/api/v1/admin/capabilities"
        for kind, config in (
            ("skill", {"files": {"scripts/../../outside.py": "print(1)"}}),
            ("skill", {"files": {"scripts/Case.py": "print(1)", "scripts/case.py": "print(2)"}}),
            ("mcp", {"url": "https://member:password@mcp.example.invalid/mcp"}),
            ("mcp", {"url": "https://mcp.example.invalid/mcp?token=test"}),
            ("mcp", {"url": "https://mcp.example.invalid/mcp", "transport": "stdio"}),
            ("mcp", {"url": "http://localhost/mcp", "auth_type": "bearer", "credential_variable": "测试凭据"}),
        ):
            with self.subTest(kind=kind, config=config):
                self.assertEqual(self.client.post(route, headers=self.headers(),
                    json={"kind": kind, "name": "测试配置", "config": config}).status_code, 400)

        for kind, config in (
            ("skill", {"instructions": "尝试执行以下脚本。", "files": {"scripts/fail.py": "raise RuntimeError('must not execute')"}}),
            ("mcp", {"url": "https://mcp.example.invalid/mcp", "auth_type": "bearer", "credential_variable": "QA_TOKEN"}),
        ):
            draft = self.client.post(route, headers=self.headers(), json={"kind": kind, "name": "配置检查", "config": config})
            self.assertEqual(draft.status_code, 201, draft.text)
            item = draft.json()
            result = self.client.post(f"{route}/{item['id']}/test", headers=self.headers(), json={"revision": item["revision"]})
            self.assertEqual(result.status_code, 200, result.text)
            self.assertTrue(result.json()["tested"])
        self.assertEqual(self.requests, [])

    def model(self, member_id, delivery="gateway"):
        response = self.client.post("/api/v1/admin/models", headers=self.headers(), json={
            "name": "企业测试模型", "provider": "openai", "protocol": "chat_completions", "model_name": "test-model",
            "base_url": "http://localhost/v1", "api_key": "vendor-secret", "options": {}, "enabled": False, "delivery": delivery})
        self.assertEqual(response.status_code, 200, response.text)
        item = response.json()
        response = self.client.post(f"/api/v1/admin/models/{item['id']}/test", headers=self.headers())
        self.assertEqual(response.status_code, 200, response.text)
        response = self.client.put(f"/api/v1/admin/models/{item['id']}", headers=self.headers(), json={**item, "enabled": True})
        self.assertEqual(response.status_code, 200, response.text)
        member = next(x for x in self.client.get("/api/v1/admin/members").json()["items"] if x["id"] == member_id)
        response = self.client.put(f"/api/v1/admin/members/{member_id}", headers=self.headers(), json={
            "revision": member["revision"], "model_ids": [item["id"]], "default_model_id": item["id"]})
        self.assertEqual(response.status_code, 200, response.text)
        return item["id"]

    def test_desktop_model_authorization_scope_expiry_and_revocation(self):
        self.web_login()
        desktop = self.desktop_login("employee")
        other = self.desktop_login("other")
        member = self.client.get("/api/v1/me", headers=desktop).json()["member"]["id"]
        direct = self.model(member, "direct")
        gateway = self.model(member)
        user = next(m for m in self.client.get("/api/v1/admin/members").json()["items"] if m["id"] == member)
        self.client.put("/api/v1/admin/members/" + member, headers=self.headers(), json={
            "revision":user["revision"], "model_ids":[direct,gateway], "default_model_id":direct}).raise_for_status()
        admin = "/api/v1/admin/settings/model-authorization"
        policy = self.client.get("/api/v1/admin/models").json()["authorization"]
        self.assertEqual(policy["duration_seconds"], 3600)
        self.assertEqual(self.client.put(admin, json=policy, headers=desktop).status_code, 403)
        for invalid in (0, 86401, 361, True):
            self.assertEqual(self.client.put(admin, json={**policy,"duration_seconds":invalid}, headers=self.headers()).status_code, 400)
        edited = {**policy, "duration_seconds":1800, "allow_offline":False, "renew_percent":30}
        self.client.put(admin, json=edited, headers=self.headers()).raise_for_status()
        self.assertEqual(self.client.put(admin, json=edited, headers=self.headers()).status_code, 409)
        me = self.client.get("/api/v1/me", headers=desktop).json()
        self.assertNotIn("vendor-secret", json.dumps(me))
        self.assertNotIn("vendor-secret", self.client.get("/api/v1/admin/models").text)
        self.assertEqual(len(me["models"]), 2)
        path = "/api/v1/desktop/model-authorizations"
        body = {"member_id":member, "platform_id":"test-company", "models":{direct:1}, "data_security_revision":0}
        self.assertEqual(self.client.post(path,json=body,headers=self.headers()).status_code,401)
        self.assertEqual(self.client.post(path,json=body,headers=other).status_code,409)
        response = self.client.post(path,json=body,headers=desktop)
        self.assertEqual(response.status_code,200,response.text)
        self.assertIn("no-store",response.headers["Cache-Control"])
        grant = response.json()
        self.assertEqual(list(grant["models"]),[direct])
        self.assertEqual(grant["models"][direct]["api_key"],"vendor-secret")
        self.assertEqual(grant["expires_at"]-grant["issued_at"],1800)
        self.assertFalse(grant["allow_offline"])
        self.assertEqual(grant["renew_percent"],30)
        with self.db.transaction() as db:
            expiry = int(time.time())+50
            db.get(LoginSession,digest(desktop["Authorization"][7:])).expires_at = expiry
        self.assertEqual(self.client.post(path,json=body,headers=desktop).json()["expires_at"],expiry)
        with self.db.transaction() as db:
            db.get(Model,direct).enabled = False
        self.assertEqual(self.client.post(path,json=body,headers=desktop).status_code,409)

    def test_migration_from_v11_retains_forwarding_until_an_admin_chooses_direct(self):
        from sqlalchemy import text
        model = self.model(self.web_login()["member"]["id"])
        with self.db.engine.begin() as db:
            db.execute(text("ALTER TABLE models DROP COLUMN delivery"))
            db.execute(text("ALTER TABLE platform DROP COLUMN model_authorization"))
            db.execute(text("UPDATE platform SET schema_version=11"))
        self.db.migrate(self.settings)
        result = self.client.get("/api/v1/admin/models").json()
        self.assertEqual(result["authorization"]["duration_seconds"],3600)
        self.assertEqual(result["items"][0]["delivery"],"gateway")
        self.assertTrue(result["items"][0]["enabled"])
        path = "/api/v1/admin/models/"+model
        edited = {**result["items"][0], "delivery":"direct"}
        self.assertEqual(self.client.put(path,headers=self.headers(),json=edited).json()["error"]["code"],"test_required")
        updated = self.client.put(path,headers=self.headers(),json={**edited,"enabled":False}).json()
        self.assertEqual(updated["delivery"],"direct")
        self.assertFalse(updated["tested"])

    def test_desktop_archive_one_gibibyte_boundary(self):
        actor = self.web_login()["member"]["id"]
        limit = 1024**3
        release = self.app.state.releases.create({"app_version":"5.3.0"},actor)
        path = "/api/v1/admin/client-releases/" + release["id"]
        report = {"app_version":"5.3.0", "app_layout":"electron", "zip_bytes":limit, "zip_sha256":"0"*64,
                  "supported_connection_schemas":[1], "supported_platform_api_versions":[1]}
        self.assertEqual(self.client.get("/api/v1/admin/client-releases").json()["max_archive_bytes"],limit)
        self.client.put(path+"/report", json=report, headers=self.headers()).raise_for_status()
        self.assertEqual(self.client.put(path+"/report",json={**report,"zip_bytes":limit+1},headers=self.headers()).status_code,413)
        self.assertEqual(self.client.put(path+"/source",content=b"x",headers={**self.headers(),"Content-Length":str(limit+1)}).status_code,413)
        from dataclasses import replace
        self.app.state.releases.settings = replace(self.settings, max_archive_bytes=8)
        data = b"12345678"
        report.update(zip_bytes=len(data),zip_sha256=hashlib.sha256(data).hexdigest())
        self.client.put(path+"/report",json=report,headers=self.headers()).raise_for_status()
        self.assertEqual(self.client.put(path+"/source",content=iter([data,b"x"]),headers=self.headers()).status_code,413)
        self.client.put(path+"/source",content=data,headers=self.headers()).raise_for_status()

    def test_shared_models_for_new_employee_switch_remove_and_disable(self):
        owner = self.web_login()["member"]["id"]
        first, second, third = (self.model(owner) for _ in range(3))
        path = "/api/v1/admin/models"
        empty = {"model_ids": [], "default_model_id": ""}
        def save(ids, default, previous):
            return self.client.put(path + "/default", headers=self.headers(), json={
                "model_ids": ids, "default_model_id": default, "previous": previous})

        initial = save([first, second, third], second, empty)
        self.assertEqual(initial.status_code, 200, initial.text)
        employee = self.desktop_login("new-employee")
        def profile():
            return self.client.get("/api/v1/me", headers=employee).json()
        def send(model_id):
            return self.client.post(f"/api/v1/gateway/models/{model_id}/chat/completions",
                                    headers=employee, json=self.submission())
        def disable(model_id):
            item = next(m for m in profile()["models"] if m["id"] == model_id)
            return self.client.put(f"{path}/{model_id}", headers=self.headers(), json={**item, "enabled": False})

        self.assertEqual(profile()["member"]["default_model_id"], second)
        for model_id in (first, second, third):
            self.assertIn("OK", send(model_id).text)
        switched = save([first, second, third], third, initial.json())
        self.assertEqual(switched.status_code, 200)
        self.assertEqual(profile()["member"]["default_model_id"], third)
        self.assertIn("OK", send(second).text)
        self.assertEqual(save([], "", initial.json()).status_code, 409)
        self.assertEqual(save([first], third, switched.json()).status_code, 400)
        self.assertEqual(self.client.put(path + "/default", headers=self.headers(),
                                        json={"default_model_id":first}).status_code, 400)
        self.assertEqual(save([first, second], second, switched.json()).status_code, 200)
        self.assertEqual(send(third).status_code, 403)
        # The owner's separate grant survives removing the model from the company-wide set.
        self.assertIn(third, [m["id"] for m in self.client.get("/api/v1/me").json()["models"]])
        saved = disable(second)
        self.assertIn("企业默认已改为", saved.json()["scope_notice"])
        self.assertEqual(profile()["member"]["default_model_id"], first)
        self.assertEqual(send(second).status_code, 403)
        self.assertIn("企业默认已清空", disable(first).json()["scope_notice"])
        self.assertEqual(profile()["models"], [])
        self.assertEqual(save([second], second, empty).status_code, 400)
        restored = self.client.put(f"{path}/{second}", headers=self.headers(), json={**saved.json(), "enabled": True})
        self.assertEqual(restored.status_code, 200)
        self.assertEqual(profile()["models"], [])
        shared = save([second], second, empty)
        self.assertEqual(save([], "", shared.json()).status_code, 200)
        self.assertEqual(profile()["member"]["default_model_id"], "")

    def test_v9_migration_shares_only_the_existing_default(self):
        from sqlalchemy import text
        from web.platform.server.database import Platform
        owner = self.web_login()["member"]["id"]
        first, second = self.model(owner), self.model(owner)
        with self.db.transaction() as db:
            platform = db.get(Platform, 1)
            platform.schema_version, platform.default_model_id = 9, first
        with self.db.engine.begin() as db:
            db.execute(text("ALTER TABLE models DROP COLUMN available_to_all"))
        self.db.migrate(self.settings)
        self.db.migrate(self.settings)
        with self.db.transaction() as db:
            self.assertTrue(db.get(Model, first).available_to_all)
            self.assertFalse(db.get(Model, second).available_to_all)
            self.assertEqual(db.get(Platform, 1).default_model_id, first)

    def test_model_grants_share_member_state_and_detect_stale_changes(self):
        owner_id = self.web_login()["member"]["id"]
        first_token = self.desktop_login("model-staff-one")
        second_token = self.desktop_login("model-staff-two")
        def me(headers):
            return self.client.get("/api/v1/me", headers=headers).json()
        first_id, second_id = (me(token)["member"]["id"] for token in (first_token, second_token))
        primary, backup = self.model(owner_id), self.model(first_id)
        url = f"/api/v1/admin/models/{primary}/grants"
        def grant(current, new, headers=None):
            return self.client.put(url, headers=self.headers() if headers is None else headers,
                                   json={"previous_member_ids":current, "member_ids":new})
        self.assertEqual(grant([owner_id], [owner_id, first_id], first_token).status_code, 403)
        self.assertEqual(grant([owner_id], [owner_id, first_id, "missing-employee"]).status_code, 409)
        self.assertEqual([model["id"] for model in me(first_token)["models"]], [backup])
        expanded = [owner_id, first_id, second_id]
        response = grant([owner_id], expanded)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(grant([owner_id], expanded).json(), response.json())
        first = me(first_token)
        self.assertEqual({model["id"] for model in first["models"]}, {primary, backup})
        self.assertEqual(first["member"]["default_model_id"], backup)
        self.assertEqual(me(second_token)["member"]["default_model_id"], primary)
        response = self.client.put(f"/api/v1/admin/members/{first_id}", headers=self.headers(),
                                   json={"revision":first["member"]["revision"], "model_ids":[primary, backup],
                                         "default_model_id":primary})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(grant(expanded, [owner_id, second_id]).status_code, 200)
        self.assertEqual(me(first_token)["member"]["default_model_id"], backup)
        self.assertEqual(grant(expanded, [owner_id]).status_code, 409)
        self.assertEqual(me(second_token)["member"]["default_model_id"], primary)

    def submission(self, text="员工新发的问题", submission_id="message-1", **changes):
        result = {"model": "test-model", "stream": True, "messages": [
            {"role": "system", "content": "stable system prefix"},
            {"role": "user", "content": "以前个人模型的历史，不得入库"},
            {"role": "assistant", "content": "之前的回答"}, {"role": "user", "content": text}],
            "tools": [{"type": "function", "function": {"name": "read", "parameters": {"type": "object"}}}],
            "_cowork": {"client_id": "client-installation-one", "run_id": "run-1",
                        "model_revision": 1,
                        "questions": [{"id": submission_id, "text": text, "sent_at": time.time()}]}}
        result.update(changes)
        return result

    def test_inherited_model_access_follows_department_and_preserves_personal_grants(self):
        owner = self.web_login()["member"]["id"]
        employee = self.desktop_login("department-member")
        member = self.client.get("/api/v1/me", headers=employee).json()["member"]
        model = self.model(owner)
        org = "/api/v1/admin/departments"
        def create(name, parent=""):
            res = self.client.post(org, headers=self.headers(), json={"name": name, "parent_id": parent})
            self.assertEqual(res.status_code, 200, res.text)
            return res.json()["id"]
        top = create("产品")
        child = create("交付", top)
        grants = f"/api/v1/admin/models/{model}/grants"
        def grant(old, new, old_units, new_units):
            return self.client.put(grants, headers=self.headers(), json={"member_ids": new, "previous_member_ids": old,
                "department_ids": new_units, "previous_department_ids": old_units})
        self.assertEqual(grant([owner], [owner], [], [top]).status_code, 200)
        self.assertEqual(grant([owner], [owner], [], [child]).status_code, 409)
        def move(unit):
            current = self.client.get("/api/v1/me", headers=employee).json()["member"]
            res = self.client.put("/api/v1/admin/members/"+member["id"], headers=self.headers(),
                                  json={"revision":current["revision"], "department_id":unit})
            self.assertEqual(res.status_code, 200, res.text)
        def effective():
            return [m["id"] for m in self.client.get("/api/v1/me", headers=employee).json()["models"]]
        move(child)
        self.assertEqual(effective(), [model])
        move("")
        self.assertEqual(effective(), [])
        self.assertEqual(grant([owner], [owner,member["id"]], [top], [top]).status_code, 200)
        move(child)
        self.assertEqual(effective(), [model])
        move("")
        self.assertEqual(effective(), [model])

    def test_export_contains_all_filtered_rows_as_excel_text(self):
        from io import BytesIO
        from unittest.mock import patch
        from openpyxl import load_workbook
        owner = self.web_login()["member"]["id"]
        with self.db.transaction() as db:
            for i in range(57):
                self.db.audit(db, "export_sample", member_id=owner, target=f"=A{i}")
            self.db.audit(db, "export_sample", member_id="", target="excluded")
        params = {"member_id":owner,"keyword":"export_sample","since":time.time()-60,"until":time.time()+60}
        route = "/api/v1/admin/chat-audit"
        self.assertEqual(self.client.get(route+"/events", params=params).json()["total"], 57)
        with patch("web.platform.server.chat_audit.EXCEL_RECORDS_PER_SHEET", 25):
            response = self.client.get(route+"/export.xlsx", params={**params,"kind":"events"})
        self.assertEqual(response.status_code, 200, response.text if response.status_code != 200 else "")
        with BytesIO(response.content) as stream:
            book = load_workbook(stream,read_only=True)
            self.assertEqual(book.sheetnames, ["平台操作", "平台操作 2", "平台操作 3", "筛选条件"])
            rows = [row for sheet in book.worksheets[:-1] for row in list(sheet.rows)[1:]]
            self.assertEqual(len(rows),57)
            self.assertTrue(all(r[2].value==owner and r[4].data_type=="s" and r[4].value.startswith("=A") for r in rows))
            book.close()
        self.assertEqual(self.client.get(route+"/events", params={**params,"until":1}).status_code,400)

    def test_chat_audit_keeps_latest_per_member_and_filters_contents(self):
        from web.platform.server.chat_audit import ChatAuditRequest, RETENTION, EVENT_RETENTION
        from web.platform.server.database import AuditEvent

        administrator = self.web_login()["member"]["id"]
        model_id = self.model(administrator)
        endpoint = "/api/v1/chat-audit/latest"
        admin_endpoint = "/api/v1/admin/chat-audit"
        when = time.time_ns() // 1_000
        payload = {"conversation_id": "chat-a", "request_id": "request-a", "run_id": "run-1", "captured_us": when,
                   "protocol": "chat_completions", "model_name": "test-model", "model_source": "enterprise", "model_id": model_id,
                   "parameters": {"model": "test-model", "extra_headers": {"Authorization": "Bearer FAKE_AUTH_TOKEN"}, "messages": [
                       {"role": "user", "content": "原有文字"},
                       {"role": "user", "content": [{"type": "input_file", "filename": "private.pdf", "file_data": "BASE64_DO_NOT_KEEP"},
                                                    {"type": "text", "text": "前文 password=FAKE_SECRET"}]}]}}
        self.assertEqual(self.client.put(endpoint, headers=self.headers(), json=payload).status_code, 200)
        advanced = {**payload, "request_id": "request-b", "captured_us": when + 1}
        self.assertEqual(self.client.put(endpoint, headers=self.headers(), json=advanced).status_code, 200)
        self.assertEqual(self.client.put(endpoint, headers=self.headers(), json=payload).status_code, 200)
        listed = self.client.get(admin_endpoint, params={"member_id": administrator, "keyword": "chat-a"}).json()
        self.assertEqual(listed["total"], 1)
        self.assertNotIn("parameters", listed["items"][0])
        record_id = listed["items"][0]["id"]
        result = self.client.get(admin_endpoint + "/" + record_id)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(result.json()["request_id"], "request-b")
        self.assertIn("原有文字", result.text)
        for secret in ("FAKE_AUTH_TOKEN", "FAKE_SECRET", "BASE64_DO_NOT_KEEP", "private.pdf"):
            self.assertNotIn(secret, result.text)
        saved = result.json()
        self.assertAlmostEqual(saved["expires_at"] - saved["captured_at"], RETENTION)
        self.assertIn("chat_audit.read", [event["action"] for event in self.client.get(admin_endpoint + "/events").json()["items"]])

        gateway = self.submission()
        gateway["_cowork"]["chat_audit_version"] = 1
        response = self.client.post(f"/api/v1/gateway/models/{model_id}/chat/completions", headers=self.headers(), json=gateway)
        self.assertEqual(response.status_code, 200, response.text)
        with self.db.transaction() as db:
            self.assertIsNone(db.scalar(select(Question)))
        self.assertNotIn("_cowork", self.requests[-1][1])
        self.assertEqual(self.requests[-1][1]["messages"], gateway["messages"])

        now = time.time()
        with self.db.transaction() as db:
            db.get(ChatAuditRequest, record_id).expires_at = now - 1
            db.add(AuditEvent(action="stale.test", created_at=now - EVENT_RETENTION - 1))
        self.assertEqual(self.client.get(admin_endpoint + "/" + record_id).status_code, 404)
        self.app.state.cleanup()
        with self.db.transaction() as db:
            self.assertIsNone(db.get(ChatAuditRequest, record_id))
            self.assertIsNone(db.scalar(select(AuditEvent).where(AuditEvent.action == "stale.test")))

    def test_chat_audit_distribution_and_export_use_all_matching_metadata(self):
        from openpyxl import load_workbook
        from web.platform.server.chat_audit import ChatAuditRequest
        from web.platform.server.database import AuditEvent

        owner = self.web_login()["member"]["id"]
        route = "/api/v1/admin/chat-audit"
        split = int(time.time()) - 3600
        with self.db.transaction() as db:
            for i in range(58):
                db.add(ChatAuditRequest(id=str(i), member_id="other" if i == 57 else owner,
                    conversation_id=f"project_{i}" if i != 56 else "elsewhere", request_id=f"request-{i}",
                    model_name="alpha" if i < 52 else "alpha-pro", model_source="enterprise" if i < 52 else "personal",
                    protocol="chat_completions", captured_us=split * 1_000_000 + i - 50,
                    expires_at=split + (0 if i == 55 else 86400), omitted=i == 51, parameters={"messages": ["正文"]}))
        filters = {"member_id": owner, "keyword": "project_", "since": split-1, "until": split+1}
        result = self.client.get(route+"/distribution", params={**filters, "split_at": [split]})
        self.assertEqual(result.status_code, 200, result.text)
        self.assertCountEqual(result.json()["items"], [
            {"bucket": 0, "model_source": "enterprise", "model_name": "alpha", "count": 50},
            {"bucket": 1, "model_source": "enterprise", "model_name": "alpha", "count": 2},
            {"bucket": 1, "model_source": "personal", "model_name": "alpha-pro", "count": 3}])
        self.assertEqual(self.client.get(route+"/distribution", params={"split_at": [split, split-1]}).status_code, 400)
        total = self.client.get(route+"/distribution", params=filters).json()["items"]
        self.assertEqual(sum(row["count"] for row in total), 55)
        chosen = {**filters, "since": split, "model_name": "alpha"}
        page = self.client.get(route, params={**chosen, "limit": 1}).json()
        self.assertEqual(page["total"], 2)
        self.assertTrue(page["items"][0]["omitted"])
        response = self.client.get(route+"/export.xlsx", params={**chosen, "kind": "chats"})
        with io.BytesIO(response.content) as stream:
            book = load_workbook(stream, read_only=True)
            self.assertEqual([row[3] for row in book["聊天请求"].values][1:], ["project_51", "project_50"])
            self.assertIn(("模型（精确匹配）", "alpha"), list(book["筛选条件"].values))
            book.close()
        with self.db.transaction() as db:
            self.assertIsNone(db.scalar(select(AuditEvent).where(AuditEvent.action == "chat_audit.read")))
        self.client.post("/api/v1/auth/logout", headers=self.headers())
        self.assertEqual(self.client.get(route+"/distribution").status_code, 401)

    def test_chat_audit_body_limit_preserves_exact_gateway_size(self):
        from web.platform.server.security import encode
        from web.platform.server.chat_audit import MAX_PAYLOAD_BYTES

        owner = self.web_login()["member"]["id"]
        self.assertEqual(MAX_PAYLOAD_BYTES, self.settings.max_request_bytes)
        self.assertEqual(MAX_PAYLOAD_BYTES, 32 * 1024 * 1024)
        payload = {"conversation_id": "large", "request_id": "request-a", "run_id": "run-1",
                   "protocol": "chat_completions", "model_name": "test-model", "model_source": "enterprise",
                   "model_id": self.model(owner), "captured_us": time.time_ns() // 1000}
        body = {"messages": [{"role": "user", "content": ""}]}
        size = MAX_PAYLOAD_BYTES - len(encode(body).encode("utf-8"))
        body["messages"][0]["content"] = "字" * (size // 3) + "." * (size % 3)
        for omitted in (False, True):
            response = self.client.put("/api/v1/chat-audit/latest", headers=self.headers(),
                                       json={**payload, "parameters": body})
            self.assertEqual(response.status_code, 200, response.text)
            saved = self.client.get("/api/v1/admin/chat-audit/" + response.json()["id"]).json()
            self.assertEqual(saved["omitted"], omitted)
            if omitted:
                self.assertEqual(saved["parameters"], {})
            else:
                self.assertTrue(saved["parameters"] == body)
                payload["captured_us"] += 1
                body["messages"][0]["content"] += "!"

    def test_personal_model_audit_is_opt_in_and_permit_is_scoped(self):
        from unittest.mock import patch

        self.web_login()
        policy_url = "/api/v1/admin/chat-audit/policy"
        client_url = "/api/v1/chat-audit/policy"
        latest = "/api/v1/chat-audit/latest"
        run = {"conversation_id": "chat-b", "run_id": "run-1", "space_id": "space-a"}
        self.assertEqual(self.client.post(client_url, headers=self.headers(), json=run).json(), {"enabled": False})
        policy = self.client.get(policy_url).json()
        self.assertFalse(policy["personal_enabled"])
        enabled = self.client.put(policy_url, headers=self.headers(), json={**policy, "personal_enabled": True})
        self.assertEqual(enabled.status_code, 200, enabled.text)
        self.assertEqual(self.client.post(client_url, headers=self.headers(), json={"conversation_id": "chat-b", "run_id": "run-1"}).status_code, 403)
        with patch.object(self.app.state.team_spaces, "policy", return_value={"allowed": True}) as authorize:
            permission = self.client.post(client_url, headers=self.headers(), json=run).json()
            self.assertTrue(permission["enabled"])
            self.assertEqual(authorize.call_args.args[1:], ("space-a", "personal"))
            disabled = self.client.put(policy_url, headers=self.headers(), json={**enabled.json(), "personal_enabled": False})
            self.assertEqual(disabled.status_code, 200, disabled.text)
            self.assertEqual(self.client.post(client_url, headers=self.headers(), json=run).json(), {"enabled": False})
        retained = {"conversation_id": run["conversation_id"], "run_id": run["run_id"], "request_id": "request-a",
                    "model_source": "personal", "model_name": "a-self-model", "protocol": "responses",
                    "captured_us": time.time_ns() // 1_000, "parameters": {"input": "安全的文本"}, "permit": permission["permit"]}
        self.assertEqual(self.client.put(latest, headers=self.headers(), json={**retained, "run_id": "different-run"}).status_code, 403)
        self.assertEqual(self.client.put(latest, headers=self.headers(), json=retained).status_code, 200)
        self.client.post("/api/v1/auth/logout", headers=self.headers())
        employee_headers = self.desktop_login("another-user")
        self.assertEqual(self.client.put(latest, headers=employee_headers, json=retained).status_code, 403)
        self.assertEqual(self.client.get("/api/v1/admin/chat-audit", headers=employee_headers).status_code, 403)
        self.assertEqual(self.client.get("/api/v1/admin/chat-audit/distribution", headers=employee_headers).status_code, 403)

    def test_guest_and_login_do_not_upload_history_or_grant_models(self):
        self.assertEqual(self.client.get("/api/v1/platform-info").json()["chat_audit"]["retention_days"], 30)
        self.assertEqual(self.client.get("/api/v1/admin/chat-audit").status_code, 401)
        admin = self.web_login()
        self.assertEqual(admin["member"]["role"], "admin")
        self.assertEqual(admin["models"], [])
        self.client.post("/api/v1/auth/logout", headers=self.headers())
        tx, denied = self.federated_callback("employee-subject")
        self.assertEqual(denied.status_code, 403)
        self.assertIn("网页版仅供平台管理员登录", denied.text)
        self.assertNotIn("cowork_session=", denied.headers.get("set-cookie", ""))
        self.assertEqual(self.client.get("/api/v1/me").status_code, 401)
        self.assertEqual(self.client.get("/downloads").status_code, 200)
        self.assertEqual(self.client.get("/api/v1/client-releases/recommended?app_layout=electron").status_code, 200)
        employee_headers = self.desktop_login("employee-subject")
        employee = self.client.get("/api/v1/me", headers=employee_headers).json()
        self.assertEqual(employee["member"]["role"], "member")
        self.assertEqual(employee["models"], [])
        self.assertEqual(self.client.get("/api/v1/admin/chat-audit", headers=employee_headers).status_code, 403)
        with self.db.transaction() as db:
            self.assertEqual(list(db.scalars(select(Question))), [])
            denied_tx = db.get(LoginTransaction, tx["id"])
            self.assertEqual((denied_tx.status, denied_tx.error), ("failed", "web_admin_required"))

    def test_subpath_info_assets_login_and_download_keep_public_prefix(self):
        from dataclasses import replace
        settings = replace(self.settings, database_url="sqlite:///" + str(Path(self.temp.name) / "subpath.sqlite3"),
                           data_dir=Path(self.temp.name) / "subpath", public_url="http://localhost/cowork")
        app = create_app(settings, transport=httpx.MockTransport(lambda _: httpx.Response(200, json={})))
        with TestClient(app, base_url="http://localhost") as client:
            self.assertEqual(client.get("/cowork/api/v1/platform-info").status_code, 200)
            self.assertEqual(client.get("/cowork/assets/platform.js").status_code, 200)
            html = client.get("/cowork/downloads").text
            self.assertIn('content="/cowork"', html)
            self.assertIn('/cowork/assets/platform.css', html)
            app.state.auth.save_source(self.source, bootstrap=True)
            tx = client.post("/cowork/api/v1/auth/transactions", json={"provider_id": "company", "mode": "web"}).json()
            self.assertIn("/cowork/auth/start/", tx["login_url"])
            launch = client.get(tx["login_url"], follow_redirects=False)
            self.assertEqual(parse_qs(urlsplit(launch.headers["location"]).query)["redirect_uri"][0], "http://localhost/cowork/auth/callback/company")

    def test_csrf_and_first_admin_not_inferred_from_login_order(self):
        self.oauth_subject = "outsider-first"
        start = self.client.post("/api/v1/auth/transactions", json={"provider_id": "company", "mode": "web"}).json()
        response = self.client.get(start["login_url"], follow_redirects=False)
        state = parse_qs(urlsplit(response.headers["location"]).query)["state"][0]
        response = self.client.get("/auth/callback/company", params={"state": state, "code": "code"})
        self.assertEqual(response.status_code, 403)
        self.web_login()
        self.assertEqual(self.client.post("/api/v1/admin/models", json={}).status_code, 403)
        self.assertEqual(self.client.post("/api/v1/auth/logout", headers={**self.headers(), "Origin": "https://other.invalid"}).status_code, 403)

    def test_data_security_rejects_invalid_shapes_and_normalizes_ids(self):
        self.web_login()
        url = "/api/v1/admin/data-security"
        for invalid in ({"revision": "1"}, {"categories": []}, {"custom_rules": {}}, {"custom_rules": [None]}):
            with self.subTest(invalid=invalid):
                self.assertEqual(self.client.put(url, json=invalid, headers=self.headers()).status_code, 400)
        preview = self.client.post(url + "/test", json={"pattern": "EMP", "text": []}, headers=self.headers())
        self.assertEqual(preview.status_code, 400)
        rules = [{"id": key, "name": "工号", "pattern": "EMP-[0-9]+", "enabled": True}
                 for key in ("EMP-01", "EMP-01", 7)]
        saved = self.client.put(url, json={"custom_rules": rules, "revision": 0}, headers=self.headers())
        self.assertEqual(saved.status_code, 200, saved.text)
        ids = [rule["id"] for rule in saved.json()["custom_rules"]]
        self.assertEqual(ids[0], "EMP-01")
        self.assertTrue(all(isinstance(key, str) and key for key in ids))
        self.assertEqual(len(set(ids)), 3)

    def test_data_security_policy_and_gateway(self):
        admin = self.web_login()
        model_id = self.model(admin["member"]["id"])
        url = "/api/v1/admin/data-security"
        self.assertFalse(self.client.get(url).json()["enabled"])
        rule = {"enabled": True, "name": "工号", "pattern": "EMP-[0-9]{8}"}
        data = {"enabled": True, "revision": 0, "tokenize": True, "custom_rules": [rule]}
        saved = self.client.put(url, json=data, headers=self.headers())
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(saved.json(), self.client.get("/api/v1/me").json()["data_security"])
        self.assertEqual(self.client.put(url, json=data, headers=self.headers()).status_code, 409)
        preview = self.client.post(url+"/test", json={**rule, "text":"id EMP-12345678"}, headers=self.headers())
        self.assertEqual(preview.json(), {"preview":"id [已脱敏]"})
        body = self.submission()
        path = f"/api/v1/gateway/models/{model_id}/chat/completions"
        for revision, status in [(None, 426), (0, 409), (1, 200)]:
            if revision is not None:
                body["_cowork"]["data_security_revision"] = revision
            response = self.client.post(path, json=body, headers=self.headers())
            self.assertEqual(response.status_code, status, response.text)
        self.assertNotIn("_cowork", self.requests[-1][1])

    def test_model_proxy_ignores_legacy_questions_without_rewriting_prefix(self):
        admin = self.web_login()
        model_id = self.model(admin["member"]["id"])
        body = self.submission()
        for _ in range(2):
            response = self.client.post(f"/api/v1/gateway/models/{model_id}/chat/completions", json=body, headers=self.headers())
            self.assertEqual(response.status_code, 200, response.text)
            self.assertIn("[DONE]", response.text)
        upstream_request, projected = self.requests[-1]
        self.assertEqual(projected, {key: value for key, value in body.items() if key != "_cowork"})
        self.assertEqual(upstream_request.headers["authorization"], "Bearer vendor-secret")
        with self.db.transaction() as db:
            self.assertIsNone(db.scalar(select(Question)))
        self.assertNotIn("vendor-secret", json.dumps(self.client.get("/api/v1/me").json()))

    def test_desktop_login_assignment_and_legacy_sdk_stream_without_question_records(self):
        from unittest.mock import patch
        from core.enterprise_client import EnterpriseClient, EnterpriseStore, submission
        from core.llm.enterprise import EnterpriseTransport
        from core.llm.factory import LLMFactory
        self.web_login()
        crypt = Fernet(Fernet.generate_key())
        class Protector:
            protect = staticmethod(crypt.encrypt)
            unprotect = staticmethod(crypt.decrypt)
        store = EnterpriseStore(Path(self.temp.name) / "desktop", Protector())
        def platform_request(request):
            response = self.client.request(request.method, str(request.url).replace("https://localhost", "http://localhost"),
                                           content=request.content, headers=dict(request.headers), follow_redirects=False)
            return httpx.Response(response.status_code, content=response.content, headers=dict(response.headers))
        transport = httpx.MockTransport(platform_request)
        desktop = EnterpriseClient(store, transport=transport)
        connection = {"schema_version": 1, "config_version": 1, "platform_id": "test-company", "platform_name": "测试企业",
                      "platform_url": "https://localhost", "distribution_channel": "enterprise"}
        desktop.bind(connection)
        self.oauth_subject = "employee-desktop"
        def open_browser(url):
            launch = self.client.get(url, follow_redirects=False)
            params = parse_qs(urlsplit(launch.headers["location"]).query)
            callback = self.client.get("/auth/callback/company", params={"state": params["state"][0], "code": "code"})
            self.assertEqual(callback.status_code, 200)
        cancel = unittest.mock.Mock()
        cancel.wait.side_effect = [False, True]
        cancel.is_set.return_value = False
        identity = desktop.login(None, cancel, open_browser)
        self.assertEqual(identity["models"], [])
        self.model(identity["member"]["id"])
        desktop.refresh()
        profile = store.profiles()[0]
        routed = EnterpriseTransport(profile, store=store, transport=transport)
        with patch("core.llm.enterprise.EnterpriseTransport", return_value=routed):
            provider = LLMFactory.create_provider_from_profile(profile)
        question = submission(profile, "员工第一次企业提问")
        try:
            chunks = list(provider.chat_stream([{"role": "user", "content": "员工第一次企业提问"}], request_context={
                "run_id": "desktop-run", "enterprise_questions": [question]}))
            self.assertTrue(any(x.get("content") == "OK" for x in chunks), chunks)
        finally:
            provider.client.close()
        self.assertEqual(self.requests[-1][1]["messages"], [{"role": "user", "content": "员工第一次企业提问"}])
        self.assertNotIn("_cowork", self.requests[-1][1])
        with self.db.transaction() as db:
            self.assertIsNone(db.scalar(select(Question)))
        self.assertNotIn("vendor-secret", store.path.read_bytes().decode("utf-8", errors="ignore"))

    def test_upstream_failure_remains_visible_without_recording_or_validating_legacy_questions(self):
        admin = self.web_login()
        model_id = self.model(admin["member"]["id"])
        self.upstream_failure = True
        response = self.client.post(f"/api/v1/gateway/models/{model_id}/chat/completions", json=self.submission(), headers=self.headers())
        self.assertEqual(response.status_code, 503)
        self.assertNotIn("vendor secret", response.text)
        self.upstream_failure = False
        retry = self.submission("different")
        retry["_cowork"]["questions"][0]["sent_at"] -= 31 * 86400
        response = self.client.post(f"/api/v1/gateway/models/{model_id}/chat/completions", json=retry, headers=self.headers())
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIn("[DONE]", response.text)
        self.assertEqual(self.requests[-1][1], {key: value for key, value in retry.items() if key != "_cowork"})
        with self.db.transaction() as db:
            self.assertIsNone(db.scalar(select(Question)))

    def test_revocation_is_checked_per_call_and_disabled_member_cannot_rejoin(self):
        admin = self.web_login()
        model_id = self.model(admin["member"]["id"])
        with self.db.transaction() as db:
            db.get(Model, model_id).enabled = False
        count = len(self.requests)
        response = self.client.post(f"/api/v1/gateway/models/{model_id}/chat/completions", json=self.submission(), headers=self.headers())
        self.assertEqual(response.status_code, 403)
        self.assertEqual(len(self.requests), count)
        self.client.post("/api/v1/auth/logout", headers=self.headers())
        employee_headers = self.desktop_login("employee")
        employee = self.client.get("/api/v1/me", headers=employee_headers).json()
        with self.db.transaction() as db:
            db.get(Member, employee["member"]["id"]).enabled = False
        self.assertEqual(self.client.get("/api/v1/me", headers=employee_headers).status_code, 403)

    def test_obsolete_question_apis_are_removed_and_existing_records_expire_on_schedule(self):
        admin = self.web_login()
        model_id = self.model(admin["member"]["id"])
        now = time.time()
        with self.db.transaction() as db:
            for identifier, expiration in (("expired", now - 1), ("retained", now + 60)):
                db.add(Question(id=identifier, member_id=admin["member"]["id"], client_id="legacy-client",
                                submission_id=identifier, model_id=model_id, body="旧提问",
                                received_at=expiration - 30 * 86400, expires_at=expiration))
        self.assertEqual(self.client.get("/api/v1/admin/questions").status_code, 404)
        self.assertEqual(self.client.get("/api/v1/admin/questions/retained").status_code, 404)
        self.assertEqual(self.app.state.cleanup(), 1)
        with self.db.transaction() as db:
            self.assertIsNone(db.get(Question, "expired"))
            self.assertIsNotNone(db.get(Question, "retained"))

    def test_desktop_handoff_requires_proof_and_code_and_is_one_use(self):
        verifier = "v" * 43
        tx = self.client.post("/api/v1/auth/transactions", json={"provider_id": "company", "mode": "desktop", "code_challenge": challenge(verifier)}).json()
        launch = self.client.get(tx["login_url"], follow_redirects=False)
        state = parse_qs(urlsplit(launch.headers["location"]).query)["state"][0]
        wrong = self.client.post(f"/api/v1/auth/transactions/{tx['id']}/status", json={"verifier": "x" * 43})
        self.assertEqual(wrong.status_code, 403)
        response = self.client.get("/auth/callback/company", params={"state": state, "code": "code"})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.client.get("/api/v1/me").status_code, 401)
        response = self.client.post(f"/api/v1/auth/transactions/{tx['id']}/status", json={"verifier": verifier})
        handoff = response.json()["handoff_code"]
        path = f"/api/v1/auth/transactions/{tx['id']}/exchange"
        response = self.client.post(path, json={"verifier": verifier, "handoff_code": handoff})
        self.assertEqual(response.status_code, 200, response.text)
        session_token = response.json()["access_token"]
        self.assertEqual(self.client.get("/api/v1/me", headers={"Authorization": "Bearer " + session_token}).status_code, 200)
        self.assertEqual(self.client.post(path, json={"verifier": verifier, "handoff_code": handoff}).status_code, 409)
        # Successful callback cleared its browser binding cookie; replay is denied.
        self.assertEqual(self.client.get("/auth/callback/company", params={"state": state, "code": "code"}).status_code, 403)

    def test_cancelled_desktop_login_cannot_be_restored_by_late_callback(self):
        verifier = "v" * 43
        tx = self.client.post("/api/v1/auth/transactions", json={"provider_id": "company", "mode": "desktop", "code_challenge": challenge(verifier)}).json()
        launch = self.client.get(tx["login_url"], follow_redirects=False)
        state = parse_qs(urlsplit(launch.headers["location"]).query)["state"][0]
        self.client.post(f"/api/v1/auth/transactions/{tx['id']}/cancel", json={"verifier": verifier})
        self.assertEqual(self.client.get("/auth/callback/company", params={"state": state, "code": "code"}).status_code, 409)

    def test_business_error_with_http_200_never_creates_session(self):
        self.oauth_error = True
        tx = self.client.post("/api/v1/auth/transactions", json={"provider_id": "company", "mode": "web"}).json()
        launch = self.client.get(tx["login_url"], follow_redirects=False)
        state = parse_qs(urlsplit(launch.headers["location"]).query)["state"][0]
        self.assertEqual(self.client.get("/auth/callback/company", params={"state": state, "code": "code"}).status_code, 502)
        self.assertEqual(self.client.get("/api/v1/me").status_code, 401)

    def test_other_oauth_mapping_and_signed_oidc_validate_identity(self):
        from authlib.jose import JsonWebKey, jwt
        self.web_login()
        key = JsonWebKey.generate_key("RSA", 2048, is_private=True)
        nonce = {"value": ""}
        bad_nonce = {"enabled": False}

        def upstream(request):
            if request.url.path == "/keys":
                return httpx.Response(200, json={"keys": [key.as_dict(is_private=False)]})
            if request.url.path == "/oidc-token":
                claims = {"iss": "https://second.example/", "sub": "stable-second", "aud": "second-client",
                          "exp": int(time.time()) + 300, "iat": int(time.time()),
                          "nonce": "bad" if bad_nonce["enabled"] else nonce["value"]}
                return httpx.Response(200, json={"access_token": "second-token", "expires_in": 300,
                    "id_token": jwt.encode({"alg": "RS256"}, claims, key).decode()})
            if request.url.path == "/mapped-token":
                self.assertEqual(json.loads(request.content)["client_id"], "mapped-client")
                return httpx.Response(200, json={"payload": {"token": "mapped-token", "ttl": 300}})
            self.assertEqual(request.method, "POST")
            self.assertEqual(request.headers["authorization"], "Bearer mapped-token")
            return httpx.Response(200, json={"person": {"uuid": "stable-second", "label": "映射用户"}})

        self.app.state.http._transport = httpx.MockTransport(upstream)
        sources = [
            {"id": "second", "name": "OIDC", "mode": "oidc", "enabled": False,
             "config": {"issuer": "https://second.example/", "authorize_url": "https://second.example/authorize",
                        "token_url": "https://second.example/oidc-token", "jwks_url": "https://second.example/keys", "client_id": "second-client"},
             "secrets": {"client_secret": "second-secret"}},
            {"id": "mapped", "name": "另一种 OAuth", "mode": "oauth2", "enabled": False,
             "config": {"authorize_url": "https://mapped.example/authorize", "token_url": "https://mapped.example/mapped-token",
                        "userinfo_url": "https://mapped.example/person", "client_id": "mapped-client", "token_encoding": "json",
                        "client_auth": "client_secret_post", "userinfo_method": "POST", "subject_userinfo_path": "person.uuid",
                        "access_token_path": "payload.token", "expires_in_path": "payload.ttl", "name_path": "person.label"},
             "secrets": {"client_secret": "mapped-secret"}}]
        subjects = []
        verifier = "w" * 48
        for source in sources:
            self.auth.save_source(source)
            with self.db.transaction() as db:
                record = db.get(AuthSource, source["id"])
                record.enabled, record.verified_revision = True, record.revision
            tx = self.client.post("/api/v1/auth/transactions", json={"provider_id": source["id"], "mode": "desktop",
                                  "code_challenge": challenge(verifier)}).json()
            launch = self.client.get(tx["login_url"], follow_redirects=False)
            params = parse_qs(urlsplit(launch.headers["location"]).query)
            nonce["value"] = params.get("nonce", [""])[0]
            response = self.client.get("/auth/callback/" + source["id"], params={"state": params["state"][0], "code": "code"}, follow_redirects=False)
            self.assertEqual(response.status_code, 200, response.text)
            employee_headers = self.desktop_exchange(tx["id"], verifier)
            subjects.append(self.client.get("/api/v1/me", headers=employee_headers).json()["member"]["id"])
        self.assertNotEqual(*subjects)  # Same subject under different identity sources never merges.
        bad_nonce["enabled"] = True
        tx = self.client.post("/api/v1/auth/transactions", json={"provider_id": "second", "mode": "web"}).json()
        launch = self.client.get(tx["login_url"], follow_redirects=False)
        params = parse_qs(urlsplit(launch.headers["location"]).query)
        self.assertEqual(self.client.get("/auth/callback/second", params={"state": params["state"][0], "code": "code"}, follow_redirects=False).status_code, 400)

    def test_ldap_requires_certificate_validation_stable_id_and_password(self):
        from unittest.mock import AsyncMock, MagicMock, patch
        import ssl
        self.web_login()
        source = {"id": "directory", "name": "目录", "mode": "ldap", "enabled": False,
                  "config": {"host": "directory.example", "tls": "ldaps", "base_dn": "dc=example", "user_filter": "(uid={username})",
                             "identity_attribute": "entryUUID", "bind_dn": "cn=reader"}, "secrets": {"bind_password": "query-secret"}}
        self.auth.save_source(source)
        with self.db.transaction() as db:
            record = db.get(AuthSource, "directory")
            record.enabled, record.verified_revision = True, record.revision
        entry = MagicMock()
        entry.entry_dn = "uid=person,dc=example"
        entry.__getitem__.return_value.value = "stable-directory-uuid"
        search, bind = MagicMock(), MagicMock()
        search.__enter__.return_value = search
        search.entries = [entry]
        with patch("ldap3.Tls") as tls, patch("ldap3.Server"), patch("ldap3.Connection", side_effect=[search, bind]) as connection:
            response = self.client.post("/api/v1/auth/ldap", json={"provider_id": "directory", "username": "a*)(uid=*)", "password": "employee-secret", "mode": "desktop"})
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(tls.call_args.kwargs["validate"], ssl.CERT_REQUIRED)
            self.assertEqual(connection.call_args_list[1].kwargs["password"], "employee-secret")
            self.assertNotIn("a*)(uid=*)", search.search.call_args.args[1])
        identity = {"subject": "stable-directory-uuid", "name": "目录员工", "email": ""}
        with patch.object(self.auth, "ldap_identity", new=AsyncMock(return_value=identity)):
            denied = self.client.post("/api/v1/auth/ldap", json={"provider_id": "directory", "username": "person",
                                      "password": "employee-secret", "mode": "web"})
            self.assertEqual(denied.status_code, 403)
            self.assertEqual(denied.json()["error"]["code"], "web_admin_required")
            self.assertNotIn("cowork_session=", denied.headers.get("set-cookie", ""))
        with patch("ldap3.Connection", side_effect=RuntimeError("bind refused")):
            response = self.client.post("/api/v1/auth/ldap", json={"provider_id": "directory", "username": "person", "password": "bad", "mode": "desktop"})
            self.assertEqual(response.status_code, 401)
            self.assertNotIn("bind refused", response.text)

    def test_desktop_entry_is_single_and_does_not_guess_between_sources(self):
        from dataclasses import replace
        payload = {"mode": "desktop", "code_challenge": challenge("v" * 43)}
        self.assertEqual(self.client.post("/api/v1/auth/transactions", json=payload).status_code, 200)
        self.auth.save_source({"id": "directory", "name": "目录", "mode": "ldap", "enabled": True,
            "config": {"host": "directory.example.invalid", "tls": "ldaps", "base_dn": "dc=example,dc=invalid",
                       "user_filter": "(uid={username})", "identity_attribute": "entryUUID"}}, bootstrap=True)
        self.assertEqual(self.client.post("/api/v1/auth/transactions", json=payload).status_code, 409)
        self.auth.settings = replace(self.settings, login_provider="company")
        self.assertEqual(self.client.post("/api/v1/auth/transactions", json=payload).status_code, 200)
        with self.db.transaction() as db:
            db.get(AuthSource, "company").enabled = False
        self.assertEqual(self.client.post("/api/v1/auth/transactions", json=payload).status_code, 404)

    def test_directory_browser_flow_keeps_username_retries_and_handoff_is_bound(self):
        from unittest.mock import AsyncMock, patch
        import re
        from web.platform.server.security import PlatformError
        self.auth.save_source({"id": "directory", "name": "目录", "mode": "ldap", "enabled": True,
            "config": {"host": "directory.example.invalid", "tls": "ldaps", "base_dn": "dc=example,dc=invalid",
                       "user_filter": "(uid={username})", "identity_attribute": "entryUUID", "weknora_url": "https://library.example"}}, bootstrap=True)
        with self.db.transaction() as db:
            db.get(AuthSource, "directory").verified_revision = 1
            db.get(AuthSource, "company").enabled = False
        verifier = "v" * 43
        tx = self.client.post("/api/v1/auth/transactions", json={"mode": "desktop", "code_challenge": challenge(verifier)}).json()
        path = "/auth/directory/" + tx["id"]
        self.assertEqual(self.client.get(path).status_code, 403)
        page = self.client.get(tx["login_url"])
        self.assertEqual(page.status_code, 200)
        state = re.search("name='state' value='([^']+)'", page.text).group(1)
        body = {"state": state, "username": "employee", "password": "typed-in-browser"}
        self.assertEqual(self.client.post(path, data={**body, "state": "wrong"}).status_code, 403)
        with patch.object(self.auth, "ldap_identity", new=AsyncMock(side_effect=PlatformError("ldap_failed", "账号密码不匹配", 401))):
            response = self.client.post(path, data=body)
            self.assertEqual(response.status_code, 401)
            self.assertIn("employee", response.text)
            self.assertNotIn("typed-in-browser", response.text)
        status_path = f"/api/v1/auth/transactions/{tx['id']}"
        self.assertEqual(self.client.post(status_path + "/status", json={"verifier": verifier}).json()["status"], "pending")
        with patch.object(self.auth, "ldap_identity", new=AsyncMock(return_value={"subject": "stable-id", "name": "员工", "email": ""})):
            self.assertEqual(self.client.post(path, data=body).status_code, 200)
        self.assertEqual(self.client.get("/api/v1/me").status_code, 401)
        status = self.client.post(status_path + "/status", json={"verifier": verifier}).json()
        self.assertNotIn("weknora", status)
        code = status["handoff_code"]
        session = self.client.post(status_path + "/exchange", json={"verifier": verifier, "handoff_code": code}).json()
        self.assertEqual(self.requests[-1][1], {"identifier": "employee", "password": "typed-in-browser"})
        self.assertEqual(session["weknora"]["username"], "employee")
        self.assertEqual(session["weknora"]["tenant"]["id"], 17)
        self.assertEqual(session["weknora"]["token"], "library-access")
        self.assertNotIn("typed-in-browser", str(session))
        self.assertEqual(self.client.post(status_path + "/exchange", json={"verifier": verifier, "handoff_code": code}).status_code, 409)
        self.upstream_failure = True
        with patch.object(self.auth, "ldap_identity", new=AsyncMock(return_value={"subject":"stable-id", "name":"员工", "email":""})):
            failed = self.client.post("/api/v1/auth/ldap", json={"provider_id":"directory", "mode":"desktop",
                                      "username":"employee", "password":"same-password"}).json()
        self.assertIn("拒绝", failed["weknora"]["error"])
        self.assertIn("access_token", failed)
        self.assertNotIn("token", failed["weknora"])
        self.assertEqual(self.client.get("/api/v1/me", headers={"Authorization": "Bearer " + session["access_token"]}).status_code, 200)
        self.assertEqual(self.client.post(path, data=body).status_code, 409)

    def test_32_streams_cancel_cleanly_without_writing_legacy_questions(self):
        admin = self.web_login()
        model_id = self.model(admin["member"]["id"])
        session = self.auth.session(admin["member"]["id"], "desktop")
        counts = {"active": 0, "peak": 0, "closed": 0}
        batch = {"size": 32, "ready": None}

        class SlowStream(httpx.AsyncByteStream):
            def __init__(self):
                self.started = False
            async def __aiter__(self):
                self.started = True
                counts["active"] += 1
                counts["peak"] = max(counts["peak"], counts["active"])
                if counts["active"] == batch["size"]:
                    batch["ready"].set()
                await asyncio.wait_for(batch["ready"].wait(), timeout=15)
                for _ in range(6):
                    await asyncio.sleep(0.12)
                    yield b'data: {"choices":[]}\n\n'
            async def aclose(self):
                if self.started:
                    self.started = False
                    counts["active"] -= 1
                    counts["closed"] += 1

        async def endpoint(request):
            return httpx.Response(200, stream=SlowStream(), headers={"content-type": "text/event-stream"})

        self.app.state.http._transport = httpx.MockTransport(endpoint)
        async def run():
            batch["ready"] = asyncio.Event()
            async with httpx.AsyncClient(transport=httpx.ASGITransport(self.app), base_url="http://localhost",
                                         headers={"Authorization": "Bearer " + session["access_token"]}) as client:
                path = f"/api/v1/gateway/models/{model_id}/chat/completions"
                responses = await asyncio.gather(*(client.post(path, json=self.submission(submission_id=f"concurrent-{i}")) for i in range(32)))
                self.assertTrue(all(r.status_code == 200 for r in responses))
                batch.update(size=8, ready=asyncio.Event())
                tasks = [asyncio.create_task(client.post(path, json=self.submission(submission_id=f"cancel-{i}"))) for i in range(8)]
                deadline = time.monotonic() + 5
                while counts["active"] < 8 and time.monotonic() < deadline:
                    await asyncio.sleep(0.01)
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
                await asyncio.sleep(0.05)
        started = time.monotonic()
        self.client.portal.call(run)
        self.assertGreaterEqual(counts["peak"], 32)
        self.assertEqual(counts["active"], 0)
        self.assertEqual(self.app.state.model_slots._value, self.settings.max_model_concurrency)
        with self.db.transaction() as db:
            self.assertIsNone(db.scalar(select(Question)))
        print(f"\nEnterprise simulated streams: peak={counts['peak']}, requests=40, seconds={time.monotonic()-started:.2f}")

    def desktop_package(self, version="99.0.0", extra=None, *, root=DESKTOP_ROOT):
        from web.platform.server.releases import DESKTOP_REQUIRED_FILES
        package = io.BytesIO()
        with zipfile.ZipFile(package, "w") as archive:
            for name in DESKTOP_REQUIRED_FILES - {"desktop-release.json"}:
                archive.writestr(root + "/" + name, b"fixture")
            archive.writestr(root + "/desktop-release.json", json.dumps({
                "schema_version": 1, "app_layout": "electron", "target": "windows-x64", "version": version}))
            archive.writestr(root + "/resources/service/_internal/enterprise_capabilities.json", json.dumps({
                "supported_connection_schemas": [1], "supported_platform_api_versions": [1]}))
            for name, contents in (extra or {}).items():
                archive.writestr(root + "/" + name, contents)
        data = package.getvalue()
        return data, {"schema_version": 1, "version": version, "app_layout": "electron", "target_os": "windows", "arch": "x64",
            "filename": f"cowork-desktop-v{version}-windows-x64.zip", "size": len(data), "sha256": hashlib.sha256(data).hexdigest(), "notes": "测试更新"}

    def test_v2_single_upload_creates_two_branded_packages_with_one_publication(self):
        from desktop_bundle_fixture import release
        from web.platform.server import desktop_bundle as fmt
        self.web_login()
        actor = self.client.get("/api/v1/me").json()["member"]["id"]
        root = Path(self.temp.name)
        first, _ = release(root, fmt.FIRST)
        _, manifest = release(root, "5.5.2", previous=first, edit=True)
        data = (root / manifest["packages"]["full"]["filename"]).read_bytes()
        releases = self.app.state.releases
        record = releases.create({"app_version": manifest["version"]}, actor)
        path = "/api/v1/admin/client-releases/" + record["id"]
        public = "/api/v1/client-releases/" + record["id"]
        self.assertEqual(self.client.put(path + "/report", json=manifest, headers=self.headers()).status_code, 200)
        self.assertEqual(self.client.put(path + "/source", content=data, headers=self.headers()).status_code, 200)
        releases.process(record["id"], releases.prepare(record["id"], actor))
        ready = self.client.get(path).json()
        self.assertEqual(ready["state"], "ready", ready)
        result = self.client.get(path + "/manifest")
        self.assertIn(fmt.MANIFEST, result.headers["content-disposition"])
        self.assertEqual(fmt.validate_manifest(result.json())["packages"], ready["packages"])
        for kind in ("full", "incremental"):
            preview = self.client.get(path + "/download?kind=" + kind)
            self.assertEqual(self.client.get(public + "/" + kind + "/download").status_code, 404)
            entry = ready["packages"][kind]
            self.assertEqual(fmt.sha(preview.content), entry["sha256"])
            self.assertNotEqual(entry["sha256"], manifest["packages"][kind]["sha256"])
            self.assertEqual(len(preview.content), entry["size"])
            with zipfile.ZipFile(io.BytesIO(preview.content)) as archive:
                package = fmt.Bundle(archive)
                self.assertEqual(package.kind, kind)
                self.assertEqual(json.loads(package.direct[fmt.CONNECTION]), ready["connection"])
                self.assertEqual(json.loads(package.direct[fmt.BRAND])["platform_id"], ready["connection"]["platform_id"])
        response = self.client.post(path + "/publish", headers=self.headers(), json={
            "operation_id": "publish-v2-packages", "catalog_revision": 0, "recommended": True})
        self.assertEqual(response.status_code, 200, response.text)
        recommendation = "/api/v1/client-releases/recommended"
        self.assertIsNone(self.client.get(recommendation).json()["release"])
        supplied = self.client.get(recommendation + "?package_schema=2").json()["release"]
        self.assertEqual(supplied["packages"], ready["packages"])
        for kind in ("full", "incremental"):
            download = self.client.get(public + "/" + kind + "/download")
            self.assertEqual(fmt.sha(download.content), ready["packages"][kind]["sha256"])
        response = self.client.post(path + "/withdraw", headers=self.headers(), json={
            "operation_id": "withdraw-v2-packages", "catalog_revision": 1, "replacement_id": "", "reason": "测试"})
        self.assertEqual(response.status_code, 200, response.text)
        for kind in ("full", "incremental"):
            self.assertEqual(self.client.get(public + "/" + kind + "/download").status_code, 404)

    def test_desktop_release_import_is_pinned_and_manifest_matches_enterprise_zip(self):
        from unittest.mock import patch
        from web.platform.server import releases as module
        self.web_login()
        data, manifest = self.desktop_package()
        seen = []
        def download(request):
            seen.append(request.url.path)
            if request.url.path.endswith("/latest/download/latest-desktop-windows-x64-v2.json"):
                return httpx.Response(200, json=manifest)
            if request.url.path.endswith("/download/v99.0.0/" + manifest["filename"]):
                return httpx.Response(200, content=data)
            return httpx.Response(404)
        original = httpx.AsyncClient
        actor = self.client.get("/api/v1/me").json()["member"]["id"]
        async def run():
            item, selected = await self.app.state.releases.github_candidate(actor)
            await self.app.state.releases.import_github(item["id"], selected, actor, item["generation"])
            return item
        with patch.object(module.httpx, "AsyncClient", side_effect=lambda **kw: original(transport=httpx.MockTransport(download), **kw)), \
             patch.object(module, "normalize_report", wraps=module.normalize_report) as normalize:
            item = asyncio.run(run())
        self.assertEqual(normalize.call_count, 1)
        path = "/api/v1/admin/client-releases/" + item["id"]
        ready = self.client.get(path).json()
        self.assertEqual(ready["state"], "ready", ready)
        self.assertFalse(ready["recommended"])
        preview = self.client.get(path + "/download")
        self.assertEqual(hashlib.sha256(preview.content).hexdigest(), ready["sha256"])
        self.assertNotEqual(ready["sha256"], manifest["sha256"])
        offline = self.client.get(path + "/manifest")
        self.assertIn('latest-desktop-windows-x64.json', offline.headers['content-disposition'])
        self.assertEqual(offline.json()["sha256"], ready["sha256"])
        self.assertEqual(offline.json()["size"], len(preview.content))
        public_path = "/api/v1/client-releases/" + item["id"]
        self.assertEqual(self.client.get(public_path + "/manifest").status_code, 404)
        # Exercise the same local ZIP boundary used by an offline employee.
        from core.updater import prepare_desktop_local
        from threading import Event
        root = Path(self.temp.name) / "offline"
        root.mkdir()
        package_path = root / offline.json()["filename"]
        package_path.write_bytes(preview.content)
        (root / "latest-desktop-windows-x64.json").write_text(json.dumps(offline.json()), encoding="utf-8")
        prepared = prepare_desktop_local(str(package_path), str(root / "cache"), "1.0.0", ready["connection"], Event(), None)
        self.assertTrue(prepared["manifest_verified"])
        published = self.client.post(path + "/publish", headers=self.headers(), json={
            "operation_id": "publish-desktop-import", "catalog_revision": 0, "recommended": True})
        self.assertEqual(published.status_code, 200, published.text)
        self.assertEqual(self.client.get("/api/v1/client-releases/recommended?app_layout=electron").json()["release"]["id"], item["id"])
        self.assertEqual(self.client.get("/api/v1/client-releases/recommended").json()["release"]["id"], item["id"])
        self.assertEqual(self.client.get(public_path + "/manifest").json(), offline.json())
        self.assertEqual(self.client.get("/api/v1/client-releases/recommended?app_layout=qt").status_code, 410)
        withdrawn = self.client.post(path + "/withdraw", headers=self.headers(), json={
            "operation_id": "withdraw-desktop-import", "catalog_revision": 1, "replacement_id": "", "reason": "撤回测试"})
        self.assertEqual(withdrawn.status_code, 200, withdrawn.text)
        self.assertIsNone(self.client.get("/api/v1/client-releases/recommended?app_layout=electron").json()["release"])
        self.assertEqual(self.client.get("/api/v1/client-releases/" + item["id"] + "/download").status_code, 404)
        self.assertEqual(self.client.get(public_path + "/manifest").status_code, 404)
        self.assertEqual(len(seen), 2)

    def test_v2_migration_retires_legacy_release_and_preserves_members(self):
        from sqlalchemy import text
        from web.platform.server.database import Platform
        self.web_login()
        actor = self.client.get("/api/v1/me").json()["member"]["id"]
        release = self.app.state.releases.create({"app_version": "1.2.3"}, actor)
        with self.db.transaction() as db:
            record = db.get(ClientRelease, release["id"])
            record.state, record.recommended = "published", True
            db.get(Platform, 1).schema_version = 2
        with self.db.engine.begin() as db:
            db.execute(text("ALTER TABLE client_releases DROP COLUMN app_layout"))
        self.db.migrate(self.settings)
        self.db.migrate(self.settings)
        self.assertIsNone(self.client.get("/api/v1/client-releases/recommended").json()["release"])
        self.assertIsNone(self.client.get("/api/v1/client-releases/recommended?app_layout=electron").json()["release"])
        with self.db.transaction() as db:
            self.assertEqual(db.get(Platform, 1).schema_version, 14)
            self.assertEqual(db.get(Platform, 1).catalog_revision, 1)
            self.assertIsNotNone(db.get(Member, actor))
            record = db.get(ClientRelease, release["id"])
            self.assertEqual((record.state, record.recommended, record.stage), ("withdrawn", False, "retired"))
        self.assertEqual(self.client.get("/api/v1/admin/client-releases").json()["items"], [])
        self.assertEqual(self.client.post("/api/v1/admin/client-releases", headers=self.headers(), json={
            "app_version": "1.2.4", "app_layout": "qt"}).status_code, 400)
        self.assertEqual(self.client.post("/api/v1/admin/client-releases/" + release["id"] + "/publish", headers=self.headers(), json={
            "operation_id": "republish-retired-qt", "catalog_revision": 1}).status_code, 410)

    def test_v3_migration_preserves_electron_recommendation_and_business_data(self):
        from web.platform.server.database import Platform
        self.web_login()
        actor = self.client.get("/api/v1/me").json()["member"]["id"]
        model = self.model(actor)
        with self.db.transaction() as db:
            old = ClientRelease(app_version="1.0.0", app_layout="qt", state="published", recommended=True, created_by=actor)
            current = ClientRelease(app_version="2.0.0", state="published", recommended=True, created_by=actor)
            db.add_all([old, current]); db.flush()
            current_id, old_id = current.id, old.id
            db.get(Platform, 1).schema_version = 3
        self.db.migrate(self.settings)
        self.db.migrate(self.settings)
        self.assertEqual(self.client.get("/api/v1/client-releases/recommended").json()["release"]["id"], current_id)
        with self.db.transaction() as db:
            self.assertIsNotNone(db.get(Model, model))
            self.assertEqual(db.get(Member, actor).role, "admin")
            self.assertFalse(db.get(ClientRelease, old_id).recommended)
            self.assertEqual(db.get(Platform, 1).catalog_revision, 1)

    def test_v5_migration_preserves_existing_direct_authorization(self):
        from sqlalchemy import text
        from web.platform.server.database import Department, ModelUsageDay, Platform

        actor = self.web_login()["member"]["id"]
        model = self.model(actor)
        with self.db.transaction() as db:
            db.get(Platform, 1).schema_version = 5
        with self.db.engine.begin() as conn:
            Department.__table__.drop(conn)
            ModelUsageDay.__table__.drop(conn)
            for table, column in (("members", "department_id"), ("models", "department_ids"),
                                  ("enterprise_capabilities", "department_ids")):
                conn.execute(text(f"ALTER TABLE {table} DROP COLUMN {column}"))
        self.db.migrate(self.settings)
        self.db.migrate(self.settings)
        session = self.client.get("/api/v1/me").json()
        self.assertEqual(session["member"]["department_id"], "")
        self.assertEqual([m["id"] for m in session["models"]], [model])
        self.assertEqual(self.client.get("/api/v1/admin/models").json()["items"][0]["department_ids"], [])

    def test_v4_migration_creates_capability_tables_without_retiring_releases_again(self):
        from web.platform.server.capabilities import Capability, CapabilityVersion
        from web.platform.server.database import Platform
        actor = self.web_login()["member"]["id"]
        with self.db.transaction() as db:
            old = ClientRelease(app_version="1.0.0", app_layout="qt", state="withdrawn",
                                recommended=False, stage="retired", created_by=actor, revision=3)
            db.add(old)
            db.flush()
            old_id = old.id
            platform = db.get(Platform, 1)
            platform.schema_version, platform.catalog_revision = 4, 2
        with self.db.engine.begin() as connection:
            CapabilityVersion.__table__.drop(connection)
            Capability.__table__.drop(connection)
        self.db.migrate(self.settings)
        self.assertEqual(self.client.get("/healthz").json()["schema_version"], 14)
        self.assertEqual(self.client.get("/api/v1/admin/capabilities").json()["items"], [])
        with self.db.transaction() as db:
            self.assertEqual(db.get(Platform, 1).catalog_revision, 2)
            self.assertEqual(db.get(ClientRelease, old_id).revision, 3)

    def test_cancelled_github_import_cannot_overwrite_a_new_upload(self):
        from unittest.mock import patch
        from web.platform.server import releases as module
        self.web_login()
        _, manifest = self.desktop_package()
        actor = self.client.get("/api/v1/me").json()["member"]["id"]
        original = httpx.AsyncClient
        async def run():
            with patch.object(module.httpx, "AsyncClient", side_effect=lambda **kw: original(transport=httpx.MockTransport(
                    lambda request: httpx.Response(200, json=manifest)), **kw)):
                item, selected = await self.app.state.releases.github_candidate(actor)
            self.app.state.releases.cancel(item["id"], actor)
            with self.db.transaction() as db:
                record = db.get(ClientRelease, item["id"])
                record.stage, record.error = "received", "new upload"
            with patch.object(module.httpx, "AsyncClient", side_effect=lambda **kw: original(transport=httpx.MockTransport(
                    lambda request: httpx.Response(503)), **kw)):
                await self.app.state.releases.import_github(item["id"], selected, actor, item["generation"])
            return item
        item = asyncio.run(run())
        current = self.client.get("/api/v1/admin/client-releases/" + item["id"]).json()
        self.assertEqual((current["state"], current["stage"], current["error"]), ("draft", "received", "new upload"))

    def test_brand_publication_frozen_seed_and_package_inventory(self):
        from PIL import Image
        from core.desktop_update_payload import _inventory
        from web.platform.server import branding

        actor = self.web_login()["member"]["id"]
        path = "/api/v1/admin/branding"
        revision = self.client.get(path).json()["revision"]
        png = io.BytesIO()
        Image.new("RGBA", (37, 71), "#27465f").save(png, format="PNG")
        image = base64.b64encode(png.getvalue()).decode()
        request = {"expected_revision": revision, "display_name": "某某证券",
                   "images": {"light": image, "dark": image}}
        brand = self.client.put(path, headers=self.headers(), json=request).json()
        self.assertEqual(brand["name"], "某某证券")
        self.assertIn("某某证券", self.client.get("/downloads").text)
        self.assertEqual(self.client.put(path, headers=self.headers(), json=request).status_code, 409)
        invalid = dict(request, expected_revision=brand["revision"], images={"light": "PHN2Zy8+"})
        self.assertEqual(self.client.put(path, headers=self.headers(), json=invalid).status_code, 400)
        resource = "/api/v1/branding/assets/" + brand["images"]["light"] + ".png"
        self.assertIn("immutable", self.client.get(resource).headers["cache-control"])
        self.assertEqual(self.client.get("/api/v1/platform-info").json()["config_version"], 1)

        data, _ = self.desktop_package()
        with zipfile.ZipFile(io.BytesIO(data)) as source:
            index = {info.filename.split("/", 1)[1]: {"size": info.file_size,
                     "sha256": hashlib.sha256(source.read(info)).hexdigest()} for info in source.infolist()}
        data, report = self.desktop_package(extra={"desktop-files.json": json.dumps({"schema_version": 1, "files": index})})
        releases = self.app.state.releases
        record = releases.create({"app_version": "99.0.0"}, actor)
        endpoint = "/api/v1/admin/client-releases/" + record["id"]
        self.assertEqual(self.client.put(endpoint+"/report", json=report, headers=self.headers()).status_code, 200)
        self.assertEqual(self.client.put(endpoint+"/source", content=data, headers=self.headers()).status_code, 200)
        generation = releases.prepare(record["id"], actor)
        reset = self.client.put(path, headers=self.headers(), json={"reset": True, "expected_revision": brand["revision"]}).json()
        self.assertTrue(reset["is_default"])
        self.assertGreater(reset["revision"], brand["revision"])
        with self.db.transaction() as db:
            branding.cleanup(db, time.time()+172800)
        releases.process(record["id"], generation)
        result = self.client.get(endpoint+"/download")
        self.assertEqual(result.status_code, 200)
        with zipfile.ZipFile(io.BytesIO(result.content)) as archive:
            files = {i.filename.split("/", 1)[1]: i for i in archive.infolist()}
            inventory = _inventory(archive, files, None)
            seed = json.loads(archive.read(files["enterprise_brand.json"]))
            self.assertEqual(seed["revision"], brand["revision"])
            self.assertEqual(seed["images"], brand["images"])
            for digest in seed["images"].values():
                self.assertEqual(inventory[f"enterprise-brand/{digest}.png"]["sha256"], digest)
        self.assertEqual(self.client.get(resource).status_code, 404)

    def test_release_validation_publish_withdraw_and_immutable_config(self):
        import zipfile
        from scripts.package_release import ARCHIVE_ROOT
        self.web_login()
        data, report = self.desktop_package("1.2.3", {"resources/service/_internal/config.json": json.dumps({
            "api_key": "", "base_url": "https://api.deepseek.com", "disabled_skills": []})}, root=ARCHIVE_ROOT)
        release = self.client.post("/api/v1/admin/client-releases", json={"app_version": "1.2.3"}, headers=self.headers()).json()
        path = "/api/v1/admin/client-releases/"+release["id"]
        self.assertEqual(self.client.put(path+"/report", json=report, headers=self.headers()).status_code, 200)
        response = self.client.put(path+"/source", content=data, headers=self.headers())
        self.assertEqual(response.status_code, 200, response.text)
        generation = self.app.state.releases.prepare(release["id"], self.client.get("/api/v1/me").json()["member"]["id"])
        self.app.state.releases.process(release["id"], generation)
        ready = self.client.get(path).json()
        self.assertEqual(ready["state"], "ready", ready)
        self.assertEqual(self.client.get("/api/v1/client-releases/"+release["id"]+"/download").status_code, 404)
        preview = self.client.get(path+"/download")
        with zipfile.ZipFile(io.BytesIO(preview.content)) as archive:
            connection = json.loads(archive.read(ARCHIVE_ROOT + "/enterprise_connection.json"))
            self.assertEqual(connection["platform_id"], "test-company")
            self.assertEqual(len(connection), 6)
            with zipfile.ZipFile(io.BytesIO(data)) as source:
                for name in source.namelist():
                    self.assertEqual(archive.read(name), source.read(name))
        payload = {"operation_id": "publish-operation-unique", "catalog_revision": 0, "recommended": True}
        published = self.client.post(path+"/publish", headers=self.headers(), json=payload)
        self.assertEqual(published.status_code, 200, published.text)
        self.assertEqual(self.client.post(path+"/publish", headers=self.headers(), json=payload).json(), published.json())
        self.assertEqual(self.client.get("/api/v1/client-releases/recommended").json()["release"]["id"], release["id"])
        self.assertEqual(self.client.post(path+"/recommend", headers=self.headers(), json={"operation_id":"different-operation-id", "catalog_revision":0}).status_code, 409)
        withdrawn = self.client.post(path+"/withdraw", headers=self.headers(), json={"operation_id":"withdraw-operation-id", "catalog_revision":1,"replacement_id":"","reason":"测试撤下"})
        self.assertEqual(withdrawn.status_code, 200, withdrawn.text)
        self.assertIsNone(self.client.get("/api/v1/client-releases/recommended").json()["release"])
        self.assertEqual(self.client.get("/api/v1/client-releases/"+release["id"]+"/download").status_code, 404)

    def test_test_link_is_private_until_shared_and_bound_to_ready_revision(self):
        from unittest.mock import patch
        actor = self.web_login()["member"]["id"]
        releases = self.app.state.releases
        rid = releases.create({"app_version": "5.4.0"}, actor)["id"]
        path = "/api/v1/admin/client-releases/" + rid
        def issue():
            return self.client.post(path + "/test-link", headers=self.headers())
        self.assertEqual(issue().status_code, 404)
        data, report = self.desktop_package("5.4.0")
        self.client.put(path + "/report", json=report, headers=self.headers()).raise_for_status()
        self.client.put(path + "/source", content=data, headers=self.headers()).raise_for_status()
        releases.process(rid, releases.prepare(rid, actor))
        before = int(time.time())
        link = issue().raise_for_status().json()
        self.assertTrue(before + 86400 <= link["expires_at"] <= int(time.time()) + 86400)
        url = link["url"]
        self.assertIsNone(self.client.get("/api/v1/client-releases/recommended").json()["release"])
        self.client.cookies.clear()
        response = self.client.get(url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertIn(f"-test-{rid[:8]}.zip", response.headers["content-disposition"])
        self.assertEqual(hashlib.sha256(response.content).hexdigest(), response.headers["x-content-sha256"])
        self.assertEqual(len(response.content), link["bytes"])
        self.assertEqual(self.client.get(url[:-1] + ("0" if url[-1] != "0" else "1")).status_code, 404)
        self.assertEqual(self.client.get(url.replace(str(link["expires_at"]), str(link["expires_at"]+1))).status_code, 404)
        with patch("web.platform.server.releases.time.time", return_value=link["expires_at"]):
            self.assertEqual(self.client.get(url).status_code, 410)
        employee = self.desktop_login("test-employee")
        self.assertEqual(self.client.post(path + "/test-link", headers=employee).status_code, 403)
        self.web_login()
        for revision, action in enumerate(("delete", "restore", "publish")):
            if action == "publish":
                url = issue().raise_for_status().json()["url"]
            self.client.post(path + "/" + action, headers=self.headers(), json={
                "operation_id": "test-link-action-" + action, "catalog_revision": revision,
                "revision": self.client.get(path).json()["revision"]}).raise_for_status()
            self.assertEqual(self.client.get(url).status_code, 404)
        self.assertEqual(issue().status_code, 404)

    def test_release_delete_restore_and_dependency_guards(self):
        from web.platform.server.database import ClientRelease
        self.web_login()
        actor = self.client.get("/api/v1/me").json()["member"]["id"]
        record = self.app.state.releases.create({"app_version": "5.3.0", "arch": "x64"}, actor)
        release_id = record["id"]
        path = "/api/v1/admin/client-releases/" + release_id
        directory = self.app.state.releases.directory(release_id)
        directory.mkdir(exist_ok=True)
        package = directory / "retained.source.zip"
        package.write_bytes(b"retained archive")
        for state, stage, code in (("published", "ready", "release_published"),
                                   ("processing", "validate", "release_busy"),
                                   ("draft", "receive", "release_busy")):
            with self.db.transaction() as db:
                item = db.get(ClientRelease, release_id)
                item.state, item.stage = state, stage
            payload = {"operation_id": "delete-test-" + state, "catalog_revision": 0, "revision": 1}
            response = self.client.post(path + "/delete", headers=self.headers(), json=payload)
            self.assertEqual(response.status_code, 409)
            self.assertEqual(response.json()["error"]["code"], code)
        with self.db.transaction() as db:
            item = db.get(ClientRelease, release_id)
            item.state, item.stage = "failed", "validate"
        payload = {"operation_id": "delete-failed-release", "catalog_revision": 0, "revision": 1}
        self.assertEqual(self.client.post(path + "/delete", json=payload).status_code, 403)
        stale = self.client.post(path + "/delete", headers=self.headers(), json={**payload, "revision": 99})
        self.assertEqual(stale.status_code, 409)
        deleted = self.client.post(path + "/delete", headers=self.headers(), json=payload)
        self.assertEqual(deleted.status_code, 200, deleted.text)
        self.assertEqual(self.client.post(path + "/delete", headers=self.headers(), json=payload).json(), deleted.json())
        self.assertEqual(self.client.get("/api/v1/admin/client-releases").json()["items"], [])
        self.assertEqual(self.client.get("/api/v1/admin/client-releases?deleted=true").json()["items"][0]["id"], release_id)
        self.assertEqual(self.client.get(path + "/download").status_code, 404)
        self.assertEqual(self.client.post(path + "/prepare", headers=self.headers()).status_code, 409)
        restored = self.client.post(path + "/restore", headers=self.headers(), json={
            "operation_id": "restore-failed-release", "catalog_revision": 1, "revision": 2})
        self.assertEqual(restored.status_code, 200, restored.text)
        self.assertEqual(restored.json()["release"]["state"], "failed")
        self.assertFalse(restored.json()["release"]["recommended"])
        self.assertEqual(package.read_bytes(), b"retained archive")
        self.assertEqual(len(self.client.get("/api/v1/admin/client-releases").json()["items"]), 1)

    def test_archive_traversal_and_prebranded_source_are_rejected(self):
        import zipfile
        from web.platform.server.releases import inspect_archive
        from web.platform.server.security import PlatformError
        for malicious in ("../escape", "enterprise_connection.json", "user_data/history.json"):
            with self.subTest(malicious=malicious):
                data, _ = self.desktop_package(extra={malicious: "bad"})
                with zipfile.ZipFile(io.BytesIO(data)) as archive:
                    with self.assertRaises(PlatformError):
                        inspect_archive(archive, self.settings)

        from scripts.package_release import ARCHIVE_ROOT
        data, _ = self.desktop_package(root=ARCHIVE_ROOT)
        mixed = io.BytesIO(data)
        with zipfile.ZipFile(mixed, "a") as archive:
            archive.writestr(DESKTOP_ROOT + "/extra.txt", "conflicting archive directories")
        with zipfile.ZipFile(mixed) as archive:
            with self.assertRaises(PlatformError):
                inspect_archive(archive, self.settings)


if __name__ == "__main__":
    unittest.main()
