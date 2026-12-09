"""Native-protected per-conversation mappings; short cross-process transactions."""
from __future__ import annotations

import json
import os
import sqlite3
import uuid
from contextlib import contextmanager, closing


class TokenVault:
    def __init__(self, scope, data_dir=None, protector=None):
        if data_dir is None:
            from core.env_utils import get_app_data_dir
            data_dir = get_app_data_dir()
        self.path = os.path.join(data_dir, "data_security", "mappings.sqlite3")
        self.scope = str(scope)
        self.protector = protector

    def crypt(self):
        if self.protector is None:
            from core.credential_protection import create_credential_protector
            self.protector = create_credential_protector(os.path.dirname(os.path.dirname(self.path)))
        return self.protector

    def _decode(self, row):
        if row is None:
            return {"namespace": uuid.uuid4().hex[:12], "key": uuid.uuid4().hex + uuid.uuid4().hex, "values": {}}
        return json.loads(self.crypt().unprotect(row[0]).decode("utf-8"))

    def _write(self, db, state):
        data = json.dumps(state, ensure_ascii=False).encode("utf-8")
        db.execute("INSERT OR REPLACE INTO mappings VALUES (?, ?)", (self.scope, self.crypt().protect(data)))

    @contextmanager
    def transaction(self):
        # Only the stable key is shared across scans. Never overwrite a concurrent delta.
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        query = "SELECT secret FROM mappings WHERE scope=?"
        with closing(sqlite3.connect(self.path, timeout=5)) as db, db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("CREATE TABLE IF NOT EXISTS mappings(scope TEXT PRIMARY KEY, secret BLOB NOT NULL)")
            db.execute("BEGIN IMMEDIATE")
            row = db.execute(query, (self.scope,)).fetchone()
            initial = self._decode(row)
            if not row:
                self._write(db, initial)
        delta = {"namespace": initial["namespace"], "key": initial["key"], "values": {}}
        yield delta
        if not delta["values"]:
            return
        with closing(sqlite3.connect(self.path, timeout=5)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            current = self._decode(db.execute(query, (self.scope,)).fetchone())
            if current["key"] != initial["key"]:
                raise ValueError("mapping_removed")
            values = current["values"]
            before = len(values)
            for token, value in delta["values"].items():
                if values.setdefault(token, value) != value:
                    raise ValueError("token_collision")
            if len(values) > 10000:
                raise ValueError("conversation_mapping_limit")
            if len(values) != before:
                self._write(db, current)

    def read(self):
        if not os.path.isfile(self.path):
            return {}
        with closing(sqlite3.connect("file:" + self.path.replace("\\", "/") + "?mode=ro", uri=True, timeout=5)) as db:
            row = db.execute("SELECT secret FROM mappings WHERE scope=?", (self.scope,)).fetchone()
            return self._decode(row)["values"] if row else {}

    def delete(self):
        if not os.path.isfile(self.path):
            return
        with closing(sqlite3.connect(self.path, timeout=5)) as db, db:
            db.execute("DELETE FROM mappings WHERE scope=? OR substr(scope,1,?)=?",
                       (self.scope, len(self.scope)+1, self.scope+"|"))
