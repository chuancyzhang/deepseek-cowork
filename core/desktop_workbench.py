"""Conversation-owned native workspaces. Renderer reconnect never restarts shells."""
import logging
import re
import threading
import base64
import json
import os
import shutil
import uuid
from pathlib import Path

from core.workbench import WorkbenchError, WorkbenchStore
from core.workbench_terminal import TerminalSession, terminal_profiles

log = logging.getLogger("desktop.workbench")


class DesktopWorkbench:
    methods = {"workbench.list", "workbench.profiles", "workbench.open", "workbench.close",
               "workbench.control", "workbench.read", "workbench.input", "workbench.reply", "workbench.resize", "workbench.activate"}

    def __init__(self, service):
        self.s = service
        self.store = WorkbenchStore()
        self.terminals = {}
        self.lock = threading.RLock()
        from core.desktop_browser import DesktopBrowser
        self.browser = DesktopBrowser(self)
        self.methods = self.methods | self.browser.methods

    def changed(self, cid):
        self.s.publish({"event": "workbench_changed", "conversation_id": cid})

    def snapshot(self, cid, *, browser_sources=False):
        with self.lock:
            tabs = []
            for tab in self.store.list(cid):
                if tab.id in self.terminals:
                    tab.status = self.terminals[tab.id].status
                info = tab.snapshot()
                if browser_sources and tab.kind == "web" and tab.view_state.get("browser_source"):
                    info["browser_source"] = tab.view_state["browser_source"]
                tabs.append(info)
            return {"ok": True, "tabs": tabs, "active_tab_id": self.store.active.get(cid, "")}

    def open_terminal(self, cid, args, human=False):
        if self.s.closing:
            raise ValueError("后台正在退出，终端尚未启动。")
        profiles = terminal_profiles()
        profile = next((item for item in profiles if item["id"] == args.get("shell")), None)
        if not profile and args.get("shell"):
            raise WorkbenchError("shell_unavailable", "所选终端不可用，请选择已安装的 Shell。")
        profile = profile or (profiles[0] if profiles else None)
        if not profile:
            raise WorkbenchError("shell_unavailable", "没有可用的 Shell，请先安装 PowerShell 或 Bash。")
        cwd = Path(args.get("cwd") or self.s.workspace(cid))
        if not cwd.is_absolute():
            cwd = self.s.workspace(cid) / cwd
        cwd = cwd.resolve()
        if not cwd.is_dir():
            raise WorkbenchError("cwd_missing", "终端启动目录不存在。")
        tab = self.store.open(cid, "terminal", activate=human, title=profile["name"], cwd=str(cwd), shell=profile["id"], status="starting")
        terminal = TerminalSession(cid, tab.id, profile, str(cwd))
        self.terminals[tab.id] = terminal
        self.store.set_owner(cid, tab.id, "human" if human else "agent")
        terminal.start()
        self.changed(cid)
        return {"ok": True, "tab": tab.snapshot()}

    def close_tab(self, cid, tab_id):
        tab = self.store.get(cid, tab_id)
        terminal = self.terminals.pop(tab.id, None)
        if terminal:
            terminal.close()
        self.store.close(cid, tab.id)
        self.changed(cid)
        log.info("tab_closed session=%s tab=%s kind=%s", cid, tab_id, tab.kind)
        return {"ok": True}

    def dispatch(self, method, p):
        if method in self.browser.methods:
            return self.browser.dispatch(method, p)
        cid = str(p.get("conversation_id") or "")
        if not self.s.storage.get_conversation_record(cid):
            raise ValueError("对话不存在。")
        with self.lock:
            if method == "workbench.profiles":
                return [{"id": item["id"], "name": item["name"]} for item in terminal_profiles()]
            if method == "workbench.list":
                result = self.snapshot(cid, browser_sources=True)
                if p.get("include_side_chats"):
                    for chat in self.s.conversations.side_list(cid):
                        for tab in self.snapshot(chat["id"], browser_sources=True)["tabs"]:
                            result["tabs"].append({**tab, "conversation_id":chat["id"]})
                return result
            if method == "workbench.open":
                if p.get("kind", "terminal") != "terminal":
                    raise ValueError("请使用对应的网页或文件入口。")
                return self.open_terminal(cid, p, human=True)
            tab = self.store.get(cid, p.get("tab_id"))
            if method == "workbench.control":
                owner = p.get("owner")
                if owner not in {"human", "available"}:
                    raise ValueError("无效的控制权。")
                self.store.set_owner(cid, tab.id, owner)
                self.changed(cid)
                return tab.snapshot()
            if method == "workbench.activate":
                self.store.active[cid] = tab.id
                return {"ok": True}
            if method == "workbench.close":
                return self.close_tab(cid, tab.id)
            terminal = self.terminals.get(tab.id)
            if not terminal:
                raise ValueError("目标不是终端。")
            if method == "workbench.read":
                return terminal.read(p.get("cursor", 0), p.get("limit", 32768))
            if method == "workbench.resize":
                terminal.resize(p.get("rows", 24), p.get("cols", 80))
            elif method == "workbench.reply":
                text = str(p.get('text') or '')
                if not re.fullmatch(r'\x1b\[(?:\??[0-9;]*c|[0-9;]*[Rn])', text):
                    raise ValueError('无效的终端协议应答。')
                if terminal.status == 'running':
                    terminal.write(text)
            elif method == "workbench.input":
                if tab.owner != "human" or p.get("control_revision") != tab.control_revision:
                    raise WorkbenchError("control_changed", "请先接管终端，再输入命令。")
                terminal.write(str(p.get("text") or ""))
            else:
                raise ValueError("不支持的工作区操作。")
            return {"ok": True}

    def agent_request(self, identity, claim):
        """Claims are trusted daemon snapshots; never accept them from renderer RPC."""
        cid, action, args = identity["session_id"], claim["action"], claim["arguments"]
        internal = (claim.get('policy', {}).get('browser_backend') or {}).get('backend') == 'internal'
        if action in {'observe', 'navigate', 'browser_action', 'browser_read', 'browser_wait', 'browser_file'} or (action == 'open' and args.get('kind') == 'web') or (action == 'close' and self.store.get(cid, args.get('tab_id')).kind == 'web'):
            if not internal:
                raise WorkbenchError('browser_backend_changed', '本轮使用外部浏览器，不能自动切换为内置网页。')
            result = self.browser.execute(cid, action, args, {**identity, 'token': claim['token'], 'agent_id': claim.get('agent_id', '')})
            screenshot = result.pop('screenshot', None)
            if screenshot:
                if not claim.get('model_supports_vision'):
                    result.update(image_status='unavailable', screenshot_note='当前模型不支持图片，文字结果已保留。')
                    result.pop('screenshot_id', None)
                else:
                    try:
                        from core.tool_images import persist_tool_image_bytes
                        url = screenshot['image_url']['url']
                        if not url.startswith('data:image/png;base64,'):
                            raise ValueError('浏览器截图格式无效。')
                        raw = base64.b64decode(url.split(',', 1)[1], validate=True)
                        part = persist_tool_image_bytes(raw, self.s.config.get_chat_history_dir(), cid)
                        result['content_parts'] = [part]
                    except Exception as exc:
                        result.update(image_status='failed', screenshot_note='截图未能保存，文字结果已保留：' + str(exc))
                        result.pop('screenshot_id', None)
            return result
        with self.lock:
            active = self.s.request_agent({**identity, "token": claim["token"], "action": "workbench_active"})
            if active.get("status") != "ok":
                return {"ok": False, "status": "cancelled", "executed": False, "error": "请求已取消，本次操作未执行。"}
            if action == "review_draft":
                return self.s.reviews.submit_tool(cid, identity["run_id"], args)
            if action == "list":
                snapshot = self.snapshot(cid)
                if not internal:
                    snapshot['tabs'] = [tab for tab in snapshot['tabs'] if tab['kind'] != 'web']
                return snapshot
            if action == "open" and args.get("kind") == "terminal":
                return self.open_terminal(cid, args)
            tab = self.store.get(cid, args.get("tab_id"))
            terminal = self.terminals.get(tab.id)
            if not terminal:
                raise WorkbenchError("invalid_kind", "目标不是终端。")
            if action == "terminal_read":
                return {"ok": True, **terminal.read(args.get("cursor", 0), args.get("limit", 32768))}
            self.store.check_control(cid, tab.id)
            self.store.set_owner(cid, tab.id, "agent")
            if action == "close":
                return self.close_tab(cid, tab.id)
            if action == "terminal_input":
                terminal.write(str(args.get("text") or ""))
            elif action == "terminal_interrupt":
                terminal.write("\x03")
            elif action == "terminal_resize":
                terminal.resize(args.get("rows", 24), args.get("cols", 80))
            else:
                raise WorkbenchError("invalid_action", "操作与标签类型不匹配。")
            self.changed(cid)
            return {"ok": True}

    def close(self):
        with self.lock:
            for terminal in self.terminals.values():
                terminal.close()
            self.terminals.clear()


