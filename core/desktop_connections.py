"""Identity-scoped adapters for connected libraries and enterprise spaces."""
import logging
import threading
import time
from pathlib import Path

from core.enterprise_client import EnterpriseClient, EnterpriseLoginExpired, EnterpriseStore
from core.knowledge_library import KnowledgeStore, service_url
from core.knowledge_sources import MultiSourceKnowledgeService
from core.team_spaces import TeamSpaceClient


class Connections:
    methods = frozenset({"library.status", "library.select", "library.login", "library.authorize", "library.confirm",
        "library.logout", "library.catalog", "library.children", "library.search", "library.read", "library.read_result", "library.reference", "library.references",
        "library.upload", "library.uploads", "library.check_upload", "library.tenant", "library.import", "library.mkdir", "library.folder",
        "library.rename", "library.trash", "library.trash_list", "library.restore", "library.locate",
        "library.kb_options", "library.kb_create", "library.kb_update", "library.kb_delete", "library.kb_move",
        "library.kb_remove", "library.wiki_list", "library.wiki_read", "library.scan_upload", "library.upload_batch",
        "library.compose", "library.cover",
        "library.create_file", "library.paste", "library.edit_open", "library.edit_save", "library.create_manual",
        "enterprise.status", "enterprise.capabilities", "enterprise.capabilityEnable", "enterprise.capabilityCredential", "enterprise.bind", "enterprise.providers", "enterprise.login", "enterprise.refresh", "enterprise.sync_models", "enterprise.logout",
        "team.list", "team.detail", "team.collection", "team.object", "team.execute", "team.upload", "team.download", "team.conversation",
        "team.preview", "team.read_result", "team.withdrawal_preview", "team.approve_mcp"})

    def __init__(self, service):
        self.s = service
        self._team_approvals = {}
        self.library = MultiSourceKnowledgeService(KnowledgeStore(service.config.data_dir))
        from core.local_library import LocalLibrary
        self.local = LocalLibrary(service)
        self.enterprise = EnterpriseClient(EnterpriseStore(service.config.data_dir))
        from core.enterprise_branding import BrandingSync
        self.branding = BrandingSync(service.config.data_dir, service.publish)
        from core.enterprise_chat_audit import start_sync
        start_sync(self.enterprise.store)
        self.branding.start()
        self._closed = threading.Event()
        self._wake = threading.Event()
        self._worker = threading.Thread(target=self._authorization_loop, name="enterprise-authorization", daemon=True)
        self._worker.start()

    def close(self):
        self._closed.set()
        self._wake.set()
        self._worker.join(timeout=1)

    def _authorization_loop(self):
        self._sync_authorization()
        failures = 0
        while not self._closed.is_set():
            self._wake.clear()
            delay = None
            try:
                self.enterprise.store.purge_expired_direct()
                state = self.enterprise.store.read()
                now = time.time()
                if state.get("member") and state.get("expires_at", 0) > now:
                    status = self.enterprise.store.direct_status(state)
                    if status:
                        delay = status["renew_at"] - now
                        if delay <= 0:
                            if self._sync_authorization():
                                failures = 0
                                continue
                            failures = min(failures + 1, 5)
                            delay = min(10 * 2 ** (failures - 1), 60)
                        elif status["expires_at"] >= int(state["expires_at"]):
                            delay = state["expires_at"] - now
            except Exception as exc:
                logging.getLogger(__name__).warning("enterprise.renewal_check_failed reason=%s", type(exc).__name__)
                delay = 60
            if not self._closed.is_set():
                self._wake.wait(None if delay is None else max(1, min(60, delay)))

    def _authorization_changed(self, models, member):
        if models and getattr(self, "_worker", None) and threading.current_thread() != self._worker:
            self._wake.set()
        if models:
            self.s.publish({"event": "settings_changed"})
        if member:
            self.s.publish({"event": "enterprise_changed"})

    def _sync_authorization(self):
        try:
            state = self.enterprise.store.read()
            if state.get("member"):
                self.enterprise.refresh(menu_generation=state["generation"],
                    on_change=self._authorization_changed)
            return True
        except Exception as exc:
            logging.getLogger(__name__).warning("enterprise.authorization_sync_failed reason=%s", type(exc).__name__)
            return False

    def dispatch(self, method, p):
        action = method.split(".")[1]
        if method.startswith("library."):
            if action == "status":
                return {"active": self.library.source, "weknora_account": self.enterprise.store.weknora_account() or None,
                        "sources": {name: provider.snapshot() for name, provider in self.library.providers.items()}}
            source = p.get("source") or self.library.source
            if action == "compose":
                from core.desktop_home import selected_profile
                from core.library_preview import compose
                profile = selected_profile(self.s, None)
                provider = None if source == "local" else self.library.provider(source)
                scope = provider.snapshot() if provider else None
                if provider and (not scope or scope.get("unavailable") or scope.get("generation") != p.get("generation")):
                    raise ValueError("资料账号已改变，请重新选择。")
                return self.s.jobs.submit("AI 整理资料", lambda cancelled, progress: compose(
                    self.local, provider, scope, p, profile, cancelled, progress))
            entries = p["items"] if action == "references" else [p]
            if not isinstance(entries, list) or not entries or any(not isinstance(item, dict) for item in entries):
                raise ValueError("请选择可引用的资料。")
            if source == "local":
                if action == "catalog":
                    return {"mine": self.local.projects(), "public": self.local.public()}
                if action == "folder":
                    return self.local.folder(p)
                if action == "locate":
                    _, path = self.local.checked(p["collection"], p["item"])
                    return {"path": str(path)}
                if action == "mkdir":
                    return self.local.mkdir(p)
                if action == "create_file":
                    return self.local.create_file(p)
                if action == "paste":
                    return self.s.jobs.submit("粘贴公共资料", lambda cancelled, progress: self.local.paste(p, cancelled, progress))
                if action == "edit_open":
                    return self.local.edit_open(p)
                if action == "edit_save":
                    return self.local.edit_save(p)
                if action == "rename" and p.get("collection") == "public":
                    return self.local.rename(p)
                if action == "trash" and p.get("collection") == "public":
                    return self.s.jobs.submit("移到资料库回收站", lambda cancelled, progress: self.local.trash(p, cancelled, progress))
                if action == "trash_list":
                    return self.local.trash_list()
                if action == "restore":
                    return self.s.jobs.submit("还原公共资料", lambda cancelled, progress: self.local.restore(p, cancelled, progress))
                if action == "import":
                    return self.s.jobs.submit("添加公共资料", lambda cancelled, progress: self.local.import_files(p, cancelled, progress))
                if action in {"children", "search"}:
                    return self.s.jobs.submit("读取本地资料", lambda cancelled, progress: self.local.files(p, cancelled, progress))
                if action == "cover":
                    from core.library_preview import local_cover
                    return local_cover(self.local, p)
                if action == "read":
                    return self.local.read(p)
                if action in {"reference", "references"}:
                    refs = [{"source": "local", **self.local.describe(entry)} for entry in entries]
                    return refs[0] if action == "reference" else refs
                raise ValueError("本地资料使用项目目录，无需连接或上传。")
            provider = self.library.provider(source)
            if action == "select":
                self.library.select_source(source)
                return {"saved": True}
            if action == "uploads":
                from core.knowledge_library import same_identity
                identity = provider.snapshot()
                return [task for task in self.library.store.uploads() if identity and not identity.get("unavailable")
                        and task.get("source", "weknora") == source and same_identity(identity, task["scope"])]
            if action == "authorize":
                return {"url": provider.start_authorization()}
            if action in {"login", "confirm", "logout", "tenant"}:
                def auth(cancelled, progress):
                    if action == "logout":
                        if source == "weknora":
                            provider.logout(disconnected=lambda: self.s.publish({"event": "library_disconnected", "data": {"source": source}}))
                        else:
                            provider.logout()
                    elif action == "tenant":
                        provider.switch_tenant(p["tenant_id"])
                    elif action == "confirm":
                        provider.finish_authorization(confirmed=True, cancelled=cancelled.is_set)
                    elif source == "weknora":
                        account = self.enterprise.store.weknora_account()
                        bound = service_url(p["url"]) == account.get("url")
                        provider.login(p["url"], p["email"].strip(), p["password"],
                                       login_method=p.get("login_method", "email"), cancelled=cancelled.is_set,
                                       enterprise_generation=account["generation"] if bound else None)
                    elif source == "lexiang":
                        provider.connect(p["company"], p["token"], cancelled=cancelled.is_set)
                    else:
                        raise ValueError("请使用浏览器授权连接腾讯文档。")
                    return provider.snapshot()
                return self.s.jobs.submit("资料库连接", auth)
            scope = provider.snapshot()
            if not scope or scope.get("unavailable"):
                raise ValueError("请先连接此资料来源。已选择的资料仍保留。")
            if "generation" in p and scope.get("generation") != p["generation"]:
                raise ValueError("资料库连接已更改，请重新选择。")
            if action == "read_result":
                from core.knowledge_library import same_identity
                job = self.s.jobs.get(str(p["job_id"]))
                result = job.get("result") or {}
                if (job["status"] != "completed" or result.get("kind") != "library_preview"
                        or not same_identity(result.get("scope", {}), scope)
                        or result.get("scope", {}).get("generation") != scope.get("generation")):
                    raise ValueError("预览尚未完成或资料库账号已改变，请重新打开文件。")
                opened = {key: result[key] for key in ("path", "name", "fingerprint", "payload")}
                payload = dict(opened['payload'])
                if payload.get('native_snapshot') and payload.get('native_format') in {'xlsx', 'xls'}:
                    from core.native_office_preview import read_native_sheet_snapshot
                    payload['snapshot'] = read_native_sheet_snapshot(payload['preview_path'])
                return {**opened, 'payload': payload}
            if action in {"reference", "references"}:
                refs = [provider.reference(scope, entry["collection"], entry["title"], entry.get("item", "")) for entry in entries]
                for ref in refs:
                    self.library.store.visit(ref)
                return refs[0] if action == "reference" else refs
            def operation(cancelled, progress):
                if source == "weknora":
                    from core.library_management import manage, scan_upload, submit_files
                    if action.startswith(("kb_", "wiki_")):
                        return manage(provider, scope, action, p, cancelled)
                    if action == "scan_upload":
                        return scan_upload(p["paths"], cancelled, progress)
                    if action == "upload_batch":
                        return submit_files(provider, scope, p, cancelled, progress)
                if action == "catalog":
                    if source != "weknora" and p.get("refresh"):
                        provider.clear_cache()
                    return provider.catalog(scope)
                if action == "children":
                    if source == "weknora":
                        result = provider.children(scope, p["collection"], p.get("parent", ""), p.get("page", 1))
                        url = provider.reference(scope, p["collection"], "")["url"]
                        return {**result, "items": [{**item, "knowledge_base_id": p["collection"], "url": url} for item in result["items"]]}
                    return provider.children(scope, p["collection"], p.get("parent", ""), p.get("page", 1))
                if action == "search":
                    if source == "weknora":
                        args = {"query": p["query"]}
                        if p.get("collection"):
                            args["kb_ids"] = [p["collection"]]
                        matches = provider.tool(scope, "search", args, cancelled=cancelled.is_set)["results"]
                        # Search is ranked per chunk; picking or opening acts on the source document.
                        documents = {}
                        for item in matches:
                            identifier = item["knowledge_id"]
                            title = item.get("knowledge_title") or item.get("title") or item.get("file_name") or identifier
                            base = item["knowledge_base_id"]
                            documents.setdefault((base, identifier), {**provider.reference(scope, base, title, identifier), "id": identifier})
                        return list(documents.values())
                    return provider.search(scope, p["query"], cancelled=cancelled.is_set)
                if action == "read":
                    from core.library_preview import weknora_preview, document_content, check_cancelled
                    if source == "weknora":
                        return weknora_preview(provider, scope, p["item"], self.s.config.data_dir, cancelled, progress)
                    value = provider.read(scope, p["item"], p.get("collection", ""), cancelled=cancelled.is_set)
                    check_cancelled(cancelled)
                    content = document_content(value)
                    if not content:
                        raise ValueError("平台尚未返回可显示的正文，请在原平台核对文件内容或解析状态。")
                    return {"text": content, "format": "markdown", "url": value.get("url", "")}
                if source == "weknora" and action == "edit_open":
                    item = provider.manual_document(scope, p["collection"], p["item"], cancelled.is_set)
                    return {"id": item["id"], "name": item["title"], "path": item["id"],
                            "fingerprint": str(item["metadata"].get("version")),
                            "payload": {"kind": "text", "content": item["metadata"]["content"]}}
                if source == "weknora" and action in {"create_manual", "edit_save"}:
                    return provider.save_manual_document(scope, p, cancelled.is_set)
                if action == "upload":
                    return provider.upload(scope, p["path"], p["collection"], p.get("parent", ""))
                if action == "check_upload":
                    task = next((item for item in self.library.store.uploads() if item["id"] == p["id"]), None)
                    if not task or task.get("source", "weknora") != source:
                        raise ValueError("上传任务不属于当前资料来源。")
                    return provider.check_upload(task)
                raise ValueError("不支持的资料操作。")
            label = {"kb_create": "新建知识库", "kb_delete": "删除知识库", "kb_update": "更新知识库",
                     "kb_move": "移动资料", "kb_remove": "删除资料", "scan_upload": "核对文件",
                     "upload_batch": "上传资料", "upload": "上传资料", "create_manual": "保存资料",
                     "edit_save": "保存资料"}.get(action, "读取资料")
            return self.s.jobs.submit(label, operation)
        if method.startswith("enterprise."):
            if action == "sync_models":
                try:
                    state = self.enterprise.refresh(menu_generation=p.get("generation") or "", on_change=self._authorization_changed)
                except EnterpriseLoginExpired:
                    return {"status": "login_required"}
                return {"status": "ready", "count": len(state["models"])} if state else {"status": "inactive"}
            if action == "status":
                from core.enterprise_chat_audit import pending_status
                state = self.enterprise.store.connection_status()
                policy = state.get("data_security") or {}
                if policy.get("enabled") and state.get("member") and state.get("expires_at", 0) > time.time():
                    from core.data_security import FEATURES, CATEGORIES, owner
                    from bundled_plugins.data_security.events import read_recent
                    state["protection"] = {
                        "features": [label for key, label in FEATURES.items() if policy.get(key)],
                        "categories": ([label for key, label in CATEGORIES.items() if policy.get("categories", {}).get(key)]
                            + [r["name"] for r in policy.get("custom_rules", []) if r["enabled"]]) if policy.get("tokenize") else [],
                        "events": read_recent(owner=list(owner(state)))}
                state.pop("data_security", None)
                return {**state, "chat_audit_sync": pending_status(self.enterprise.store, state)} if state.get("member") else state
            if action == "capabilities":
                from core.enterprise_capabilities import EnterpriseCapabilities
                return EnterpriseCapabilities(self.enterprise).inventory()
            if action == "capabilityEnable":
                from core.enterprise_capabilities import EnterpriseCapabilities
                result = EnterpriseCapabilities(self.enterprise).set_enabled(p.get("selection_key"), p.get("enabled"))
                self.s.publish({"event": "enterprise_changed"})
                return result
            if action == "capabilityCredential":
                from core.enterprise_capabilities import EnterpriseCapabilities
                result = EnterpriseCapabilities(self.enterprise).set_credential(p.get("selection_key"), p.get("value"))
                self.s.publish({"event": "enterprise_changed"})
                return result
            def operation(cancelled, progress):
                if action == "bind":
                    self.enterprise.bind(p.get("connection"), use_package=p.get("use_package") is True,
                                         confirm_switch=p.get("confirm_switch") is True)
                elif action == "providers":
                    return self.enterprise.inspect(self.enterprise.store.connection())
                elif action == "login":
                    # Publish the public login URL; the authenticated host owns
                    # opening the system browser, never the worker thread.
                    try:
                        self.enterprise.login(p.get("provider"), cancelled,
                            lambda url: progress("请在浏览器完成登录", url=url), username=p.get("username", ""), password=p.get("password", ""))
                    finally:
                        self._authorization_changed(True, True)
                elif action == "refresh":
                    # Manual refresh also reloads the enterprise capability catalog.
                    try:
                        self.enterprise.refresh(on_change=lambda models, member: self._authorization_changed(models, False))
                    finally:
                        self.s.publish({"event": "enterprise_changed"})
                    self.branding.start()
                elif action == "logout":
                    try:
                        self.enterprise.logout()
                    finally:
                        self._authorization_changed(True, True)
                if action in {"bind", "login"}:
                    self.branding.start()
                    if action == "bind":
                        self._authorization_changed(True, True)
                return self.enterprise.store.connection_status()  # never persist bearer tokens in job results
            return self.s.jobs.submit("企业连接", operation)
        client = TeamSpaceClient(self.enterprise.store)
        space = str(p.get("space_id") or "")
        if action == "approve_mcp":
            pending = self._team_approvals.get(p["nonce"])
            if not pending or pending[:3] != (client.identity, client.generation, space):
                raise ValueError("请求已失效，请在原账号下重试。")
            self._team_approvals.pop(p["nonce"])
            pending[3].append(p.get("approved") is True)
            return True
        if action == "read_result":
            from core.team_projects import asset_revision
            job = self.s.jobs.get(str(p["job_id"]))
            result = job.get("result") or {}
            scope = result.get("scope") or {}
            if (job["status"] != "completed" or result.get("kind") != "library_preview"
                    or scope.get("tenant_id") != space or scope.get("connection_id") != client.identity["platform_id"]
                    or scope.get("user_id") != client.identity["member_id"] or scope.get("generation") != client.generation):
                raise ValueError("预览已失效或登录账号已改变，请重新打开文件。")
            asset_revision(client, space, scope)
            opened = {key: result[key] for key in ("path", "name", "fingerprint", "payload")}
            payload = opened["payload"]
            if payload.get('native_snapshot') and payload.get('native_format') in {'xlsx', 'xls'}:
                from core.native_office_preview import read_native_sheet_snapshot
                payload['snapshot'] = read_native_sheet_snapshot(payload['preview_path'])
            return opened
        def operation(cancelled, progress):
            from core import team_projects
            if p.get("project_key") and p["project_key"] != team_projects.project_key(client.identity, space):
                raise ValueError("企业账号已切换，请重新打开团队项目。")
            if action == "list":
                if p.get("sidebar"):
                    return team_projects.sidebar_projects(client, self.s.storage)
                if p.get("inbox"):
                    return client.request("GET", "/team-space-invites")
                if "candidates" in p:
                    return client.request("GET", "/team-space-members", params={"search": p["candidates"]})
                return client.list(**p.get("filters", {}))
            if action == "detail":
                return {**client.detail(space), "key": team_projects.project_key(client.identity, space)}
            if action == "collection":
                if p["collection"] not in {"plans", "assets", "folders", "shares", "threads", "messages", "activity", "invites", "comments"}:
                    raise ValueError("未知的空间内容。")
                return client.collection(space, p["collection"], **p.get("filters", {}))
            if action == "preview":
                return team_projects.preview(client, space, p, cancelled, progress)
            if action == "withdrawal_preview":
                return client.request("GET", f"/team-spaces/{space}/shares/{p['id']}/withdrawal-preview")
            if action == "object":
                return client.object(space, p["kind"], p["id"])
            if action == "execute":
                if p["action"] == "thread.answer":
                    def approve(url, tool, params):
                        import uuid
                        nonce, decision = uuid.uuid4().hex, []
                        self._team_approvals[nonce] = (client.identity, client.generation, space, decision)
                        try:
                            progress("等待确认共享 MCP 请求…", approval={"nonce": nonce, "url": url, "tool": tool, "params": params})
                            deadline = time.monotonic() + 120
                            while not decision and time.monotonic() < deadline and not cancelled.wait(.2):
                                client.session()
                            if decision and decision[0]:
                                if client.detail(space)["role"] not in {"owner", "admin", "member"}:
                                    raise ValueError("已失去共享对话编辑权限。")
                                return True
                            return False
                        finally:
                            self._team_approvals.pop(nonce, None)
                            progress("正在继续处理…", approval=None)
                    return team_projects.answer_thread(client, self.s, space, p, cancelled, progress, approve)
                return client.execute(space, p["action"], p["payload"], operation_id=p["operation_id"])
            if action == "upload":
                frozen = client.freeze_file(p["path"], cancel=cancelled)
                return client.upload(space, frozen, operation_id=p["operation_id"], cancel=cancelled,
                    progress=lambda amount, total: progress("正在上传…", transferred=amount, total=total))
            if action == "download":
                return client.download(space, p["revision_id"], Path(p["path"]), cancel=cancelled)
            if action == "conversation":
                if p.get("project_chat"):
                    return team_projects.create_chat(client, self.s, space, p)
                model_id = p.get("model_id")
                profile = self.s.config.get_model_profile(model_id) if model_id else None
                if not profile or profile.get("id") != model_id or profile.get("enterprise_unavailable"):
                    raise ValueError("所选模型不可用，请重新选择本次模型。")
                client.policy(space, profile)
                detail = client.detail(space)
                if detail["state"] != "active":
                    raise ValueError("空间已归档，请先恢复空间。")
                if detail.get("description_revision") != p.get("description_revision"):
                    raise ValueError("空间说明已变化，请刷新后重新打开任务。输入已保留。")
                referenced = detail.get("skills") or []
                if referenced and not p.get("acknowledge_skills"):
                    raise ValueError("此空间引用了指定版本的技能，请核对本机技能或确认本次不使用这些引用。")
                from core.sidebar_projects import project_paths
                binding = client.local_store.bind_workspace(client.identity, space, p["directory"],
                    [folder for project in self.s.config.get_projects() for folder in project_paths(project)])
                binding["task_context"] = {"space_name": detail["name"], "description": detail["description"],
                    "description_revision": detail["description_revision"], "inputs": [], "skill_references": referenced}
                client.session()
                conversation = self.s.dispatch("conversation.create", {"workspace_dir": binding["workspace_dir"]})
                cid = conversation["id"]
                self.s.storage.upsert_conversation(cid, title=p["title"])
                self.s.storage.bind_team_space(cid, binding)
                self.s.storage.update_conversation_meta(cid, {"workspace_source": "team_space", "selected_model_id": profile["id"]})
                if p.get("prompt"):
                    self.s.store.stage_input(cid, p["prompt"], [])
                return {"conversation_id": cid}
            raise ValueError("不支持的团队空间操作。")
        return self.s.jobs.submit("团队项目", operation, transient=action in {"list", "detail", "object", "collection", "preview", "withdrawal_preview"} or p.get("action") == "thread.answer")
