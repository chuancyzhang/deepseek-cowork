"""Project and history actions on the existing SQLite conversation ledger."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import copy
from contextlib import suppress
import hashlib
import json
from dataclasses import dataclass, field
from datetime import datetime
from math import ceil
import logging
import os
import re
from pathlib import Path
import threading
import time
import uuid

from core.conversation_integrity import canonical_ledger_messages_hash
from core.sidebar_projects import project_paths

log = logging.getLogger("desktop.conversations")
PREFERENCE_KEYS = frozenset({"selected_model_id", "selected_skill_names", "conversation_agent", "knowledge_refs",
    "conversation_refs", "mode", "reasoning_effort", "keep_audio_local",
    "clarify_mode_state", "pending_clarify_questions", "grill_round_count", "grill_cycle_count", "grill_execution_confirmed",
    "workflow_mode", "office_output_profile", "office_conversion_target", "office_source_files", "office_template_file"})


def _project_path(meta):
    if meta.get("team_space_required") or meta.get("workspace_source") == "team_space":
        return None
    return meta.get("workbench_project_path") or (None if meta.get("workspace_source") == "chat"
        else meta.get("workspace_dir") or meta.get("workspace_path"))


def _workbench_chat(meta, *, include_designs=False):
    return not (meta.get("archived") or (meta.get("creation_session") and not include_designs) or meta.get("team_space_required")
                or meta.get("workspace_source") == "team_space"
                or meta.get("sidebar_visibility") in ("schedule_only", "workspace_only"))


def _app_id(params):
    value = params.get("workbench_app_id")
    if not isinstance(value, str) or not re.fullmatch(r"[a-zA-Z0-9._-]{1,128}", value):
        raise ValueError("请选择有效的应用。")
    return value


def _independent_chat(meta, cid, app_id, legacy_id):
    # Older app versions only recorded the last independent chat in the library.
    owner = meta.get("workbench_app_id")
    return (_workbench_chat(meta) and meta.get("workspace_source") == "chat" and not _project_path(meta)
            and (owner == app_id if owner else cid == legacy_id))


class ConversationActions:
    methods = frozenset({"project.list", "project.save", "project.edit", "project.folder", "project.archive", "project.restore", "conversation.search",
        "conversation.pin", "conversation.restore", "conversation.delete", "conversation.preferences", "conversation.export",
        "conversation.links", "conversation.copy", "conversation.side_context",
        "conversation.reference", "conversation.branch", "conversation.side_open", "conversation.side_list", "conversation.location", "conversation.scope_list", "conversation.move_to_project", "history.prepare", "history.edit", "history.delete", "history.undo",
        "agent.list", "agent.get", "agent.send", "agent.stop", "agent.resume", "conversation.workspace", "task.inspect", "task.output", "task.context", "visualization.get", "visualization.state"})

    def __init__(self, service):
        self.service = service
        self.storage, self.store, self.config = service.storage, service.store, service.config
        self._search_lock = threading.Lock()
        self._search_stop = threading.Event()
        self._search_worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="sidebar-search")
        self._search_index = None

    def close(self):
        with self._search_lock:
            self._search_stop.set()
        self._search_worker.shutdown(wait=True, cancel_futures=True)

    def _prepare_search(self, *, retry):
        with self._search_lock:
            if self._search_stop.is_set():
                raise RuntimeError("后台正在关闭，请重新打开应用后搜索。")
            task = self._search_index
            if task is None or (retry and task.done() and task.exception() is not None):
                log.info("sidebar_search_prepare_started retry=%s", task is not None)
                task = self._search_worker.submit(self.storage.prepare_sidebar_search, self._search_stop.is_set)
                self._search_index = task
            return task

    def subagent_control(self, session_id, operation, **data):
        return self.service.request_agent({**data, "action": "subagent_control", "session_id": session_id,
                                           "operation": operation}).get("result")

    def child_control(self, cid, operation, *, parent_events=None, **data):
        from core.runtime.children import PREFIX, children, control
        if str(data.get("agent_id", "")).startswith(PREFIX):
            self.record(cid)
            return control(self.service, cid, operation, **data)
        result = self.service.state.engines.stored_agents(self.storage, self).request(cid, operation, **data)
        if operation == "list":
            if parent_events is None:
                run = self.store.latest_run(cid)
                events = self.service.state.runtime_journal.read_events(cid, run["id"]) if run else []
            else:
                run, events = parent_events
            result.extend(page["summary"] for page in children(run, events).values())
        return result

    def task_snapshot(self, cid, run_id=None):
        from core.conversation_render import build_conversation_render_items
        record = self.record(cid)
        run = self.store.get_run(run_id) if run_id else self.store.latest_run(cid)
        if run and run['conversation_id'] != cid:
            raise ValueError('任务不属于当前对话。')
        payload = json.loads(run['payload']) if run else {}
        journal = self.service.state.runtime_journal
        events = journal.read_events(cid, run['id']) if run and journal.get_run(cid, run['id']) else []
        messages = self.storage.get_messages(cid)
        if run_id or run:
            identities = {x for x in (run_id, run['id'] if run else None, payload.get('turn_id')) if x}
            messages = [message for message in messages if identities & {
                (message.get('meta') or {}).get('request_id'), (message.get('meta') or {}).get('turn_id'),
                (message.get('meta') or {}).get('ui_turn_id')}]
        calls = {}
        for group in build_conversation_render_items(messages):
            for item in group.get('tool_calls', []):
                meta, result = item.get('meta') or {}, item.get('result_obj')
                has_result = any(message.get('role') == 'tool' and message.get('tool_call_id') == item['id']
                                 for message in group.get('messages', []))
                failure = result.get('error') if isinstance(result, dict) else None
                status = (result.get('status') if isinstance(result, dict) else None) or ('failed' if failure else 'completed' if has_result else 'unknown')
                calls[item['id']] = {'id': item['id'], 'name': item['name'], 'arguments': item['args'],
                    'result': result if result is not None else item['result'] if has_result else None,
                    'status': status, 'error': result.get('error') if isinstance(result, dict) else None,
                    'elapsed_ms': meta['duration'] * 1000 if isinstance(meta.get('duration'), (int, float)) else None,
                    'started_at': meta.get('start_time')}
        for event in events:
            value = event.get('payload') or event
            data = value.get('data') or {}
            if value.get('type') == 'observability' and data.get('type') == 'parallel_tool_subcall':
                identity = data['tool_call_id']
                item = calls.setdefault(identity, {'id': identity, 'name': 'parallel_tools', 'arguments': {}, 'result': None, 'status': 'unknown'})
                item.setdefault('subcall_progress', {})[data['index']] = data
                continue
            if value.get('type') not in {'tool_call', 'tool_result'}:
                continue
            identity = data.get('id') or data.get('tool_call_id')
            if not identity:
                continue
            item = calls.setdefault(identity, {'id': identity, 'name': '', 'arguments': {}, 'result': None, 'status': 'unknown'})
            function = data.get('function') or {}
            item['name'] = function.get('name') or data.get('name') or item['name'] or '工具调用'
            if value['type'] == 'tool_call':
                arguments = function.get('arguments', data.get('arguments', data.get('args', {})))
                if isinstance(arguments, str):
                    try:
                        arguments = json.loads(arguments)
                    except ValueError:
                        pass
                item['arguments'] = arguments
                item['started_at'] = data.get('start_time') or event.get('created_at')
                if item['result'] is None:
                    item['status'] = 'running' if run and run['status'] in {'queued', 'running', 'stopping'} else 'unknown'
            else:
                result = data.get('result_obj') if data.get('result_obj') is not None else data.get('result', '')
                item['result'] = result
                item['error'] = data.get('error') or (result.get('error') if isinstance(result, dict) else None)
                failed = item['error'] or (data.get('meta') or {}).get('failed')
                item['status'] = (result.get('status') if isinstance(result, dict) else None) or ('failed' if failed else 'completed')
                duration = data.get('duration')
                if isinstance(duration, (int, float)):
                    item['elapsed_ms'] = duration * 1000
        # Waiting is bookkeeping for an existing execution, never another execution row.
        for identity, item in list(calls.items()):
            arguments = item.get('arguments')
            if item['name'] != 'wait_tool' or not isinstance(arguments, dict) or not run:
                continue
            target = journal.get_tool(cid, str(arguments.get('task_id') or ''))
            if not isinstance(target, dict) or target.get('run_id') != run['id']:
                continue
            original = calls.get(target.get('tool_call_id'))
            if original is not None:
                original.setdefault('waits', []).append(item)
                calls.pop(identity)
        def context(preferences, submission=None):
            submission = submission or {}
            return {'workspace': submission.get('workspace_dir') or str(self.service.workspace(cid)),
                'model': submission.get('model_id') or preferences.get('selected_model_id') or self.config.get_selected_model_id(),
                'skills': submission.get('skills', preferences.get('selected_skill_names', [])),
                **{key: preferences.get(key) for key in ('mode', 'conversation_agent', 'knowledge_refs', 'conversation_refs',
                    'workflow_mode', 'office_output_profile', 'reasoning_effort')}}
        result = {'run': self.service.public_run(run), 'calls': list(calls.values()),
            'agents': self.child_control(cid, 'list', parent_events=(run, events)), 'current_context': context(record['meta']),
            'submitted_context': context(payload.get('preferences') or {}, payload) if run else None}
        log.debug('task_inspected session=%s run=%s calls=%s agents=%s', cid, run['id'] if run else '', len(calls), len(result['agents']))
        return result

    def idle(self, cid):
        if any(run["conversation_id"] == cid for run in self.store.active_runs()):
            raise ValueError("请先停止当前任务并等待保存完成，再修改历史。")
        if any(agent.get("status") in {"running", "queued", "stopping"} for agent in self.storage.list_agents(cid)):
            raise ValueError("子任务仍在运行，请先停止子任务并等待保存完成。")

    def record(self, cid):
        record = self.storage.get_conversation_record(cid)
        if not record:
            raise ValueError("对话不存在。")
        return record

    def snapshot(self, cid):
        record = self.record(cid)
        return {"session_id": cid, "title": record["title"], "captured_at": datetime.now().astimezone(),
            "messages": self.storage.get_messages(cid), "timeline": record["meta"].get("ui_timeline_v1", []),
            "running": any(run["conversation_id"] == cid for run in self.store.active_runs())}

    def side_list(self, owner):
        with self.storage._connect() as db:
            rows = db.execute("""SELECT id,title,meta FROM conversations
                WHERE json_extract(meta,'$.owner_conversation_id')=?
                AND NOT COALESCE(json_extract(meta,'$.archived'),0) ORDER BY updated_at DESC""", (owner,))
            return [{"id": row["id"], "title": row["title"]} for row in rows]

    def side_history(self, owner_id, source_id, params):
        from core.conversation_actions import answer_boundary
        from core.context_storage import _personal_chats
        with self.storage._connect() as db:
            chats = _personal_chats(db, [owner_id, source_id], linkable=owner_id != source_id)
        if any(i not in chats or chats[i]["archived"] or chats[i]["owner"] for i in (owner_id, source_id)):
            raise ValueError("请选择可用的个人主聊天。")
        source = self.record(source_id)
        if self.service.workspace(source_id) != self.service.workspace(owner_id):
            raise ValueError("请选择同一工作区内可用的来源对话。")
        history = self.storage.get_messages(source_id)
        latest = self.store.latest_run(source_id)
        answer = params.get("message_id")
        if latest and latest["status"] != "completed" and (
            not answer or latest["status"] in {"queued", "running", "stopping"}
        ):
            start = json.loads(latest["payload"]).get("message_id")
            boundary = next((i for i, m in enumerate(history) if m["id"] == start), len(history))
            history = history[:boundary]
        answer = answer or next((m["id"] for m in reversed(history)
            if m["role"] == "assistant" and m.get("content") and not m.get("tool_calls")), None)
        if not answer:
            raise ValueError("来源还没有完整回答。可清除来源，从空白上下文开始。")
        end = answer_boundary(history, answer)
        partial = bool(latest and latest["status"] in ("failed", "stopped", "interrupted") and
                       any(m["id"] == latest["message_id"] for m in history[:end]))
        return source, history[:end], answer, partial

    def side_context(self, cid, params):
        from core.chat_links import questions
        if params.get("source_id"):
            source, history, answer, partial = self.side_history(cid, params["source_id"], params)
            info = {"message_id": answer, "title": source["title"], "partial": partial}
        else:
            meta = self.record(cid)["meta"]
            info = meta.get("side_snapshot")
            if not info or not meta.get("owner_conversation_id"):
                raise ValueError("这个侧聊没有带入对话背景。")
            history = self.storage.get_messages(cid)[:info["count"]]
        turns = questions(history)
        if "index" in params:
            index = int(params["index"])
            if not 0 <= index < len(turns):
                raise ValueError("未找到指定轮次的记录。")
            return turns[index]
        return {**info, "turn": len(turns), "questions": [t["question"][:160] for t in turns]}

    def open_side(self, owner_id, params):
        from core.conversation_actions import clone_branch, retain_branch_text_history
        owner = self.record(owner_id)["meta"]
        if owner.get("team_space_required") or owner.get("archived") or owner.get("owner_conversation_id"):
            raise ValueError("请从可用的个人主对话打开侧边聊天。")
        draft = uuid.UUID(params["draft_id"]).hex
        existing = self.storage.get_conversation_record(draft)
        if existing:
            if existing["meta"].get("owner_conversation_id") != owner_id or existing["meta"].get("archived"):
                raise ValueError("这个侧边聊天已移动或删除。")
            return {"id": draft}
        source_id = params.get("source_id")
        messages, meta = [], {}
        if source_id:
            from core.chat_links import questions
            source, history, answer, partial = self.side_history(owner_id, source_id, params)
            messages, meta = clone_branch(history, source["meta"], draft, source_id, source["title"], answer)
            retain_branch_text_history(messages)
            meta["side_snapshot"] = {"title": source["title"], "message_id": answer, "partial": partial,
                "captured_at": int(time.time()), "count": len(messages), "excerpt": str(messages[-1].get("content") or "")[:400],
                "turn": len(questions(messages))}
        for key in ("workspace_dir", "workspace_path", "workspace_roots", "workspace_source", "selected_model_id", "selected_skill_names"):
            if key in owner:
                meta[key] = copy.deepcopy(owner[key])
        meta.setdefault("workspace_dir", str(self.service.workspace(owner_id)))
        meta.update(owner_conversation_id=owner_id, sidebar_visibility="workspace_only", desktop=True)
        self.storage.create_branch_conversation(draft, messages, title=str(params.get("title") or "侧边聊天")[:60], meta=meta)
        self.service.communication.bind(owner_id)
        log.info("side_conversation_created owner=%s session=%s source=%s", owner_id, draft, source_id)
        self.service.publish({"event":"conversation_changed","conversation_id":owner_id})
        return {"id": draft}

    def family_visibility(self, cid, action):
        with self.service.lock, self.storage._connect() as db:
            db.execute("BEGIN IMMEDIATE")
            rows = db.execute("""SELECT id,meta FROM conversations WHERE id=? OR
                json_extract(meta,'$.owner_conversation_id')=?""", (cid, cid)).fetchall()
            if not any(row["id"] == cid for row in rows):
                raise ValueError("对话不存在。")
            for row in rows:
                meta = json.loads(row["meta"])
                child = row["id"] != cid
                if action == "restore":
                    if child and meta.get("hidden_with_owner") != cid:
                        continue
                    meta.pop("hidden_with_owner", None)
                    meta.update(archived=False, deleted_at=None)
                else:
                    if child and meta.get("archived") and not meta.get("hidden_with_owner"):
                        continue
                    self.idle(row["id"])
                    meta["archived"] = True
                    if child:
                        meta["hidden_with_owner"] = cid
                    if action == "delete":
                        meta["deleted_at"] = int(time.time())
                db.execute("UPDATE conversations SET meta=? WHERE id=?", (json.dumps(meta, ensure_ascii=False),row["id"]))
        if action != "restore":
            self.service.communication.detach(cid)
        self.service.publish({"event":"conversation_list_changed","conversation_id":cid})
        return {"saved":True,"meta":self.storage.get_conversation_meta(cid)}

    def guard(self, cid):
        self.idle(cid)
        record = self.record(cid)
        messages = self.storage.get_messages(cid)
        return record, messages, {"hash": canonical_ledger_messages_hash(messages),
            "revision": int(record["meta"].get("history_save_revision") or 0)}

    @staticmethod
    def selected_roots(params, primary):
        if "workspace_roots" not in params:
            return None
        roots = []
        for item in params["workspace_roots"]:
            folder = Path(item).expanduser().resolve()
            if not folder.is_dir():
                raise ValueError(f"工作目录不存在或不可用：{item}")
            if folder not in roots:
                roots.append(folder)
        if not roots:
            roots.append(primary)
        if primary not in roots:
            raise ValueError("请选择列表中的主文件夹。")
        return [str(folder) for folder in roots]

    def save_project(self, params):
        name = params.get("name")
        with self.service.lock:
            managed = not params.get("path")
            if managed:
                from core.desktop_reviews import safe_filename
                try:
                    name = safe_filename(name)
                except ValueError as failure:
                    raise ValueError("请输入可用作文件夹名称的项目名称。") from failure
                root = Path(self.config.get_project_workspace_root()) / name
                root.parent.mkdir(parents=True, exist_ok=True)
                try:
                    root.mkdir()
                except FileExistsError as failure:
                    raise ValueError("默认位置已有同名文件夹，请改名或关联该文件夹。") from failure
            else:
                root = Path(params["path"]).expanduser().resolve()
                if not root.is_dir():
                    raise ValueError(f"工作目录不存在或不可用：{params['path']}")
            try:
                if not managed and "workspace_roots" in params and any(Path(p["path"]) == root for p in self.config.get_projects()):
                    raise ValueError("此主文件夹已关联项目。请编辑已有项目，或选择其他主文件夹。")
                project = self.config.upsert_project(str(root), name=name, pinned=params.get("pinned"), strict=True,
                    workspace_roots=self.selected_roots(params, root))
            except Exception as failure:
                log.warning("project_save_failed managed_directory=%s reason=%s", managed, type(failure).__name__)
                if managed:
                    with suppress(OSError):
                        root.rmdir()
                raise
            log.info("project_saved managed_directory=%s roots=%s", managed, len(project.get("workspace_roots", [root])))
            return project

    def edit_project(self, params):
        log.info("project_edit_requested")
        try:
            with self.service.lock:
                projects = self.config.get_projects()
                source, path, name = (params.get(key) for key in ("original_path", "path", "name"))
                if not all(isinstance(value, str) and value.strip() for value in (source, path, name)):
                    raise ValueError("请输入项目名称并选择工作目录。")
                name = name.strip()
                key = self.config._project_key
                project = self.service.sidebar.find_project(source, projects=projects)
                current_roots = (project or {}).get("workspace_roots") or [(project or {}).get("path")]
                same_folders = project and key(path) == key(project["path"]) and params.get("workspace_roots") == current_roots
                selected = current_roots if same_folders else self.selected_roots(params, Path(path).expanduser().resolve())
                roots = selected or (current_roots if project and key(path) == key(project["path"]) else [path])
                if project and roots == current_roots and key(path) == key(project["path"]) and name == project["name"]:
                    log.info("project_edit_already_saved")
                    return projects
                if (not project or key(source) != key(project["path"])
                        or params.get("original_name", project["name"]) != project["name"]
                        or params.get("original_roots", current_roots) != current_roots):
                    raise ValueError("项目已变化，请重新打开编辑窗口。")
                if len(name) > 60 and name != project["name"]:
                    raise ValueError("请输入 1 至 60 个字符的项目名称。")
                old_path = project["path"]
                next_path = old_path
                if key(path) != key(old_path):
                    folder = Path(path).expanduser().resolve()
                    if not folder.is_dir():
                        raise ValueError("工作目录不存在，请选择现有文件夹。")
                    next_path = str(folder)
                moved = key(old_path) != key(next_path)
                if moved:
                    own_paths = {key(folder) for folder in project_paths(project)}
                    if key(next_path) not in own_paths and self.service.sidebar.find_project(
                            next_path, projects=projects, include_archived_chats=True):
                        raise ValueError("此目录已关联其他项目，请选择另一个文件夹。")
                    previous = project.setdefault("previous_paths", [])
                    if key(old_path) not in {key(folder) for folder in previous}:
                        previous.append(old_path)
                if project not in projects:
                    project["inferred_path"] = old_path
                    projects.append(project)
                project["workspace_roots"] = roots
                project.update(name=name, path=next_path, updated_at=int(time.time()))
                self.config.set_projects(projects, strict=True)
                log.info("project_edit_saved directory_changed=%s", moved)
                return self.config.get_projects()
        except Exception as failure:
            log.warning("project_edit_failed error_type=%s", type(failure).__name__)
            raise

    def project_folder(self, path):
        log.info("project_folder_requested")
        try:
            with self.service.lock:
                project = self.service.sidebar.find_project(path) if isinstance(path, str) else None
                if not project:
                    raise ValueError("项目已不在侧栏，请刷新后重试。")
                folder = Path(project["path"])
                if not folder.is_dir():
                    raise ValueError("项目目录不可用，请恢复目录或在「编辑项目」中更换工作目录。")
                log.info("project_folder_resolved")
                return {"path": str(folder)}
        except Exception as failure:
            log.warning("project_folder_failed error_type=%s", type(failure).__name__)
            raise

    def scope_list(self, p):
        project = self.service.sidebar.find_project(p["project_path"]) if p.get("project_path") else None
        if p.get("project_path") and (not project or project.get("archived") or project.get("hidden")):
            raise ValueError("请先恢复或重新选择项目。")
        key = self.config._project_key
        if project:
            paths = {key(path) for path in (project_paths(project) if p.get("include_previous") else [project["path"]])}
        else:
            app_id = _app_id(p)
        rows = []
        for row in self.storage.list_conversation_summaries(sidebar_only=True):
            meta = row["meta"]
            if project:
                path = _project_path(meta)
                if not path or key(path) not in paths or not _workbench_chat(meta, include_designs=p.get("include_designs") is True):
                    continue
            elif not _independent_chat(meta, row["id"], app_id, p.get("legacy_id")):
                continue
            rows.append(row)
        return [row for row in self.store.summarize_conversations(rows)
                if row["has_content"] or p.get("include_empty")]

    def move_to_project(self, p):
        ids = p.get("conversation_ids")
        if not isinstance(ids, list) or not ids or not all(isinstance(cid, str) and cid for cid in ids):
            raise ValueError("请选择要移入的对话。")
        ids = list(dict.fromkeys(ids))
        app_id = _app_id(p)
        log.info("app_chat_move_start app=%s count=%d", app_id, len(ids))
        with self.service.lock:
            project = self.service.sidebar.find_project(p.get("project_path")) if p.get("project_path") else None
            if not project or project.get("archived") or project.get("hidden"):
                raise ValueError("请选择可用的项目。")
            for cid in ids:
                self.idle(cid)
            with self.storage._connect() as db:
                db.execute("BEGIN IMMEDIATE")
                for cid in ids:
                    row = db.execute("SELECT meta FROM conversations WHERE id=?", (cid,)).fetchone()
                    if not row or not _independent_chat(json.loads(row["meta"]), cid, app_id, p.get("legacy_id")):
                        raise ValueError("对话归属已变化，本次未移动任何对话。请重新选择。")
                    # Change membership only. Paths, drafts and historical file references stay valid.
                    db.execute("""UPDATE conversations SET meta=json_set(meta,'$.workbench_project_path',?,
                                  '$.workbench_app_id',?) WHERE id=?""", (project["path"], app_id, cid))
        log.info("app_chat_move_complete app=%s count=%d", app_id, len(ids))
        self.service.publish({"event": "conversation_list_changed"})
        return {"moved": len(ids)}

    def dispatch(self, method, p):
        if method == "conversation.scope_list":
            return self.scope_list(p)
        if method == "conversation.move_to_project":
            try:
                return self.move_to_project(p)
            except Exception as exc:
                log.warning("app_chat_move_failed error=%s", type(exc).__name__)
                raise
        cid = str(p.get("conversation_id") or "")
        if method == "conversation.links":
            from core.chat_links import chat_links
            return chat_links(self.service, p)
        if method == "conversation.copy":
            from core.chat_links import chat_copy
            return chat_copy(self.service, cid, p["kind"])
        if method == "conversation.side_context":
            return self.side_context(cid, p)
        if method == "conversation.side_list":
            return self.side_list(cid)
        if method == "conversation.location":
            if p.get("chat_link"):
                from core.chat_links import targets
                if cid not in targets(self.storage, [cid]):
                    raise ValueError("聊天已删除或不可访问。")
            source = p.get("history_source")
            if source:
                # Check the exact text before leaving the user's current view.
                # A rename or a later message need not invalidate a citation.
                entry = self.storage.read_chat_history(cid, cid, source["message_id"], length=1, radius=0)
                if entry["history_source"]["digest"] != source.get("digest"):
                    raise ValueError("引用的原消息已经修改，请重新查找。")
            chat = self.record(cid)
            meta = chat["meta"]
            result = {"title":chat["title"], "owner_conversation_id":meta.get("owner_conversation_id"), "archived":bool(meta.get("archived"))}
            path = _project_path(meta)
            result.update(independent=bool(_workbench_chat(meta) and not path and meta.get("workspace_source") == "chat"),
                          workbench_app_id=meta.get("workbench_app_id"))
            if meta.get("creation_session"):
                # Only host navigation uses these fields. Never treat design workspaces as app chats.
                result["creation_session"] = True
                result["design_project"] = path
            if p.get("project_path"):
                result["in_project"] = bool(path and _workbench_chat(meta)
                    and self.config._project_key(path) == self.config._project_key(p["project_path"]))
            return result
        if method == "conversation.side_open":
            with self.service.lock:
                return self.open_side(cid,p)
        if method in {"conversation.restore","conversation.delete"}:
            return self.family_visibility(cid, method.split(".")[1])
        if method == "conversation.workspace":
            with self.service.lock:
                self.idle(cid)
                if self.record(cid)["meta"].get("team_space_required"):
                    raise ValueError("团队项目对话使用独立工作目录，不能改为个人项目目录。")
                if len(self.record(cid)["meta"].get("workspace_roots", [])) > 1:
                    raise ValueError("此聊天使用创建时的工作区文件夹。请在项目中编辑后新建聊天。")
                root = Path(p["path"]).expanduser().resolve()
                if not root.is_dir():
                    raise ValueError("工作目录不存在，请选择现有目录。")
                self.storage.update_conversation_meta(cid, {"workspace_dir": str(root), "workspace_path": str(root), "workspace_source": "project"})
                self.service.publish({"event": "conversation_changed", "conversation_id": cid})
                log.info('workspace_selected session=%s', cid)
                return {"saved": True, "meta": self.storage.get_conversation_meta(cid)}
        if method in {"visualization.get", "visualization.state"}:
            from core.inline_visualization import build_visualization_document, is_visualize_enabled_context, sha256_file, validate_visualization_fragment
            if not cid:
                raise ValueError("可视化缺少会话上下文，无法读取已保存内容。")
            self.record(cid)
            artifact = self.storage.get_inline_visualization(cid, str(p.get("file") or ""))
            if not artifact:
                raise ValueError("这份可视化不属于当前对话，或尚未发布完成。")
            if sha256_file(artifact["path"]) != artifact["sha256"]:
                raise ValueError("可视化文件已变化，请重新生成或发布，原交互状态仍保留。")
            read_only = not is_visualize_enabled_context({"skill_manager": self.service.state.skill_catalog.snapshot().manager})
            if method == "visualization.state":
                if read_only:
                    raise ValueError("Visualize 已停用，历史可视化保持只读，原交互状态仍保留。")
                if p.get("sha256") != artifact["sha256"] or not isinstance(p.get("state"), dict):
                    raise ValueError("可视化版本或交互状态无效，尚未覆盖已保存内容。")
                self.storage.save_inline_visualization_state(cid, artifact["file"], artifact["sha256"], p["state"])
                log.info("visualization_state_saved conversation=%s file=%s", cid, artifact["file"])
                return {"saved": True}
            content = validate_visualization_fragment(artifact["path"], artifact["origins"])
            state = self.storage.get_inline_visualization_state(cid, artifact["file"], artifact["sha256"])
            log.info("visualization_loaded conversation=%s file=%s read_only=%s", cid, artifact["file"], read_only)
            return {"title": artifact["title"], "sha256": artifact["sha256"], "read_only": read_only,
                    **build_visualization_document(content["fragment"], state, read_only=read_only, origins=content["origins"],
                                                    theme_css=str(p.get("theme_css") or ""), frame_only=True)}
        if method == "project.list":
            return self.config.get_projects()
        if method == "project.save":
            return self.save_project(p)
        if method == "project.edit":
            return self.edit_project(p)
        if method == "project.folder":
            return self.project_folder(p.get("path"))
        if method in {"project.archive", "project.restore"}:
            with self.service.lock:
                action = self.config.archive_project if method.endswith("archive") else self.config.restore_project
                saved = action(p["path"])
                log.info("project_visibility_changed action=%s path=%s saved=%s", method, p["path"], saved)
                return {"saved": saved}
        if method == "conversation.search":
            query = str(p.get("query") or "")
            if query.strip():
                deferred = p.get("defer_index") is True
                preparation = self._prepare_search(retry=not deferred or p.get("retry_index") is True)
                if deferred and not preparation.done():
                    return {"status": "preparing"}
                preparation.result()
            identities = self.storage.search_conversations(query, limit=min(200, int(p.get("limit", 50))))
            matched_paths = {self.config._project_key(folder) for project in self.config.get_projects()
                             if query.casefold() in project["name"].casefold() for folder in project_paths(project)}
            if matched_paths:
                for record in self.storage.list_conversation_summaries():
                    meta = record["meta"]
                    path = _project_path(meta)
                    if path and self.config._project_key(path) in matched_paths:
                        identities.append(record["id"])
            records = self.storage.list_conversation_summaries(conversation_ids=identities)
            order = {cid: idx for idx, cid in enumerate(dict.fromkeys(identities))}
            records.sort(key=lambda row: (row["meta"].get("sidebar_visibility") == "schedule_only", order[row["id"]]))
            return self.store.summarize_conversations(records[:min(200, max(1, int(p.get("limit", 50))))])
        if method in {"conversation.pin", "conversation.preferences"}:
            with self.service.lock:
                record = self.record(cid)
                if method == "conversation.pin":
                    patch = {"pinned": bool(p.get("pinned"))}
                    if patch["pinned"] and record["meta"].get("sidebar_visibility") == "schedule_only":
                        patch["sidebar_visibility"] = "visible"
                else:
                    patch = {key: copy.deepcopy(value) for key, value in p.get("value", {}).items() if key in PREFERENCE_KEYS}
                    if "append_knowledge_refs" in p:
                        additions = p["append_knowledge_refs"]
                        if not isinstance(additions, list) or any(not isinstance(ref, dict) for ref in additions):
                            raise ValueError("请选择可引用的资料。")
                        refs = list(record["meta"].get("knowledge_refs") or [])
                        for ref in additions:
                            if ref not in refs:
                                refs.append(copy.deepcopy(ref))
                        patch["knowledge_refs"] = refs
                    if "mode" in patch:
                        from core.mode_plugins import require_mode
                        from core.clarify_mode import normalize_run_mode
                        if patch["mode"] not in {"execution", "grilling"}:
                            raise ValueError("请选择有效的运行模式。")
                        if record["meta"].get("creation_session") and patch["mode"] != "execution":
                            raise ValueError("请退出创造模式后，在原对话中使用拷问模式。")
                        require_mode(self.config, normalize_run_mode(patch["mode"]))
                self.storage.update_conversation_meta(cid, patch)
                if method == "conversation.preferences":
                    log.info("preferences_saved session=%s keys=%s", cid, sorted(patch))
                if method == "conversation.pin":
                    log.info("conversation_pin_saved session=%s pinned=%s", cid, patch["pinned"])
                self.service.publish({"event": "conversation_list_changed" if method == "conversation.pin" else "conversation_changed",
                                      "conversation_id": cid})
                return {"saved": True, "meta": self.storage.get_conversation_meta(cid)}
        if method == "conversation.export":
            from core.chat_log_export import iter_conversation_export, chat_log_filename
            snapshot = self.snapshot(cid)
            return {"name": chat_log_filename(snapshot["title"], snapshot["captured_at"]), "text": "".join(iter_conversation_export(snapshot))}
        if method == "conversation.reference":
            from core.conversation_actions import write_reference_snapshot
            if cid == p["source_id"]:
                raise ValueError("请选择另一段对话作为参考。")
            self.record(cid)
            return write_reference_snapshot(self.snapshot(p["source_id"]), self.service.workspace(cid))
        if method == "conversation.branch":
            from core.conversation_actions import clone_branch, retain_branch_text_history
            with self.service.lock:
                source = self.record(cid)
                target = uuid.uuid4().hex
                messages, meta = clone_branch(self.storage.get_messages(cid), source["meta"], target, cid, source["title"], p["message_id"])
                # A personal fork gets an independent workspace. Files remain
                # provenance until explicitly copied by the user.
                if source["meta"].get("team_space_required"):
                    raise ValueError("团队空间对话需在原空间内创建分支，不能复制到个人会话。")
                retain_branch_text_history(messages)
                root = Path(self.config.get_chat_workspace_root()) / target
                root.mkdir(parents=True, exist_ok=True)
                meta.pop("workspace_roots", None)
                meta.update(workspace_dir=str(root), workspace_path=str(root), workspace_source="chat")
                self.storage.create_branch_conversation(target, messages, title=str(p.get("title") or (source["title"] or "新对话") + " · 分支"), meta=meta)
                return self.service.conversation(target)
        if method == "history.prepare":
            with self.service.lock:
                _record, messages, guard = self.guard(cid)
                index = next((index for index, message in enumerate(messages) if message["id"] == p["message_id"]), -1)
                if index < 0:
                    raise ValueError("找不到这条消息，请重新打开对话。")
                from core.conversation_actions import regeneration_source
                source = regeneration_source(messages, p["message_id"]) if messages[index]["role"] == "assistant" else messages[index]
                if (source.get("meta") or {}).get("communication"):
                    raise ValueError("协作消息不能作为用户提问修改或重新生成。请直接发送新要求。")
                return {**guard, "message": messages[index], "downstream": len(messages) - index - 1,
                        "source_user": source, "rewrite_message_id": source["id"],
                        "downstream_users": sum(m["role"] == "user" and not (m.get("meta") or {}).get("communication")
                                                for m in messages[index + 1:])}
        if method in {"history.edit", "history.delete"}:
            record, messages, guard = self.guard(cid)
            if guard != p.get("guard"):
                raise ValueError("对话已发生变化，请重新核对修改范围。当前编辑内容仍保留。")
            index = next((index for index, message in enumerate(messages) if message["id"] == p["message_id"]), -1)
            if index < 0 or messages[index]["role"] != "user" or any(
                    (messages[index].get("meta") or {}).get(k) for k in ("hidden", "same_turn_guidance", "communication")):
                raise ValueError("请选择一条用户消息。")
            revised = copy.deepcopy(messages[:index])
            if method == "history.edit":
                from core.host.submission import user_payload
                old = messages[index]
                files = (old.get("meta") or {}).get("user_added_files", [])
                if not str(p.get("text") or "").strip() and not files:
                    raise ValueError("消息内容不能为空。")
                old_meta = dict(old.get("meta") or {})
                replacement = user_payload(p.get("text"), files, workspace=self.service.workspace(cid), supports_vision=not old_meta.get("multimedia_images"), media_images=bool(old_meta.get("multimedia_images")),
                    references=old_meta.get("conversation_refs", []), branch_file_map=record["meta"].get("branch_file_map"),
                    keep_audio_local=bool(old_meta.get("local_only_audio_files") or old_meta.get("transcription_only_audio_files")))
                from core.enterprise_client import submission
                from core.chat_links import attach_chat_context
                old_meta.pop("chat_links", None)
                attach_chat_context(self.service, record, replacement, str(p.get("text") or ""))
                if old_meta.get("enterprise_submission"):
                    previous = old_meta["enterprise_submission"]
                    replacement.setdefault("meta", {})["enterprise_submission"] = submission({"enterprise": previous["identity"]}, str(p.get("text") or ""), previous=previous)
                revised.append({**old, "id": uuid.uuid4().hex, "content": replacement["content"],
                    "content_parts": replacement["content_parts"], "meta": {**old_meta, **(replacement["meta"] or {}),
                        "turn_id": uuid.uuid4().hex, "request_id": "", "edited_at": int(time.time())}})
            undo = uuid.uuid4().hex
            with self.service.state.runtime_journal.session_lock(cid):
                self.idle(cid)
                self.store.put_state("history_undo:" + undo, {"conversation_id": cid, "messages": messages, "meta": record["meta"], "title": record["title"], "status": record["status"],
                    "expected_hash": canonical_ledger_messages_hash(revised), "expected_revision": guard["revision"] + 1})
                self.storage.rewrite_conversation_safely(cid, revised, expected_messages_hash=guard["hash"], expected_revision=guard["revision"], title=record["title"], status=record["status"])
            log.info("history_rewritten session=%s removed=%s undo=%s", cid, len(messages) - len(revised), undo)
            self.service.publish({"event": "conversation_changed", "conversation_id": cid})
            if p.get("receipt_only"):
                return {"id": cid, "undo": undo}
            return {"conversation": self.service.conversation(cid), "undo": undo}
        if method == "history.undo":
            with self.service.state.runtime_journal.session_lock(cid):
                self.idle(cid)
                snapshot = self.store.get_state("history_undo:" + str(p["undo"]))
                if not snapshot or snapshot["conversation_id"] != cid:
                    raise ValueError("撤销记录已失效。")
                self.storage.rewrite_conversation_safely(cid, snapshot["messages"], expected_messages_hash=snapshot["expected_hash"],
                    expected_revision=snapshot["expected_revision"], meta=snapshot["meta"], title=snapshot["title"], status=snapshot["status"])
                self.store.put_state("history_undo:" + str(p["undo"]), None)
            self.service.publish({"event": "conversation_changed", "conversation_id": cid})
            return {"id": cid} if p.get("receipt_only") else self.service.conversation(cid)
        if method == "task.inspect":
            return self.task_snapshot(cid, p.get('run_id'))
        if method == "task.output":
            from core.tool_output import read_output
            self.record(cid)
            run = self.store.get_run(p['run_id']) if p.get('run_id') else None
            if not run or run['conversation_id'] != cid:
                raise ValueError('任务不属于当前对话。')
            result = read_output(self.service.state.runtime_journal.root, cid, run['id'], str(p.get('call_id') or ''),
                                 cursor=p.get('cursor'), limit=p.get('limit', 65536))
            if result and result['status'] == 'running' and run['status'] not in {'running', 'queued', 'stopping'}:
                result = {**result, 'status': 'unknown', 'reason': '任务已结束，执行结果尚未确认；已保存输出仍可查看。'}
            return result
        if method == "task.context":
            from core.request_snapshot import RequestSnapshotStore
            self.record(cid)
            snapshot = RequestSnapshotStore(self.config.get_chat_history_dir()).read(cid)
            if p.get('run_id') and snapshot.get('run_id') != p['run_id']:
                log.info('request_context_unavailable session=%s requested_run=%s snapshot_run=%s reason=run_mismatch', cid, p['run_id'], snapshot.get('run_id'))
                raise ValueError('该轮的模型请求快照已被后续请求替换。请点击“返回当前任务”查看最新请求。')
            log.info('request_context_opened session=%s run=%s', cid, snapshot.get('run_id'))
            return snapshot
        if method == "agent.list":
            self.record(cid)
            return self.child_control(cid, 'list')
        if method in {"agent.get", "agent.send", "agent.stop", "agent.resume"}:
            operation = {'agent.get': 'history', 'agent.send': 'send', 'agent.stop': 'interrupt', 'agent.resume': 'resume'}[method]
            result = self.child_control(cid, operation, **{key: value for key, value in p.items() if key != 'conversation_id'})
            if method != 'agent.get':
                log.info('child_control_accepted session=%s agent=%s operation=%s', cid, p.get('agent_id'), operation)
            return result
        raise ValueError("不支持的会话操作。")


@dataclass
class UsageCheckpoint:
    """One open panel's historical prefix. Never store the mutable latest run in the totals."""
    key: tuple
    run_position: int = -1
    message_position: int = -1
    ref_rowid: int = 0
    totals: dict = field(default_factory=lambda: dict(input=0, output=0, cacheInput=0, cached=0, count=0))
    recent: dict = field(default_factory=dict)
    last_speed: dict | None = None
    files: dict = field(default_factory=dict)


