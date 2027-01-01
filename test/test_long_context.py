import copy
import json
import os
import tempfile
import time
import unittest
from types import SimpleNamespace


from core.chat_save_queue import ChatSaveRequest, ChatSaveWorker, ContextSaveRequest
from core.chat_storage import ChatStorage
from core.context_storage import source_fingerprints
from core.context_window import ContextWindowManager
from core.long_context import (CheckpointError, ContextBudget, ContextCancelled, ContextError, ContextWindowBlocked, desktop_policy,
                               estimate_request, format_capacity, normalize_policy, validate_checkpoint)
from core.runtime_journal import RuntimeJournal


def checkpoint(refs=(), goal="finish the corrected task"):
    return {"goal": goal, "constraints": ["do not repeat completed operations"],
            "completed": [], "decisions": [], "pending": [], "next_steps": [], "refs": list(refs)}


class ContextFixture(unittest.TestCase):
    def setUp(self):

        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.storage = ChatStorage(os.path.join(self.temp.name, "chat_history.sqlite"))
        self.journal = RuntimeJournal(self.temp.name)
        self.messages = [{"id": "user-0", "role": "user", "content": "finish the task, never send email"}]
        self.storage.save_conversation_safely("s", self.messages)
        self.journal.begin_run("s", "run", writer_owner="ui:test", base_messages=self.messages)

    def payload(self, window="w1", previous="", messages=None):
        messages = messages or self.messages
        return {"id": window, "previous_id": previous, "run_id": "run", "history_revision": 0,
                "source_fingerprints": source_fingerprints(messages),
                "covered_ids": [m["id"] for m in messages], "content": checkpoint(),
                "seed_messages": [{"role": "user", "content": "checkpoint"}],
                "runtime_state": {"session_id": "s"}, "expires_at": time.time() + 10}


