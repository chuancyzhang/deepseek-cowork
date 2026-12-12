"""Open a pre-redesign profile directly through the real desktop service."""
from contextlib import closing
from http.server import ThreadingHTTPServer
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from uuid import uuid4

from test_desktop_service import Provider, QA_ROOT, ServiceClient


class LegacyProfileTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=QA_ROOT)
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        self.profile, history = root / "profile", root / "旧聊天记录"
        self.original, self.current = root / "原工作目录", root / "已移动的项目"
        for path in (self.profile, history, self.current):
            path.mkdir()
        self.database = history / "chat_history.sqlite"
        self.project_key = os.path.normcase(str(self.original))
        self.group = uuid4().hex
        self.seed_old_profile()
        server = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
        self.addCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        self.url = f"http://127.0.0.1:{server.server_port}/v1"

    def seed_old_profile(self):
        # Freeze the old wire format. In particular, no new profile writers,
        # home settings, reusable-task fields or desktop run records are used.
        path = str(self.original)
        config = {
            "chat_history_dir": str(self.database.parent),
            "projects": [{"name": "经营分析", "path": str(self.current), "previous_paths": [path]}],
            "favorites": [{
                "id": "fav-old", "name": "周报", "revision": 7, "prompt": "汇总本周进展",
                "execution_mode": "workspace", "workspace_dir": path, "skill_names": ["data-analysis"],
                "schedule": {"schedule_type": "weekly", "enabled": False, "weekdays": [2],
                             "time_of_day": "09:25", "prompt_mode": "custom", "custom_prompt": "核对上周数据"},
            }],
            "favorite_run_history": [{"id": "old-run", "favorite_id": "fav-old", "favorite_name": "周报",
                                      "status": "completed", "session_id": "old", "summary": "上周已核对"}],
        }
        (self.profile / "config.json").write_text(json.dumps(config, ensure_ascii=False), encoding="utf-8")
        meta = {"workspace_source": "project", "workspace_dir": path, "workspace_path": path}
        layout = {"groups": [{"id": self.group, "name": "原分组"}], "chats": {"old": self.group},
                  "projects": {self.project_key: {"path": path, "group_id": self.group, "pinned_at": 123}}}
        with closing(sqlite3.connect(self.database)) as db, db:
            db.executescript("""
                CREATE TABLE conversations (
                    id TEXT PRIMARY KEY, title TEXT, created_at INTEGER, updated_at INTEGER, status TEXT, meta TEXT);
                CREATE TABLE messages (
                    id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT,
                    tool_calls TEXT, reasoning_content TEXT, content_parts TEXT, meta TEXT, result_obj TEXT,
                    token_count INTEGER, tool_call_id TEXT, position INTEGER, created_at INTEGER,
                    FOREIGN KEY(conversation_id) REFERENCES conversations(id) ON DELETE CASCADE);
                CREATE TABLE desktop_view_state (
                    key TEXT PRIMARY KEY, value TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0);
            """)
            db.execute("INSERT INTO conversations VALUES ('old','历史分析',100,120,'active',?)", (json.dumps(meta),))
            db.executemany("INSERT INTO messages(id,conversation_id,role,content,position,created_at) "
                           "VALUES (?, 'old', ?, ?, ?, ?)",
                           [("u1", "user", "上周新增多少客户？", 0, 100), ("a1", "assistant", "新增十八位。", 1, 120)])
            db.execute("INSERT INTO desktop_view_state VALUES ('sidebar_layout', ?, 3)", (json.dumps(layout),))

    def local_model(self, client):
        return client.call("settings.save_model", name="本地验证", model_name="fixture",
                           api_key="test-only", base_url=self.url)["selected_model_id"]

    def test_continue_chat_and_edit_group_after_project_moved(self):
        self.original.mkdir()
        with closing(ServiceClient(self.profile)) as client:
            call = client.call
            page = call("conversation.list", sidebar=True)
            self.assertIn("old", [row["id"] for row in page["conversations"]])
            layout = page["sidebar"]["value"]
            self.assertEqual(layout["chats"]["old"], self.group)
            self.assertEqual(layout["projects"][self.project_key]["group_id"], self.group)
            self.assertEqual(layout["projects"][self.project_key]["pinned_at"], 123)
            old = call("conversation.get", conversation_id="old")
            self.assertEqual([m["id"] for m in old["messages"]], ["u1", "a1"])
            self.assertEqual(old["meta"]["workspace_dir"], str(self.original))
            fresh = call("conversation.create", project_path=str(self.original))
            self.assertEqual(fresh["meta"]["workspace_dir"], str(self.current))
            call("sidebar.rename_group", group_id=self.group, name="本周跟进")
            call("sidebar.pin_project", path=str(self.current), pinned=False)
            call("conversation.send", conversation_id="old", request_id=uuid4().hex, message_id=uuid4().hex,
                 text="其中有几位回访过？", model_id=self.local_model(client))
            continued = client.wait_run("old")
            self.assertEqual(continued["run"]["status"], "completed")
            context = [m["content"] for m in Provider.requests[-1]["messages"] if m["role"] in ("user", "assistant")]
            self.assertEqual(context[-3:], ["上周新增多少客户？", "新增十八位。", "其中有几位回访过？"])

        with closing(ServiceClient(self.profile)) as client:
            restored = client.call("conversation.get", conversation_id="old")
            self.assertEqual(restored["messages"], continued["messages"])
            self.assertEqual(restored["meta"]["workspace_dir"], str(self.original))
            project, = client.call("project.list")
            self.assertEqual(project["previous_paths"], [str(self.original)])
            self.assertEqual(project["path"], str(self.current))
            layout = client.call("app.bootstrap")["sidebar"]["value"]
            self.assertEqual(layout["groups"], [{"id": self.group, "name": "本周跟进"}])
            self.assertEqual(layout["chats"]["old"], self.group)
            self.assertEqual(layout["projects"], {self.project_key: {
                "path": str(self.original), "group_id": self.group, "pinned_at": 0}})
        with closing(sqlite3.connect(self.database)) as db:
            rows = db.execute("SELECT id FROM messages WHERE conversation_id='old' ORDER BY position").fetchall()
            self.assertEqual([row[0] for row in rows], [m["id"] for m in continued["messages"]])

    def test_edit_and_run_previous_favorite_without_converting_it(self):
        # A physical move leaves only the current folder on disk. The old
        # favorite still references the alias saved in previous_paths.
        self.assertFalse(self.original.exists())
        with closing(ServiceClient(self.profile)) as client:
            self.local_model(client)
            task, = client.call("favorites.list")
            self.assertEqual((task["id"], task["revision"], task["prompt"]), ("fav-old", 7, "汇总本周进展"))
            self.assertFalse(task.get("reusable"))
            self.assertFalse(task["schedule"]["enabled"])
            self.assertEqual(task["configuration_issues"], [])
            saved = client.call("favorites.save", value={**task, "prompt": "汇总本周进展和退款"})
            self.assertEqual(saved["revision"], 8)
            receipt = client.call("favorites.run", id="fav-old", request_id="legacy-once")
            result = client.wait_run(receipt["conversation_id"])
            self.assertEqual(result["run"]["status"], "completed")
            # The old task keeps its path. New conversations resolve the
            # project's current folder, while the existing chat stays put.
            self.assertEqual(saved["workspace_dir"], str(self.original))
            self.assertEqual(result["meta"]["workspace_dir"], str(self.current))
            self.assertEqual(result["messages"][0]["content"], "汇总本周进展和退款")
        with closing(ServiceClient(self.profile)) as client:
            task, = client.call("favorites.list")
            self.assertEqual(task, saved)
            self.assertFalse(task.get("reusable"))
            self.assertEqual(task["skill_names"], ["data-analysis"])
            self.assertFalse(task["schedule"]["enabled"])
            self.assertEqual(task["schedule"]["time_of_day"], "09:25")
            self.assertEqual(task["schedule"]["custom_prompt"], "核对上周数据")
            replay = client.call("favorites.run", id="fav-old", request_id="legacy-once")
            self.assertEqual(replay["run_id"], receipt["run_id"])
            runs = client.call("favorites.history", task_id="fav-old")
            self.assertEqual(len(runs), 2)
            self.assertEqual({r["session_id"] for r in runs}, {"old", receipt["conversation_id"]})
            self.assertEqual(next(r["summary"] for r in runs if r["id"] == "old-run"), "上周已核对")
        self.assertFalse(self.original.exists())
