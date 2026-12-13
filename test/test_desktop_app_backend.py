"""Saved code may run only for the version, app and project the user allowed."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from core.desktop_app_backend import AppBackend, BackendError
from core.desktop_store import DesktopChatStorage, DesktopStore


class AppBackendTests(unittest.TestCase):
    def setUp(self):
        root = TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root = Path(root.name)
        self.sqlite = self.root / "store.db"
        self.service = SimpleNamespace(store=DesktopStore(DesktopChatStorage(str(self.sqlite))),
                                       config=SimpleNamespace(data_dir=root.name), closing=False,
                                       sidebar=SimpleNamespace(find_project=lambda key: {"path": root.name}))
        self.backend = AppBackend(self.service)
        self.app = dict(app="app.example", project="", hash="1"*64, source="""
import sqlite3
def main(params, secrets):
    with sqlite3.connect('records.db') as db:
        db.execute('create table if not exists items (name text)')
        if params.get('add'):
            db.execute('insert into items values (?)', (params['add'],))
        return [row[0] for row in db.execute('select name from items')]
""")

    def call(self, action, **kwargs):
        return self.backend.dispatch("backend." + action, {**self.app, **kwargs})

    def test_design_never_executes_and_bad_entry_is_rejected(self):
        marker = self.root / "marker"
        self.call("check", source=f"open({str(marker)!r}, 'w')\ndef main(params, secrets): return 1")
        self.assertFalse(marker.exists())
        for source in ("def main(params): return 1", "pass", "def main(:"):
            with self.assertRaises(BackendError):
                self.call("check", source=source)
        with self.assertRaisesRegex(BackendError, "未启用"):
            self.call("run")

    def test_storage_survives_upgrade_and_rollback_without_transferring_grants(self):
        self.call("allow")
        self.assertEqual(self.call("run", params={"add": "记录一"}), ["记录一"])
        self.backend = AppBackend(self.service)
        for changes in ({"app": "app.copy"}, {"project": "D:/project"}, {"hash": "2"*64},
                        {"source": "def main(params, secrets): return 'changed'"}):
            with self.subTest(changes=changes), self.assertRaisesRegex(BackendError, "未启用"):
                self.call("run", **changes)
        for changes in ({"app": "app.copy"}, {"project": "D:/project"}):
            self.call("allow", **changes)
            self.assertEqual(self.call("run", **changes), [])
        self.call("allow", hash="2"*64)
        self.assertEqual(self.call("run", hash="2"*64, params={"add": "记录二"}), ["记录一", "记录二"])
        self.call("allow")
        self.assertEqual(self.call("run"), ["记录一", "记录二"])
        self.call("disable")
        with self.assertRaisesRegex(BackendError, "未启用"):
            self.call("run")
        self.assertTrue(self.call("status", project="D:/project")["enabled"])
        self.call("forget")
        self.assertFalse(self.call("status", project="D:/project")["enabled"])

    @unittest.skipUnless(os.name == "nt", "Uses the Windows credential protector")
    def test_protected_credentials_and_no_exception_messages_or_inherited_secrets(self):
        original = "fixture-private-value"
        code = """
import os
def main(params, secrets):
    if params.get('fail'): raise ValueError(secrets['KEY'])
    return [len(secrets['KEY']), 'TEST_ACCOUNT_TOKEN' in os.environ]
"""
        self.call("allow", source=code, secrets={"KEY": original})
        self.assertNotIn(original.encode(), self.sqlite.read_bytes())
        self.assertNotIn(original, str(self.call("status", source=code)))
        with patch.dict(os.environ, TEST_ACCOUNT_TOKEN="private"):
            self.assertEqual(self.call("run", source=code), [len(original), False])
        with self.assertRaises(BackendError) as error, self.assertLogs("desktop.app_backend") as logs:
            self.call("run", source=code, params={"fail": True})
        self.assertNotIn(original, str(error.exception) + str(logs.output))

    def test_timeout_stops_background_process_and_releases_slot(self):
        code = "import time\ndef main(params, secrets): time.sleep(8)"
        self.call("allow", source=code)
        with patch("core.desktop_app_backend.TIMEOUT", .3), self.assertRaisesRegex(BackendError, "超时"):
            self.call("run", source=code)
        self.assertFalse(self.backend.running)

    def test_current_project_folder_is_available_only_in_project(self):
        code = "import os\ndef main(params, secrets): return os.getenv('COWORK_PROJECT_DIR')"
        for key, expected in (("", None), ("D:/original", str(self.root))):
            self.call("allow", source=code, project=key)
            self.assertEqual(self.call("run", source=code, project=key), expected)