class TestContextStorage(ContextFixture):
    def test_cross_chat_search_read_and_isolation_without_compression(self):
        from core.long_context import history_search, history_read
        self.storage.update_conversation_meta("s", {"workspace_dir": "reports"})
        config = SimpleNamespace(get_projects=lambda: [{"name": "月报", "path": "reports", "previous_paths": ["old"]}])
        ctx = {"run_context": {"desktop_long_context": {"enabled": False}}, "chat_storage": self.storage,
               "conversation_id": "s", "config_manager": config}
        self.storage.save_conversation_safely("prior", [
            {"id": "a", "role": "user", "content": "先试行一周", "created_at": 1700000000},
            {"id": "h", "role": "user", "content": "不可公开", "meta": {"hidden": True}},
            {"id": "b", "role": "assistant", "content": "前言" * 450 + "假期调整", "reasoning_content": "不可公开"},
            {"id": "c", "role": "user", "content": "改为两周\n不可公开", "meta": {"display_content": "改为两周"}},
            {"id": "t", "role": "tool", "content": "不可公开", "tool_call_id": "x"},
        ], title="试运行安排", meta={"workspace_dir": "old"})
        for cid, meta in (("private", {"team_space_required": True}), ("trash", {"deleted_at": 1}),
                          ("other", {"workspace_source": "chat"}), ("im", {})):
            self.storage.save_conversation_safely(cid, [{"role": "user", "id": cid, "content": "假期调整"}], meta=meta)
        with self.storage._connect() as db:
            db.execute("INSERT INTO im_sessions(provider,im_user_id,conversation_id) VALUES ('test','1','im')")
        before = self.storage.get_messages("prior")
        candidates = set()
        exact = {**ctx, "chat_candidates": candidates}
        page = history_search(conversation_id="cowork://chats/prior", limit=1, _context=exact)
        rest = history_search(conversation_id="prior", cursor=page["next_cursor"], _context=exact)
        self.assertEqual([m["id"] for m in page["matches"] + rest["matches"]], ["c", "b", "a"])
        self.assertEqual(candidates, {"prior"})
        self.assertEqual(history_search("不可公开", conversation_id="prior", _context=ctx)["matches"], [])
        self.assertEqual([m["id"] for m in history_search("假期", conversation_id="prior", _context=ctx)["matches"]], ["b"])
        for denied in ("private", "trash", "im", "missing"):
            with self.assertRaisesRegex(ValueError, "不在可读取范围"):
                history_search(conversation_id=denied, _context=exact)
        self.assertEqual(candidates, {"prior"})
        matches = history_search("假期", scope="project", _context=ctx)["matches"]
        self.assertEqual([(m["id"], m["title"], m["project"]) for m in matches], [("b", "试运行安排", "月报")])
        self.assertIn("假期", matches[0]["excerpt"])
        self.assertEqual(history_search("不可公开", scope="all", _context=ctx)["matches"], [])
        self.assertEqual(history_search("试运行", scope="all", _context=ctx)["matches"][0]["id"], "c")
        matches = history_search("试运行 假期 调整", scope="all", _context=ctx)["matches"]
        self.assertEqual([m["id"] for m in matches], ["b", "c"])
        self.assertEqual(history_search("finish task", _context=ctx)["matches"][0]["id"], "user-0")
        for scope in ("current", "all"):
            self.assertEqual(history_search("finish", scope=scope,
                _context={**ctx, "current_messages_snapshot": self.messages})["matches"], [])
        self.assertEqual(history_search(project="月报", end_date="2023-11-16", _context=ctx)["matches"][0]["id"], "a")
        page = history_search("假期", scope="all", limit=1, _context=ctx)
        more = history_search("假期", scope="all", cursor=page["next_cursor"], _context=ctx)
        self.assertEqual({m["id"] for m in page["matches"] + more["matches"]}, {"b", "other"})
        result = history_read("b", conversation_id="prior", length=16, _context=ctx)
        self.assertEqual(result["history_source"]["title"], "试运行安排")
        self.assertEqual(result["next_offset"], 16)
        self.assertEqual(result["before"][0]["id"], "a")
        self.assertEqual(result["after"][0]["excerpt"], "改为两周")
        self.assertNotIn("不可公开", str(result))
        for cid, mid in (("prior", "h"), ("prior", "t"), ("private", "private"), ("im", "im"),
                         ("trash", "trash"), ("other", "b")):
            with self.assertRaises(ValueError):
                history_read(mid, conversation_id=cid, _context=ctx)
        for blocked in ({**ctx, "is_subagent": True},
                        {**ctx, "run_context": {**ctx["run_context"], "team_space": {"member_id": "a"}}},
                        {**ctx, "run_context": {**ctx["run_context"], "channel": "feishu"}}):
            self.assertEqual(history_search(scope="all", _context=blocked)["status"], "denied")
            self.assertEqual(history_read("b", conversation_id="prior", _context=blocked)["status"], "denied")
        self.assertEqual(before, self.storage.get_messages("prior"))

    def test_atomic_cas_idempotency_and_restart(self):
        candidate = self.payload()
        self.storage.commit_context_window("s", candidate)
        self.assertEqual(self.storage.commit_context_window("s", candidate)["outcome"], "unchanged")
        with self.assertRaises(ValueError):
            self.storage.commit_context_window("s", self.payload("stale"))
        self.storage.commit_context_window("s", self.payload("w2", "w1"))
        reopened = ChatStorage(self.storage.db_path)
        self.assertEqual(reopened.get_context_window("s")["id"], "w2")
        self.assertEqual(reopened.get_context_window("s", "w1")["status"], "closed")
        self.assertEqual(len(reopened.get_messages("s")), 1)

    def test_failed_checkpoint_insert_rolls_back_old_window(self):
        self.storage.commit_context_window("s", self.payload())
        with self.storage._connect() as conn:
            conn.execute("CREATE TRIGGER fail_checkpoint BEFORE INSERT ON context_checkpoints BEGIN SELECT RAISE(ABORT, 'disk failure'); END")
        with self.assertRaises(Exception):
            self.storage.commit_context_window("s", self.payload("w2", "w1"))
        self.assertEqual(self.storage.get_context_window("s")["id"], "w1")
        self.assertIsNone(self.storage.get_context_window("s", "w2"))

    def test_source_change_expiry_and_other_session_rejected(self):
        candidate = self.payload()
        candidate["source_fingerprints"][0]["hash"] = "wrong"
        with self.assertRaises(ValueError):
            self.storage.commit_context_window("s", candidate)
        candidate = self.payload()
        candidate["expires_at"] = 0
        with self.assertRaises(ValueError):
            self.storage.commit_context_window("s", candidate)
        self.storage.save_conversation_safely("other", [{"id": "other-user", "role": "user", "content": "private"}])
        with self.assertRaises(ValueError):
            self.storage.commit_context_window("other", self.payload())
        with self.assertRaises(ValueError):
            self.storage.context_history_read("other", "user-0")

    def test_append_during_summary_keeps_boundary_valid(self):
        candidate = self.payload()
        self.storage.save_conversation_safely("s", self.messages + [{"id": "guidance", "role": "user", "content": "cancel email, write a draft only"}])
        self.storage.commit_context_window("s", candidate)
        self.assertNotIn("guidance", self.storage.get_context_window("s")["covered_ids"])

    def test_rewrite_invalidates_descendants_and_branch_has_own_window(self):
        self.storage.commit_context_window("s", self.payload())
        messages = self.messages + [{"id": "a1", "role": "assistant", "content": "evidence"}]
        self.storage.save_conversation_safely("s", messages)
        self.storage.commit_context_window("s", self.payload("w2", "w1", messages))
        saved = self.storage.get_messages("s")
        changed = [saved[0], {**saved[1], "content": "changed evidence"}]
        self.storage.rewrite_conversation_safely("s", changed,
            expected_messages_hash=RuntimeJournal.messages_hash(saved), expected_revision=0)
        self.assertEqual(self.storage.get_context_window("s")["id"], "w1")
        self.assertEqual(self.storage.get_context_window("s", "w2")["status"], "invalid")
        self.assertEqual(self.storage.context_revision("s"), 1)
        self.storage.save_conversation_safely("branch", [{"id": "branch-u", "role": "user", "content": "branch"}])
        self.assertIsNone(self.storage.get_context_window("branch"))

    def test_literal_search_chinese_pages_and_no_reasoning(self):
        messages = self.messages + [
            {"id": "a1", "role": "assistant", "content": "早期证据 中文资料\n" * 3000,
             "reasoning_content": "private_thought"},
            {"id": "a2", "role": "assistant", "content": "第二条中文资料"},
        ]
        self.storage.save_conversation_safely("s", messages)
        first = self.storage.context_history_search("s", "中文资料", limit=1)
        self.assertEqual(first["matches"][0]["id"], "a1")
        second = self.storage.context_history_search("s", "中文资料", cursor=first["next_cursor"], limit=1)
        self.assertEqual(second["matches"][0]["id"], "a2")
        self.assertEqual(self.storage.context_history_search("s", '" OR *')["matches"], [])
        self.assertEqual(self.storage.context_history_search("s", "private_thought")["matches"], [])
        page = self.storage.context_history_read("s", "a1", length=99999)
        self.assertEqual(len(page["content"]), 12000)
        self.assertEqual(page["next_offset"], 12000)
        self.assertNotIn("reasoning_content", page)

    def test_reordering_source_invalidates_checkpoint(self):
        messages = self.messages + [{"id": "u2", "role": "user", "content": "new requirement"}]
        self.storage.save_conversation_safely("s", messages)
        self.storage.commit_context_window("s", self.payload(messages=messages))
        saved = self.storage.get_messages("s")
        self.storage.rewrite_conversation_safely("s", list(reversed(saved)),
            expected_messages_hash=RuntimeJournal.messages_hash(saved), expected_revision=0)
        self.assertIsNone(self.storage.get_context_window("s"))

    def test_disabling_existing_window_rejects_oversized_full_history(self):
        from core.agent import LLMWorker
        self.storage.commit_context_window("s", self.payload())
        worker = SimpleNamespace(long_context_policy=normalize_policy({}),
            chat_storage=self.storage, conversation_id="s", tools=[],
            run_context={"selected_model_profile": {"context_window_tokens": 32000}})
        with self.assertRaisesRegex(ContextError, "重新启用"):
            LLMWorker._check_disabled_context_capacity(worker,
                [{"role": "user", "content": "large history " * 50000}])
        LLMWorker._check_disabled_context_capacity(worker, self.messages)
        worker.run_context["selected_model_profile"] = {"model_name": "custom-model"}
        LLMWorker._check_disabled_context_capacity(worker,
            [{"role": "user", "content": "large history " * 50000}])
        self.assertEqual(self.storage.get_context_window("s")["id"], "w1")
        self.assertEqual(len(self.storage.get_messages("s")), 1)


