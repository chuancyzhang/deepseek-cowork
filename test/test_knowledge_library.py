import copy
import json
import os
import tempfile
import unittest
from unittest.mock import patch

import requests

from core.knowledge_library import (KnowledgeError, KnowledgeService, KnowledgeStore,
                                    knowledge_script_call, response_data, service_url)
from core.clarify_mode import normalize_run_context


class TestProtector:
    __test__ = False

    def protect(self, value):
        return b"encrypted:" + value[::-1]

    def unprotect(self, value):
        return value[len(b"encrypted:"):][::-1]


class Response:
    def __init__(self, payload, status=200):
        self.payload, self.status_code = payload, status
        self.headers = {}
        self.closed = False

    def close(self):
        self.closed = True

    def iter_content(self, chunk_size):
        yield self.content

    def json(self):
        return self.payload


class WeKnoraFixture:
    """Wire shapes from the installed WeKnora handlers, not a second KB implementation."""

    def __init__(self):
        self.calls = []
        self.documents = {"doc-a": {"id": "doc-a", "knowledge_base_id": "kb-a", "title": "权限设计", "parse_status": "completed"},
                          "doc-b": {"id": "doc-b", "knowledge_base_id": "kb-b", "title": "其他资料", "parse_status": "completed"}}
        self.fail_status = None
        self.fail_network = False
        self.expired = False

    def request(self, method, url, **kwargs):
        path = url.split("/api/v1/")[1]
        self.calls.append((method, path, copy.deepcopy({k: v for k, v in kwargs.items() if k != "files"})))
        if path in ("auth/login", "auth/ldap/login"):
            if kwargs["json"]["password"] == "wrong":
                return Response({"success": False}, 401)
            return Response({"success": True, "token": "secret-token", "refresh_token": "secret-refresh",
                             "user": {"id": "user-a", "email": "reader@example.test"}, "active_tenant": {"id": 1}})
        if path == "auth/switch-tenant":
            return Response({"success": True, "token": "workspace-token", "refresh_token": "workspace-refresh",
                             "user": {"id": "user-a"}, "active_tenant": {"id": kwargs["json"]["tenant_id"]}})
        if path == "auth/refresh":
            self.expired = False
            return Response({"success": True, "access_token": "new-token", "refresh_token": "new-refresh"})
        if self.expired:
            return Response({}, 401)
        if self.fail_status:
            return Response({}, self.fail_status)
        if self.fail_network:
            raise requests.ConnectionError("network lost")
        if path == "auth/me":
            return Response({"success": True, "data": {"memberships": [{"tenant_id": 1, "tenant_name": "产品"}, {"tenant_id": 2, "tenant_name": "研究"}]}})
        if path == "auth/logout":
            return Response({"success": True})
        if path == "knowledge-bases":
            creator = kwargs.get("params", {}).get("creator")
            data = [{"id": "kb-a", "name": "产品资料", "creator_id": "user-a"}] if creator == "mine" else []
            return Response({"success": True, "data": data})
        if path == "organizations":
            return Response({"success": True, "data": {"organizations": [{"id": "org-a", "name": "共享研究"}], "total": 1}})
        if path == "organizations/org-a/shared-knowledge-bases":
            return Response({"success": True, "data": [{"knowledge_base": {"id": "kb-b", "name": "共享研究资料"}, "permission": "viewer"}]})
        if path in ("knowledge-bases/kb-a", "knowledge-bases/kb-b"):
            return Response({"success": True, "data": {"id": path.split("/")[-1]}})
        if path.endswith("/preview"):
            response = Response({})
            response.content = b"<!doctype html><h1>Preview while indexing</h1>"
            return response
        if path.startswith("knowledge/"):
            item = self.documents.get(path.split("/")[-1])
            return Response({"success": True, "data": item}, 200 if item else 404)
        if path == "knowledge-search":
            return Response({"success": True, "data": [{"knowledge_id": "doc-a", "knowledge_base_id": "kb-a", "knowledge_title": "权限设计", "content": "只读用户可以阅读。", "chunk_index": 0}]})
        if path.startswith("chunks/"):
            return Response({"success": True, "data": [{"id": "chunk-a", "content": "只读用户可以阅读。"}], "total": 1, "page": 1, "page_size": 20})
        if path.endswith("/knowledge/folders"):
            return Response({"success": True, "data": {"folders": [], "total_document_count": 1}})
        if path.endswith("/knowledge/file"):
            return Response({"success": True, "data": {"id": "doc-a", "parse_status": "pending"}})
        if path.endswith("/knowledge"):
            return Response({"success": True, "data": [self.documents["doc-a"]], "total": 1})
        if path.endswith("/wiki/pages"):
            return Response({"success": True, "data": {"pages": getattr(self, "wiki_pages", [{"slug": "intro", "title": "产品概览", "page_type": "index"}]), "total_pages": 1}})
        if "/wiki/pages/" in path:
            return Response({"success": True, "data": {"title": "产品概览", "content": "产品概览正文"}})
        raise AssertionError(f"Unexpected wire request: {method} {path}")


class KnowledgeLibraryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.store = KnowledgeStore(self.temp.name, TestProtector())
        self.transport = WeKnoraFixture()
        self.service = KnowledgeService(self.store, self.transport)
        self.service.login("http://localhost", "reader@example.test", "password")
        self.scope = self.service.snapshot(session_id="conversation-a")
        self.ref = self.service.reference(self.scope, "kb-a", "权限设计", "doc-a")

    def test_login_routes_and_authorized_library(self):
        self.assertEqual(self.transport.calls[0][:2], ("POST", "auth/login"))
        self.assertEqual(self.transport.calls[0][2]["json"], {"email": "reader@example.test", "password": "password"})
        for username in ("employee", "employee@example.test"):
            scope = self.service.login("http://localhost", username, "password", login_method="ldap")
            method, path, request = self.transport.calls[-1]
            self.assertEqual((method, path, request["json"]), ("POST", "auth/ldap/login", {"identifier": username, "password": "password"}))
            self.assertEqual(scope["tenant_id"], "1")
            self.assertEqual([kb["id"] for kb in self.service.catalog(scope)["mine"]], ["kb-a"])
        for method, label in (("ldap", "LDAP 账号"), ("email", "邮箱账号")):
            count = len(self.transport.calls)
            with self.assertRaisesRegex(KnowledgeError, label):
                self.service.login("http://localhost", "employee@example.test", "wrong", login_method=method)
            self.assertEqual(len(self.transport.calls), count + 1)

    def selected(self, refs=None):
        return {**self.scope, "refs": refs if refs is not None else [self.ref]}

    def assertCode(self, code, call):
        with self.assertRaises(KnowledgeError) as caught:
            call()
        self.assertEqual(caught.exception.code, code)

    def test_transport_accepts_remote_http_and_https(self):
        self.assertEqual(service_url("http://localhost/api/v1"), "http://localhost")
        self.assertEqual(service_url("http://192.168.1.20:8080"), "http://192.168.1.20:8080")
        self.assertEqual(service_url("http://team.example"), "http://team.example")
        for bad in ("https://user:password@team.example", "file:///a", "http://team.example:bad", "http://[broken"):
            with self.assertRaises(KnowledgeError):
                service_url(bad)

    def test_browser_links_resolve_to_service_origin(self):
        self.assertEqual(service_url("http://localhost/platform/knowledge-bases/abc"), "http://localhost")
        self.assertEqual(service_url(" https://team.example:8443/platform/knowledge-bases/abc?q=word#files "),
                         "https://team.example:8443")
        self.assertEqual(service_url("http://[::1]:8080/#/platform"), "http://[::1]:8080")

    def test_html_preview_does_not_require_completed_index(self):
        self.transport.documents["doc-a"]["parse_status"] = "finalizing"
        self.assertIn(b"Preview while indexing", self.service.preview_html(self.scope, "doc-a"))
        self.transport.fail_status = 403
        self.assertCode("forbidden", lambda: self.service.preview_html(self.scope, "doc-a"))

    def test_preview_stream_enforces_decoded_limit_and_closes_response(self):
        from unittest.mock import Mock
        response = Response({})
        response.headers["Content-Length"] = "11"
        response.iter_content = Mock(return_value=iter([b"first", b"block"]))
        with patch.object(self.transport, "request", return_value=response) as request:
            def download():
                return self.service.preview_html(self.scope, "doc-a", preview_limit=10)

            self.assertCode("preview_too_large", download)
            self.assertTrue(request.call_args.kwargs["stream"])
            response.iter_content.assert_not_called()
            self.assertTrue(response.closed)
            response.headers.clear()
            self.assertEqual(download(), b"firstblock")
            response.closed = False
            blocks = iter([b"1234567890", b"!", b"never read"])
            response.iter_content.return_value = blocks
            self.assertCode("preview_too_large", download)
            self.assertEqual(next(blocks), b"never read")
            self.assertTrue(response.closed)
            response.closed = False
            response.iter_content.return_value = iter([b"first", b"block"])
            cancelled = Mock(side_effect=[False, False, True])
            self.assertCode("cancelled", lambda: self.service.preview_html(self.scope, "doc-a", cancelled))
            self.assertTrue(response.closed)

    def test_folder_identity_uses_full_path_and_keeps_direct_files(self):
        parent = "项目交付"
        paths = [f"{parent}/阶段{number}" for number in "一二三四"]
        children = [{"name": path.split("/")[-1], "path": path} for path in paths]
        children[0]["id"] = ""
        tree = {"folders": [{"name": parent, "path": parent, "children": children}]}
        files = [{"id": f"doc-{i}", "folder_path": parent} for i in range(3)]
        with patch.object(self.service, "folders", return_value=tree), \
                patch.object(self.service, "files", return_value={"data": files, "total": 3}) as fetch:
            result = self.service.children(self.scope, "kb-a", parent)
        fetch.assert_called_once_with(self.scope, "kb-a", 1, parent)
        self.assertEqual(result["folder_tree"], tree["folders"])
        folders = [item for item in result["items"] if item.get("is_folder")]
        self.assertEqual([item.get("item_id") for item in folders], paths)
        self.assertEqual([item.get("folder_path") for item in folders], paths)
        self.assertEqual(result["items"][4:], files)
        self.assertEqual(result["total"], 3)
        self.assertFalse(result["has_more"])

    def test_folder_without_valid_path_is_rejected(self):
        for node in ({"id": "folder"}, {"path": ""}, {"path": "  "}, {"path": 123}, None):
            with self.subTest(node=node), patch.object(self.service, "folders", return_value={"folders": [node]}):
                self.assertCode("invalid_response", lambda: self.service.children(self.scope, "kb-a"))

    def test_password_not_saved_and_tokens_encrypted(self):
        with open(self.store.path, "rb") as stream:
            content = stream.read()
        self.assertNotIn(b"secret-token", content)
        self.assertNotIn(b"secret-refresh", content)
        self.assertNotIn(b"password", content)
        self.assertNotIn("credentials", self.scope)

    def test_document_selection_never_expands_parent_kb(self):
        self.service.tool(self.selected(), "search", {"query": "权限"})
        body = self.transport.calls[-1][2]["json"]
        self.assertEqual(body, {"query": "权限", "knowledge_base_ids": [], "knowledge_ids": ["doc-a"]})
        self.assertCode("outside_scope", lambda: self.service.tool(self.selected(), "search", {"query": "权限", "kb_ids": ["kb-a"]}))

    def test_selected_document_cannot_read_sibling(self):
        self.assertCode("outside_scope", lambda: self.service.tool(self.selected(), "read", {"knowledge_id": "doc-b"}))
        self.assertFalse(any(path == "chunks/doc-b" for _, path, _ in self.transport.calls))

    def test_selected_document_cannot_search_other_document(self):
        self.assertCode("outside_scope", lambda: self.service.tool(self.selected(), "search", {"query": "a", "knowledge_ids": ["doc-b"]}))

    def test_missing_reference_fails_instead_of_searching_all(self):
        del self.transport.documents["doc-a"]
        self.assertCode("not_found", lambda: self.service.tool(self.selected(), "search", {"query": "a"}))
        self.assertFalse(any(path == "knowledge-search" for _, path, _ in self.transport.calls))

    def test_moved_document_invalidates_reference(self):
        self.transport.documents["doc-a"]["knowledge_base_id"] = "kb-b"
        self.assertCode("stale_reference", lambda: self.service.tool(self.selected(), "list", {}))

    def test_unselected_scope_includes_shared_catalog(self):
        result = self.service.tool(self.scope, "list", {})
        self.assertEqual(result["knowledge_base_ids"], ["kb-a", "kb-b"])

    def test_read_chunks_and_parse_failure(self):
        result = self.service.tool(self.selected(), "read", {"knowledge_id": "doc-a"})
        self.assertEqual(result["source"], self.ref)
        self.assertIn("只读用户", result["chunks"][0]["content"])
        self.transport.documents["doc-a"]["parse_status"] = "failed"
        self.assertCode("parse_failed", lambda: self.service.tool(self.selected(), "read", {"knowledge_id": "doc-a"}))

    def test_wiki_selection_does_not_authorize_whole_base_search(self):
        ref = self.service.reference(self.scope, "kb-a", "概览", wiki_slug="intro")
        scope = self.selected([ref])
        self.assertEqual(self.service.tool(scope, "read", {"kb_id": "kb-a", "wiki_slug": "intro"})["content"], "产品概览正文")
        self.assertCode("wiki_search_unavailable", lambda: self.service.tool(scope, "search", {"query": "a"}))

    def test_refresh_keeps_run_tenant_and_rotates_credentials(self):
        self.transport.expired = True
        self.service.request(self.scope, "GET", "/api/v1/auth/me")
        self.assertEqual(self.store.connection(secret=True)["credentials"]["token"], "new-token")
        self.assertEqual(self.transport.calls[-1][2]["headers"]["X-Tenant-ID"], "1")

    def test_space_switch_does_not_mutate_background_snapshot(self):
        self.service.switch_tenant("2")
        self.assertEqual(self.service.snapshot()["tenant_id"], "2")
        self.assertEqual(self.scope["tenant_id"], "1")
        self.assertCode("workspace_changed", lambda: self.service.request(self.scope, "GET", "/api/v1/auth/me"))
        switch = next(c for c in self.transport.calls if c[1] == "auth/switch-tenant")
        self.assertEqual(switch[2]["json"]["tenant_id"], 2)
        self.assertEqual(self.store.connection(secret=True)["credentials"]["token"], "workspace-token")

    def test_account_relogin_revokes_old_run_even_for_same_user(self):
        self.service.login("http://localhost", "reader@example.test", "password")
        self.assertCode("identity_changed", lambda: self.service.tool(self.scope, "list", {}))

    def test_logout_revokes_local_state_when_remote_fails(self):
        self.transport.fail_status = 503
        with self.assertRaises(KnowledgeError):
            self.service.logout()
        self.assertIsNone(self.store.connection())
        self.assertCode("not_connected", lambda: self.service.tool(self.scope, "list", {}))

    def test_permission_error_is_not_retried(self):
        self.transport.fail_status = 403
        count = len(self.transport.calls)
        self.assertCode("forbidden", lambda: self.service.request(self.scope, "GET", "/api/v1/auth/me"))
        self.assertEqual(len(self.transport.calls), count + 1)

    def test_cancel_stops_before_request(self):
        count = len(self.transport.calls)
        self.assertCode("cancelled", lambda: self.service.request(self.scope, "GET", "/api/v1/auth/me", cancelled=lambda: True))
        self.assertEqual(len(self.transport.calls), count)

    def test_tool_cannot_override_identity(self):
        self.assertCode("invalid_arguments", lambda: self.service.tool(self.scope, "list", {"tenant_id": 2}))

    def test_normalization_preserves_independent_scope(self):
        context = {"knowledge_context": self.selected()}
        normalized = normalize_run_context(context)
        normalized["knowledge_context"]["refs"].clear()
        self.assertEqual(len(context["knowledge_context"]["refs"]), 1)
        self.assertNotIn("knowledge_context", normalize_run_context({}))

    def test_project_references_and_recent_are_not_knowledge_copies(self):
        self.store.references("project:x", [self.ref])
        loaded = self.store.references("project:x")
        loaded.clear()
        self.assertEqual(self.store.references("project:x"), [self.ref])
        self.store.visit(self.ref)
        self.assertEqual(self.store.recent(self.scope), [self.ref])
        self.assertEqual(self.store.recent({**self.scope, "tenant_id": "2"}), [])

    def test_knowledge_base_choices_and_identity_safe_delete(self):
        from core.library_management import manage
        import threading
        request = self.service.request
        calls = []

        def send(scope, method, path, **kwargs):
            calls.append((method, path, kwargs.get("json")))
            if path.endswith("/models"):
                return {"data": [{"id": "e", "type": "Embedding", "parameters": {"api_key": "private"}},
                                 {"id": "m", "type": "KnowledgeQA", "name": "qa"}]}
            if path.endswith("knowledge-bases") and method == "POST":
                return {"data": {"id": "new", **kwargs["json"]}}
            if path.endswith("/kb-a"):
                return {"data": {"name": "资料", "indexing_strategy": {"graph_enabled": True},
                                 "wiki_config": {"content_instructions": "preserve"}}}
            return request(scope, method, path, **kwargs)

        def act(action, **kwargs):
            return manage(self.service, self.scope, action, kwargs, threading.Event())

        with patch.object(self.service, "request", side_effect=send):
            self.assertNotIn("private", json.dumps(act("kb_options")))
            standard = act("kb_create", name="  研发  ")
            self.assertEqual(standard["name"], "研发")
            self.assertEqual(standard["embedding_model_id"], "e")
            self.assertEqual(standard["summary_model_id"], "m")
            self.assertEqual(standard["indexing_strategy"], {"vector_enabled": True, "keyword_enabled": True,
                                                             "wiki_enabled": True, "graph_enabled": False})
            self.assertTrue(standard["wiki_config"]["auto_generate"])
            self.assertFalse(standard["question_generation_config"]["enabled"])
            fast = act("kb_create", name="快速", mode="rag", chunk="heading", parent_child=False)
            self.assertFalse(fast["indexing_strategy"]["wiki_enabled"])
            self.assertEqual(fast["chunking_config"]["strategy"], "heading")
            study = act("kb_create", name="研究", mode="research", count=2, level="focused")
            self.assertEqual(study["question_generation_config"], {"enabled": True, "question_count": 2})
            self.assertEqual(study["wiki_config"]["extraction_granularity"], "focused")
            with self.assertRaises(ValueError):
                act("kb_delete", collection="kb-b", original="资料")
            with self.assertRaises(ValueError):
                act("kb_delete", collection="kb-a", original="旧名称")
            self.assertFalse(any(method == "DELETE" for method, _, _ in calls))
            act("kb_update", collection="kb-a", name="新资料", original="资料", wiki=True)
            config = calls[-1][2]["config"]
            self.assertTrue(config["indexing_strategy"]["graph_enabled"])
            self.assertEqual(config["wiki_config"]["content_instructions"], "preserve")
            act("kb_delete", collection="kb-a", original="资料")
            self.assertEqual(calls[-1][:2], ("DELETE", "/api/v1/knowledge-bases/kb-a"))

    def test_weknora_scan_skips_unsupported_before_hashing_and_deduplication(self):
        import threading
        from pathlib import Path
        from core.library_management import scan_upload, submit_files

        folder = Path(self.temp.name) / "资料" / "配置"
        folder.mkdir(parents=True)
        for name in ("01.yaml", "02.YmL", "03.pdf.exe", "README", "使用说明.TXT"):
            (folder / name).write_text("same", encoding="utf-8")
        cancel, progress = threading.Event(), lambda *_: None
        result = scan_upload([str(folder.parent)], cancel, progress)
        self.assertEqual(result["unsupported"], [
            "资料/配置/01.yaml", "资料/配置/02.YmL", "资料/配置/03.pdf.exe", "资料/配置/README"])
        self.assertEqual(result["skipped"], [])
        self.assertEqual([(f["name"], f["duplicate"]) for f in result["files"]], [("使用说明.TXT", False)])
        uploaded = submit_files(self.service, self.scope, {"collection": "kb-a", "files": result["files"]}, cancel, progress)
        self.assertEqual(len(uploaded["submitted"]), 1)
        self.assertEqual([p["data"]["fileName"] for _, route, p in self.transport.calls if route.endswith("/file")],
                         ["资料/配置/使用说明.TXT"])

    def test_weknora_unsupported_never_creates_upload_or_sends_file(self):
        import threading
        from pathlib import Path
        from core.library_management import scan_upload, submit_files

        path = Path(self.temp.name) / "config.yaml"
        path.write_text("key: value", encoding="utf-8")
        cancel, progress = threading.Event(), lambda *_: None
        count = len(self.transport.calls)
        with patch.object(Path, "open", side_effect=AssertionError("unexpected file read")):
            result = scan_upload([str(path)], cancel, progress)
        self.assertEqual(result["files"], [])
        self.assertEqual(result["unsupported"], ["config.yaml"])
        self.assertCode("unsupported_file_type", lambda: self.service.upload(self.scope, path, "kb-a"))
        forged = {"name": "report.md", "path": str(path), "folder": "", "digest": "invalid"}
        failed = submit_files(self.service, self.scope, {"collection": "kb-a", "files": [forged]}, cancel, progress)
        self.assertIn("不支持", failed["failed"][0]["reason"])
        self.assertEqual(len(self.transport.calls), count)
        self.assertEqual(self.store.uploads(), [])

    def test_folder_review_and_partial_upload_preserve_selection(self):
        import threading
        from pathlib import Path
        from core.library_management import scan_upload, submit_files
        folder = Path(self.temp.name) / "资料" / "会议"
        folder.mkdir(parents=True)
        for name, value in [("01.md", "a"), ("02.md", "a"), ("03.md", "b")]:
            (folder / name).write_text(value)
        progress = lambda *_: None
        cancel = threading.Event()
        reviewed = scan_upload([str(folder.parent)], cancel, progress)["files"]
        self.assertEqual([item["duplicate"] for item in reviewed], [False, True, False])
        self.assertEqual(reviewed[0]["folder"], "资料/会议")
        (folder / "03.md").write_text("changed")
        result = submit_files(self.service, self.scope, {"collection": "kb-a", "parent": "部门",
                              "files": [reviewed[0], reviewed[2]]}, cancel, progress)
        self.assertEqual(result["submitted"][0]["folder"], "部门/资料/会议")
        self.assertIn("已改变", result["failed"][0]["reason"])
        posts = [params for method, path, params in self.transport.calls if path.endswith("/file")]
        self.assertEqual([request["data"]["fileName"] for request in posts], ["部门/资料/会议/01.md"])

    def test_organize_is_scoped_and_never_writes_the_source(self):
        import threading
        from pathlib import Path
        from unittest.mock import Mock
        from core.library_preview import compose
        path = Path(self.temp.name) / "note.md"
        path.write_text("# one", encoding="utf-8")
        local = Mock()
        local.checked.return_value = (None, path)
        params = {"items": [{"collection": "public", "item": str(path), "title": "文档"}],
                  "instruction": "提炼要点", "source": "local", "draft": "我的草稿"}
        with patch("core.desktop_home._request", return_value="新草稿") as request:
            result = compose(local, None, None, params, {}, threading.Event(), lambda *_: None)
            self.assertEqual(result["text"], "新草稿")
            self.assertIn("# one", request.call_args.args[1])
            self.assertIn("我的草稿", request.call_args.args[1])
            self.assertEqual(path.read_text(), "# one")
            params["source"] = "weknora"
            params["items"][0].update(item="doc-a", collection="kb-b")
            with self.assertRaisesRegex(ValueError, "所属知识库"):
                compose(None, self.service, self.scope, params, {}, threading.Event(), lambda *_: None)
            request.assert_called_once()

    def test_upload_receipt_and_duplicate_protection(self):
        path = os.path.join(self.temp.name, "report.txt")
        with open(path, "w") as stream:
            stream.write("report")
        task = self.service.upload(self.scope, path, "kb-a")
        self.assertEqual(task["status"], "pending")
        self.assertEqual(self.service.check_upload(task)["status"], "completed")
        self.assertCode("duplicate_upload", lambda: self.service.upload(self.scope, path, "kb-a"))

    def test_unknown_upload_is_not_repeated(self):
        path = os.path.join(self.temp.name, "report.txt")
        with open(path, "w") as stream:
            stream.write("report")
        self.transport.fail_network = True
        count = len(self.transport.calls)
        self.assertCode("outcome_unknown", lambda: self.service.upload(self.scope, path, "kb-a"))
        self.assertEqual(len(self.transport.calls), count + 1)
        self.assertEqual(self.store.uploads()[0]["status"], "unknown")
        self.assertCode("duplicate_upload", lambda: self.service.upload(self.scope, path, "kb-a"))

    def test_host_bridge_does_not_accept_identity_from_json(self):
        with patch("core.knowledge_library.KnowledgeService", return_value=self.service):
            result = knowledge_script_call({"run_context": {"knowledge_context": self.scope}}, "list", '{"token":"x"}')
        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "invalid_arguments")


