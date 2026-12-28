import os
import sys
import tempfile
import unittest


sys.path.append(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from core.clarify_mode import RUN_MODE_EXECUTION
from core.execution_authorization import ExecutionAuthorization
from core.skill_manager import SkillManager
from core.variable_store import (
    VARIABLE_KIND_SECRET,
    VARIABLE_KIND_TEXT,
    VariableStore,
    VariableStoreError,
)


class _TestProtector:
    def protect(self, value):
        return b"protected:" + bytes(value)[::-1]

    def unprotect(self, value):
        raw = bytes(value)
        if not raw.startswith(b"protected:"):
            raise ValueError("corrupt")
        return raw[len(b"protected:"):][::-1]


class _ConfigStub:
    def __init__(self, store):
        self.store = store

    def get(self, key, default=None):
        return default

    def get_variable_store(self):
        return self.store


class TestAppVariables(unittest.TestCase):
    def test_text_secret_storage_and_previous_restore(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            store = VariableStore(temp_dir, protector=_TestProtector())
            text = store.upsert("workspace", VARIABLE_KIND_TEXT, "D:/alpha")
            store.upsert("token", VARIABLE_KIND_SECRET, "never-write-this")
            with open(store.path, "r", encoding="utf-8") as stream:
                disk_text = stream.read()
            self.assertNotIn("never-write-this", disk_text)
            self.assertEqual(store.get_text_exact("workspace"), "D:/alpha")
            self.assertIsNone(store.get_text_exact("token"))
            self.assertEqual(store.get_text_by_id(text["id"]), "D:/alpha")
            store.upsert("workspace", VARIABLE_KIND_TEXT, "D:/beta", variable_id=text["id"])
            self.assertEqual(store.get_text_exact("workspace"), "D:/beta")
            store.restore_previous()
            self.assertEqual(store.get_text_exact("workspace"), "D:/alpha")

    def test_legacy_ai_permission_cannot_expose_a_secret(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            store = VariableStore(temp_dir, protector=_TestProtector())
            secret = store.upsert("地图AK", VARIABLE_KIND_SECRET, "encrypted-ak")
            self.assertFalse(secret["allow_ai_read"])
            updated = store.upsert(
                "地图AK",
                VARIABLE_KIND_SECRET,
                value=None,
                variable_id=secret["id"],
                allow_ai_read=True,
            )
            self.assertFalse(updated["allow_ai_read"])
            with self.assertRaises(VariableStoreError):
                store.get_text_by_id(updated["id"])
            with open(store.path, "r", encoding="utf-8") as stream:
                self.assertNotIn("encrypted-ak", stream.read())

    def test_corrupt_store_fails_explicitly(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            path = os.path.join(temp_dir, "app_variables.json")
            with open(path, "w", encoding="utf-8") as stream:
                stream.write("{broken")
            with self.assertRaisesRegex(VariableStoreError, "读取失败"):
                VariableStore(temp_dir, protector=_TestProtector()).list_public()

    @unittest.skipUnless(os.name == "nt", "Windows DPAPI only")
    def test_windows_dpapi_round_trip(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            store = VariableStore(temp_dir)
            store.upsert(
                "real-token",
                VARIABLE_KIND_SECRET,
                "dpapi-secret",
                allow_ai_read=True,
            )
            self.assertIsNone(store.get_text_exact("real-token"))
            with open(store.path, "r", encoding="utf-8") as stream:
                self.assertNotIn("dpapi-secret", stream.read())

    def test_legacy_lookup_absent_even_with_old_permission(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            store = VariableStore(temp_dir, protector=_TestProtector())
            store.upsert("plain", VARIABLE_KIND_TEXT, "visible")
            store.upsert("secret", VARIABLE_KIND_SECRET, "hidden")
            store.upsert("allowed-secret", VARIABLE_KIND_SECRET, "allowed", allow_ai_read=True)
            manager = SkillManager(
                workspace_dir=temp_dir,
                config_manager=_ConfigStub(store),
                auto_load=False,
                load_mcp_tools=False,
            )
            local_context = {
                "run_context": {"mode": RUN_MODE_EXECUTION, "app_variable_access": True},
                "discovered_tool_names": set(),
            }
            local_context["execution_authorization"] = ExecutionAuthorization(
                "variables-test", "run", False, os.path.join(temp_dir, "artifacts")
            )
            initial_names = {
                item["function"]["name"]
                for item in manager.get_tool_definitions(run_context=local_context["run_context"])
            }
            self.assertNotIn("lookup_app_variable", initial_names)
            self.assertNotIn("lookup_app_variable", manager.tools)
            self.assertFalse(hasattr(manager, "_lookup_app_variable"))


if __name__ == "__main__":
    unittest.main()