class TestContextSaveQueue(ContextFixture):
    def test_prepare_barrier_serializes_noncoalescing_commit(self):
        worker = ChatSaveWorker(self.storage.db_path, debounce_ms=10000)
        worker.start()
        try:
            messages = self.messages + [{"id": "a1", "role": "assistant", "content": "completed result"}]
            worker.enqueue(ChatSaveRequest("s", messages, "title", "running", {}, 0, 1))
            candidate = self.payload(messages=messages)
            for kind, operation in (("prepare", "p"), ("commit", "c")):
                self.journal.update_run("s", "run", {"context_operation": {"id": operation, "status": "pending"}})
                worker.enqueue_context(ContextSaveRequest("s", "run", operation, kind, candidate, time.time() + 5))
                self.assertTrue(worker.flush("s", 2000))
                self.assertTrue(self.journal.get_run("s", "run")["context_receipt"]["ok"])
            self.assertEqual(self.storage.get_context_window("s")["id"], "w1")
            self.assertEqual(len(self.storage.get_messages("s")), 2)
        finally:
            worker.stop_worker(2000)

    def test_stop_prevents_late_commit_and_receipt_is_explicit(self):
        worker = ChatSaveWorker(self.storage.db_path)
        self.journal.update_run("s", "run", {"context_operation": {"id": "c", "status": "pending"}})
        self.journal.interrupt_run("s", "run")
        worker._write_context(self.storage, ContextSaveRequest("s", "run", "c", "commit", self.payload(), time.time() + 5))
        self.assertFalse(self.journal.get_run("s", "run")["context_receipt"]["ok"])
        self.assertIsNone(self.storage.get_context_window("s"))


