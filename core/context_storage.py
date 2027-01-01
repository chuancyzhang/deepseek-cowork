"""Durable context projections and read-only access to saved chat messages."""

import hashlib
import json
import logging
import os
import sqlite3
import time
from datetime import date, datetime, timedelta

from .conversation_integrity import canonical_ledger_message
from .enterprise_capabilities import scope_prompt_messages
from .sidebar_projects import project_paths
from .sidebar_search import search_tokens, workspace_key


log = logging.getLogger(__name__)

# Cross-chat reads expose the conversation text, never injected instructions,
# provider reasoning, tool payloads or the hidden suffix of a user message.
_CHAT_TEXT = """CASE WHEN m.role='user' THEN coalesce(json_extract(m.meta,'$.display_content'),m.content)
                 ELSE m.content END"""
_CHAT_MESSAGE = f"""m.role IN ('user','assistant') AND coalesce(m.tool_calls,'') IN ('','[]','null')
    AND NOT (coalesce(json_extract(m.meta,'$.hidden'),0)
        OR coalesce(json_extract(m.meta,'$.ui_hidden'),0)
        OR coalesce(json_extract(m.meta,'$.context_hidden'),0)
        OR coalesce(json_extract(m.meta,'$.ui_visible_fragment'),0)
        OR coalesce(json_extract(m.meta,'$.embedded_agent_result'),0))
    AND json_type(m.meta,'$.enterprise_prompt_scope') IS NULL
    AND (json_type(m.meta,'$.original_message_id') IS NULL OR NOT EXISTS (
        SELECT 1 FROM conversations owner WHERE owner.id=m.conversation_id
        AND json_extract(owner.meta,'$.owner_conversation_id') IS NOT NULL))
    AND coalesce(json_extract(m.meta,'$.kind'),'') NOT IN
        ('runtime_context','runtime_context_update','runtime_instruction','skill_context',
         'skill_context_update','skill_state_update','context_checkpoint','tool_completion')
    AND coalesce(json_extract(m.meta,'$.ui_reply_kind'),'') != 'stage'
    AND length({_CHAT_TEXT})>0"""


def _chat_date(value, *, following=False):
    try:
        day = date.fromisoformat(str(value)) + timedelta(days=int(following))
        return datetime.combine(day, datetime.min.time()).timestamp()
    except (ValueError, OverflowError, OSError) as exc:
        raise ValueError("请使用 YYYY-MM-DD 格式的本地日期。") from exc


def _personal_chats(db, ids=None, *, linkable=False):
    """Apply the same boundary to search, direct reads and citation navigation."""
    if ids is not None and not ids:
        return {}
    links_only = """
            AND NOT coalesce(json_extract(c.meta,'$.creation_session'),0)
            AND coalesce(json_extract(c.meta,'$.sidebar_visibility'),'')!='schedule_only'
            ORDER BY c.updated_at DESC""" if linkable else ""
    rows = db.execute("""
        SELECT c.id, c.title, json_extract(c.meta,'$.owner_conversation_id') AS owner,
            coalesce(json_extract(c.meta,'$.archived'),0) AS archived,
            coalesce(json_extract(c.meta,'$.workbench_project_path'),
            CASE WHEN json_extract(c.meta,'$.workspace_source')!='chat' OR json_extract(c.meta,'$.workspace_source') IS NULL
                 THEN coalesce(json_extract(c.meta,'$.workspace_dir'),json_extract(c.meta,'$.workspace_path')) END) AS path
        FROM conversations c WHERE """ + ("c.id IN (SELECT value FROM json_each(?)) AND " if ids else "") + """
            coalesce(json_extract(c.meta,'$.deleted_at'),0)=0
            AND NOT coalesce(json_extract(c.meta,'$.team_space_required'),0)
            AND coalesce(json_extract(c.meta,'$.workspace_source'),'')!='team_space'
            AND coalesce(json_extract(c.meta,'$.im_provider'),'')=''
            AND NOT EXISTS (SELECT 1 FROM conversation_team_spaces WHERE conversation_id=c.id)
            AND NOT EXISTS (SELECT 1 FROM im_sessions WHERE conversation_id=c.id)
        """ + links_only, (json.dumps(ids),) if ids else ())
    return {row["id"]: dict(row) for row in rows}