class CloudMcpFixture:
    """Recorded contract shapes from bundled Tencent references and Lexiang setup/base.

    This verifies adapter behavior, not availability of a live tenant's MCP schema.
    """
    def __init__(self):
        self.calls, self.fail, self.move_count = [], None, 0

    def discover(self, config):
        fields = {
            "manage.folder_list": {"folder_id": "string", "start": "integer"},
            "query_space_list": {"num": "integer"},
            "query_space_node": {"space_id": "string", "parent_id": "string", "num": "integer"},
            "manage.search_file": {"search_key": "string"}, "get_content": {"file_id": "string"},
            "manage.query_file_info": {"file_id": "string"},
            "manage.pre_import": {"file_name": "string", "file_size": "integer", "file_md5": "string"},
            "manage.async_import": {"file_name": "string", "file_size": "integer", "file_md5": "string", "task_id": "string", "file_key": "string"},
            "manage.import_progress": {"task_id": "string"},
            "manage.move_file_to_space": {"file_id": "string", "space_id": "string", "target_parent_id": "string"},
            "manage.move_file": {"file_id": "string", "target_folder_id": "string"},
            "whoami": {}, "space_list_spaces": {"page": "integer"}, "space_describe_space": {"space_id": "string"},
            "entry_list_children": {"parent_id": "string", "page": "integer"},
            "entry_describe_entry": {"entry_id": "string"}, "entry_describe_ai_parse_content": {"entry_id": "string"},
            "lexiang_search": {"query": "string", "type": "string"},
            "file_apply_upload": {"parent_entry_id": "string", "name": "string", "mime_type": "string", "size": "integer", "upload_type": "string"},
            "file_commit_upload": {"session_id": "string"},
        }
        return {"ok": True, "tools": [{"name": name, "input_schema": {"type": "object", "properties": {
            key: {"type": kind} for key, kind in props.items()}}} for name, props in fields.items()]}

    def call(self, config, tool, args):
        self.calls.append((tool, copy.deepcopy(args)))
        if self.fail == tool or self.fail == "401":
            return {"status": "error", "error": "401 secret-token" if self.fail == "401" else "transport failed"}
        data = {
            "whoami": {"company": {"code": "acme", "name": "示例企业", "company_domain": "https://lexiangla.com"}, "user": {"id": "reader", "name": "测试用户"}},
            "query_space_list": {"spaces": [{"space_id": "space", "title": "团队资料"}], "has_next": False},
            "query_space_node": {"children": [{"node_id": "doc", "title": "文档", "url": "https://docs.qq.com/doc/doc"}], "has_next": False},
            "manage.folder_list": {"list": [{"id": "doc", "title": "文档", "url": "https://docs.qq.com/doc/doc"}], "finish": True},
            "manage.search_file": {"list": [{"file_id": "doc", "title": "文档", "url": "https://docs.qq.com/doc/doc"}]},
            "manage.query_file_info": {"space_id": "space"},
            "get_content": {"content": "正文" * 8000},
            "space_list_spaces": {"spaces": [{"id": "space", "name": "团队资料", "team_id": "team", "team_name": "研发"}]},
            "space_describe_space": {"space": {"root_entry_id": "root"}},
            "entry_list_children": {"entries": [{"id": "doc", "name": "文档", "type": "page"}]},
            "entry_describe_entry": {"entry": {"id": args.get("entry_id"), "space_id": "space"}},
            "entry_describe_ai_parse_content": {"content": "乐享正文"},
            "lexiang_search": {"items": [{"id": "doc", "name": "文档", "space_id": "space"}]},
            "manage.pre_import": {"upload_url": "https://files.example.test/upload?secret=signed", "file_key": "key", "task_id": "task"},
            "manage.async_import": {"task_id": "task"},
            "manage.import_progress": {"progress": 100, "file_id": "doc", "file_url": "https://docs.qq.com/doc/doc"},
            "file_apply_upload": {"session_id": "upload-session", "upload_url": "https://files.example.test/upload?secret=signed"},
            "file_commit_upload": {"entry_id": "doc"},
        }.get(tool, {})
        if tool.startswith("manage.move_file"):
            self.move_count += 1
        return {"status": "ok", "structured_content": data}

    def get(self, url, **kwargs):
        return Response({"data": {"token": "secret-token"}})

    def put(self, url, **kwargs):
        self.calls.append(("put", {"size": len(kwargs["data"].read())}))
        return Response({}, 200)