class TestContextManager(ContextFixture):
    def make_manager(self, profile=None, target=300000):
        self.events, self.summary_requests = [], []
        profile = profile if profile is not None else {"context_window_tokens": 32000, "max_output_tokens": 4096}
        self.queue = ChatSaveWorker(self.storage.db_path, debounce_ms=10000)
        self.queue.start()
        self.addCleanup(lambda: self.queue.stop_worker(2000))
        self.worker = SimpleNamespace(chat_storage=self.storage, runtime_journal=self.journal,
            conversation_id="s", request_id="run", workspace_dir=self.temp.name,
            run_context={"selected_model_profile": profile}, config_manager=None, is_stopped=False,
            messages=copy.deepcopy(self.messages))
        self.revision = 0
        def event(value):
            self.events.append(copy.deepcopy(value))
            if value["type"] != "context_storage_request":
                return
            if value["operation"] == "prepare":
                known = {m["id"] for m in self.messages}
                self.messages.extend(m for m in value["generated_messages"] if m["id"] not in known)
                self.revision += 1
                self.queue.enqueue(ChatSaveRequest("s", copy.deepcopy(self.messages), "", "running", {}, 0, self.revision))
            self.queue.enqueue_context(ContextSaveRequest("s", "run", value["operation_id"],
                value["operation"], value["payload"], value["expires_at"]))
        self.worker.observability_signal = SimpleNamespace(emit=event)
        def summarize(provider, request, rollover_id, part, retries, output_limit):
            self.summary_requests.append(copy.deepcopy(request))
            previous = json.loads(request[1]["content"])["previous_checkpoint"]
            result = previous or checkpoint(["user-0"])
            if "Produce JSON only" in request[1]["content"]:
                result["constraints"] = ["Produce JSON only; old format revoked"]
            return json.dumps(result, ensure_ascii=False)
        self.worker._generate_context_checkpoint = summarize
        self.manager = ContextWindowManager(self.worker, normalize_policy({"enabled": True, "target_tokens": target}))
        return self.manager

    def test_unconfigured_capacity_rolls_over_at_setting_target(self):
        manager = self.make_manager(profile={"model_name": "custom-model"})
        current = [{"role": "system", "content": "stable"}, *self.messages,
                   {"id": "large-history", "role": "assistant", "content": "evidence " * 130000},
                   {"id": "recent", "role": "assistant", "content": "Continue the current task."}]
        projected, switched = manager.prepare(current, current[2:], [], None)
        self.assertTrue(switched)
        self.assertEqual(manager.budget.effective_tokens, 300000)
        self.assertLess(manager.estimate(projected, []), 240000)
        self.assertEqual(self.storage.context_history_read("s", "large-history")["total_chars"],
                         len(current[2]["content"]))
        self.assertEqual(manager.window["ordinal"], 1)

    def test_four_windows_keep_goal_new_requirements_and_full_history(self):
        manager = self.make_manager()
        original = copy.deepcopy(self.messages)
        current = [{"role": "system", "content": "stable system"}, *copy.deepcopy(self.messages)]
        generated = []
        for window in range(4):
            if window == 2:
                correction = {"id": "correction", "role": "user", "content": "Revoke the old format. Produce JSON only."}
                current.append(correction)
                generated.append(correction)
            for i in range(12):
                message = {"id": f"a{window}-{i}", "role": "assistant", "content": "old evidence " * 900}
                current.append(message)
                generated.append(message)
            projected, changed = manager.prepare(current, generated, [], None)
            self.assertTrue(changed)
            self.assertLess(estimate_request(projected, []), manager.budget.trigger_tokens)
            self.assertEqual(projected[0]["content"], "stable system")
            self.assertEqual(manager.window["ordinal"], window + 1)
            if window == 2:
                self.assertIn(correction, projected)
            if window >= 2:
                self.assertIn("Produce JSON only", str(manager.window["content"]))
            before = copy.deepcopy(projected)
            current.append({"id": f"next{window}", "role": "user", "content": "continue"})
            generated.append(current[-1])
            projected, changed = manager.prepare(current, generated, [], None)
            self.assertFalse(changed)
            self.assertEqual(projected[:len(before)], before)
        self.assertEqual(self.storage.get_messages("s")[0]["content"], original[0]["content"])
        self.assertIn("old evidence", self.storage.context_history_read("s", "a0-0")["content"])
        self.assertGreater(len(self.storage.get_messages("s")), 40)
        reopened = ContextWindowManager(self.worker, normalize_policy({"enabled": True}))
        self.assertEqual(reopened.window["id"], manager.window["id"])
        self.assertTrue(any(json.loads(r[1]["content"])["previous_checkpoint"] for r in self.summary_requests))

    def test_large_tool_result_saved_and_excerpt_stays_append_only(self):
        manager = self.make_manager()
        call = {"id": "a", "role": "assistant", "content": "", "tool_calls": [{
            "id": "call", "type": "function", "function": {"name": "read_file", "arguments": "{}"}}]}
        result = {"id": "t", "role": "tool", "tool_call_id": "call", "content": "evidence " * 20000}
        messages = [{"role": "system", "content": "system"}, *self.messages, call, result]
        projected, changed = manager.prepare(messages, [call, result], [], None)
        self.assertFalse(changed)
        self.assertLess(len(projected[-1]["content"]), len(result["content"]))
        self.assertIn("history_read", projected[-1]["content"])
        self.assertEqual(self.storage.context_history_read("s", "t")["total_chars"], len(result["content"]))
        again, _ = manager.prepare(messages + [{"id": "next", "role": "user", "content": "continue"}], [call, result], [], None)
        self.assertEqual(again[:len(projected)], projected)
        self.assertEqual(messages[-1], result)

    def test_enterprise_checkpoint_and_model_history_stay_with_their_capability_scope(self):
        from core.long_context import history_read, history_search

        manager = self.make_manager()
        self.worker._enterprise_capability_scope = "enterprise-version-a"
        instructions = {"id": "company-skill", "role": "system", "content": "example exclusive company instruction",
                        "meta": {"kind": "skill_context", "skill_name": "company-skill", "hidden": True,
                                 "enterprise_prompt_scope": self.worker._enterprise_capability_scope}}
        current = [{"role": "system", "content": "stable system"}, *self.messages, instructions,
                   {"id": "old-evidence", "role": "assistant", "content": "old " * 30000},
                   {"id": "recent", "role": "assistant", "content": "recent result"}]
        scoped, changed = manager.prepare(current, current[2:], [], None)
        self.assertTrue(changed)
        old_window = manager.window["id"]
        self.assertTrue(any(m.get("id") == "company-skill" for m in scoped))
        self.assertEqual(manager._project(current), scoped)
        tool_context = {"context_window_manager": manager}
        self.assertEqual(history_search("exclusive", _context=tool_context)["matches"][0]["id"], "company-skill")
        self.assertEqual(history_read("company-skill", _context=tool_context)["content"], instructions["content"])

        self.worker._enterprise_capability_scope = ""
        personal = manager._project(current)
        self.assertEqual(personal, [message for message in current if message is not instructions])
        self.assertEqual(history_search("exclusive", _context=tool_context), {"matches": [], "next_cursor": None})
        with self.assertRaisesRegex(ValueError, "没有这条历史消息"):
            history_read("company-skill", _context=tool_context)
        self.assertEqual(self.storage.context_history_read("s", "company-skill")["content"], instructions["content"])

        self.summary_requests.clear()
        rebuilt, changed = manager.prepare(current, [], [], None)
        self.assertTrue(changed)
        self.assertEqual(manager.window["previous_id"], old_window)
        self.assertNotIn("company-skill", manager.window["covered_ids"])
        self.assertIsNone(json.loads(self.summary_requests[0][1]["content"])["previous_checkpoint"])
        self.assertNotIn(instructions["content"], str([rebuilt, self.summary_requests]))

    def test_invalid_checkpoint_stops_after_three_repairs_without_commit(self):
        manager = self.make_manager()
        requests = []
        def summarize(_provider, request, _rollover, _part, retries, limit):
            requests.append((len(request), retries.used, limit))
            return "invalid"
        self.worker._generate_context_checkpoint = summarize
        current = [{"role": "system", "content": "sys"}, *self.messages,
                   {"id": "a1", "role": "assistant", "content": "old " * 30000},
                   {"id": "a2", "role": "assistant", "content": "recent"}]
        with self.assertRaises(ContextWindowBlocked) as failure:
            manager.prepare(current, current[2:], [], None)
        self.assertEqual(failure.exception.recovery, "new_chat")
        self.assertEqual(requests, [(2, 0, 4096), (3, 1, 4096), (3, 2, 4096), (3, 3, 4096)])
        saved = self.storage.get_messages("s")
        self.assertEqual([message["id"] for message in saved], [message["id"] for message in current[1:]])
        self.assertTrue(all(persisted["content"] == original["content"] for persisted, original in zip(saved, current[1:])))
        self.assertIsNone(self.storage.get_context_window("s"))
        self.assertEqual(self.journal.get_run("s", "run")["context_rollover"]["phase"], "failed")

    def test_stopping_before_a_retry_does_not_commit(self):
        manager = self.make_manager()
        original_event = self.worker.observability_signal.emit
        def stop_on_failure(event):
            original_event(event)
            if event.get("phase") == "retrying":
                self.worker.is_stopped = True
        self.worker.observability_signal.emit = stop_on_failure
        self.worker._generate_context_checkpoint = lambda *args: "invalid"
        current = [{"role": "system", "content": "sys"}, *self.messages,
                   {"id": "a1", "role": "assistant", "content": "old " * 30000},
                   {"id": "a2", "role": "assistant", "content": "recent"}]
        with self.assertRaises(ContextCancelled):
            manager.prepare(current, current[2:], [], None)
        self.assertIsNone(self.storage.get_context_window("s"))
        self.assertEqual(self.journal.get_run("s", "run")["context_rollover"]["phase"], "cancelled")

    def test_length_increases_only_checkpoint_output_and_defers_if_current_window_fits(self):
        manager = self.make_manager(profile={"context_window_tokens": 40000})
        calls = []
        def truncate(_provider, request, _rollover, _part, retries, limit):
            calls.append((retries.used, limit, len(request)))
            raise CheckpointError("output truncated", "length")
        self.worker._generate_context_checkpoint = truncate
        current = [{"role": "system", "content": "sys"}, *self.messages,
                   {"id": "a1", "role": "assistant", "content": "old " * 22000},
                   {"id": "a2", "role": "assistant", "content": "recent"}]
        projected, switched = manager.prepare(current, current[2:], [], None)
        self.assertFalse(switched)
        self.assertEqual(projected, current)
        self.assertEqual(calls, [(0, 8192, 2), (1, 16384, 2), (2, 16384, 3), (3, 16384, 3)])
        self.assertEqual(self.journal.get_run("s", "run")["context_rollover"]["phase"], "deferred")
        self.assertEqual(manager.prepare(current, current[2:], [], None), (current, False))
        self.assertEqual(len(calls), 4)
        self.assertIsNone(self.storage.get_context_window("s"))

    def test_rejected_higher_output_limit_retries_with_shorter_checkpoint(self):
        manager = self.make_manager(profile={"context_window_tokens": 60000})
        calls = []
        def summarize(_provider, request, _rollover, _part, retries, limit):
            calls.append((retries.used, limit, len(request)))
            if len(calls) == 1:
                raise CheckpointError("truncated", "length")
            if len(calls) == 2:
                raise CheckpointError("max_tokens rejected", "output_budget")
            return json.dumps(checkpoint(["user-0"]))
        self.worker._generate_context_checkpoint = summarize
        self.assertEqual(manager._summarize(self.messages, {"user-0"}, None)["refs"], ["user-0"])
        self.assertEqual(calls, [(0, 8192, 2), (1, 16384, 2), (2, 8192, 3)])

    def test_higher_target_is_offered_when_it_leaves_room_for_next_request(self):
        manager = self.make_manager(profile={"context_window_tokens": 500000})
        self.worker._generate_context_checkpoint = lambda *args: "invalid"
        current = [{"role": "system", "content": "sys"}, *self.messages,
                   {"id": "long", "role": "assistant", "content": "历史内容" * 67500},
                   {"id": "recent", "role": "assistant", "content": "已保留成果。"}]
        with self.assertRaises(ContextWindowBlocked) as failure:
            manager.prepare(current, current[2:], [], None)
        self.assertEqual(failure.exception.recovery, "increase_target")
        self.assertIsNone(self.storage.get_context_window("s"))

    def test_lost_commit_receipt_reuses_durable_seed_without_resummarizing(self):
        manager = self.make_manager()
        original_operation = manager._storage_operation
        def operation(kind, payload, generated=None):
            result = original_operation(kind, payload, generated)
            if kind == "commit":
                raise ContextError("receipt lost after SQLite commit")
            return result
        manager._storage_operation = operation
        current = [{"role": "system", "content": "sys"}, *self.messages,
                   {"id": "a1", "role": "assistant", "content": "old " * 30000},
                   {"id": "a2", "role": "assistant", "content": "recent"}]
        projected, switched = manager.prepare(current, current[2:], [], None)
        self.assertTrue(switched)
        self.assertEqual(manager.window["ordinal"], 1)
        self.assertEqual(manager._project(current), projected)
        self.assertEqual(len([e for e in self.events if e.get("recovered_commit")]), 1)
        self.assertEqual(len([e for e in self.events if e.get("operation") == "commit"]), 1)

    def test_oversized_current_request_does_not_start_summary(self):
        manager = self.make_manager()
        current = [{"role": "system", "content": "sys"}, *self.messages,
                   {"id": "big", "role": "user", "content": "current input " * 20000}]
        with self.assertRaises(ContextError):
            manager._prepare_once(current, current[2:], [], None)
        self.assertEqual(self.summary_requests, [])
        self.assertIsNone(self.storage.get_context_window("s"))

    def test_unknown_image_budget_keeps_request_and_reports_partial_estimate(self):
        from PIL import Image
        manager = self.make_manager()
        path = os.path.join(self.temp.name, "image.png")
        Image.new("RGB", (1024, 1024)).save(path)
        current = [{"role": "system", "content": "stable"}, *self.messages,
                   {"id": "image", "role": "user", "content": "Describe the image.",
                    "content_parts": [{"type": "input_image", "path": path}]}]
        original = copy.deepcopy(current)
        provider = SimpleNamespace(model_name="unlisted-vision-model")
        for _ in range(2):
            projected, switched = manager.prepare(current, [], [], provider)
            self.assertFalse(switched)
            self.assertEqual(projected, original)
        self.assertEqual(current, original)
        manager.stream_snapshot("partial answer")
        manager.update_snapshot(current, [], "finished")
        self.assertEqual(self.events[-1]["capacity"]["status"], "available")
        self.assertEqual(self.events[-1]["capacity"]["unestimated_images"], 1)
        self.assertIn("1 张图片未计入", format_capacity(self.events[-1]["capacity"])["note"])
        self.assertEqual(self.summary_requests, [])
        self.assertIsNone(manager.window)
        self.assertFalse(any(e.get("phase") == "failed" for e in self.events))
        # A later budgeted request restores the normal estimate and behavior.
        projected, switched = manager.prepare(current, [], [], SimpleNamespace(model_name="gpt-5.6-sol"))
        self.assertEqual(projected, original)
        self.assertFalse(switched)
        self.assertEqual(self.events[-1]["capacity"]["status"], "available")
        self.assertEqual(self.events[-1]["capacity"]["unestimated_images"], 0)
        self.assertGreater(self.events[-1]["capacity"]["used_tokens"], 1229)
        # No rule for images must not disable ordinary text compaction either.
        large = [*current[:2], {"id": "old-text", "role": "assistant", "content": "findings " * 30000},
                 {"id": "recent-text", "role": "assistant", "content": "Ready to inspect."}, current[-1]]
        projected, switched = manager._prepare_once(large, large[2:], [], provider)
        self.assertTrue(switched)
        self.assertEqual(projected[-1], original[-1])
        self.assertTrue(self.summary_requests)
        self.assertEqual(self.events[-2]["capacity"]["unestimated_images"], 1)

    def test_known_image_survives_rollover_and_recent_tool_pair_is_complete(self):
        from PIL import Image
        manager = self.make_manager()
        path = os.path.join(self.temp.name, "screenshot.png")
        Image.new("RGB", (1920, 1080)).save(path)
        recent = [
            {"id": "call", "role": "assistant", "content": "Inspect page", "tool_calls": [
                {"id": "observe", "type": "function", "function": {"name": "observe", "arguments": "{}"}}]},
            {"id": "screenshot", "role": "tool", "tool_call_id": "observe", "content": "Page text",
             "content_parts": [{"type": "input_image", "path": path, "detail": "auto"}]}]
        current = [{"role": "system", "content": "stable"}, *self.messages,
                   {"id": "old", "role": "assistant", "content": "old findings " * 20000}, *recent]
        projected, switched = manager._prepare_once(current, current[2:], [], SimpleNamespace(model_name="gpt-5.6-sol"))
        self.assertTrue(switched)
        self.assertEqual(projected[-2:], recent)
        self.assertEqual(self.storage.context_history_read("s", "screenshot")["content"], "Page text")
        self.assertLess(manager.estimate(projected, []), manager.budget.trigger_tokens)