def message_fingerprint(message):
    value = canonical_ledger_message(message)
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True,
                                    separators=(",", ":")).encode("utf-8")).hexdigest()


def source_fingerprints(messages):
    return [{"id": str(m["id"]), "hash": message_fingerprint(m)}
            for m in messages if isinstance(m, dict) and m.get("id")]


class ContextStorage:
    def _ensure_context_schema(self):
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            columns = {row[1] for row in conn.execute("PRAGMA table_info(conversations)")}
            if "context_revision" not in columns:
                conn.execute("ALTER TABLE conversations ADD COLUMN context_revision INTEGER NOT NULL DEFAULT 0")
            conn.executescript("""
                CREATE TABLE IF NOT EXISTS context_windows (
                    id TEXT PRIMARY KEY,
                    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
                    ordinal INTEGER NOT NULL,
                    previous_id TEXT NOT NULL DEFAULT '',
                    run_id TEXT NOT NULL,
                    history_revision INTEGER NOT NULL,
                    status TEXT NOT NULL,
                    covered_ids TEXT NOT NULL,
                    source_fingerprints TEXT NOT NULL,
                    created_at REAL NOT NULL,
                    UNIQUE(conversation_id, ordinal)
                );
                CREATE UNIQUE INDEX IF NOT EXISTS idx_context_active
                    ON context_windows(conversation_id) WHERE status = 'active';
                CREATE TABLE IF NOT EXISTS context_checkpoints (
                    window_id TEXT PRIMARY KEY REFERENCES context_windows(id) ON DELETE CASCADE,
                    version INTEGER NOT NULL,
                    content TEXT NOT NULL,
                    runtime_state TEXT NOT NULL,
                    seed_messages TEXT NOT NULL
                );
            """)

    def context_revision(self, conversation_id):
        with self._connect() as conn:
            row = conn.execute("SELECT context_revision FROM conversations WHERE id = ?",
                               (conversation_id,)).fetchone()
            if row is None:
                return 0  # The initial UI save may still be queued; prepare is its barrier.
            return int(row[0])

    def _check_context_source(self, conn, conversation_id, fingerprints, revision):
        row = conn.execute("SELECT context_revision FROM conversations WHERE id = ?",
                           (conversation_id,)).fetchone()
        if row is None or int(row[0]) != int(revision):
            raise ValueError("历史已改变，请基于当前历史重新整理上下文。")
        expected = {str(item["id"]): item["hash"] for item in fingerprints}
        ids = list(expected)
        for start in range(0, len(ids), 400):
            batch = ids[start:start + 400]
            rows = conn.execute(
                "SELECT * FROM messages WHERE conversation_id = ? AND id IN ("
                + ",".join("?" for _ in batch) + ")", [conversation_id, *batch],
            ).fetchall()
            if len(rows) != len(batch):
                raise ValueError("部分消息尚未保存或已改变，未切换上下文。")
            for message_row in rows:
                message = self._message_row_to_dict(message_row)
                if message_fingerprint(message) != expected[message["id"]]:
                    raise ValueError("上下文来源与已保存历史不一致，未切换上下文。")

    def check_context_source(self, conversation_id, fingerprints, revision):
        with self._connect() as conn:
            self._check_context_source(conn, conversation_id, fingerprints, revision)
        return {"revision": int(revision), "message_count": len(fingerprints)}

    def get_context_window(self, conversation_id, window_id=None):
        with self._connect() as conn:
            predicate = "w.id = ?" if window_id else "w.status = 'active'"
            params = [conversation_id, window_id] if window_id else [conversation_id]
            row = conn.execute(
                "SELECT w.*, c.version, c.content, c.runtime_state, c.seed_messages "
                "FROM context_windows w JOIN context_checkpoints c ON c.window_id = w.id "
                "WHERE w.conversation_id = ? AND " + predicate, params,
            ).fetchone()
        if row is None:
            return None
        result = dict(row)
        for key in ("covered_ids", "source_fingerprints", "content", "runtime_state", "seed_messages"):
            result[key] = json.loads(result[key])
        return result

    def commit_context_window(self, conversation_id, payload):
        """Compare-and-swap a projection, after its source is durably saved."""
        with self._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            return self._commit_context_window(conn, conversation_id, payload)

    def _commit_context_window(self, conn, conversation_id, payload, *, now=None, apply=True):
        now = time.time() if now is None else now
        existing = conn.execute("SELECT conversation_id, status FROM context_windows WHERE id = ?",
                                (payload["id"],)).fetchone()
        if existing:
            if existing[0] != conversation_id or existing[1] == "invalid":
                raise ValueError("上下文提交身份已失效。")
            return {"window_id": payload["id"], "outcome": "unchanged"}
        if now > float(payload["expires_at"]):
            raise ValueError("上下文提交已过期，请重新整理。")
        self._check_context_source(conn, conversation_id, payload["source_fingerprints"],
                                   payload["history_revision"])
        active = conn.execute(
            "SELECT id FROM context_windows WHERE conversation_id = ? AND status = 'active'",
            (conversation_id,),
        ).fetchone()
        if (active[0] if active else "") != payload.get("previous_id", ""):
            raise ValueError("活动上下文已改变，未重复切换。")
        ordinal = conn.execute(
            "SELECT COALESCE(MAX(ordinal), 0) + 1 FROM context_windows WHERE conversation_id = ?",
            (conversation_id,),
        ).fetchone()[0]
        if not apply:
            return {"window_id": payload["id"], "outcome": "committed", "ordinal": ordinal}
        conn.execute("UPDATE context_windows SET status = 'closed' WHERE conversation_id = ? AND status = 'active'",
                     (conversation_id,))
        dump = lambda value: json.dumps(value, ensure_ascii=False, separators=(",", ":"))
        conn.execute(
            "INSERT INTO context_windows VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)",
            (payload["id"], conversation_id, ordinal, payload.get("previous_id", ""),
             payload["run_id"], payload["history_revision"], dump(payload["covered_ids"]),
             dump(payload["source_fingerprints"]), now),
        )
        conn.execute("INSERT INTO context_checkpoints VALUES (?, 1, ?, ?, ?)",
                     (payload["id"], dump(payload["content"]), dump(payload["runtime_state"]),
                      dump(payload["seed_messages"])))
        return {"window_id": payload["id"], "outcome": "committed", "ordinal": ordinal}

    def _invalidate_context_for_rewrite(self, conn, conversation_id, messages):
        """Called inside the existing, user-authorized history rewrite transaction."""
        new_hashes = {m["id"]: message_fingerprint(m) for m in messages if m.get("id")}
        new_positions = {m["id"]: index for index, m in enumerate(messages) if m.get("id")}
        old_positions = {row["id"]: row["position"] for row in conn.execute(
            "SELECT id, position FROM messages WHERE conversation_id = ?", (conversation_id,))}
        windows = conn.execute(
            "SELECT id, source_fingerprints FROM context_windows "
            "WHERE conversation_id = ? AND status != 'invalid' ORDER BY ordinal", (conversation_id,),
        ).fetchall()
        invalid = False
        last_valid = None
        for window in windows:
            fingerprints = json.loads(window["source_fingerprints"])
            ids = [item["id"] for item in fingerprints]
            invalid |= any(new_hashes.get(item["id"]) != item["hash"] for item in fingerprints)
            invalid |= sorted(ids, key=lambda mid: old_positions.get(mid, -1)) != sorted(
                ids, key=lambda mid: new_positions.get(mid, -1))
            if invalid:
                conn.execute("UPDATE context_windows SET status = 'invalid' WHERE id = ?", (window["id"],))
            else:
                last_valid = window["id"]
        conn.execute("UPDATE conversations SET context_revision = context_revision + 1 WHERE id = ?",
                     (conversation_id,))
        conn.execute("UPDATE context_windows SET history_revision = history_revision + 1 "
                     "WHERE conversation_id = ? AND status != 'invalid'", (conversation_id,))
        if invalid and last_valid:
            conn.execute("UPDATE context_windows SET status = 'active' WHERE id = ?", (last_valid,))

    def context_history_search(self, conversation_id, query, cursor=0, limit=10, *, enterprise_prompt_scope=None,
                               exclude_id=""):
        query = str(query or "").strip()
        if not query or len(query) > 200:
            raise ValueError("请输入 1–200 个字符的检索内容。")
        limit, cursor = min(20, max(1, int(limit))), max(0, int(cursor or 0))
        deadline = time.monotonic() + 2.0
        with self._connect() as conn:
            conn.set_progress_handler(lambda: int(time.monotonic() > deadline), 1000)
            # Literal FTS phrase + explicit substring matching for unsegmented Chinese.
            phrase = 'content : "' + query.replace('"', '""') + '"'
            try:
                rows = conn.execute("""
                    SELECT id, role, position, created_at, substr(content, 1, 600) AS excerpt
                    FROM messages WHERE conversation_id = ? AND position >= ? AND id != ?
                    AND (? IS NULL OR CASE WHEN json_valid(meta) THEN
                        json_type(meta, '$.enterprise_prompt_scope') IS NULL OR
                        (? <> '' AND json_extract(meta, '$.enterprise_prompt_scope') = ?)
                        ELSE 1 END)
                    AND (NOT EXISTS (SELECT 1 FROM json_each(?) k
                                     WHERE instr(lower(coalesce(content,'')), lower(k.value)) = 0) OR rowid IN
                         (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?))
                    ORDER BY position LIMIT ?
                """, (conversation_id, cursor, exclude_id, enterprise_prompt_scope, enterprise_prompt_scope,
                      enterprise_prompt_scope, json.dumps(query.split()), phrase, limit + 1)).fetchall()
            except sqlite3.OperationalError as exc:
                if "interrupt" in str(exc).lower():
                    raise ValueError("历史检索超过 2 秒，请使用更具体的关键词。") from exc
                raise
        return {"matches": [dict(row) for row in rows[:limit]],
                "next_cursor": rows[limit]["position"] if len(rows) > limit else None}

    def search_chat_history(self, current, query="", *, scope="all", project="", projects=(), conversation_id="",
                            start_date=None, end_date=None, cursor=0, limit=10, cancel_check=None, exclude_id=""):
        query, project = str(query or "").strip(), str(project or "").strip()
        terms = list(dict.fromkeys(query.split()))
        if len(query) > 200 or len(terms) > 8 or scope not in ("current", "project", "all"):
            raise ValueError("请使用最多 8 个关键词、总长不超过 200 字符，并选择 current、project 或 all。")
        limit, cursor = min(20, max(1, int(limit))), max(0, int(cursor))
        start = _chat_date(start_date) if start_date else None
        end = _chat_date(end_date, following=True) if end_date else None
        if start is not None and end is not None and start >= end:
            raise ValueError("开始日期不能晚于结束日期。")
        if query:
            self.prepare_sidebar_search(cancel_check)
        # Resolve project renames just like the sidebar. An independent chat has
        # no project, even if Cowork assigned it a working directory.
        roots = {workspace_key(path): item for item in projects for path in project_paths(item) if path}
        with self._connect() as db:
            db.execute("BEGIN")
            chats = _personal_chats(db, [current, conversation_id] if conversation_id else
                                    ([current] if scope == "current" else None))
            if current not in chats:
                raise ValueError("当前聊天无法查询其他聊天。")
            if conversation_id and conversation_id not in chats:
                raise ValueError("指定聊天已删除或不在可读取范围内。")
            for chat in chats.values():
                path = chat.pop("path") or ""
                item = roots.get(workspace_key(path), {})
                chat["root"] = workspace_key(item.get("path") or path)
                chat["project"] = item.get("name") or os.path.basename(path)
            root = chats[current]["root"]
            if scope == "project" and not root:
                raise ValueError("当前聊天不属于项目。请用 all 并按项目名称查找。")
            ids = [cid for cid, chat in chats.items()
                   if (not conversation_id or cid == conversation_id)
                   and (scope != "current" or cid == current) and (scope != "project" or chat["root"] == root)
                   and project.casefold() in chat["project"].casefold()]
            # Keep the topic mandatory. Generic qualifiers like “时间” should
            # help locate a decision without bringing in unrelated projects.
            topic = terms[0] if terms else ""
            titles = [cid for cid in ids if topic.casefold() in (chats[cid]["title"] or "").casefold()]
            phrase = 'content : (' + ' OR '.join('"' + search_tokens(term) + '"' for term in terms) + ')'
            params = dict(ids=json.dumps(ids), titles=json.dumps(titles), start=start, end=end,
                          terms=json.dumps(terms), topic=topic, phrase=phrase, size=limit + 1, cursor=cursor,
                          exclude_id=exclude_id)
            dates = "m.id!=:exclude_id AND (:start IS NULL OR m.created_at>=:start) AND (:end IS NULL OR m.created_at<:end)"
            # A specific link can be browsed backwards without first guessing a keyword.
            # Search the content column only and recheck the visible text, since
            # the index also covers internal attachment and reference suffixes.
            hits = f"""SELECT (SELECT m.rowid FROM messages m WHERE m.conversation_id=t.value AND {dates}
                       AND {_CHAT_MESSAGE} ORDER BY m.position DESC LIMIT 1),0,1 FROM json_each(:titles) t"""
            if conversation_id and not terms:
                hits = f"""SELECT m.rowid,0,1 FROM messages m WHERE m.conversation_id IN
                        (SELECT value FROM json_each(:ids)) AND {dates} AND {_CHAT_MESSAGE}"""
            if terms:
                hits += f""" UNION ALL SELECT m.rowid,count(*),min(instr(lower({_CHAT_TEXT}),lower(k.value)))
                    FROM sidebar_message_fts f JOIN messages m ON m.rowid=f.rowid CROSS JOIN json_each(:terms) k
                    WHERE sidebar_message_fts MATCH :phrase AND m.conversation_id IN (SELECT value FROM json_each(:ids))
                    AND (m.conversation_id IN (SELECT value FROM json_each(:titles))
                         OR instr(lower({_CHAT_TEXT}),lower(:topic))>0)
                    AND {dates} AND {_CHAT_MESSAGE} AND instr(lower({_CHAT_TEXT}),lower(k.value))>0
                    GROUP BY m.rowid"""
            deadline = time.monotonic() + 4
            db.set_progress_handler(lambda: int(time.monotonic() > deadline or (cancel_check and cancel_check())), 2000)
            try:
                rows = db.execute(f"""WITH hits(mid,score,pos) AS ({hits})
                    SELECT m.conversation_id,m.id,m.role,m.created_at,m.position,
                        substr({_CHAT_TEXT},max(1,h.pos-120),480) AS excerpt
                    FROM (SELECT mid,max(score) AS score,max(pos) AS pos FROM hits GROUP BY mid) h
                    JOIN messages m ON m.rowid=h.mid
                    ORDER BY h.score DESC,m.created_at DESC,m.conversation_id,m.position DESC LIMIT :size OFFSET :cursor""",
                    params).fetchall()
            except sqlite3.OperationalError as exc:
                if "interrupt" in str(exc).lower():
                    raise ValueError("历史检索已停止或超时，请缩小范围后重试。") from exc
                raise
        matches = []
        for row in rows[:limit]:
            chat = chats[row["conversation_id"]]
            matches.append({**dict(row), "title": chat["title"] or "未命名聊天", "project": chat["project"],
                            "is_current": row["conversation_id"] == current})
        log.info("history_search session=%s scope=%s hits=%d", current, scope, len(matches))
        return {"matches": matches, "next_cursor": cursor + limit if len(rows) > limit else None}

    def read_chat_history(self, current, target, message_id, offset=0, length=6000, radius=2):
        """Read saved conversation text without activating or updating either chat."""
        offset, length = max(0, int(offset)), min(12000, max(1, int(length)))
        radius = min(4, max(0, int(radius)))
        with self._connect() as db:
            db.execute("BEGIN")
            chats = _personal_chats(db, [current, target])
            if current not in chats or target not in chats:
                raise ValueError("来源聊天已删除或不在可读取范围内。")
            row = db.execute(f"""SELECT m.role,m.position,m.created_at,{_CHAT_TEXT} AS body FROM messages m
                WHERE m.conversation_id=? AND m.id=? AND {_CHAT_MESSAGE}""", (target, message_id)).fetchone()
            if not row:
                raise ValueError("原消息已修改、删除或不可见，请重新查找。")
            content = row["body"]
            source = {"conversation_id": target, "title": chats[target]["title"] or "未命名聊天",
                      "message_id": message_id, "created_at": row["created_at"],
                      "digest": hashlib.sha256(content.encode()).hexdigest()}
            end = offset + length
            result = {"history_source": source, "message_id": message_id, "role": row["role"],
                      "offset": offset, "content": content[offset:end], "total_chars": len(content),
                      "next_offset": end if end < len(content) else None}
            if radius:
                for key, op, order in (("before", "<", "DESC"), ("after", ">", "ASC")):
                    rows = db.execute(f"""SELECT m.id,m.role,m.created_at,substr({_CHAT_TEXT},1,800) AS excerpt
                        FROM messages m WHERE m.conversation_id=? AND m.position{op}? AND {_CHAT_MESSAGE}
                        ORDER BY m.position {order} LIMIT ?""", (target, row["position"], radius))
                    result[key] = [dict(item) for item in rows]
                result["before"].reverse()
        log.info("history_read session=%s source=%s message=%s", current, target, message_id)
        return result

    def context_history_read(self, conversation_id, message_id, offset=0, length=6000, *,
                             enterprise_prompt_scope=None, radius=None):
        offset, length = max(0, int(offset or 0)), min(12000, max(1, int(length)))
        with self._connect() as conn:
            row = conn.execute(f"SELECT m.*, ({_CHAT_MESSAGE}) AS chat_text FROM messages m WHERE conversation_id = ? AND id = ?",
                               (conversation_id, str(message_id))).fetchone()
        if radius is not None and row and row["chat_text"]:
            return self.read_chat_history(conversation_id, conversation_id, message_id, offset, length, radius)
        message = self._message_row_to_dict(row) if row else None
        if (message is None or (enterprise_prompt_scope is not None
                and not scope_prompt_messages([message], enterprise_prompt_scope))):
            raise ValueError("当前会话中没有这条历史消息，或该消息已被用户修改。")
        content = message.get("content") or ""
        if not isinstance(content, str):
            content = json.dumps(content, ensure_ascii=False)
        if not content and message.get("result_obj") is not None:
            content = json.dumps(message["result_obj"], ensure_ascii=False)
        end = offset + length
        return {"message_id": message["id"], "role": message["role"], "offset": offset,
                "content": content[offset:end], "total_chars": len(content),
                "next_offset": end if end < len(content) else None}
