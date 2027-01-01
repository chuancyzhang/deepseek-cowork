"""Desktop commands and view state beside the existing conversation ledger.

Accepting a submission commits its message and dispatch record together. This
module contains no UI objects and does not change provider-message projection.
"""
from __future__ import annotations

from contextlib import contextmanager, nullcontext
from contextvars import ContextVar
import hashlib
import json
import logging
import sqlite3
import time

from core.storage.chat import ChatStorage
from core.storage.chat import ConversationWriteConflict
from core.conversation_integrity import canonical_ledger_messages_hash
from core.storage.messages import filter_persistable_messages

log = logging.getLogger("desktop.store")


class DesktopChatStorage(ChatStorage):
    _read_cursor = ContextVar("desktop_read_cursor", default=None)

    @contextmanager
    def read_scope(self):
        ledger = self.runtime_ledger
        token = self._read_cursor.set(ledger.durable)
        try:
            ledger.barrier(self._read_cursor.get())
            yield self._read_cursor.get()
        finally:
            self._read_cursor.reset(token)

    def upsert_agent(self, agent_id, conversation_id, **values):
        journal = getattr(self, "runtime_journal", None)
        if journal is None:
            return super().upsert_agent(agent_id, conversation_id, **values)
        with journal.session_lock("subagent:" + conversation_id + ":" + agent_id):
            previous = self.get_agent(agent_id) or {}
            now = time.time()
            value = {"id": agent_id, "conversation_id": conversation_id, "parent_message_id": None,
                     "name": "", "status": "queued", "is_subagent": True, "fork_context": False,
                     "created_at": now, "updated_at": now, "started_at": None, "finished_at": None,
                     "last_error": "", "last_result": "", "meta": {}}
            value.update({key: item for key, item in previous.items() if key in value})
            value.update({key: item for key, item in values.items() if key in value and item is not None})
            value["meta"] = json.dumps(value["meta"], ensure_ascii=False)
            journal.stage({"kind": "agent_record", "value": value})
        return {**value, "meta": json.loads(value["meta"])}

    def enqueue_agent_input(self, agent_id, content, message_id, source="human"):
        journal = getattr(self, "runtime_journal", None)
        if journal is None:
            return super().enqueue_agent_input(agent_id, content, message_id, source)
        if not str(content).strip() or not message_id:
            raise ValueError("消息不能为空")
        with journal.session_lock("agent-input:" + agent_id):
            with self._connect() as db:
                previous = db.execute("SELECT * FROM agent_inbox WHERE message_id=?", (message_id,)).fetchone()
                if previous:
                    message = db.execute("SELECT content FROM agent_messages WHERE id=?", (message_id,)).fetchone()
                    if previous["agent_id"] != agent_id or message["content"] != content or previous["source"] != source:
                        raise ValueError("消息 ID 已用于另一条输入")
                    return dict(previous), False
                owner = db.execute("SELECT status FROM agents WHERE id=?", (agent_id,)).fetchone()
                if not owner or owner["status"] in {"closed", "killed"}:
                    raise ValueError("子任务不存在或已关闭")
            journal.stage({"kind": "agent_input", "agent_id": agent_id, "content": content,
                           "message_id": message_id, "source": source})
        return {"message_id": message_id, "agent_id": agent_id, "source": source, "state": "queued"}, True

    def claim_agent_input(self, agent_id, run_id):
        journal = getattr(self, "runtime_journal", None)
        if journal is None:
            return super().claim_agent_input(agent_id, run_id)
        with journal.session_lock("agent-input:" + agent_id):
            rows = self.agent_inbox(agent_id)
            row = next((item for item in rows if item["state"] == "queued"), None)
            if row:
                journal.stage({"kind": "agent_claim", "agent_id": agent_id, "run_id": run_id})
            return row

    def settle_agent_input(self, agent_id, run_id, outcome):
        journal = getattr(self, "runtime_journal", None)
        if journal is None:
            return super().settle_agent_input(agent_id, run_id, outcome)
        journal.stage({"kind": "agent_settle", "agent_id": agent_id, "run_id": run_id, "outcome": outcome})

    def merge_agent_messages(self, agent_id, messages, run_id=""):
        journal = getattr(self, "runtime_journal", None)
        if journal is None:
            return super().merge_agent_messages(agent_id, messages, run_id)
        journal.stage({"kind": "agent_messages", "agent_id": agent_id, "messages": messages, "run_id": run_id})

    def commit_context_window(self, conversation_id, payload):
        journal = getattr(self, "runtime_journal", None)
        if journal is None:
            return super().commit_context_window(conversation_id, payload)
        with journal.session_lock(conversation_id):
            accepted_at = time.time()
            with self._connect() as db:
                result = self._commit_context_window(db, conversation_id, payload, now=accepted_at, apply=False)
            if result["outcome"] != "unchanged":
                journal.stage({"kind": "context_window", "conversation_id": conversation_id,
                               "payload": payload, "accepted_at": accepted_at})
            return result

    def save_conversation_safely(self, conversation_id, messages, title=None, status="active", meta=None):
        if not hasattr(self, "runtime_journal"):
            return super().save_conversation_safely(conversation_id, messages, title, status, meta)
        with self.runtime_journal.session_lock(conversation_id):
            normalized = self.normalize_messages(messages, conversation_id=conversation_id)
            with self._connect() as db:
                normalized = self._remap_cross_conversation_message_ids(db, conversation_id, normalized)
                existing = self.normalize_messages(self.get_messages(conversation_id), conversation_id=conversation_id)
            filtered = filter_persistable_messages(existing)
            if not (self._messages_are_prefix(filtered, normalized) or self._messages_are_prefix(normalized, filtered)):
                raise ConversationWriteConflict(f"conversation {conversation_id} diverged from committed history")
            if len(normalized) < len(filtered):
                return {"outcome": "stale", "message_count": len(filtered)}
            removed = [m["id"] for m in existing if m["id"] not in {item["id"] for item in filtered}]
            op = {"kind": "messages", "conversation_id": conversation_id, "mode": "append", "start": len(filtered),
                  "messages": normalized[len(filtered):], "removed": removed,
                  "retained_ids": [m["id"] for m in filtered] if removed else [],
                  "title": title, "status": status, "meta": meta, "created_at": int(time.time())}
            self.runtime_journal._transaction.operations.append(op)
        return {"outcome": "appended" if len(normalized) > len(filtered) else "unchanged", "message_count": len(normalized)}

    def rewrite_conversation_safely(self, conversation_id, messages, *, expected_messages_hash, expected_revision,
                                    title=None, status="active", meta=None):
        if not hasattr(self, "runtime_journal"):
            return super().rewrite_conversation_safely(conversation_id, messages, expected_messages_hash=expected_messages_hash,
                expected_revision=expected_revision, title=title, status=status, meta=meta)
        with self.runtime_journal.session_lock(conversation_id):
            current = self.get_conversation_record(conversation_id)
            before = self.normalize_messages(self.get_messages(conversation_id), conversation_id=conversation_id)
            if (not current or canonical_ledger_messages_hash(before) != expected_messages_hash
                    or int(current["meta"].get("history_save_revision") or 0) != expected_revision):
                raise ConversationWriteConflict("对话已发生变化，当前编辑内容已保留。")
            normalized = self.normalize_messages(messages, conversation_id=conversation_id)
            with self._connect() as db:
                normalized = self._remap_cross_conversation_message_ids(db, conversation_id, normalized)
            old_dates = {m["id"]: m.get("created_at") for m in before}
            for message in normalized:
                if old_dates.get(message["id"]) is not None:
                    message["created_at"] = old_dates[message["id"]]
            next_meta = {**(current["meta"] if meta is None else meta), "history_save_revision": expected_revision + 1}
            self.runtime_journal._transaction.operations.append({"kind": "messages", "conversation_id": conversation_id,
                "mode": "rewrite", "messages": normalized, "start": 0, "title": title, "status": status,
                "meta": next_meta, "created_at": int(time.time())})
        return {"outcome": "rewritten", "previous_messages_hash": expected_messages_hash,
                "messages_hash": canonical_ledger_messages_hash(normalized), "message_count": len(normalized),
                "revision": expected_revision + 1, "meta": next_meta}

    @contextmanager
    def _connect(self):
        ledger = getattr(self, "runtime_ledger", None)
        if ledger is not None:
            ledger.barrier(self._read_cursor.get())
        connection = sqlite3.connect(self.db_path, timeout=5)
        connection.row_factory = sqlite3.Row
        from core.sidebar_search import search_tokens
        connection.create_function("sidebar_search_tokens", 1, search_tokens, deterministic=True)
        try:
            connection.execute("PRAGMA foreign_keys=ON")
            connection.execute("PRAGMA journal_mode=WAL")
            connection.execute("PRAGMA synchronous=FULL")
            yield connection
            connection.commit()
        except BaseException:
            connection.rollback()
            raise
        finally:
            connection.close()