class MultiSourceKnowledgeTests(unittest.TestCase):
    def setUp(self):
        from core.knowledge_sources import TencentDocsProvider, LexiangProvider, MultiSourceKnowledgeService
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.store = KnowledgeStore(self.temp.name, TestProtector())
        self.remote = CloudMcpFixture()
        self.tencent = TencentDocsProvider(self.store, self.remote, self.remote.call, self.remote.discover)
        self.lexiang = LexiangProvider(self.store, self.remote, self.remote.call, self.remote.discover)
        self.weknora = KnowledgeService(self.store, WeKnoraFixture())
        self.facade = MultiSourceKnowledgeService(self.store, {"weknora": self.weknora, "tencent-docs": self.tencent, "lexiang": self.lexiang})
        self.tencent.start_authorization()
        self.tencent.finish_authorization(confirmed=True)
        self.lexiang.connect("acme", "secret-token")

    def assertCode(self, code, action):
        with self.assertRaises(KnowledgeError) as result:
            action()
        self.assertEqual(result.exception.code, code)

    def test_cloud_cache_reuses_reads_and_expires_without_caching_identity_checks(self):
        from unittest.mock import patch
        for provider, tool, arguments, ttl in (
                (self.tencent, "query_space_node", {"space_id": "space", "parent_id": "", "num": 0}, 600),
                (self.tencent, "manage.search_file", {"search_key": "资料"}, 600),
                (self.tencent, "get_content", {"file_id": "doc"}, 1200),
                (self.lexiang, "entry_list_children", {"parent_id": "root", "page": 1}, 600),
                (self.lexiang, "lexiang_search", {"query": "资料", "type": "doc"}, 600),
                (self.lexiang, "entry_describe_ai_parse_content", {"entry_id": "doc"}, 1200)):
            scope = provider.snapshot()
            with patch("core.knowledge_sources.time.monotonic", return_value=100):
                original = provider.call(scope, tool, arguments)
                count = len(self.remote.calls)
                original["changed"] = True
                self.assertNotIn("changed", provider.call(scope, tool, arguments))
                self.assertEqual(len(self.remote.calls), count)
            with patch("core.knowledge_sources.time.monotonic", return_value=100 + ttl - 1):
                provider.call(scope, tool, arguments)
                self.assertEqual(len(self.remote.calls), count)
            with patch("core.knowledge_sources.time.monotonic", return_value=100 + ttl):
                provider.call(scope, tool, arguments)
                self.assertEqual(len(self.remote.calls), count + 1)
        count = len(self.remote.calls)
        self.lexiang.call(self.lexiang.snapshot(), "whoami", {})
        self.lexiang.call(self.lexiang.snapshot(), "whoami", {})
        self.assertEqual(len(self.remote.calls), count + 2)

    def test_cloud_call_decrypts_once_and_rechecks_identity_without_secrets(self):
        from unittest.mock import patch
        scope = self.tencent.snapshot()
        with patch.object(self.tencent, "identity", wraps=self.tencent.identity) as identity, \
                patch.object(self.store.protector, "unprotect", wraps=self.store.protector.unprotect) as decrypt:
            self.tencent.call(scope, "get_content", {"file_id": "doc"})
        self.assertEqual([call.kwargs.get("secret", False) for call in identity.call_args_list], [True, False])
        decrypt.assert_called_once()

    def test_cloud_cache_refresh_failure_and_late_read_invalidation(self):
        scope = self.tencent.snapshot()
        self.tencent.catalog(scope)
        self.remote.fail = "401"
        self.assertCode("unauthenticated", self.tencent.verify)
        self.assertFalse(self.tencent._cache)
        self.remote.fail = None
        caller = self.tencent.caller
        def invalidate_during_read(config, tool, arguments):
            result = caller(config, tool, arguments)
            self.tencent.clear_cache()
            return result
        self.tencent.caller = invalidate_during_read
        self.tencent.catalog(scope)
        self.assertFalse(self.tencent._cache)
        self.tencent.caller = caller
        self.tencent.catalog(scope)
        self.remote.fail = "manage.move_file"
        self.assertCode("remote_error", lambda: self.tencent.call(scope, "manage.move_file", {"file_id": "doc", "target_folder_id": "folder"}))
        self.assertFalse(self.tencent._cache)

    def test_cloud_cache_does_not_cross_accounts_sources_or_scope(self):
        scope = self.tencent.snapshot()
        self.tencent.call(scope, "get_content", {"file_id": "doc"})
        self.lexiang.read(self.lexiang.snapshot(), "doc", "space")
        self.assertEqual(self.lexiang.read(self.lexiang.snapshot(), "doc", "space")["content"], "乐享正文")
        ref = self.tencent.reference(scope, "space", "文档", "allowed")
        self.assertCode("outside_scope", lambda: self.tencent.tool({**scope, "refs": [ref]}, "read", {"item_id": "doc", "collection_id": "space"}))
        self.tencent.logout()
        self.assertFalse(self.tencent._cache)
        self.tencent.start_authorization()
        self.tencent.finish_authorization(confirmed=True)
        self.assertCode("identity_changed", lambda: self.tencent.call(scope, "get_content", {"file_id": "doc"}))
        count = len(self.remote.calls)
        self.tencent.call(self.tencent.snapshot(), "get_content", {"file_id": "doc"})
        self.assertEqual(len(self.remote.calls), count + 1)

    def test_two_stage_auth_never_fetches_before_explicit_confirmation(self):
        from unittest.mock import Mock
        self.tencent.transport = Mock()
        url = self.tencent.start_authorization()
        self.assertIn("docs.qq.com/scenario/open-claw.html?", url)
        self.tencent.transport.get.assert_not_called()
        self.assertCode("confirmation_required", self.tencent.finish_authorization)
        self.tencent.transport.get.assert_not_called()
        self.tencent._pending_auth = ("expired", 0)
        self.assertCode("auth_expired", lambda: self.tencent.finish_authorization(confirmed=True))
        self.tencent.transport.get.assert_not_called()

    def test_bad_tenant_and_401_do_not_replace_or_disclose_connection(self):
        before = self.lexiang.snapshot()
        self.assertCode("tenant_mismatch", lambda: self.lexiang.connect("other", "secret-token"))
        self.assertEqual(before, self.lexiang.snapshot())
        self.remote.fail = "401"
        count = len(self.remote.calls)
        with self.assertRaises(KnowledgeError) as error:
            self.lexiang.verify()
        self.assertEqual(error.exception.status, 401)
        self.assertNotIn("secret-token", str(error.exception))
        self.assertEqual(len(self.remote.calls), count + 1)

    def test_lexiang_preset_discovers_business_tools_and_dispatches_declared_names(self):
        from core.knowledge_sources import LexiangProvider
        from urllib.parse import parse_qs, urlsplit
        for legacy in (False, True):
            with self.subTest(legacy=legacy):
                names = LexiangProvider._legacy_names if legacy else {}
                reverse = {value: key for key, value in names.items()}
                wire_calls = []
                def discover(config):
                    query = parse_qs(urlsplit(config["url"]).query)
                    self.assertEqual(query.get("company_from"), ["acme"])
                    tools = copy.deepcopy(self.remote.discover(config)["tools"])
                    if query.get("preset") != ["knowledge"]:
                        tools = [t for t in tools if t["name"] in {"whoami", "lexiang_search"}]
                    for tool in tools:
                        tool["name"] = names.get(tool["name"], tool["name"])
                    return {"ok": True, "tools": tools}
                def caller(config, tool, args):
                    wire_calls.append(tool)
                    self.assertEqual(parse_qs(urlsplit(config["url"]).query).get("preset"), ["knowledge"])
                    return self.remote.call(config, reverse.get(tool, tool), args)
                provider = LexiangProvider(self.store, self.remote, caller, discover)
                provider.connect("acme", "secret-token")
                scope = provider.snapshot()
                self.assertEqual(provider.catalog(scope)["shared"][0]["id"], "space")
                self.assertEqual(provider.children(scope, "space")[0][0]["id"], "doc")
                self.assertTrue(provider.belongs(scope, "doc", "space"))
                self.assertEqual(provider.read(scope, "doc", "space")["content"], "乐享正文")
                self.assertIn(names.get("entry_list_children", "entry_list_children"), wire_calls)

    def test_lexiang_preset_does_not_guess_incompatible_legacy_parameters(self):
        from core.knowledge_sources import LexiangProvider
        def discover(config):
            tools = copy.deepcopy(self.remote.discover(config)["tools"])
            for tool in tools:
                if tool["name"] == "entry_list_children":
                    tool["name"] = "knowledge_list_children"
                    tool["input_schema"] = {"type": "object", "properties": {"different_parent": {"type": "string"}}}
            return {"ok": True, "tools": tools}
        provider = LexiangProvider(self.store, self.remote, self.remote.call, discover)
        provider.connect("acme", "secret-token")
        count = len(self.remote.calls)
        self.assertCode("schema_mismatch", lambda: provider.children(provider.snapshot(), "space", "folder"))
        self.assertEqual(len(self.remote.calls), count)

    def test_lexiang_identity_uses_staff_for_login_and_connection_checks(self):
        payload = {"company": {"code": "acme", "company_domain": "https://lexiangla.com"},
                   "staff": {"id": "staff-reader", "display_name": "企业用户"},
                   "user": {"id": "legacy-reader", "name": "旧用户"}}
        self.lexiang.caller = lambda *_: {"status": "ok", "structured_content": payload}
        self.lexiang.connect("acme", "secret-token")
        scope = self.lexiang.snapshot()
        self.assertEqual(scope["user_id"], "staff-reader")
        self.assertEqual(scope["email"], "企业用户")
        self.assertEqual(self.lexiang.verify(), scope)
        payload["staff"]["id"] = "another-staff"
        self.assertCode("identity_changed", self.lexiang.verify)
        payload["staff"] = {}
        self.assertCode("invalid_response", self.lexiang.verify)
        self.assertEqual(self.lexiang.snapshot(), scope)

    def test_lexiang_identity_diagnostics_only_expose_field_names_and_types(self):
        original = self.lexiang.snapshot()
        payload = {"company": {"code": "acme", "company_domain": "https://private.example"},
                   "staff": {"staff_id": "private-user-id", "name": "private-user-name"},
                   "token": "lxmcp_secret-token", "lxmcp_secret_token_as_key": "secret-value"}
        self.lexiang.caller = lambda *_: {"status": "ok", "structured_content": payload}
        with self.assertLogs("core.knowledge_sources", level="WARNING") as logs:
            with self.assertRaises(KnowledgeError) as caught:
                self.lexiang.connect("acme", "secret-token")
        text = str(caught.exception) + " ".join(logs.output)
        self.assertEqual(caught.exception.code, "invalid_response")
        self.assertIn("staff.id", text)
        self.assertIn("staff_id:str", text)
        for value in ("private.example", "private-user-id", "private-user-name", "secret-token", "secret_value", "lxmcp_secret"):
            self.assertNotIn(value, text)
        self.assertEqual(self.lexiang.snapshot(), original)

    def test_credentials_are_encrypted_and_identity_is_not_in_model_context(self):
        from core.knowledge_sources import context_message
        self.facade.select_source("lexiang")
        scope = self.facade.snapshot(requested_source="lexiang")
        message = json.dumps(context_message(scope, "request"))
        self.assertNotIn("secret-token", message)
        self.assertNotIn(scope["sources"]["lexiang"]["connection_id"], message)
        with open(self.store.path, "rb") as stream:
            self.assertNotIn(b"secret-token", stream.read())

    def test_saved_connections_and_selected_library_tab_do_not_enable_chat_scope(self):
        for source in ("weknora", "tencent-docs", "lexiang"):
            self.facade.select_source(source)
            self.assertIsNone(self.facade.snapshot(session_id="ordinary-chat"))
        explicit = self.facade.snapshot(requested_source="tencent-docs")
        self.assertEqual(set(explicit["sources"]), {"tencent-docs"})
        self.assertFalse(explicit["sources"]["tencent-docs"].get("unavailable"))
        self.tencent.logout()
        missing = self.facade.snapshot(requested_source="tencent-docs")
        self.assertTrue(missing["sources"]["tencent-docs"]["unavailable"])

    def test_mixed_same_id_references_require_source_and_cannot_expand(self):
        refs = [p.reference(p.snapshot(), "space", "同名", "doc") for p in (self.tencent, self.lexiang)]
        scope = self.facade.snapshot(refs, "conversation")
        self.assertCode("source_required", lambda: self.facade.tool(scope, "read", {"item_id": "doc"}))
        self.assertCode("outside_scope", lambda: self.facade.tool(scope, "read", {"source": "weknora", "item_id": "doc"}))
        result = self.facade.tool(scope, "read", {"source": "lexiang", "item_id": "doc"})
        self.assertEqual(result["content"], "乐享正文")
        count = len(self.remote.calls)
        self.assertCode("scoped_search_unsupported", lambda: self.facade.tool(scope, "search", {"source": "tencent-docs", "query": "x"}))
        self.assertEqual(count, len(self.remote.calls))
        self.assertCode("outside_scope", lambda: self.facade.tool(scope, "read", {"source": "tencent-docs", "item_id": "other"}))

    def test_collection_reference_can_browse_but_document_reference_cannot(self):
        ref = self.tencent.reference(self.tencent.snapshot(), "space", "整个空间")
        scope = self.facade.snapshot([ref])
        result = self.facade.tool(scope, "list", {})
        self.assertEqual(result["directories"][0]["entries"][0]["item_id"], "doc")
        self.assertCode("outside_scope", lambda: self.facade.tool(scope, "list", {"collection_id": "other"}))
        ref = self.tencent.reference(self.tencent.snapshot(), "space", "文档", "doc")
        scope = self.facade.snapshot([ref])
        self.assertCode("outside_scope", lambda: self.facade.tool(scope, "list", {"collection_id": "space"}))

    def test_lexiang_partial_last_page_does_not_loop(self):
        original = self.remote.call
        def paged(config, tool, args):
            if tool == "space_list_spaces":
                return {"status": "ok", "structured_content": {"spaces": [
                    {"id": str(i), "name": "资料库"} for i in (range(3) if args["page"] == 1 else range(3, 4))], "total": 4}}
            return original(config, tool, args)
        self.lexiang.caller = paged
        catalog = self.lexiang.catalog(self.lexiang.snapshot())
        self.assertEqual(len(catalog["shared"]), 4)

    def test_lexiang_entry_type_distinguishes_folders_from_pages_with_children(self):
        scope = self.lexiang.snapshot()
        for kind, has_children in (("folder", True), ("folder", False), ("page", True), ("file", False)):
            with self.subTest(kind=kind, has_children=has_children):
                item = self.lexiang._document(scope, {"id": "entry", "name": "资料", "entry_type": kind,
                    "has_children": has_children, "edited_at": "2026-09-23T08:00:00Z"}, "space")
                self.assertEqual(item["is_folder"], kind == "folder")
                self.assertEqual(item["readable"], kind != "folder")
                self.assertEqual(item["item_type"], kind)
                self.assertEqual(item["has_children"], has_children)
                self.assertEqual(item["updated_at"], "2026-09-23T08:00:00Z")

    def test_lexiang_team_catalog_and_cursor_pages_match_live_contract(self):
        from core.knowledge_sources import LexiangProvider
        fields = {"team_list_teams": {"page_token": {"type": "string"}},
                  "space_list_spaces": {"team_id": {"type": "string"}, "page_token": {"type": "string"}},
                  "entry_list_children": {"parent_id": {"type": "string"}, "page_token": {"type": "string"}}}
        def discover(config):
            tools = [t for t in self.remote.discover(config)["tools"] if t["name"] not in fields]
            for name, props in fields.items():
                required = [k for k in props if k != "page_token"]
                tools.append({"name": name, "input_schema": {"type": "object", "properties": props, "required": required}})
            return {"ok": True, "tools": tools}
        calls = []
        repeat_cursor = False
        def caller(config, tool, args):
            if tool not in fields:
                return self.remote.call(config, tool, args)
            calls.append((tool, dict(args)))
            token = args.get("page_token", "")
            if tool == "team_list_teams":
                data = {"teams": [{"id": "b" if token else "a", "name": "团队"}], "next_page_token": "teams-2" if not token else "teams-3"}
                if token == "teams-3":
                    data = {"next_page_token": "teams-4"}
            elif tool == "space_list_spaces":
                team = args["team_id"]
                data = {"spaces": [{"id": team + ("2" if token else "1"), "name": "资料库"}],
                        "next_page_token": team + "-next" if not token else ""}
            else:
                data = {"entries": [{"id": args["parent_id"] + ("2" if token else "1"), "name": "资料"}],
                        "next_page_token": "children-next" if not token or repeat_cursor else ""}
            return {"status": "ok", "structured_content": data}
        provider = LexiangProvider(self.store, self.remote, caller, discover)
        provider.connect("acme", "secret-token")
        scope = provider.snapshot()
        catalog = provider.catalog(scope)
        self.assertEqual([s["id"] for s in catalog["shared"]], ["a1", "a2", "b1", "b2"])
        self.assertEqual([s["organization_id"] for s in catalog["shared"]], ["a", "a", "b", "b"])
        self.assertIn(("space_list_spaces", {"team_id": "b", "page_token": "b-next"}), calls)
        count = len(calls)
        provider.catalog(scope)
        self.assertEqual(len(calls), count)
        items, more = provider.children(scope, "a1", "folder", 2)
        self.assertEqual(items[0]["id"], "folder2")
        self.assertFalse(more)
        self.assertEqual(provider.children(scope, "a1", "other", 1)[0][0]["id"], "other1")
        self.assertEqual(provider.children(scope, "a1", "folder", 3), ([], False))
        repeat_cursor = True
        provider.clear_cache()
        self.assertCode("invalid_response", lambda: provider.children(scope, "a1", "folder", 2))
        provider.clear_cache()
        provider.caller = lambda *_: {"status": "ok", "structured_content": {"entries": [{}], "next_page_token": "next"}}
        with self.assertLogs("core.knowledge_sources", level="WARNING") as logs:
            self.assertCode("invalid_response", lambda: provider.children(scope, "a1", "folder", 1))
        self.assertIn("missing_item_identity", " ".join(logs.output))

    def test_switching_page_preserves_submitted_scope_and_auth_change_invalidates_only_its_source(self):
        refs = [p.reference(p.snapshot(), "space", "文档", "doc") for p in (self.tencent, self.lexiang)]
        scope = self.facade.snapshot(refs)
        original = copy.deepcopy(scope)
        self.facade.select_source("weknora")
        self.assertEqual(scope, original)
        self.lexiang.connect("acme", "new-token")
        self.assertCode("identity_changed", lambda: self.facade.tool(scope, "read", {"source": "lexiang", "item_id": "doc"}))
        self.assertTrue(self.facade.tool(scope, "read", {"source": "tencent-docs", "item_id": "doc"})["has_more"])

    def test_legacy_import_is_idempotent_and_logout_cannot_resurrect(self):
        self.weknora.login("http://localhost", "user@test", "password")
        original = self.store.connection()
        with self.store.connect(write=True) as db:
            row = db.execute("SELECT public,secret FROM source_connections WHERE source='weknora'").fetchone()
            db.execute("INSERT INTO connection VALUES(1,?,?)", tuple(row))
            db.execute("DELETE FROM source_connections WHERE source='weknora'")
        migrated = KnowledgeStore(self.temp.name, TestProtector())
        self.assertEqual(migrated.connection(), original)
        self.weknora.logout()
        self.assertIsNone(KnowledgeStore(self.temp.name, TestProtector()).connection())
        self.assertIsNotNone(migrated.connection(source="lexiang"))

    def test_catalog_directory_content_and_legacy_weknora_parameters(self):
        values, more = self.tencent.children(self.tencent.snapshot(), "space")
        self.assertEqual(values[0]["id"], "doc")
        self.assertFalse(more)
        catalog = self.lexiang.catalog(self.lexiang.snapshot())
        self.assertEqual(catalog["organizations"][0]["name"], "研发")
        result = self.lexiang.search(self.lexiang.snapshot(), "内容")
        self.assertIn("company_from=acme", result[0]["url"])
        self.weknora.login("http://localhost", "user@test", "password")
        scope = self.facade.snapshot(requested_source="weknora")
        self.assertTrue(self.facade.tool(scope, "search", {"query": "权限"})["results"])

    def test_schema_mismatch_never_dispatches_a_guessed_call(self):
        connection = self.tencent.identity(self.tencent.snapshot())
        self.tencent.schemas(connection)["manage.search_file"]["properties"] = {"different_parameter": {"type": "string"}}
        count = len(self.remote.calls)
        self.assertCode("schema_mismatch", lambda: self.tencent.search(self.tencent.snapshot(), "x"))
        self.assertEqual(count, len(self.remote.calls))

    def test_tencent_pages_use_server_offsets_and_space_children(self):
        from core.knowledge_sources import PERSONAL
        original = self.remote.call
        def paged(config, tool, args):
            if tool == "manage.folder_list":
                self.remote.calls.append((tool, args))
                return {"status": "ok", "structured_content": {"list": [
                    {"id": "one", "title": "第一页"}, {"id": "two", "title": "第一页二"}]
                    if args["start"] == 0 else [{"id": "three", "title": "第二页"}], "finish": args["start"] != 0}}
            return original(config, tool, args)
        self.tencent.caller = paged
        rows, more = self.tencent.children(self.tencent.snapshot(), PERSONAL, page=2)
        self.assertEqual(rows[0]["id"], "three")
        self.assertFalse(more)
        self.assertEqual(self.remote.calls[-1][1]["start"], 2)

    def test_cancelled_cloud_read_never_dispatches_remote_call(self):
        count = len(self.remote.calls)
        self.assertCode("cancelled", lambda: self.tencent.tool(self.tencent.snapshot(), "read", {"item_id": "doc"}, lambda: True))
        self.assertEqual(count, len(self.remote.calls))

    def test_mcp_discovery_reads_all_pages_and_redacts_native_errors(self):
        import asyncio
        from contextlib import asynccontextmanager
        from types import SimpleNamespace
        from unittest.mock import AsyncMock
        from core.mcp_client import _list_mcp_server_tools_async, describe_mcp_operation_error
        tool = lambda name: SimpleNamespace(name=name, description="", inputSchema={"type": "object"})
        session = SimpleNamespace(list_tools=AsyncMock(side_effect=[
            SimpleNamespace(tools=[tool("first")], nextCursor="next"),
            SimpleNamespace(tools=[tool("second")], nextCursor=None)]))
        @asynccontextmanager
        async def opened(_config):
            yield session, 5
        with patch("core.mcp_client._open_mcp_session", opened):
            result = asyncio.run(_list_mcp_server_tools_async({}))
        self.assertEqual([t["name"] for t in result], ["first", "second"])
        session.list_tools.assert_any_await(cursor="next")
        error = describe_mcp_operation_error({"redact_errors": True}, RuntimeError("401 Authorization=secret-token"))
        self.assertIn("401", error)
        self.assertNotIn("secret-token", error)

    def upload(self, provider):
        path = os.path.join(self.temp.name, "report.md")
        with open(path, "w", encoding="utf-8") as stream:
            stream.write("report")
        return provider.upload(provider.snapshot(), path, "space", "folder")

    def test_tencent_upload_failed_placement_retains_file_and_resumes_without_import(self):
        task = self.upload(self.tencent)
        self.assertEqual(task["status"], "processing")
        self.remote.fail = "manage.move_file_to_space"
        self.tencent.check_upload(task)
        self.assertEqual(task["status"], "placement_failed")
        self.assertEqual(task["knowledge_id"], "doc")
        count = len(self.remote.calls)
        self.tencent.check_upload(task)
        self.assertEqual(count, len(self.remote.calls))
        self.remote.fail = None
        self.tencent.check_upload(task, resume=True)
        self.assertEqual(task["status"], "saved")
        self.assertEqual(sum(name == "manage.async_import" for name, _ in self.remote.calls), 1)
        self.assertCode("duplicate_upload", lambda: self.upload(self.tencent))

    def test_tencent_upload_requires_tools_for_the_selected_destination(self):
        from core.knowledge_sources import PERSONAL

        scope = self.tencent.snapshot()
        schemas = self.tencent.schemas(self.tencent.identity(scope))
        discovered = {name: schema for name, schema in schemas.items() if not name.startswith("manage.move_file")}
        with patch.object(self.tencent, "schemas", return_value=discovered):
            catalog = self.tencent.catalog(scope)
            self.assertTrue(catalog["mine"][0]["writeable"])
            self.assertFalse(catalog["mine"][0]["nested_writeable"])
            self.assertFalse(catalog["others"][0]["writeable"])
            self.assertCode("unsupported", lambda: self.upload(self.tencent))
            self.assertFalse(any(name == "manage.pre_import" for name, _ in self.remote.calls))
            self.assertEqual(self.store.uploads(), [])
            path = os.path.join(self.temp.name, "personal.md")
            with open(path, "w", encoding="utf-8") as stream:
                stream.write("个人资料")
            self.assertEqual(self.tencent.upload(scope, path, PERSONAL)["status"], "processing")

    def test_tencent_completed_personal_import_invalidates_directory_cache(self):
        from core.knowledge_sources import PERSONAL
        path = os.path.join(self.temp.name, "personal.md")
        with open(path, "w", encoding="utf-8") as stream:
            stream.write("成果")
        scope = self.tencent.snapshot()
        task = self.tencent.upload(scope, path, PERSONAL)
        self.tencent.children(scope, PERSONAL)
        self.assertTrue(self.tencent._cache)
        self.tencent.check_upload(task)
        self.assertEqual(task["status"], "saved")
        self.assertEqual(self.remote.move_count, 0)
        self.assertFalse(self.tencent._cache)

    def test_lexiang_commit_unknown_never_replayed(self):
        self.remote.fail = "file_commit_upload"
        self.assertCode("outcome_unknown", lambda: self.upload(self.lexiang))
        task = self.store.uploads()[0]
        self.assertEqual(task["stage"], "commit_upload")
        count = len(self.remote.calls)
        self.lexiang.check_upload(task)
        self.assertEqual(count, len(self.remote.calls))
        self.assertEqual(task["status"], "unknown")
        self.assertCode("duplicate_upload", lambda: self.upload(self.lexiang))

    def test_lexiang_upload_success_is_saved_not_falsely_searchable(self):
        task = self.upload(self.lexiang)
        self.assertEqual(task["status"], "saved")
        self.assertEqual(self.store.setting("last_upload_target")["source"], "lexiang")
        self.assertNotIn("signed", json.dumps(self.store.uploads()))

    def test_concurrent_upload_checks_place_once(self):
        from concurrent.futures import ThreadPoolExecutor
        task = self.upload(self.tencent)
        with ThreadPoolExecutor(max_workers=2) as pool:
            jobs = [pool.submit(self.tencent.check_upload, copy.deepcopy(task)) for _ in range(2)]
            for job in jobs:
                job.result()
        self.assertEqual(self.remote.move_count, 1)
        self.assertEqual(self.store.uploads()[0]["status"], "saved")


if __name__ == "__main__":
    unittest.main()


def test_file_pages_use_total_and_do_not_repeat_folders():
    from unittest.mock import Mock
    service=KnowledgeService.__new__(KnowledgeService)
    page=[{'id':str(i)} for i in range(30)]
    service.files=Mock(return_value={'data':page,'total':30})
    service.folders=Mock(return_value={'folders':[{'name':'folder','path':'folder'}]})
    result=service.children({},'kb')
    assert not result['has_more'] and len(result['items'])==31
    service.files.assert_called_once()
    service.files=Mock(return_value={'data':page,'total':60})
    result=service.children({},'kb',page=2)
    assert not result['has_more'] and len(result['items'])==30
    assert service.folders.call_count==1
    service.files=Mock(side_effect=[{'data':page},{'data':[]}])
    assert not service.children({},'kb')['has_more']
    service.files=Mock(side_effect=[{'data':page},{'data':page}])
    import pytest
    with pytest.raises(KnowledgeError,match='重复页'): service.children({},'kb')