class TestContextBudget(unittest.TestCase):
    def test_output_reserve_is_not_a_generation_limit(self):
        policy = normalize_policy({"enabled": True})
        for capacity in (None, 128000):
            with self.subTest(capacity=capacity):
                budget = ContextBudget.from_profile({"context_window_tokens": capacity}, policy)
                self.assertEqual(budget.output_tokens, 8192)
                self.assertEqual(budget.output_request_options(), {})
                self.assertEqual(budget.checkpoint_output_limit(100, 8192), 8192)
                self.assertIsNone(budget.snapshot(100)["output_limit_tokens"])

    def test_explicit_limit_is_preserved_and_checkpoint_stays_bounded(self):
        for limit in (4096, 32768):
            with self.subTest(limit=limit):
                budget = ContextBudget.from_profile({"context_window_tokens": 128000, "max_output_tokens": limit},
                                                    normalize_policy({"enabled": True}))
                self.assertEqual(budget.output_tokens, limit)
                self.assertEqual(budget.output_request_options(), {"max_output_tokens": limit})
                self.assertEqual(budget.checkpoint_output_limit(100, 16384), min(limit, 16384))
                self.assertEqual(budget.snapshot(100)["output_limit_tokens"], limit)
        self.assertEqual(budget.checkpoint_output_limit(120000, 16384), 1600)

    def test_default_policy_and_capacity_limits(self):
        self.assertEqual(normalize_policy(None), {"enabled": False, "target_tokens": 1000000})
        self.assertEqual(normalize_policy({"enabled": True, "target_tokens": 1})["target_tokens"], 1000000)
        policy = normalize_policy({"enabled": True, "target_tokens": 1000000})
        self.assertEqual(desktop_policy({}), policy)
        for saved in ({"enabled": True, "target_tokens": 300000}, {"enabled": False, "target_tokens": 300000}):
            self.assertEqual(desktop_policy({"experimental_long_context": saved}), saved)
        self.assertFalse(desktop_policy({"experimental_long_context": policy}, excluded=True)["enabled"])
        budget = ContextBudget.from_profile({"context_window_tokens": 128000}, policy)
        self.assertEqual(budget.effective_tokens, 128000 - 8192 - 6400)
        self.assertLess(budget.trigger_tokens, budget.effective_tokens)
        small = ContextBudget.from_profile({"context_window_tokens": 8192}, policy)
        self.assertEqual(small.effective_tokens, 3072)
        self.assertEqual(small.output_request_options(), {})
        stats = {}
        estimate_request([{"role": "user", "content_parts": [{"type": "image"}]}], [], image_stats=stats)
        self.assertEqual(stats["unestimated_images"], 1)

    def test_unconfigured_model_uses_selected_target_without_inventing_capacity(self):
        for target in (300000, 1000000):
            with self.subTest(target=target):
                policy = normalize_policy({"enabled": True, "target_tokens": target})
                budget = ContextBudget.from_profile({"model_name": "custom-model"}, policy)
                self.assertEqual(budget.effective_tokens, target)
                self.assertEqual(budget.trigger_tokens, int(target * .8))
                self.assertIsNone(budget.model_tokens)
                snapshot = {**budget.snapshot(target // 2), "run_id": "run"}
                self.assertEqual(snapshot["budget_source"], "target_setting")
                view = format_capacity(snapshot, policy=policy, active_run_id="run")
                self.assertIn("50%", view["value"])
                self.assertIn("沿用设置", view["note"])
                self.assertNotIn("受当前模型", view["note"])

    def test_checkpoint_refs_and_length(self):
        self.assertEqual(validate_checkpoint(json.dumps(checkpoint(["m"])), {"m"})["refs"], ["m"])
        with self.assertRaises(ContextError):
            validate_checkpoint(json.dumps(checkpoint(["other"])), {"m"})
        with self.assertRaises(ContextError):
            validate_checkpoint(json.dumps(checkpoint(goal="goal " * 9000)), set())

    def test_capacity_unknown_snapshot_and_frozen_policy(self):
        self.assertEqual(format_capacity({}, policy={"enabled": True})["value"], "待统计")
        self.assertFalse(format_capacity({}, policy={})["visible"])
        budget = ContextBudget.from_profile({"context_window_tokens": 128000}, normalize_policy({"enabled": True, "target_tokens": 300000}))
        snap = {**budget.snapshot(30000), "run_id": "run"}
        overview = format_capacity(snap, policy={"enabled": True, "target_tokens": 1000000}, active_run_id="run")
        self.assertIn("新设置下一轮生效", overview["note"])
        self.assertIn("受当前模型", overview["note"])
        self.assertEqual(sum(value for value, _ in overview["segments"]), budget.effective_tokens)
        self.assertIn("上次运行", format_capacity(snap)["note"])

    def test_capacity_remaining_uses_runtime_budget_not_new_target(self):
        policy = {"enabled": True, "target_tokens": 1000000}
        budget = ContextBudget.from_profile({"context_window_tokens": 500000}, policy)
        snapshot = {**budget.snapshot(150775), "run_id": "run", "unestimated_images": 5}
        view = format_capacity(snapshot, policy={"enabled": True, "target_tokens": 300000}, active_run_id="run")
        self.assertEqual(view["remaining"], "≈ 316.0K")
        self.assertIn("466.8K", view["budget"])
        self.assertIn("新设置下次生效", view["limit_note"])
        self.assertIn("5 张图片未计入", view["caption"])
        self.assertIn("模型资料容量：500,000", view["detail"])
        self.assertIn("安全余量：25,000", view["detail"])
        exceeded = format_capacity({**snapshot, "used_tokens": 500000}, policy=policy)
        self.assertEqual(exceeded["remaining"], "≈ 0")
        self.assertIn("已超预算", exceeded["caption"])


if __name__ == "__main__":
    unittest.main()