class DesktopStore:
    def __init__(self, storage):
        self.storage = storage
        with storage._connect() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS desktop_runs (
                    id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL,
                    message_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
                    status TEXT NOT NULL, payload TEXT NOT NULL, error TEXT NOT NULL DEFAULT '',
                    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
                    FOREIGN KEY(conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS desktop_runs_conversation
                    ON desktop_runs(conversation_id, created_at);
                CREATE INDEX IF NOT EXISTS desktop_run_message ON desktop_runs(conversation_id,message_id);
                CREATE INDEX IF NOT EXISTS desktop_question_pos ON messages(conversation_id,position) WHERE role='user';
                CREATE INDEX IF NOT EXISTS desktop_completed_task ON messages(conversation_id,json_extract(meta,'$.task_id'))
                    WHERE json_extract(meta,'$.kind')='tool_completion';
                CREATE INDEX IF NOT EXISTS desktop_completed_result ON messages(conversation_id,json_extract(result_obj,'$.task_id'))
                    WHERE json_extract(result_obj,'$.background_tool')=1 AND json_extract(result_obj,'$.status')='completed';
                CREATE INDEX IF NOT EXISTS desktop_message_call ON messages(conversation_id, tool_call_id) WHERE role='tool';
                CREATE INDEX IF NOT EXISTS desktop_message_turn ON messages(conversation_id,json_extract(meta,'$.turn_id'),position);
                CREATE TABLE IF NOT EXISTS desktop_view_state (
                    key TEXT PRIMARY KEY, value TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0
                );
            """)

    def accept(self, payload):
        journal = getattr(self.storage, "runtime_journal", None)
        with journal.session_lock(payload["conversation_id"]) if journal else nullcontext():
            return self._accept(payload, journal)

    def _accept(self, payload, journal):
        conversation_id, run_id = payload["conversation_id"], payload["request_id"]
        message_id = payload["message_id"]
        raw = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        fingerprint = hashlib.sha256(raw.encode()).hexdigest()
        now = time.time_ns()
        with self.storage._connect() as db:
            if journal is None:
                db.execute("BEGIN IMMEDIATE")
            existing = db.execute("SELECT * FROM desktop_runs WHERE id=?", (run_id,)).fetchone()
            if existing:
                if existing["fingerprint"] != fingerprint:
                    raise ValueError("请求标识已用于另一条消息，请重新发送。")
                return dict(existing), False
            active = db.execute("SELECT id FROM desktop_runs WHERE conversation_id=? AND status IN ('queued','running','stopping')", (conversation_id,)).fetchone()
            if active:
                raise ValueError("当前对话仍在运行，请发送补充或先停止任务。")
            record = db.execute("SELECT meta FROM conversations WHERE id=?", (conversation_id,)).fetchone()
            if not record:
                raise ValueError("对话不存在，请重新打开。")
            rewrite = payload.get("rewrite")
            retained, undo, meta = None, None, None
            if rewrite:
                from core.conversation_integrity import canonical_ledger_messages_hash
                full_record = db.execute("SELECT title,status,meta FROM conversations WHERE id=?", (conversation_id,)).fetchone()
                meta = json.loads(full_record["meta"] or "{}")
                messages = [self.storage._message_row_to_dict(row) for row in db.execute(
                    "SELECT * FROM messages WHERE conversation_id=? ORDER BY position", (conversation_id,))]
                if canonical_ledger_messages_hash(messages) != rewrite.get("hash") or int(meta.get("history_save_revision") or 0) != rewrite.get("revision"):
                    raise ValueError("对话已发生变化，请重新核对重新生成的范围。输入内容已保留。")
                index = next((i for i, message in enumerate(messages) if message["id"] == rewrite.get("message_id")), -1)
                if index < 0 or messages[index]["role"] != "user" or any(
                        (messages[index].get("meta") or {}).get(k) for k in ("same_turn_guidance", "communication")):
                    raise ValueError("请选择一轮完整的用户请求重新生成。")
                undo = {"conversation_id": conversation_id, "messages": messages, "meta": meta, "title": full_record["title"], "status": full_record["status"]}
                retained = messages[:index]
                meta = {**meta, "history_save_revision": int(meta.get("history_save_revision") or 0) + 1}
            position = len(retained) if retained is not None else db.execute("SELECT COALESCE(MAX(position),-1)+1 FROM messages WHERE conversation_id=?", (conversation_id,)).fetchone()[0]
            message = {"id": message_id, "role": "user", "content": payload["content"],
                       "content_parts": payload.get("content_parts"),
                       "created_at": int(time.time()), "meta": {**(payload.get("message_meta") or {}), "turn_id": run_id, "request_id": run_id,
                       "sequence": position, "desktop_attachments": payload.get("attachments", [])}}
            if rewrite:
                undo.update(expected_hash=canonical_ledger_messages_hash(retained + [message]), expected_revision=meta["history_save_revision"])
            run = {"id": run_id, "conversation_id": conversation_id, "message_id": message_id, "fingerprint": fingerprint,
                   "status": "queued", "payload": raw, "created_at": now, "updated_at": now, "error": ""}
            from core.chat_links import chat_text
            title = chat_text(payload["display_text"], message["meta"].get("chat_links"))
            operation = {"kind": "submission", "run": run, "message": message, "position": position,
                         "title": title[:32] or "附件任务", "retained": retained, "meta": meta,
                         "undo": undo, "draft_revision": payload.get("draft_revision"), "model_id": payload.get("model_id")}
            if journal:
                journal.stage(operation)
            else:
                self.apply_submission(db, self.storage, operation)
        return run, True

    @staticmethod
    def apply_submission(db, storage, operation):
        run, message = operation["run"], operation["message"]
        cid = run["conversation_id"]
        if operation["retained"] is not None:
            storage._invalidate_context_for_rewrite(db, cid, operation["retained"])
            storage._replace_messages_in_connection(db, cid, operation["retained"])
            db.execute("UPDATE conversations SET meta=? WHERE id=?", (json.dumps(operation["meta"], ensure_ascii=False), cid))
        if operation.get("model_id"):
            db.execute("""UPDATE conversations SET meta=json_set(meta, '$.selected_model_id', ?)
                WHERE id=? AND COALESCE(json_extract(meta, '$.selected_model_id'), '')=''""", (operation["model_id"], cid))
        db.execute("""UPDATE conversations SET meta=json_set(meta, '$.sidebar_visibility', 'visible')
            WHERE id=? AND json_extract(meta, '$.sidebar_visibility')='schedule_only'
            AND COALESCE(json_extract(meta, '$.automation_initial_run_id'), '') != ?""", (cid, run["id"]))
        storage._insert_message_row(db, "messages", "conversation_id", cid, message, operation["position"], message["created_at"])
        db.execute("UPDATE conversations SET updated_at=?,title=CASE WHEN title='新对话' AND ? THEN ? ELSE title END WHERE id=?",
                   (message["created_at"], not message["meta"].get("communication"), operation["title"], cid))
        db.execute("INSERT INTO desktop_runs(id,conversation_id,message_id,fingerprint,status,payload,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
                   tuple(run[key] for key in ("id", "conversation_id", "message_id", "fingerprint", "status", "payload", "created_at", "updated_at")))
        if operation["draft_revision"] is not None:
            db.execute("UPDATE desktop_view_state SET value=?,revision=revision+1 WHERE key=? AND revision=?",
                       (json.dumps({"text": "", "attachments": []}), "draft:" + cid, operation["draft_revision"]))
        if operation["undo"]:
            db.execute("INSERT INTO desktop_view_state(key,value) VALUES(?,?)", ("history_undo:" + run["id"], json.dumps(operation["undo"], ensure_ascii=False)))

    def get_run(self, run_id):
        with self.storage._connect() as db:
            row = db.execute("SELECT * FROM desktop_runs WHERE id=?", (run_id,)).fetchone()
        return dict(row) if row else None

    def latest_run(self, conversation_id):
        with self.storage._connect() as db:
            row = db.execute("SELECT r.* FROM desktop_runs r JOIN messages m ON m.id=r.message_id "
                             "WHERE r.conversation_id=? AND m.conversation_id=r.conversation_id ORDER BY r.created_at DESC LIMIT 1", (conversation_id,)).fetchone()
        return dict(row) if row else None

    def conversation_runs(self, conversation_id):
        with self.storage._connect() as db:
            return [dict(row) for row in db.execute(
                "SELECT r.* FROM desktop_runs r JOIN messages m ON m.id=r.message_id "
                "WHERE r.conversation_id=? AND m.conversation_id=r.conversation_id ORDER BY r.created_at", (conversation_id,))]

    def set_run(self, run_id, status, error=""):
        journal = getattr(self.storage, "runtime_journal", None)
        if journal:
            journal.stage({"kind": "run_status", "run_id": run_id, "status": status, "error": str(error), "updated_at": time.time_ns()})
            return
        with self.storage._connect() as db:
            db.execute("UPDATE desktop_runs SET status=?,error=?,updated_at=? WHERE id=?", (status, str(error), time.time_ns(), run_id))

    def active_runs(self):
        with self.storage._connect() as db:
            return [dict(row) for row in db.execute("SELECT * FROM desktop_runs WHERE status IN ('queued','running','stopping')")]

    def get_state(self, key, default=None):
        return self.versioned_state(key, default)["value"]

    def versioned_state(self, key, default=None):
        with self.storage._connect() as db:
            row = db.execute("SELECT value,revision FROM desktop_view_state WHERE key=?", (key,)).fetchone()
        return {"value": json.loads(row[0]) if row else default, "revision": row[1] if row else -1}

    def stage_input(self, cid, text, attachments):
        # Reuse the legacy inbox. Only the creator seeds it, never an editor.
        self.put_state("draft:" + cid, {"text": text, "attachments": attachments}, -1)

    def input_imported(self, cid, revision):
        # The renderer acknowledges only after its local journal is durable.
        with self.storage._connect() as db:
            removed = db.execute("DELETE FROM desktop_view_state WHERE key=? AND revision=?",
                                 ("draft:" + cid, revision)).rowcount
        log.info("input_imported session=%s removed=%s", cid, removed)
        return {"removed": bool(removed)}

    def conversation_view(self, cid):
        """Overlay replaceable layout without letting it supply or erase user work."""
        with self.storage._connect() as db:
            rows = {row[0]: (json.loads(row[1]), row[2]) for row in db.execute(
                "SELECT key,value,revision FROM desktop_view_state WHERE key IN (?,?)",
                ("view:" + cid, "layout:" + cid))}
        work, revision = rows.get("view:" + cid, ({}, -1))
        if "layout:" + cid not in rows:
            # Earlier releases kept everything in view. Read it in place until
            # an actual edit replaces it. New work also stands alone on failure.
            return {"value": work, "revision": revision}
        layout = rows["layout:" + cid][0]
        workspace = layout.get("workspace", {})
        protected = work.get("workspace", {})
        for field in ("reviewEdits", "creationPlan"):
            workspace.pop(field, None)
            if field in protected:
                workspace[field] = protected[field]
        if "sideTabs" in workspace:
            # Ignore stale tab placeholders after promotion/deletion. Only
            # recovery owns the links to not-yet-created chats.
            pending = {tab["id"]: tab for tab in protected.get("sideTabs", []) if not tab.get("created")}
            tabs = []
            for tab in workspace["sideTabs"]:
                if tab["id"] in pending:
                    tabs.append({**pending.pop(tab["id"]), "closed": bool(tab.get("closed"))})
                elif tab.get("created"):
                    tabs.append(tab)
            workspace["sideTabs"] = [*tabs, *pending.values()]
        elif "sideTabs" in protected:
            workspace["sideTabs"] = protected["sideTabs"]
        for field in ("task", "agents"):
            if field in workspace:
                workspace[field].pop("drafts", None)
            if "drafts" in protected.get(field, {}):
                workspace.setdefault(field, {"section": "calls" if field == "task" else "agents"})["drafts"] = protected[field]["drafts"]
        edits = {item["path"]: item for item in work.get("editors", [])
                 if item.get("untitled") or item.get("text") != item.get("saved")}
        editors = []
        for path in layout.pop("openFiles", []):
            if path in edits:
                editors.append(edits.pop(path))
            elif not path.startswith("untitled:"):
                editors.append({"path": path})
        editors.extend(edits.values())
        return {"value": {**layout, "workspace": workspace, "editors": editors}, "revision": revision}

    def put_state(self, key, value, expected_revision=None, *, include_chats=()):
        journal = getattr(self.storage, "runtime_journal", None)
        if journal and key.startswith("history_undo:"):
            journal.stage({"kind": "history_undo", "key": key, "value": value})
            return {"saved": True}
        with self.storage._connect() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT revision FROM desktop_view_state WHERE key=?", (key,)).fetchone()
            revision = row[0] if row else -1
            if expected_revision is not None and revision != expected_revision:
                kind, _, identity = key.partition(":")
                log.warning("state_conflict kind=%s session=%s expected=%s actual=%s",
                            kind, identity if kind == "view" else "", expected_revision, revision)
                if kind == "view":
                    raise ValueError("工作区已有更新，当前编辑仍保留。请先复制或另存未保存的内容，再重新载入核对。")
                raise ValueError("保存的内容已更新，请重新载入后核对，避免覆盖新内容。")
            db.execute("INSERT INTO desktop_view_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, revision=revision+1",
                       (key, json.dumps(value, ensure_ascii=False)))
            for cid in include_chats:
                self.storage.include_in_sidebar(db, cid)
        return {"saved": True, "revision": revision + 1}

    def message_window(self, conversation_id, *, before=None, after=None, around=None, run_id=None, restore_position=None,
                       limit=80, connection=None, whole_turns=False):
        limit = max(1, min(int(limit), 200))
        with nullcontext(connection) if connection is not None else self.storage._connect() as db:
            def fetch(side, position, size):
                ascending = side == "after"
                condition = (" AND position>?" if ascending else " AND position<?") if position is not None else ""
                params = (conversation_id, position, size) if position is not None else (conversation_id, size)
                rows = db.execute("SELECT * FROM messages WHERE conversation_id=?" + condition +
                    (" ORDER BY position ASC LIMIT ?" if ascending else " ORDER BY position DESC LIMIT ?"), params).fetchall()
                return rows if ascending else rows[::-1]
            if run_id:
                target = db.execute("SELECT message_id FROM desktop_runs WHERE id=? AND conversation_id=?",
                                    (run_id, conversation_id)).fetchone()
                if not target:
                    raise ValueError("这轮任务的位置已不存在。")
                around = target[0]
            if around:
                target = db.execute("SELECT position FROM messages WHERE id=? AND conversation_id=?",
                                    (around, conversation_id)).fetchone()
                if not target and restore_position is not None:
                    target = (int(restore_position),)
                if not target:
                    raise ValueError("目标消息已不在当前对话中。")
                left = fetch("before", target[0], limit//2)
                rows = left + fetch("after", target[0]-1, limit-len(left))
            else:
                rows = fetch("after", after, limit) if after is not None else fetch("before", before, limit)
            if whole_turns and rows:
                # A visible user question starts a turn. Supplements stay with their original question.
                boundary = ("role='user' AND NOT coalesce(json_extract(meta,'$.hidden'),0) "
                            "AND NOT coalesce(json_extract(meta,'$.ui_hidden'),0) "
                            "AND NOT coalesce(json_extract(meta,'$.context_hidden'),0) "
                            "AND NOT coalesce(json_extract(meta,'$.same_turn_guidance'),0) "
                            "AND coalesce(json_extract(meta,'$.kind'),'')!='user_guidance'")
                first_pos, last_pos = rows[0]["position"], rows[-1]["position"]
                left = db.execute("SELECT position FROM messages WHERE conversation_id=? AND position<=? AND " +
                                  boundary + " ORDER BY position DESC LIMIT 1", (conversation_id,first_pos)).fetchone()
                right = db.execute("SELECT position FROM messages WHERE conversation_id=? AND position>? AND " +
                                   boundary + " ORDER BY position LIMIT 1", (conversation_id,last_pos)).fetchone()
                extra = "SELECT * FROM messages WHERE conversation_id=? AND position>=? AND position<? ORDER BY position"
                rows = (db.execute(extra,(conversation_id,left[0] if left else 0,first_pos)).fetchall() + rows +
                        db.execute(extra,(conversation_id,last_pos+1,right[0] if right else 2**63-1)).fetchall())
            first = rows[0]["position"] if rows else 0
            last = rows[-1]["position"] if rows else 0
            older = bool(rows and db.execute("SELECT 1 FROM messages WHERE conversation_id=? AND position<? LIMIT 1",
                                             (conversation_id,first)).fetchone())
            newer = bool(rows and db.execute("SELECT 1 FROM messages WHERE conversation_id=? AND position>? LIMIT 1",
                                             (conversation_id,last)).fetchone())
            count = db.execute("SELECT count(*) FROM messages WHERE conversation_id=?", (conversation_id,)).fetchone()[0]
        return {"messages":[self.storage._message_row_to_dict(row) for row in rows], "total":count,
                "before":first if older else None, "after":last if newer else None, "has_more":older, "has_newer":newer,
                "ledger_start":first, "message_positions":{row["id"]:row["position"] for row in rows}}

    def project_window(self, db, conversation_id, window, timeline, compact):
        from core.conversation_render import project_visible_messages

        projection_input = window["messages"]
        completions = []
        if compact and projection_input:
            tasks = {obj.get("task_id") for m in projection_input if isinstance(obj := m.get("result_obj"),dict)
                     and obj.get("background_tool") and obj.get("status") in ("running","queued") and obj.get("task_id")}
            task_ids = list(tasks)
            for offset in range(0,len(task_ids),200):
                batch = task_ids[offset:offset+200]
                marks = ",".join("?" for _ in batch)
                rows = db.execute(f"""SELECT * FROM messages WHERE conversation_id=? AND json_extract(meta,'$.kind')='tool_completion'
                    AND json_extract(meta,'$.task_id') IN ({marks}) UNION ALL SELECT * FROM messages WHERE conversation_id=?
                    AND json_extract(result_obj,'$.background_tool')=1 AND json_extract(result_obj,'$.status')='completed'
                    AND json_extract(result_obj,'$.task_id') IN ({marks}) ORDER BY position""",
                    (conversation_id,*batch,conversation_id,*batch))
                completions.extend(self.storage._message_row_to_dict(row) for row in rows)
        return project_visible_messages(projection_input, completion_records=completions,
                                        timeline_events=timeline)

    def questions(self, cid, before=None):
        from core.chat_links import chat_text
        with self.storage._connect() as db:
            rows = db.execute("""SELECT id, position, substr(coalesce(json_extract(meta,'$.display_content'),content,''),1,220),
                    json_extract(meta,'$.chat_links')
                FROM messages WHERE conversation_id=? AND role='user' AND position<?
                AND NOT coalesce(json_extract(meta,'$.hidden'),0) AND NOT coalesce(json_extract(meta,'$.ui_hidden'),0)
                AND NOT coalesce(json_extract(meta,'$.context_hidden'),0) AND NOT coalesce(json_extract(meta,'$.same_turn_guidance'),0)
                AND NOT coalesce(json_extract(meta,'$.embedded_agent_result'),0)
                AND coalesce(json_extract(meta,'$.kind'),'') NOT IN
                    ('skill_context','skill_context_update','skill_state_update','runtime_context','user_guidance','peer_message')
                ORDER BY position DESC LIMIT 81""", (cid, int(before) if before is not None else 2**63-1)).fetchall()
        return {"items":[{"id":r[0],"text":chat_text(r[2],json.loads(r[3]) if r[3] else None)[:160]}
                         for r in rows[:80]], "before":rows[79][1] if len(rows)>80 else None}

    def position_events(self, conversation_id, events, *, connection):
        """Read-only provenance from the same snapshot as the message window.

        A source outside the page is still saved. Tool-result source_message_id
        identifies the calling assistant, so results use their own call identity.
        Only lightweight identities are read; neither messages nor events mutate.
        """
        if not events:
            return []
        sources, results = {}, {}
        payloads = [event.get("payload", event) for event in events]
        identities = {p["source_message_id"] for p in payloads if p.get("source_message_id")
                      and p.get("type") in {"thinking", "content", "content_snapshot", "tool_call"}}
        calls = {(p.get("data") or {}).get("id") for p in payloads if p.get("type") == "tool_result"}
        for field, values, role in (("id", identities, "assistant"), ("tool_call_id", calls, "tool")):
            ids = list(values)
            for start in range(0, len(ids), 400):
                batch = ids[start:start+400]
                marks = ",".join("?" for _ in batch)
                rows = connection.execute(f"SELECT {field},json_extract(meta,'$.turn_id'),position "
                    f"FROM messages WHERE conversation_id=? AND role=? AND {field} IN ({marks})",
                    (conversation_id, role, *batch))
                for identity, turn, pos in rows:
                    if role == "assistant":
                        sources[identity] = (turn, pos)
                    else:
                        results[(turn, identity)] = pos
        positioned = []
        for event in events:
            payload = event.get("payload", event)
            kind, run = payload.get("type"), payload.get("run_id")
            if kind == "tool_result":
                position = results.get((run, (payload.get("data") or {}).get("id")))
            elif kind in {"thinking", "content", "content_snapshot", "tool_call"}:
                owner, position = sources.get(payload.get("source_message_id"), (None, None))
                if owner and owner != run:
                    position = None
            else:
                positioned.append(event)
                continue
            positioned.append({**event, "persisted_position": position})
        return positioned

    def summarize_conversations(self, records):
        """Project existing draft/view data without rewriting history or activity dates."""
        from core.conversation_drafts import history_record_has_content, history_record_title
        keys = [prefix + row["id"] for row in records for prefix in ("draft:", "view:")]
        states = {}
        with self.storage._connect() as db:
            for start in range(0, len(keys), 400):
                batch = keys[start:start + 400]
                states.update((row["key"], json.loads(row["value"])) for row in db.execute(
                    "SELECT key,value FROM desktop_view_state WHERE key IN (" + ",".join("?" for _ in batch) + ")", batch))
        result = []
        for record in records:
            meta = dict(record.get("meta") or {})
            cid = record["id"]
            draft = states.get("draft:" + cid)
            view = states.get("view:" + cid) or {}
            if draft is not None:
                meta["composer_draft"] = {"text": draft.get("text", ""), "files": draft.get("attachments", [])}
            if "selected_skill_names" not in meta:
                meta["selected_skill_names"] = view.get("selectedSkills", [])
            if any(item.get("text") != item.get("saved") for item in view.get("editors", [])):
                meta["has_file_changes"] = True
            projected = {**record, "meta": meta}
            result.append({**record, "has_content": history_record_has_content(projected),
                           "display_title": history_record_title(projected)})
        return result