class ConversationRuntime:
    methods = frozenset(['conversation.create', 'conversation.list', 'conversation.get', 'conversation.questions', 'conversation.usage', 'conversation.rename', 'conversation.promote_sidebar', 'conversation.archive', 'conversation.receipt', 'conversation.send', 'conversation.stop', 'conversation.steer', 'draft.save', 'input.imported', 'view.save', 'view.layout', 'view.get', 'interaction.respond'])

    def __init__(self, *, config, storage, store, state, files, actions, sidebar, publish, start, view, request, model_usage):
        self.config, self.storage, self.store, self.state = config, storage, store, state
        self.files = files
        self.workspace, self.checked_file = files.workspace, files.checked_file
        self.conversations, self.publish, self.start_stream = actions, publish, start
        self.sidebar = sidebar
        self.conversation, self.request_agent = view, request
        self.model_usage = model_usage
        self.public_run = lambda run: {key: run[key] for key in ("id", "conversation_id", "message_id", "status", "error")} if run else None
        self.ledger = state.runtime_journal.ledger
        self.usage_checkpoint = None

    def usage_summary(self, cid):
        # This read is requested only by the open usage panel. Keep provider usage,
        # request boundaries and speed weights; no historical output text crosses IPC.
        from core.storage.ledger import stream_weight
        events = []
        root, roots = self.files.workspace_paths(cid)
        with self.storage._connect() as db:
            db.execute("ATTACH DATABASE ? AS turn_files",(str(self.files.history_store().path),))
            db.execute("BEGIN")
            revision = db.execute("SELECT json_extract(meta,'$.history_save_revision') FROM conversations WHERE id=?",
                                  (cid,)).fetchone()[0]
            key = (cid, revision, root, tuple(roots))
            previous = self.usage_checkpoint
            checkpoint = UsageCheckpoint(key) if previous is None or previous.key != key else previous
            # Work on private copies so simultaneous reads cannot double-count or publish partial results.
            totals, recent = checkpoint.totals.copy(), checkpoint.recent.copy()
            last_speed, run_position = checkpoint.last_speed, checkpoint.run_position
            runs = db.execute("SELECT m.position,r.id FROM messages m CROSS JOIN desktop_runs r "
                              "ON r.conversation_id=m.conversation_id AND r.message_id=m.id "
                              "WHERE m.conversation_id=? AND m.role='user' AND m.position>? ORDER BY m.position",
                              (cid,run_position)).fetchall()
            latest = runs[-1][1] if runs else None
            for position, rid in runs:
                if rid != latest:
                    run_position = position
                counted = set()
                request = None
                for record in self.state.runtime_journal.display_events(db,cid,rid,True):
                    event = record.get("payload") or {}
                    kind, data = event.get("type"), event.get("data") or {}
                    if kind == "observability":
                        if data.get("type") not in {"llm_usage","system_prompt","context_capacity",
                                "provider_request_start","provider_request_finish","provider_request_error","provider_retry"}:
                            continue
                        data = {k:v for k,v in data.items() if k in {"type","context_usage","context_capacity","capacity",
                                                                    "usage","status","request_id"}}
                    elif kind in {"thinking","content","content_snapshot"}:
                        body = event.get("content" if kind=="content_snapshot" else "delta") or ""
                        weight = stream_weight(body)
                        data = {"kind":kind,"weight":weight,"first_output":event.get("created_at",record.get("created_at")) if weight else None}
                        kind = "history_text"
                    elif kind not in {"history_text","final"}:
                        continue
                    at = event.get("created_at",record.get("created_at"))
                    sample = {"sequence":record["sequence"],"run_id":rid,"type":kind,"data":data,"created_at":at}
                    if rid == latest:
                        events.append(sample)
                        continue
                    if kind == "history_text" and request:
                        weight_field = "thinking" if data["kind"] == "thinking" else "content"
                        request[weight_field] = data["weight"] if data["kind"] == "content_snapshot" else request[weight_field]+data["weight"]
                        if request["first"] is None:
                            request["first"] = data.get("first_output")
                    elif kind == "observability":
                        name = data.get("type")
                        if name == "llm_usage":
                            usage = data.get("usage") or {}
                            incoming, outgoing, cached = (usage.get(k) for k in ("input_tokens","output_tokens","cached_input_tokens"))
                            identity = usage.get("request_id")
                            if isinstance(incoming,(float,int)) and isinstance(outgoing,(float,int)) and (not identity or identity not in counted):
                                counted.add(identity)
                                totals["input"] += incoming
                                totals["output"] += outgoing
                                totals["count"] += 1
                                if isinstance(cached,(float,int)):
                                    totals["cached"] += cached
                                    totals["cacheInput"] += incoming
                                recent["last"] = usage
                        elif name in ("context_capacity","system_prompt"):
                            recent[name]=sample
                        elif name=="provider_request_start" or (name=="provider_retry" and request and request["id"]==data.get("request_id")):
                            request={"id":data.get("request_id"),"first":None,"content":0,"thinking":0}
                        elif name in ("provider_request_finish","provider_request_error") and request and request["id"]==data.get("request_id"):
                            if data.get("status")=="completed" and request["first"] is not None and at and at>request["first"]:
                                tokens=ceil(request["content"]+request["thinking"])
                                if tokens and (last_speed is None or last_speed["at"]<=at):
                                    last_speed={"at":at,"rate":tokens/(at-request["first"])}
                            request=None
            files = checkpoint.files.copy()
            message_position = checkpoint.message_position
            visible = (" AND NOT coalesce(json_extract(m.meta,'$.hidden'),0)"
                       " AND NOT coalesce(json_extract(m.meta,'$.ui_hidden'),0)"
                       " AND NOT coalesce(json_extract(m.meta,'$.context_hidden'),0)")
            def remember(position, entries):
                for index, item in enumerate(entries or []):
                    path = item.get("path")
                    if path:
                        normalized = os.path.normcase(path)
                        if normalized not in files or position >= files[normalized][0]:
                            files[normalized] = (position,index,{"path":path,"name":item.get("name") or os.path.basename(path)})

            new_messages = db.execute("SELECT m.position,m.role,CASE WHEN m.role='user' THEN m.meta END,"
                "CASE WHEN m.role='assistant' AND f.value IS NULL AND instr(m.content,'.')>0 THEN m.content END,f.value "
                "FROM messages m LEFT JOIN turn_files.refs f ON f.cid=m.conversation_id AND f.message=m.id "
                "WHERE m.conversation_id=? AND m.position>? AND m.role IN ('user','assistant')" + visible +
                " ORDER BY m.position", (cid,message_position))
            for position, role, metadata, content, references in new_messages:
                message_position = position
                if role == "user":
                    meta = json.loads(metadata or "{}")
                    entries = meta.get("desktop_attachments",[{"path":path} for path in meta.get("user_added_files",[])])
                elif references:
                    entries = json.loads(references)
                else:
                    entries = self.files.display_file_references({"content":content},root,roots) if content else []
                remember(position,entries)
            # Opening an older message can confirm a new file. INSERT OR REPLACE on refs
            # allocates a new rowid, so only inspect references changed since our previous read.
            ref_rowid = db.execute("SELECT coalesce(max(rowid),0) FROM turn_files.refs").fetchone()[0]
            if checkpoint.message_position >= 0 and ref_rowid != checkpoint.ref_rowid:
                changes = db.execute("SELECT m.position,f.value FROM turn_files.refs f NOT INDEXED CROSS JOIN messages m "
                    "ON m.id=f.message AND m.conversation_id=f.cid WHERE f.rowid>? AND f.cid=? AND m.position<=? "
                    "AND m.role='assistant'" + visible, (checkpoint.ref_rowid,cid,checkpoint.message_position))
                for position, references in changes:
                    remember(position,json.loads(references))
        self.usage_checkpoint = UsageCheckpoint(key=key,run_position=run_position,message_position=message_position,
            ref_rowid=ref_rowid,totals=totals,recent=recent,last_speed=last_speed,files=files)
        context = [recent[k] for k in ("context_capacity","system_prompt") if k in recent]
        base = {"type":"history_usage","data":{**totals,"last":recent.get("last"),"speed":last_speed}}
        return {"events":[base,*context,*events],"latest":latest,"files":[entry for _,_,entry in sorted(files.values(),key=lambda f:f[:2],reverse=True)]}

    @property
    def closing(self):
        return self.state.update_preparing or self.state.shutdown_requested

    def dispatch(self, method, p, *, communication=None):
        cid = str(p.get("conversation_id") or "")
        if method == "conversation.create":
            cid = uuid.uuid4().hex
            selected = p.get("project_path") or p.get("workspace_dir")
            root = Path(selected or (Path(self.config.get_chat_workspace_root()) / cid)).resolve()
            with self.conversations.service.lock:
                project = None
                if p.get("project_path"):
                    project = self.sidebar.find_project(selected)
                    if not project:
                        raise ValueError("项目已不在侧栏，请刷新后重试。")
                elif selected:
                    project = next((item for item in self.config.get_projects()
                                    if any(root == Path(path) for path in project_paths(item))), None)
                if project:
                    root = Path(project["path"]).resolve()
                    if not root.is_dir():
                        raise ValueError("项目目录不可用，请恢复主文件夹或在「编辑项目」中更换目录。")
                else:
                    root.mkdir(parents=True, exist_ok=True)
                meta = {"workspace_dir": str(root), "workspace_path": str(root),
                        "workspace_source": "project" if selected else "chat", "desktop": True}
                if "workbench_app_id" in p:
                    meta["workbench_app_id"] = _app_id(p)
                scheduled = p.get("scheduled_run")
                if scheduled:
                    meta.update(sidebar_visibility="schedule_only", automation_initial_run_id=scheduled["run_id"],
                                automation_run_history_id=scheduled["history_id"])
                if project and len(project.get("workspace_roots", [])) > 1:
                    meta["workspace_roots"] = project["workspace_roots"]
                self.storage.upsert_conversation(cid, title="新对话", meta=meta)
            if not scheduled:
                self.store.put_state("last_conversation", cid)
            return self.conversation(cid)
        if method == "conversation.list":
            return self.sidebar.conversation_page(
                limit=min(500, max(1, int(p.get("limit", 500)))),
                offset=max(0, int(p.get("offset", 0))), include_sidebar=p.get("sidebar") is True)
        if method == "conversation.usage":
            return self.usage_summary(cid)
        if method == "conversation.questions":
            return self.store.questions(cid,p.get("before"))
        if method == "conversation.get":
            meta = self.storage.get_conversation_meta(cid) or {}
            if meta.get("team_space_required"):
                from core.team_spaces import TeamSpaceClient
                binding = self.storage.get_team_space_binding(cid)
                current = TeamSpaceClient(self.conversations.service.connections.enterprise.store)
                current.session()
                if any(binding[k] != current.identity[k] for k in ("platform_id", "member_id")):
                    raise ValueError("此对话属于其他企业账号，请切回原账号打开。")
            if not p.get("display_window") or p.get("activate"):
                self.store.put_state("last_conversation", cid)
            return self.conversation(cid, before=p.get("before"), limit=p.get("limit", 80), compact=bool(p.get("display_window")), activate=bool(p.get("activate")),
                                     after=p.get("after"), around=p.get("around"), run_id=p.get("around_run"), restore_position=p.get("restore_position"))
        if method == "conversation.promote_sidebar":
            with self.conversations.service.lock, self.storage._connect() as db:
                db.execute("BEGIN IMMEDIATE")
                row = db.execute("SELECT meta FROM conversations WHERE id=?", (cid,)).fetchone()
                if not row:
                    raise ValueError("对话不存在。")
                meta = json.loads(row["meta"])
                if meta.get("archived"):
                    raise ValueError("对话已归档，请先恢复后再移入左侧栏。")
                if meta.get("sidebar_visibility") == "workspace_only":
                    db.execute("""UPDATE conversations SET meta=json_set(json_remove(meta,'$.owner_conversation_id'),
                        '$.sidebar_visibility','visible') WHERE id=?""", (cid,))
                else:
                    self.storage.include_in_sidebar(db, cid)
            self.conversations.service.communication.detach(cid)
            self.publish({"event": "conversation_changed", "conversation_id": cid})
            return {"saved": True}
        if method == "conversation.rename":
            title = str(p.get("title") or "").strip()[:200]
            if not title:
                raise ValueError("请输入对话标题。")
            with self.storage._connect() as db:
                changed = db.execute("""UPDATE conversations SET title=?, updated_at=?,
                    meta=json_set(COALESCE(meta,'{}'),'$.manual_title',json('true')) WHERE id=?""",
                    (title, int(time.time()), cid)).rowcount
                if not changed:
                    raise ValueError("对话不存在。")
                self.storage.include_in_sidebar(db, cid)
            self.publish({"event": "conversation_changed", "conversation_id": cid})
            return {"saved": True}
        if method == "conversation.archive":
            return self.conversations.family_visibility(cid,"archive")
        if method == "input.imported":
            return self.store.input_imported(cid, p["revision"])
        if method == "draft.save":  # Compatibility only. No renderer writes to this inbox.
            if cid:
                self.workspace(cid)
            return self.store.put_state("draft:" + cid, p["value"], p.get("revision"))
        if method in {"view.save", "view.layout", "view.get"}:
            self.workspace(cid)
            if method == "view.get":
                return self.store.conversation_view(cid)["value"]
            if method == "view.layout":
                return self.store.put_state("layout:" + cid, p["value"])
            revision = p.get("revision", -1)  # Legacy callers may only insert.
            if type(revision) is not int or revision < -1:
                raise ValueError("工作区版本无效，请重新打开聊天。")
            return self.store.put_state("view:" + cid, p["value"], revision)
        if method == "conversation.receipt":
            identity = str(p["request_id"])
            with self.conversations.service.lock:
                run = self.store.get_run(identity)
                if run and run["conversation_id"] != cid:
                    raise ValueError("发送记录不属于当前对话。")
                key = "submission_rejected:" + identity
                rejected = self.store.get_state(key)
                if p.get("replace_unaccepted") and not run and not rejected:
                    rejected = {"conversation_id": cid, "error": "这次提交已由编辑后的消息替代。"}
                    self.store.put_state(key, rejected)
            return {"accepted": bool(run), "rejected": bool(rejected and rejected["conversation_id"] == cid), "run": self.public_run(run)}
        if method == "conversation.send":
            if self.closing:
                raise ValueError("应用正在退出，输入内容已保留。")
            input_hash = hashlib.sha256(json.dumps(p, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
            existing = self.store.get_run(str(p["request_id"]))
            if existing:
                accepted = json.loads(existing["payload"])
                if existing["conversation_id"] != cid or accepted.get("input_hash") != input_hash:
                    raise ValueError("请求标识已用于另一条消息，请重新发送。")
                return {"accepted": True, "run": self.public_run(existing),
                        **({"draft": self.store.versioned_state("draft:" + cid)} if p.get("draft_revision") is not None else {})}
            record = self.storage.get_conversation_record(cid)
            if not record:
                raise ValueError("对话不存在。")
            requested_model = str(p.get("model_id") or record["meta"].get("selected_model_id")
                                  or self.conversations.service.chat_model_settings()["selected_model_id"]).strip()
            profile = self.config.get_model_profile(requested_model)
            if requested_model and (not profile or profile["id"] != requested_model):
                raise ValueError("所选模型已不可用，请在输入区重新选择。输入与附件已保留。")
            if profile and profile.get("enterprise_unavailable"):
                raise ValueError("企业模型已不可用，请重新选择对话模型。输入与附件已保留。")
            if not profile or not profile.get("api_key"):
                raise ValueError("请先在“模型与服务”中填写 API Key，或导入现有设置。输入内容已保留。")
            usage = self.model_usage(profile)
            if usage.get("chat_supported") is False:
                log.info("chat_model_rejected session=%s model=%s purpose=%s", cid, profile["id"], usage.get("purpose_label"))
                raise ValueError("当前模型用于" + usage.get("purpose_label", "专用功能") + "，请在输入区选择对话模型。输入与附件已保留。")
            text = str(p.get("text") or "").strip()
            display_text = str(p.get("display_text") or text)
            attachments = p.get("attachments") or []
            if not text and not attachments:
                raise ValueError("请输入消息或添加附件。")
            from core.host.submission import user_payload, run_context
            preferences = {key: value for key, value in {**record["meta"], **(p.get("preferences") or {})}.items() if key in PREFERENCE_KEYS}
            from core.mode_plugins import require_mode
            require_mode(self.config, preferences.get("mode", "execution"))
            if record["meta"].get("creation_session"):
                require_mode(self.config, "creation")
                if preferences.get("mode", "execution") != "execution":
                    raise ValueError("请退出创造模式后，在原对话中使用拷问模式。")
                from core.desktop_creation import creation_request
                text = creation_request(text, p.get("creation_scope") or "整个界面")
            workspace = self.workspace(cid)
            if not workspace.is_dir():
                if record["meta"].get("workspace_source") == "chat" or not (record["meta"].get("workspace_dir") or record["meta"].get("workspace_path")):
                    workspace.mkdir(parents=True, exist_ok=True)
                else:
                    raise ValueError("原项目目录暂时不可用，请恢复该目录后继续。输入和历史记录已保留。")
            protected_audio = bool(preferences.get("keep_audio_local"))
            prior_attachments = set()
            submitted_skills = p.get("skills", preferences.get("selected_skill_names", []))
            if p.get("rewrite"):
                source = next((message for message in self.storage.get_messages(cid) if message["id"] == p["rewrite"].get("message_id")), {})
                if "skills" not in p and "skills" in ((source.get("meta") or {}).get("ui_context") or {}):
                    submitted_skills = source["meta"]["ui_context"]["skills"]
                    log.info("history_skills_restored session=%s message=%s count=%s", cid, source["id"], len(submitted_skills))
                protected_audio = protected_audio or bool((source.get("meta") or {}).get("local_only_audio_files") or (source.get("meta") or {}).get("transcription_only_audio_files"))
                prior_attachments = {str(Path(path).resolve()) for path in (source.get("meta") or {}).get("user_added_files", [])}
            from core.team_projects import submission_assets
            team_refs = submission_assets(self, cid, attachments)
            paths = []
            for item in attachments:
                if item.get("team"):
                    continue
                path = str(Path(item["path"]).resolve())
                paths.append(path if path in prior_attachments else str(self.checked_file(cid, path)))
            from core.host.submission import media_image_inputs
            media_images = media_image_inputs(self.config)
            # Peer text is already labelled by the runtime. Never infer attachments
            # from it, re-submit saved references or attribute it to a human.
            message = communication or user_payload(text, paths, workspace=self.workspace(cid), supports_vision=profile.get("supports_vision", False), media_images=media_images,
                keep_audio_local=protected_audio,
                references=preferences.get("conversation_refs", []), branch_file_map=record["meta"].get("branch_file_map"))
            from core.enterprise_client import submission
            question = None if communication else submission(profile, text)
            if not communication:
                from core.chat_links import attach_chat_context
                attach_chat_context(self.conversations.service, record, message, text)
            message_meta = {**(message.get("meta") or {})}
            if not communication:
                from core.workbench_context import submission_snapshot
                message_meta["workbench_context"] = submission_snapshot(self, cid, p.get("workspace_focus"))
            if team_refs:
                message_meta["team_assets"] = team_refs
                message["content"] = message["content"] or "请阅读我选中的项目资料。"
            # Tool-review shortcuts keep generated instructions in the model
            # content while presenting a readable request in the conversation.
            message_meta["display_content"] = display_text
            if "conversation_agent" in preferences:
                message_meta["conversation_agent"] = preferences["conversation_agent"]
            if question:
                message_meta["enterprise_submission"] = question
            payload = {"conversation_id": cid, "request_id": str(p["request_id"]),
                       "message_id": str(p["message_id"]), "content": message["content"], "display_text": display_text,
                       "workspace_dir": str(self.workspace(cid)), "model_id": profile["id"],
                       "skills": submitted_skills, "attachments": attachments,
                       "preferences": preferences, "input_hash": input_hash, "draft_revision": p.get("draft_revision"),
                       "content_parts": message.get("content_parts"), "message_meta": message_meta, "rewrite": p.get("rewrite"), "multimedia_images": media_images}
            if payload["rewrite"]:
                self.conversations.idle(cid)
            payload["runtime_context"] = run_context(self, cid, payload, profile)
            context = payload["runtime_context"]
            payload["engine"] = self.state.engines.snapshot(profile, context)
            origin = ((context.get("enterprise_capabilities") or {}).get("binding") or profile.get("enterprise")
                      or context.get("team_space"))
            if origin:
                message_meta["enterprise_context_identity"] = {
                    key: origin[key] for key in ("platform_id", "member_id", "generation") if key in origin}
            # Display-only snapshot; provider projection ignores message metadata.
            message_meta["ui_context"] = {
                "skills": list(payload["runtime_context"].get("selected_skill_names") or []),
                "knowledge": [{"title": ref.get("title") or ref.get("name") or "资料"}
                              for ref in preferences.get("knowledge_refs") or []],
            }
            draft = self.store.versioned_state("draft:" + cid) if p.get("draft_revision") is not None else None
            with self.conversations.service.lock:
                if self.storage.get_conversation_meta(cid).get("archived"):
                    raise ValueError("请先恢复已归档的对话，再发送消息。")
                rejected = self.store.get_state("submission_rejected:" + str(p["request_id"]))
                if rejected:
                    raise ValueError(rejected["error"])
                run, created = self.state.accept(payload)
            if created and draft and draft["revision"] == payload["draft_revision"]:
                draft = {"value": {"text": "", "attachments": []}, "revision": draft["revision"] + 1}
            log.info("message_accepted session=%s run=%s created=%s", cid, run["id"], created)
            if created:
                self.start_stream(payload, copy.deepcopy(profile))
            return {"accepted": True, "run": self.public_run(run), "durable_cursor": self.ledger.durable,
                    **({"draft": draft} if draft else {}),
                    "undo": run["id"] if payload.get("rewrite") else None}
        if method == "conversation.stop":
            run_id = str(p["run_id"])
            if not self.state.owns_run(cid, run_id):
                run = self.store.get_run(run_id)
                if not run or run["conversation_id"] != cid:
                    raise ValueError("任务不属于当前对话。")
                if run["status"] not in {"queued", "running", "stopping"}:
                    return {"stopped": True, "released": True}
            result = self.request_agent({"action": "stop_session", "session_id": cid, "run_id": run_id}, timeout=20)
            if result.get("save_error"):
                raise RuntimeError("已请求停止，但保存停止状态失败：" + result["save_error"])
            if not result.get("released"):
                raise RuntimeError("任务仍在结束处理中，已完成内容会保留，请稍后核对状态。")
            log.info("run_stop session=%s run=%s released=%s", cid, run_id, result.get("released"))
            return result
        if method == "conversation.steer":
            message = copy.deepcopy(p["message"])
            run = self.store.get_run(str(p["run_id"]))
            if not run or run["conversation_id"] != cid:
                raise ValueError("任务不属于当前对话。补充内容已保留。")
            accepted = json.loads(run["payload"])
            origin = (accepted.get("message_meta") or {}).get("enterprise_context_identity")
            if origin:
                from core.enterprise_capabilities import identity
                from core.enterprise_client import EnterpriseStore
                current = identity(EnterpriseStore(self.config.data_dir).read())
                if any(current.get(key) != value for key, value in origin.items()):
                    raise ValueError("本轮企业账号已改变。补充内容已保留，请在原账号下重新发起任务。")
            profile = self.config.get_model_profile(accepted["model_id"])
            if not profile or profile["id"] != accepted["model_id"]:
                raise ValueError("本轮模型配置已不可用，请停止后重新选择模型。补充内容已保留。")
            preferences = accepted.get("preferences") or {}
            from core.host.submission import user_payload
            from core.enterprise_client import submission
            text = str(message.get("content") or "")
            attachments = p.get("attachments") or []
            from core.team_projects import submission_assets
            team_refs = submission_assets(self, cid, attachments)
            if team_refs:
                text += "\n本次补充引用了项目资料，请用 team_resource 读取指定版本。\n" + json.dumps(team_refs, ensure_ascii=False)
            built = communication or user_payload(text, [str(self.checked_file(cid, item["path"])) for item in attachments if not item.get("team")],
                workspace=self.workspace(cid), supports_vision=profile.get("supports_vision", False),
                media_images=bool(accepted.get("multimedia_images")),
                keep_audio_local=bool(preferences.get("keep_audio_local")))
            if not communication:
                from core.chat_links import attach_chat_context
                if "cowork://chats/" in text or (self.storage.get_conversation_meta(cid) or {}).get("owner_conversation_id"):
                    attach_chat_context(self.conversations.service, self.conversations.record(cid), built, text)
            message.update(content=built["content"], content_parts=built["content_parts"])
            message["meta"] = {**(message.get("meta") or {}), **(built.get("meta") or {}), "desktop_attachments": attachments}
            if team_refs:
                message["meta"]["team_assets"] = team_refs
                message["meta"]["display_content"] = text.split("\n本次补充引用了项目资料", 1)[0]
            question = None if communication else submission(profile, text)
            if question:
                message["meta"]["enterprise_submission"] = question
            message["meta"].pop("workbench_context", None)
            if not communication:
                from core.workbench_context import submission_snapshot
                message["meta"]["workbench_context"] = submission_snapshot(self, cid, p.get("workspace_focus"))
            message["meta"].pop("enterprise_context_identity", None)
            if origin:
                message["meta"]["enterprise_context_identity"] = origin
            result = self.request_agent({"action": "steer_message", "session_id": cid, "expected_turn_id": p["run_id"], "message": message})
            if result.get("accepted") or result.get("message_committed"):
                with self.storage._connect() as db:
                    changed = self.storage.include_in_sidebar(db, cid)
                if changed:
                    self.publish({"event": "conversation_changed", "conversation_id": cid})
            return result
        if method == "interaction.respond":
            # The shared interaction service also checks the request identity.
            from core.capabilities.interaction import interaction_service, parse_interaction_reply
            request = interaction_service.get_pending_request(cid)
            if not request or request["request_id"] != p["request_id"]:
                raise ValueError("这项操作已经结束或不属于当前对话。")
            value = p["value"]
            if (request.get("kind") == "questionnaire" and isinstance(value, dict) and isinstance(value.get("answers"), dict)
                    and "answers" not in {question.get("id") for question in request.get("questions", [])}):
                value = value["answers"]
            result, valid, reason = parse_interaction_reply(request, value)
            if not valid:
                log.info("interaction_reply_rejected session=%s request=%s kind=%s", cid, p["request_id"], request.get("kind"))
                raise ValueError(reason or "请完成填写。")
            log.info("interaction_reply_submit session=%s request=%s kind=%s", cid, p["request_id"], request.get("kind"))
            return self.request_agent({"action": "respond_interaction", "request_id": p["request_id"], "result": result})
        raise ValueError("不支持的操作：" + method)