class DesktopFiles:
    methods = frozenset(['workspace.list', 'workspace.changes', 'workspace.diff', 'workspace.file_history', 'workspace.attach', 'workspace.attach_data', 'workspace.read_pasted_text', 'workspace.create', 'file.describe', 'file.open', 'file.save', 'file.save_copy',
                         'file.render', 'file.render_result', 'file.renderers', 'file.review_records', 'file.review_batch', 'file.review_image', 'file.install_renderer', 'file.preview', 'file.release_native'])

    def __init__(self, storage, config, jobs=None):
        self.storage, self.config = storage, config
        self.file_sessions = {}
        self.jobs = jobs

    def history_store(self):
        from core.turn_files import TurnFileStore
        return TurnFileStore(self.config.get_chat_history_dir())

    def attachment_root(self, cid):
        from core.turn_files import attachment_root
        self.workspace(cid)
        return attachment_root(self.config, cid)

    def dispatch(self, method, p):
        cid = str(p.get("conversation_id") or "")
        if method == 'file.release_native':
            from core.native_office_preview import release_native_preview
            release_native_preview(str(p.get('lease') or ''))
            return {'released': True}
        if method == "workspace.file_history":
            self.workspace(cid)
            return self.history_store().read(cid, str(p.get("id") or ""))
        if method == "file.install_renderer":
            self.workspace(cid)
            from core.libreoffice_component import install
            return self.jobs.submit("安装 LibreOffice", install)
        if method == 'file.renderers':
            from core.document_preview import OFFICE_FAMILIES
            from core.office_renderers import renderer_catalog
            path = self.preview_file(cid, p['path'])
            return renderer_catalog(OFFICE_FAMILIES.get(path.suffix.lower()))
        if method in {'file.review_records', 'file.review_batch', 'file.review_image'}:
            from core.document_review import read_reviews, review_batch, review_image
            root = self.workspace(cid)
            source = Path(p['path'])
            source = (root / source).resolve() if not source.is_absolute() else source.resolve()
            if method == 'file.review_records':
                return read_reviews(cid, source, fingerprint=p.get('fingerprint'), configuration=p.get('configuration'))
            if method == 'file.review_batch':
                batch = review_batch(cid, source, str(p.get('batch_id') or ''))
                log.info('document_review_batch_read session=%s batch=%s images=%s', cid, batch['id'], len(batch['images']))
                return batch
            image = review_image(cid, source, str(p.get('batch_id') or ''), str(p.get('sha256') or ''))
            return {'id': uuid.uuid4().hex, 'path': str(image), 'name': '检查时的页面.png', 'fingerprint': p['sha256'],
                'payload': {'kind': 'preview', 'preview_kind': 'image', 'read_only': True}}
        if method == "file.render":
            from core.document_preview import render_office_pdf, session_preview_root, preview_diagnostics
            from core.office_renderers import select_renderer
            from core.document_preview import OFFICE_FAMILIES
            from core.deliverable_editing import sha256_file
            path = self.preview_file(cid, p["path"])
            expected = str(p.get("fingerprint") or "")
            if path.suffix.lower() not in OFFICE_FAMILIES:
                raise ValueError("此文件不使用文档版式预览。")
            selected = select_renderer(OFFICE_FAMILIES[path.suffix.lower()], str(p.get('renderer') or 'auto'))
            def render(cancelled, progress):
                if expected and sha256_file(path) != expected:
                    raise ValueError("文件已变化，请刷新后再预览。")
                progress('正在用 ' + selected['name'] + ' 生成页面预览…')
                try:
                    preview, fingerprint = render_office_pdf(path, cancel=cancelled, renderer=selected['id'], root=session_preview_root(cid) / 'pdf',excel_options=p.get('excel_options'))
                except WorkbenchError as exc:
                    if cancelled.is_set():
                        from core.desktop_jobs import JobCancelled
                        raise JobCancelled(str(exc)) from exc
                    raise
                log.info("file_preview_completed session=%s version=%s", cid, fingerprint[:12])
                return {"kind": "office_preview", "conversation_id": cid, "path": str(path),
                        "preview_path": preview, "fingerprint": fingerprint, 'renderer': selected['id'],
                        'renderer_name': selected['name'], 'render_configuration': Path(preview).stem,'warnings':preview_diagnostics(path,preview)}
            return self.jobs.submit("生成文档预览", render)
        if method == "file.render_result":
            job = self.jobs.get(str(p["job_id"]))
            result = job.get("result") or {}
            if job["status"] != "completed" or result.get("kind") != "office_preview" or result.get("conversation_id") != cid:
                raise ValueError("文档预览尚未完成或不属于当前对话。")
            path = self.preview_file(cid, result["path"])
            return {"id": job["id"], "path": str(path), "name": path.name, "fingerprint": result["fingerprint"],
                    "payload": {"kind": "preview", "preview_kind": "pdf", "read_only": True, "preview_path": result["preview_path"],
                        'renderer': result.get('renderer'), 'renderer_name': result.get('renderer_name'), 'render_configuration': result.get('render_configuration'),'warnings':result.get('warnings',[])}}
        if method in {"workspace.changes", "workspace.diff"}:
            from core.workspace_changes import read_changes
            try:
                result = read_changes(self.workspace(cid), p["path"] if method == "workspace.diff" else None)
            except (WorkbenchError, OSError) as failure:
                log.warning("workspace_git_read_failed session=%s method=%s reason=%s", cid, method, getattr(failure, "code", type(failure).__name__))
                if isinstance(failure, OSError):
                    raise ValueError("无法读取变更文件，请重试。") from failure
                raise
            log.debug("workspace_git_read_completed session=%s method=%s files=%s", cid, method, len(result.get("files", [])))
            return result
        if method == "workspace.list":
            root, roots = self.workspace_paths(cid)
            if len(roots) > 1 and not p.get("path"):
                return {"root": str(root), "folder": "", "files": [
                    {"name": folder.name or str(folder), "path": str(folder), "directory": True,
                     "workspace_root": True, "unavailable": not folder.is_dir()} for folder in roots]}
            folder = self.checked_file(cid, p.get("path") or ".")
            root = next((item for item in roots if folder.is_relative_to(item)), root)
            if not folder.is_dir():
                log.warning('workspace_unavailable session=%s', cid)
                raise ValueError("工作目录暂时不可用：" + str(folder) + "。请恢复目录，或重新选择工作目录；已打开的内容仍保留。")
            result = []
            for entry in sorted(folder.iterdir(), key=lambda x: (not x.is_dir(), x.name.lower())):
                if entry.name.startswith("."):
                    continue
                try:
                    resolved = entry.resolve()
                    if not resolved.is_relative_to(root):
                        continue
                    result.append({"name": entry.name, "path": str(resolved), "relative": str(resolved.relative_to(root)), "directory": entry.is_dir(), "size": entry.stat().st_size})
                except OSError:
                    continue
                if len(result) >= 500:
                    break
            return {"root": str(root), "folder": str(folder), "files": result}
        if method == "workspace.read_pasted_text":
            target = Path(p["path"]).resolve()
            if target.parent != self.attachment_root(cid) or target.suffix.lower() != ".txt":
                raise ValueError("请选择当前对话的文本附件。")
            return target.read_bytes().decode("utf-8")
        if method == "workspace.attach_data":
            root = self.attachment_root(cid)
            name = str(p.get("name") or "粘贴图片.png")
            if name in {".", ".."} or any(char in name for char in '/\\\x00:'):
                raise ValueError("附件文件名无效，请重新粘贴或通过添加文件选择。")
            encoded = p.get("base64")
            maximum = 40 * 1024 * 1024
            if not isinstance(encoded, str) or not encoded or len(encoded) > ((maximum + 2) // 3) * 4:
                raise ValueError("粘贴附件为空或超过 40 MiB，请保存为文件后添加。")
            try:
                content = base64.b64decode(encoded, validate=True)
            except (ValueError, base64.binascii.Error) as exc:
                raise ValueError("粘贴附件内容无效，请重新复制后粘贴。") from exc
            if not content or len(content) > maximum:
                raise ValueError("粘贴附件为空或超过 40 MiB，请保存为文件后添加。")
            root.mkdir(parents=True, exist_ok=True)
            target = root / (uuid.uuid4().hex + "-" + name)
            log.info("attachment_save_start session=%s bytes=%s", cid, len(content))
            try:
                with target.open("xb") as dest:
                    dest.write(content)
                    dest.flush()
                    os.fsync(dest.fileno())
            except OSError:
                target.unlink(missing_ok=True)
                log.exception("attachment_save_failed session=%s", cid)
                raise
            log.info("attachment_save_completed session=%s bytes=%s", cid, len(content))
            return {"name": name, "path": str(target), "size": len(content)}
        if method == "workspace.attach":
            root = self.attachment_root(cid)
            root.mkdir(parents=True, exist_ok=True)
            sources = [Path(source_name).resolve() for source_name in p["paths"]]
            if any(not source.is_file() or source.stat().st_size > 50 * 1024 * 1024 for source in sources):
                raise ValueError("附件不存在或超过 50 MiB。")
            result = []
            created = []
            try:
                for source in sources:
                    target = root / (uuid.uuid4().hex[:8] + "-" + source.name)
                    with source.open("rb") as src, target.open("xb") as dest:
                        created.append(target)
                        shutil.copyfileobj(src, dest)
                        dest.flush()
                        os.fsync(dest.fileno())
                    result.append({"name": source.name, "path": str(target), "size": target.stat().st_size})
            except OSError as exc:
                for target in created:
                    try:
                        target.unlink(missing_ok=True)
                    except OSError:
                        log.warning("attachment_cleanup_failed session=%s", cid)
                log.warning("attachment_batch_failed session=%s cause=%s", cid, type(exc).__name__)
                raise ValueError("添加附件未完成，请确认所选文件仍可访问后重试。") from None
            log.info("attachment_batch_completed session=%s count=%s", cid, len(result))
            return result
        if method == "workspace.create":
            path = self.checked_file(cid, p.get("name") or "未命名.md")
            if path.suffix.lower() not in {".md", ".txt", ".html", ".json", ".csv"}:
                raise ValueError("请选择 Markdown、文本、HTML、JSON 或 CSV 文件。")
            with path.open("x", encoding="utf-8") as handle:
                handle.write(str(p.get("text") or ""))
                handle.flush()
                os.fsync(handle.fileno())
            self.storage.update_conversation_meta(cid, {"has_file_changes": True})
            log.info("workspace_file_created session=%s kind=%s bytes=%s", cid, path.suffix.lower(), path.stat().st_size)
            return self.dispatch("file.open", {"conversation_id": cid, "path": str(path)})
        if method == "file.describe":
            from core.deliverable_editing import sha256_file
            path = self.preview_file(cid, p["path"])
            return {"path": str(path), "fingerprint": sha256_file(path)}
        if method == "file.open":
            from core.deliverable_editing import create_edit_session, load_editor_payload, DeliverableEditError
            from core.deliverable_editing import sha256_file
            snapshot = Path(p["path"]).resolve()
            history_dir = self.config.get_chat_history_dir() if self.config else None
            snapshot_home = (Path(history_dir) / "attachments").resolve() if history_dir else None
            if snapshot_home and snapshot.parent.name == "tool-images" and snapshot.parent.parent.parent == snapshot_home and re.fullmatch(r"[a-f0-9]{64}\.(png|jpg|webp|gif)", snapshot.name):
                self.workspace(cid)  # Verify that the owning conversation still exists.
                if not snapshot.is_file() or sha256_file(snapshot) != snapshot.stem:
                    raise ValueError("工具图片快照已丢失或发生变化，无法可靠展示；请恢复原快照。")
                return {"id": uuid.uuid4().hex, "path": str(snapshot), "name": "已查看的图片" + snapshot.suffix,
                        "fingerprint": snapshot.stem, "payload": {"kind": "preview", "preview_kind": "image", "read_only": True}}
            path = self.preview_file(cid, p["path"])
            from core.file_capabilities import file_capability
            capability = file_capability(str(path))
            if capability and capability.office_family in {"word", "powerpoint"}:
                from core.deliverable_editing import sha256_file
                session_id = uuid.uuid4().hex
                recovery = bool(p.get("recover_draft") and capability.editable)
                if recovery:
                    # Old unsaved Word drafts remain exportable after inline editing retires.
                    session, report = create_edit_session(str(path))
                    if not report.allowed:
                        raise ValueError(report.message)
                    load_editor_payload(session)
                    session.metadata["recovery_only"] = True
                    self.file_sessions[session_id] = (cid, session)
                if path.suffix.lower() in {".docx", ".pptx"}:
                    from core.native_office_preview import prepare_native_preview
                    result = prepare_native_preview(path, cid)
                    result["id"] = session_id
                    result["payload"]["recovery_available"] = recovery
                    return result
                return {"id": session_id, "path": str(path), "name": path.name, "fingerprint": sha256_file(path),
                        "payload": {"kind": "preview", "preview_kind": "office", "office_family": capability.office_family,
                                    "read_only": True, "recovery_available": recovery}}
            if path.suffix.lower() == ".xls":
                from core.native_office_preview import prepare_native_preview
                return prepare_native_preview(path, cid)
            if capability and not capability.editable:
                from core.deliverable_editing import sha256_file
                payload = {"kind": "preview", "preview_kind": capability.preview_kind, "read_only": True}
                return {"id": uuid.uuid4().hex, "path": str(path), "name": path.name,
                        "fingerprint": sha256_file(path), "payload": payload}
            try:
                session, report = create_edit_session(str(path))
            except DeliverableEditError as exc:
                if (path.suffix.lower() != '.xlsx' or p.get('recover_draft')
                        or not exc.codes <= {'xlsx_macro', 'xlsx_protected', 'xlsx_unsupported_part'}):
                    raise
                from core.native_office_preview import prepare_native_preview
                result = prepare_native_preview(path, cid)
                result["payload"]["warnings"].insert(0, '已用只读方式打开。' + exc.message)
                return result
            if not report.allowed:
                raise ValueError(report.message)
            payload = load_editor_payload(session)
            from core.file_capabilities import editor_presentation
            payload.update(editor_presentation(str(path)))
            expected = str(p.get("expected_fingerprint") or "")
            # Preserve the original edit base across restart, so a recovered
            # draft cannot overwrite a file changed by another application.
            conflict = bool(expected and expected != session.initial_fingerprint)
            if expected:
                session.initial_fingerprint = expected
            session_id = uuid.uuid4().hex
            self.file_sessions[session_id] = (cid, session)
            if isinstance(payload.get("binary"), bytes):
                payload["binary"] = base64.b64encode(payload["binary"]).decode()
            return {"id": session_id, "path": str(path), "name": path.name, "fingerprint": session.initial_fingerprint, "payload": payload, "conflict": conflict}
        if method in {"file.save", "file.save_copy", "file.preview"}:
            from core.deliverable_editing import serialize_editor_payload, atomic_save_session, save_copy
            owner, session = self.file_sessions.get(p["id"], (None, None))
            if owner != cid or session is None:
                raise ValueError("编辑会话已失效，请保留内容并重新打开文件。")
            if session.metadata.get("recovery_only") and method != "file.save_copy":
                raise ValueError("Word 编辑已改为本机应用，请先将恢复草稿另存副本。")
            payload = p["payload"]
            if isinstance(payload, dict) and set(payload) == {"kind", "value"}:
                kind = payload["kind"]
                expected = "docx_review" if session.metadata.get("docx_review") else session.descriptor.kind
                if kind != expected:
                    raise ValueError("编辑器类型与文件不匹配。")
                payload = base64.b64decode(payload["value"], validate=True) if kind == "docx" else json.loads(payload["value"])
            data = serialize_editor_payload(session, payload)
            if method == "file.preview":
                from core.deliverable_editing import decode_text_bytes
                if session.descriptor.kind != "html":
                    raise ValueError("此文件不支持 HTML 草稿预览。")
                html, *_ = decode_text_bytes(data, session.encoding)
                log.info("html_preview_ready session=%s file_session=%s", cid, p["id"])
                return {"path": session.path, "payload": {"kind": "preview", "preview_kind": "html", "preview_html": html}}
            if method == "file.save_copy":
                destination = self.checked_file(cid, p["name"])
                save_copy(session, data, str(destination))
                log.info("file_copy_saved session=%s file_session=%s", cid, p["id"])
                return self.dispatch("file.open", {"conversation_id": cid, "path": str(destination)})
            result = atomic_save_session(session, data, event_logger=lambda event, **details: log.info("file_save session=%s file_session=%s stage=%s", cid, p["id"], event))
            return {"saved": True, "fingerprint": result.fingerprint, "path": result.path}
        raise ValueError("不支持的操作：" + method)

    def workspace(self, conversation_id):
        return self.workspace_paths(conversation_id)[0]

    def workspace_paths(self, conversation_id):
        record = self.storage.get_conversation_record(conversation_id)
        if not record:
            raise ValueError("对话不存在。")
        path = record["meta"].get("workspace_dir") or record["meta"].get("workspace_path")
        if not path:
            # Old chat-only histories have no project. Resolve their established
            # per-conversation workspace without rewriting any historical row.
            path = Path(self.config.get_chat_workspace_root()) / conversation_id
        primary = Path(path).resolve()
        return primary, [Path(p) for p in record["meta"].get("workspace_roots") or [primary]]

    @staticmethod
    def display_file_references(message, root, roots):
        from core.deliverable_preview import iter_local_file_references, normalize_workspace_file, DELIVERABLE_TYPES
        content = message.get("content") or ""
        if isinstance(content, list):
            content = "\n".join(part.get("text", "") for part in content if isinstance(part, dict) and part.get("type") in {"text", "output_text"})
        files = {}
        references = [reference for _, _, reference in iter_local_file_references(content)]
        # Deliverables explicitly presented by an engine need not be linked a second time in prose.
        for reference in (message.get("meta") or {}).get("presented_files") or ():
            if isinstance(reference, str):
                references.append(reference)
        for reference in references:
            path = normalize_workspace_file(reference, str(root), workspace_roots=roots)
            if not path:
                continue
            target = Path(path)
            key = os.path.normcase(path)
            if key not in files:
                kind, label, _icon = DELIVERABLE_TYPES[target.suffix.lower()]
                files[key] = {"path": path, "url": target.as_uri(), "name": target.relative_to(root).as_posix() if target.is_relative_to(root) else str(target),
                              "kind": kind, "label": label, "references": []}
            files[key]["references"].append(reference.strip("<>"))
        return list(files.values())

    def message_files(self, conversation_id, messages):
        """Annotate display copies only; provider history remains untouched."""
        root, roots = self.workspace_paths(conversation_id)
        projected = []
        history, history_error = None, ""
        run_files = {}
        if self.config:
            try:
                history = self.history_store()
                runs = {str((message.get("meta") or {}).get("turn_id") or (message.get("meta") or {}).get("ui_turn_id") or "") for message in messages}
                for item in history.list(conversation_id, runs):
                    run_files.setdefault(item["run_id"], []).append(item)
            except Exception:
                log.exception("turn_file_list_failed session=%s", conversation_id)
                history, history_error = None, "文件记录暂时无法读取，聊天内容已保留。"
        for message in messages:
            references = self.display_file_references(message, root, roots) if message.get("role") == "assistant" else []
            if history and message.get("role") == "assistant" and message.get("id"):
                try:
                    references = history.references(conversation_id, message["id"], references)
                except Exception:
                    log.exception("turn_file_references_failed session=%s", conversation_id)
                    history, history_error = None, "文件清单暂时无法保存或恢复，聊天内容已保留。"
            projected.append({**message, "file_references": references})
        for message in reversed(projected):
            run = str((message.get("meta") or {}).get("turn_id") or (message.get("meta") or {}).get("ui_turn_id") or "")
            if message.get("role") in {"assistant", "tool"} and run in run_files:
                message["turn_files"] = run_files.pop(run)
            if message.get("role") in {"assistant", "tool"} and history_error:
                message["file_history_error"], history_error = history_error, ""
        log.debug("message_file_references session=%s messages=%s files=%s", conversation_id, len(projected),
                  sum(len(message["file_references"]) for message in projected))
        return projected

    def preview_file(self, conversation_id, path):
        root = self.workspace(conversation_id)
        target = Path(path).expanduser()
        target = (root / target).resolve() if not target.is_absolute() else target.resolve()
        if self.config:
            own_uploads = self.attachment_root(conversation_id)
            if target.is_relative_to(own_uploads.parent.parent) and "uploads" in target.relative_to(own_uploads.parent.parent).parts and not target.is_relative_to(own_uploads):
                raise ValueError("附件不属于当前对话。")
        if not target.is_file():
            raise ValueError("文件不存在或已被移动，请恢复原文件后重新打开。")
        log.info("file_preview_open session=%s outside_workspace=%s", conversation_id, not target.is_relative_to(root))
        return target

    def checked_file(self, conversation_id, path):
        root, roots = self.workspace_paths(conversation_id)
        target = Path(path)
        target = (root / target).resolve() if not target.is_absolute() else target.resolve()
        data_dir = getattr(self.config, "data_dir", "")
        draft_base = (Path(data_dir) / "review-drafts").resolve() if data_dir else None
        draft_root = (draft_base / conversation_id).resolve() if draft_base else None
        if draft_root and draft_root.parent != draft_base:
            draft_root = None
        uploads = self.attachment_root(conversation_id) if self.config else None
        if not any(target.is_relative_to(folder) for folder in roots) and not (draft_root and target.is_relative_to(draft_root)) and not (uploads and target.is_relative_to(uploads)):
            raise ValueError("文件不属于当前工作目录，请先切换工作目录。")
        return target
