"""Exercise the desktop RPC against the real worker and a local SSE provider."""
import json
import os
from pathlib import Path
import queue
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = Path(__file__).resolve().parents[1]
QA_ROOT = Path(os.environ.get("COWORK_QA_ROOT", ROOT / ".tmp" / "desktop" / "tests"))
QA_ROOT.mkdir(parents=True, exist_ok=True)


class Provider(BaseHTTPRequestHandler):
    requests = []
    release_task = threading.Event()

    def log_message(self, *_args):
        pass

    def do_POST(self):
        value = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.requests.append(value)
        messages = value["messages"]
        checkpoint = str(messages[0].get("content", "")).startswith("你负责为同一任务整理有界的交接状态")
        history_seed = any(m["role"] == "user" and m.get("content") == "CONTEXT-LONG-HISTORY" for m in messages)
        followup = any(m["role"] == "user" and m.get("content") == "CONTEXT-FOLLOW-UP" for m in messages)
        slow = any("SLOW" in str(m.get("content")) for m in value["messages"] if m["role"] == "user")
        guidance_check = any("GUIDANCE-CHECK" in str(m.get("content")) for m in value["messages"] if m["role"] == "user")
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Connection", "close")
        self.end_headers()
        try:
            last = next((m for m in reversed(messages) if m["role"] in ("user", "tool")
                         and not str(m.get("content")).startswith("[运行")), {})
            content = str(last.get("content") or "")
            if any(m.get("content") == "RECALL-CHAT" for m in messages):
                results = [m for m in messages if m["role"] == "tool"]
                if len(results) < 2:
                    name, args = "history_search", {"query": "蓝色纸船", "scope": "all"}
                    if results:
                        hit = json.loads(results[0]["content"])["matches"][0]
                        name, args = "history_read", {"conversation_id": hit["conversation_id"], "message_id": hit["id"]}
                    tool = dict(index=0, id=uuid.uuid4().hex, type="function",
                                function=dict(name=name, arguments=json.dumps(args)))
                    for delta, reason in (({"tool_calls": [tool]}, None), ({}, "tool_calls")):
                        chunk = {"id": "fixture", "choices": [{"index": 0, "delta": delta, "finish_reason": reason}]}
                        self.wfile.write(("data: " + json.dumps(chunk) + "\n\n").encode())
                    self.wfile.write(b'data: [DONE]\n\n')
                    return
            if last.get("role") == "user" and (content.startswith("COMM:") or "type=reply，reply_to=" in content):
                if "type=reply，reply_to=" in content and "DELAY-REPLY" in content:
                    self.release_task.wait(30)
                args = json.loads(content[5:].splitlines()[0]) if content.startswith("COMM:") else {
                    "action": "send", "type": "reply", "message": "回滚阈值为 1%",
                    "reply_to": content.split("type=reply，reply_to=")[1][:32]}
                chunk = {"id": "fixture", "choices": [{"index": 0, "delta": {"tool_calls": [{"index": 0,
                    "id": uuid.uuid4().hex, "type": "function", "function": {"name": "conversation_communicate",
                    "arguments": json.dumps(args, ensure_ascii=False)}}]}, "finish_reason": None}]}
                self.wfile.write(("data: " + json.dumps(chunk) + "\n\n").encode())
                self.wfile.write(b'data: {"id":"fixture","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n')
                self.wfile.flush()
                return
            if content == "SUPERVISED":
                self.release_task.wait(30)
            if last.get("role") == "tool" and any(str(m.get("content")).startswith("COMM:") and
                                                    "HOLD-MAIN" in m["content"] for m in messages):
                slow = True
            if checkpoint or history_seed and not followup:
                text = '{"goal":' if checkpoint else "早期历史。" * 6500
                reason = "length" if checkpoint else "stop"
                for delta, finish in (({"content": text}, None), ({}, reason)):
                    chunk = {"id": "fixture", "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}
                    self.wfile.write(("data: " + json.dumps(chunk, ensure_ascii=False) + "\n\n").encode())
                self.wfile.write(b'data: [DONE]\n\n')
                self.wfile.flush()
                return
            trigger = next((m.get("content", "") for m in value["messages"] if m["role"] == "user" and
                            str(m.get("content", "")).startswith("AUTOMATION-TOOL:")), "")
            if trigger and not any(m["role"] == "tool" for m in value["messages"]):
                task_id = trigger.split(":", 1)[1].strip()
                chunk = {"id": "fixture", "choices": [{"index": 0, "delta": {"tool_calls": [{"index": 0,
                    "id": "automation-tool-call", "type": "function", "function": {"name": "run_automation",
                    "arguments": json.dumps({"task_id": task_id})}}]}, "finish_reason": None}]}
                self.wfile.write(("data: " + json.dumps(chunk) + "\n\n").encode())
                self.wfile.write(b'data: {"id":"fixture","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n')
                self.wfile.flush()
                return
            file_task = any('TURN-FILE-TEST' in str(m.get('content')) for m in messages if m['role'] == 'user')
            if file_task and not any(m['role'] == 'tool' for m in messages):
                chunk = {'id': 'fixture', 'choices': [{'index': 0, 'delta': {'tool_calls': [{'index': 0,
                    'id': 'file-test-call', 'type': 'function', 'function': {'name': 'apply_patch',
                    'arguments': json.dumps({'patch': '*** Begin Patch\n*** Add File: result.txt\n+saved result\n*** End Patch'})}}]}, 'finish_reason': None}]}
                self.wfile.write(('data: ' + json.dumps(chunk) + '\n\n').encode())
                self.wfile.write(b'data: {"id":"fixture","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n')
                self.wfile.flush()
                return
            output = (["阶段输出。"] * 12 if guidance_check else ["已收到。", "这是本地流式验证。"] if not slow else ["保留这部分回答。"] + ["继续输出。"] * 200)
            if "STUDIO-CLEAN" in str(messages[0].get("content", "")):
                output = [json.dumps(dict(prompt="汇总客户", changes="已合并重复要求"))]
            if "STUDIO-EXPLORE" in str(messages[0].get("content", "")):
                output = [json.dumps(dict(goal="看客户", rules=["按阶段"], questions=["怎么排序？"], advice=[],
                    options=[dict(kind=k, title=k, field="阶段", why="对照", cost="需要切换")
                             for k in ("list", "cards", "summary")]), ensure_ascii=False)]
            if "HOME-PREVIEW" in str(messages[0].get("content", "")):
                output = ['{"title":"客户跟进","layout":"compact",', '"tone":"forest","modules":["tasks","recent"],"reason":"先看任务"}']
            for text in output:
                chunk = {"id": "fixture", "object": "chat.completion.chunk", "created": 1, "model": "fixture",
                         "choices": [{"index": 0, "delta": {"content": text}, "finish_reason": None}]}
                self.wfile.write(("data: " + json.dumps(chunk, ensure_ascii=False) + "\n\n").encode())
                self.wfile.flush()
                time.sleep(.05 if not slow else .12)
            self.wfile.write(b'data: {"id":"fixture","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
            self.wfile.flush()
        except (ConnectionError, OSError):
            pass


class ServiceClient:
    def __init__(self, directory):
        self.directory = Path(directory)
        self.directory.mkdir(parents=True, exist_ok=True)
        self.lines = queue.Queue()
        self.events = []
        self.log = (self.directory / "service.log").open("a", encoding="utf-8")
        frozen = os.environ.get("COWORK_TEST_DESKTOP_SERVICE")
        # Reject even lazy Qt imports, regardless of what the developer's
        # interpreter happens to have installed. Exercise the real service.
        bootstrap = '''import importlib.abc, runpy, sys
class NoQt(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        if fullname.split('.')[0] in {'PySide6', 'PyQt5', 'PyQt6', 'shiboken6', 'qtawesome', 'qdarktheme'}:
            raise ImportError('Desktop service must not import Qt: ' + fullname)
sys.meta_path.insert(0, NoQt())
import os, faulthandler
if os.environ.get('COWORK_TEST_TRACE_TIMEOUT'):
    faulthandler.dump_traceback_later(12)
runpy.run_module('core.desktop_service', run_name='__main__')
'''
        command = [frozen] if frozen else [sys.executable, "-X", "utf8", "-B", "-c", bootstrap]
        self.proc = subprocess.Popen([*command, "--data-dir", str(self.directory)],
                                     cwd=self.directory if frozen else ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=self.log,
                                     text=True, encoding="utf-8", env={**os.environ, "TEMP": str(QA_ROOT), "TMP": str(QA_ROOT), "NO_PROXY": "127.0.0.1,localhost,::1"},
                                     creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
        threading.Thread(target=self.read, daemon=True).start()
        try:
            self.until(lambda v: v.get("event") == "ready", 40)
        except BaseException:
            self.close(kill=True)
            raise

    def read(self):
        for line in self.proc.stdout:
            self.lines.put(json.loads(line))

    def until(self, predicate, timeout=30):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            value = self.lines.get(timeout=max(.01, deadline - time.monotonic()))
            if value.get("event"):
                self.events.append(value)
            if predicate(value):
                return value
        raise TimeoutError("Service event not received; inspect isolated service.log")

    def call(self, method, **params):
        identity = uuid.uuid4().hex
        self.proc.stdin.write(json.dumps({"id": identity, "method": method, "params": params}) + "\n")
        self.proc.stdin.flush()
        response = self.until(lambda v: v.get("id") == identity)
        if "error" in response:
            raise RuntimeError(response["error"]["message"])
        return response["result"]

    def wait_run(self, cid, status=None):
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            value = self.call("conversation.get", conversation_id=cid)
            if value["run"] and (value["run"]["status"] == status if status else value["run"]["status"] not in {"queued", "running", "stopping"}):
                return value
            time.sleep(.05)
        raise TimeoutError("Run did not reach expected status")

    def close(self, kill=False):
        try:
            if self.proc.poll() is None:
                if kill:
                    self.proc.kill()
                else:
                    self.call("app.shutdown")
                    self.proc.stdin.close()
                self.proc.wait(timeout=25)
        finally:
            if self.proc.poll() is None:
                self.proc.kill()
                self.proc.wait(timeout=10)
            self.proc.stdin.close()
            self.proc.stdout.close()
            self.log.close()


class DesktopShutdownTests(unittest.TestCase):
    def test_mode_enablement_does_not_claim_success_after_save_failure(self):
        from core.config_manager import ConfigManager
        from unittest.mock import Mock
        config = ConfigManager.__new__(ConfigManager)
        config.config = {}
        config._write_config_or_raise = Mock(side_effect=OSError("disk full"))
        with self.assertRaisesRegex(OSError, "disk full"):
            config.set_mode_plugin_enabled("cowork.creation", False)
        self.assertNotIn("disabled_mode_plugins", config.config)
        config.config["disabled_mode_plugins"] = ["cowork.creation"]
        with self.assertRaisesRegex(OSError, "disk full"):
            config.set_mode_plugin_enabled("cowork.creation", True)
        self.assertEqual(config.config["disabled_mode_plugins"], ["cowork.creation"])

    def test_shutdown_completion_waits_for_saving_and_failure_keeps_retry_available(self):
        from core.desktop_service import DesktopService
        from types import SimpleNamespace
        from unittest.mock import Mock
        service = DesktopService.__new__(DesktopService)
        service.lock = threading.RLock()
        service.shutdown_lock = threading.Lock()
        service.shutdown_complete = service.closing = False
        service.streams = {}
        service.store = SimpleNamespace(active_runs=lambda: [])
        service.state = SimpleNamespace(update_preparing=False, prepare_update_shutdown=lambda: {"saved": True})
        for name in ("updates", "scheduler", "connections", "messaging", "workbench", "jobs", "models", "conversations", "communication", "ledger", "app_backend"):
            setattr(service, name, Mock())
        entered, release = threading.Event(), threading.Event()
        def fail_save():
            entered.set()
            self.assertTrue(release.wait(5))
            raise OSError("injected save failure")
        service.ledger.close.side_effect = fail_save
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=1) as executor:
            future = executor.submit(service.shutdown)
            self.assertTrue(entered.wait(5))
            self.assertFalse(service.shutdown_complete)
            release.set()
            with self.assertRaisesRegex(OSError, "save failure"):
                future.result(timeout=5)
        self.assertFalse(service.closing)
        self.assertFalse(service.state.update_preparing)
        self.assertFalse(service.shutdown_complete)
        service.ledger.close.side_effect = None
        self.assertEqual(service.shutdown(), {"stopped": True})
        self.assertTrue(service.shutdown_complete)
        self.assertEqual(service.shutdown(), {"stopped": True})
        self.assertEqual(service.ledger.close.call_count, 2)


class DesktopStartupTests(unittest.TestCase):
    def test_long_legacy_paths_are_reused_without_copy_or_import(self):
        from core.chat_storage import ChatStorage
        from core.platform_runtime import platform_runtime
        from core.runtime_journal import RuntimeJournal
        import sqlite3
        from contextlib import closing
        import shutil
        import stat
        directory = tempfile.mkdtemp(dir=QA_ROOT)
        self.assertTrue(Path(directory).resolve().is_relative_to(QA_ROOT.resolve()))
        def remove_readonly(function, path, error):
            if not isinstance(error, PermissionError):
                raise error
            os.chmod(path, stat.S_IWRITE)
            function(path)
        self.addCleanup(shutil.rmtree, platform_runtime.filesystem_path(directory), onexc=remove_readonly)
        root = Path(directory) / ("production-profile-" + "x" * 45)
        history = root / "chat_history"
        history.mkdir(parents=True)
        original = ChatStorage(str(history / "chat_history.sqlite"))
        original.upsert_conversation("existing", title="原历史仍在")
        relative = Path("runtime_journal_v2/sessions") / ("a" * 64) / "attempts" / (("b" * 64) + ".json")
        encoded = json.dumps(RuntimeJournal._envelope({"status": "completed", "text": "原运行记录"}), ensure_ascii=False).encode("utf-8")
        source = platform_runtime.filesystem_path(history / relative)
        source.parent.mkdir(parents=True)
        source.write_bytes(encoded)
        os.chmod(source, stat.S_IREAD)
        self.assertGreater(len(str(history / relative)), 260)
        for _ in range(2):
            client = ServiceClient(root)
            try:
                self.assertEqual(Path(client.call("settings.get")["data_dir"]), root)
                self.assertEqual(client.call("conversation.get", conversation_id="existing")["title"], "原历史仍在")
                self.assertFalse((root / "desktop-v2").exists())
                self.assertFalse((root / "updates/data-backups").exists())
                with closing(sqlite3.connect(history / "chat_history.sqlite")) as db:
                    self.assertEqual(db.execute("SELECT COUNT(*) FROM runtime_records").fetchone()[0], 0)
                self.assertEqual(source.read_bytes(), encoded)
                self.assertFalse(source.stat().st_mode & stat.S_IWUSR)
            finally:
                client.close()
        self.assertEqual(ChatStorage(str(history / "chat_history.sqlite")).get_conversation_record("existing")["title"], "原历史仍在")


class DesktopIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=QA_ROOT)
        self.client = ServiceClient(self.temp.name)
        self.addCleanup(self.temp.cleanup)
        self.addCleanup(lambda: self.client.close())
        settings = self.client.call("settings.save_model", name="Local fixture", model_name="fixture", api_key="test-only",
                                    base_url=f"http://127.0.0.1:{self.server.server_address[1]}/v1")
        self.model_id = settings["selected_model_id"]

    def submit(self, cid, text="普通验证"):
        params = dict(conversation_id=cid, request_id=uuid.uuid4().hex, message_id=uuid.uuid4().hex, text=text, model_id=self.model_id)
        self.client.call("conversation.send", **params)
        return params

    def test_studio_read_only_proposals_comparisons_and_project_isolation(self):
        call = self.client.call
        def job(method, **params):
            receipt = call(method, model_id=self.model_id, **params)
            for _ in range(200):
                work = call("jobs.get", id=receipt["job_id"])
                if work["status"] in ("completed", "failed"):
                    return work
                time.sleep(.05)
            self.fail("studio timed out")

        data = Path(self.temp.name, "客户.csv")
        data.write_text("姓名,阶段\n客户甲,新客\n客户乙,回访\n", encoding="utf-8-sig")
        grid = call("studio.table", path=str(data))
        self.assertEqual(grid["rows"], [["客户甲", "新客"], ["客户乙", "回访"]])
        from openpyxl import Workbook
        book = Workbook()
        sheet = Path(self.temp.name, "客户.xlsx")
        book.active.append(["姓名", "阶段"])
        book.active.append(["客户甲", "新客"])
        book.create_sheet("其他表").append(["不应读到这里"])
        book.save(sheet)
        self.assertEqual(call("studio.table", path=str(sheet))["rows"], [["客户甲", "新客"]])
        book.active["B2"] = "=1+1"
        book.save(sheet)
        book.close()
        with self.assertRaisesRegex(RuntimeError, "公式"):
            call("studio.table", path=str(sheet))
        self.assertEqual(job("studio.plan", brief="invalid")["status"], "failed")
        cleaned = job("studio.simplify", prompt="STUDIO-CLEAN 汇总客户，汇总客户")
        self.assertEqual(cleaned["result"]["prompt"], "汇总客户")
        self.assertFalse(Provider.requests[-1].get("tools"))
        proposal = job("studio.plan", brief="STUDIO-EXPLORE", columns=grid["columns"])["result"]
        self.assertEqual(len(proposal["options"]), 3)
        outline = job("studio.plan", brief="STUDIO-EXPLORE", notes_only=True)["result"]
        self.assertEqual(set(outline), {"goal", "questions", "rules", "advice"})
        self.assertNotIn("三个视图", str(Provider.requests[-1]["messages"]))
        self.assertEqual(proposal["rows"], [])
        self.assertNotIn("客户甲", str(Provider.requests[-1]["messages"]))
        examples = [{"sample": "本机专用样例", "expected": "预期一"}]
        receipt = call("studio.set", kind="examples", scope="task-1", value=examples, revision=-1)
        self.assertEqual(call("studio.get", kind="examples", scope="task-1"), receipt)
        self.assertEqual(call("studio.get", kind="examples", scope="task-1:project")["value"], [])
        self.assertNotIn("本机专用样例", str(call("host.recovery.get")))
        with self.assertRaises(RuntimeError):
            call("studio.set", kind="examples", scope="task-1", value=[], revision=-1)
        self.assertEqual(call("studio.get", kind="examples", scope="task-1")["value"], examples)
        for kind in ("boards", "kits", "subscriptions"):
            args = dict(kind=kind, scope="project:sales")
            self.assertEqual(call("studio.get", **args)["revision"], -1)
            call("studio.set", **args, value=[proposal], revision=-1)
            self.assertEqual(call("studio.get", **args)["value"], [proposal])
            self.assertEqual(call("studio.get", kind=kind, scope="personal")["value"], [])
            with self.assertRaises(RuntimeError):
                call("studio.set", **args, value=[], revision=-1)
        saved = call("favorites.save", value=dict(name="客户名单", reusable=True, prompt="按阶段"))
        case = dict(id=saved["id"], revision=saved["revision"], prompt="按姓名", paths=[str(data)])
        original = call("conversation.list")
        malformed = job("studio.compare", original="仅华东", prompt="仅华南", sample="客户甲在华南")
        self.assertEqual(malformed["status"], "failed")
        self.assertIn("判断和理由", str(malformed))
        with self.assertRaisesRegex(RuntimeError, "资料没有发送"):
            call("studio.trial", **case, model_id="unexpected")
        result = job("studio.trial", **case)["result"]
        self.assertTrue(result["before"] and result["after"])
        for request in Provider.requests[-2:]:
            self.assertEqual([m["role"] for m in request["messages"]], ["user"])
            self.assertIn("客户甲", str(request["messages"]))
            self.assertFalse(request.get("tools"))
        self.assertIn("按姓名", str(Provider.requests[-1]["messages"]))
        self.assertIn("按阶段", str(Provider.requests[-2]["messages"]))
        self.assertEqual(call("conversation.list"), original)
        self.assertEqual(call("favorites.list"), [saved])
        self.assertEqual(call("studio.versions", id=saved["id"]), [])
        self.assertEqual(call("favorites.history", task_id=saved["id"]), [])
        self.assertIn("客户甲", data.read_text(encoding="utf-8-sig"))
        data.write_text("阶段,阶段\n新客,新客\n", encoding="utf-8")
        self.assertEqual(job("studio.trial", **case)["status"], "failed")
        self.assertEqual(call("favorites.list"), [saved])

    def test_project_home_preview_isolated_until_applied_and_protected_by_revision(self):
        call = self.client.call
        scope = "project:work"
        base = dict(title="", tone="neutral", layout="cards", modules=[])
        def proposal(request):
            result = call("home.propose", layout=base, request=request, model_id=self.model_id)
            for _ in range(200):
                job = call("jobs.get", id=result["job_id"])
                if job["status"] in ("completed", "failed"):
                    return job
                time.sleep(.05)
            self.fail("home preview timed out")

        self.assertEqual(call("home.get", scope=scope), {"value": [], "revision": -1})
        with self.assertRaisesRegex(RuntimeError, "模型不可用"):
            call("home.propose", layout=base, request="生成预览", model_id="missing-profile")
        job = proposal("HOME-PREVIEW")
        self.assertEqual(job["status"], "completed", job)
        request = Provider.requests[-1]
        self.assertEqual([m["role"] for m in request["messages"]], ["user"])
        self.assertFalse(request.get("tools"))
        self.assertNotIn(scope, str(request["messages"]))
        preview = job["result"]["layout"]
        self.assertEqual(preview["modules"], ["tasks", "recent"])
        self.assertEqual(call("home.get", scope=scope)["revision"], -1)
        saved = call("home.apply", scope=scope, layout=preview, revision=-1)
        self.assertEqual(saved["revision"], 0)
        self.assertEqual(proposal("故意返回一段普通聊天")["status"], "failed")
        for modules in [["tasks", "tasks"], ["script"], [{}]]:
            with self.assertRaisesRegex(RuntimeError, "重复或未知"):
                call("home.apply", scope=scope, layout=dict(preview, modules=modules), revision=0)
        with self.assertRaisesRegex(RuntimeError, "保存的内容已更新，请重新载入后核对"):
            call("home.apply", scope=scope, layout=base, revision=-1)
        self.assertEqual(call("home.get", scope=scope), saved)
        self.assertEqual(call("home.get", scope="personal")["revision"], -1)
        for i in range(12):
            saved = call("home.apply", scope=scope, layout=dict(preview, title=str(i)), revision=saved["revision"])
        self.client.close()
        self.client = ServiceClient(self.temp.name)
        self.assertEqual(self.client.call("home.get", scope=scope), saved)
        self.assertEqual([v["layout"]["title"] for v in saved["value"]], [str(i) for i in range(11, 1, -1)])

    def test_turn_files_and_external_attachments_survive_followup_and_restart(self):
        import base64
        c = self.client
        c.call('settings.permission', enabled=True)
        project = Path(self.temp.name) / 'project'
        project.mkdir()
        cid = c.call('conversation.create', workspace_dir=str(project))['id']
        attachment = c.call('workspace.attach_data', conversation_id=cid, name='reference.txt', base64=base64.b64encode(b'reference').decode())
        self.assertFalse(Path(attachment['path']).is_relative_to(project))
        first = dict(conversation_id=cid, request_id=uuid.uuid4().hex, message_id=uuid.uuid4().hex,
                     text='TURN-FILE-TEST', model_id=self.model_id, attachments=[attachment])
        c.call('conversation.send', **first)
        c.wait_run(cid)
        value = c.call('conversation.get', conversation_id=cid)
        self.assertEqual(value['run']['status'], 'completed', value['run'])
        records = [file for message in value['render_messages'] for file in message.get('turn_files', [])]
        self.assertEqual(len(records), 1, value)
        detail = c.call('workspace.file_history', conversation_id=cid, id=records[0]['id'])
        self.assertIn('+saved result', detail['patch'])
        self.assertEqual(records[0]['run_id'], first['request_id'])
        self.assertTrue(any(attachment['path'] in (message.get('meta') or {}).get('user_added_files', []) for message in value['messages'] if message['role'] == 'user'), value['messages'])
        self.submit(cid, '解释刚才的结果')
        c.wait_run(cid)
        Path(project / 'result.txt').write_bytes(b'current changed externally\n')
        c.close()
        self.client = ServiceClient(self.temp.name)
        reopened = self.client.call('conversation.get', conversation_id=cid)
        self.assertEqual([file for message in reopened['render_messages'] for file in message.get('turn_files', [])], records)
        self.assertEqual(self.client.call('workspace.file_history', conversation_id=cid, id=records[0]['id']), detail)
        self.assertNotIn('turn_files', json.dumps(reopened['messages']))

    def test_scheduled_initial_message_stays_hidden_until_user_followup(self):
        call = self.client.call
        initial = uuid.uuid4().hex
        cid = call("conversation.create", scheduled_run={"run_id":initial,"history_id":"scheduled"})["id"]
        call("conversation.send", conversation_id=cid, request_id=initial, message_id=uuid.uuid4().hex,
             text="执行定时检查", model_id=self.model_id)
        self.client.wait_run(cid)
        self.assertNotIn(cid, [row["id"] for row in call("conversation.list")])
        self.assertEqual(call("conversation.get", conversation_id=cid)["meta"]["sidebar_visibility"], "schedule_only")
        self.submit(cid, "请说明本轮结果")
        self.client.wait_run(cid)
        self.assertIn(cid, [row["id"] for row in call("conversation.list")])
        self.assertEqual(len([m for m in call("conversation.get", conversation_id=cid)["messages"] if m["role"]=="user"]), 2)

    def test_team_placement_is_local_and_never_registered_as_a_folder(self):
        key = "team:" + "a" * 64
        group = uuid.uuid4().hex
        layout = self.client.call("sidebar.create_group", group_id=group, name="活动",
                                  entry={"kind": "project", "id": key})["value"]
        self.assertEqual(layout["projects"][key]["group_id"], group)
        pinned = self.client.call("sidebar.pin_project", path=key, pinned=True)["value"]
        self.assertGreater(pinned["projects"][key]["pinned_at"], 0)
        self.assertNotIn(key, [p["path"] for p in self.client.call("project.list")])

    def test_sidebar_groups_and_pins_persist_without_changing_workspaces(self):
        client = self.client
        workspace = Path(self.temp.name) / "project"
        workspace.mkdir()
        client.call("project.save", path=str(workspace), pinned=True)
        project_chat = client.call("conversation.create", workspace_dir=str(workspace))
        independent = client.call("conversation.create")
        for chat, name in ((project_chat, "项目聊天"), (independent, "独立聊天")):
            client.call("conversation.rename", conversation_id=chat["id"], title=name)
        project = {"kind": "project", "id": str(workspace)}
        group_id = uuid.uuid4().hex
        created = client.call("sidebar.create_group", group_id=group_id, name="资料整理", entry=project)
        self.assertEqual(client.call("sidebar.create_group", group_id=group_id, name="资料整理", entry=project), created)
        self.assertEqual(next(iter(created["value"]["projects"].values()))["group_id"], group_id)
        with self.assertRaisesRegex(RuntimeError, "分组已不可用"):
            client.call("sidebar.move", entry=project, group_id=uuid.uuid4().hex)
        with self.assertRaisesRegex(RuntimeError, "聊天已不可用"):
            client.call("sidebar.create_group", group_id=uuid.uuid4().hex, name="无有效成员",
                        entry={"kind": "chat", "id": "missing"})
        entries = [{"kind": "chat", "id": independent["id"]}, {"kind": "chat", "id": "missing"}]
        with self.assertRaisesRegex(RuntimeError, "聊天已不可用"):
            client.call("sidebar.move_many", entries=entries, group_id=group_id)
        self.assertNotIn(independent["id"], client.call("conversation.list", sidebar=True)["sidebar"]["value"]["chats"])
        client.call("sidebar.move", entry={"kind": "chat", "id": project_chat["id"]}, group_id=group_id)
        client.call("conversation.pin", conversation_id=independent["id"], pinned=True)
        unpinned = client.call("sidebar.pin_project", path=str(workspace), pinned=False)
        self.assertEqual(next(iter(unpinned["value"]["projects"].values()))["pinned_at"], 0)
        pinned = client.call("sidebar.pin_project", path=str(workspace), pinned=True)
        self.assertGreater(next(iter(pinned["value"]["projects"].values()))["pinned_at"], 0)
        client.call("project.archive", path=str(workspace))
        with self.assertRaisesRegex(RuntimeError, "请先从归档恢复"):
            client.call("sidebar.pin_project", path=str(workspace), pinned=False)
        client.call("project.restore", path=str(workspace))

        client.close()
        self.client = ServiceClient(self.temp.name)
        page = self.client.call("conversation.list", limit=1, sidebar=True)
        self.assertEqual(page["sidebar"], pinned)
        self.assertEqual(page["sidebar"]["value"]["groups"], [{"id": group_id, "name": "资料整理"}])
        self.assertEqual(len(page["conversations"]), 1)
        summaries = {row["id"]: row for row in page["conversations"] + page["sidebar_conversations"]}
        self.assertEqual(set(summaries), {independent["id"], project_chat["id"]})
        self.assertTrue(summaries[independent["id"]]["meta"]["pinned"])
        self.assertEqual(summaries[independent["id"]]["meta"]["workspace_source"], "chat")
        self.assertEqual(summaries[project_chat["id"]]["meta"]["workspace_dir"], str(workspace.resolve()))
        self.assertEqual(self.client.call("app.bootstrap")["sidebar"], pinned)

        call = self.client.call
        other = uuid.uuid4().hex
        call("sidebar.create_group", group_id=other, name="其他")
        call("sidebar.rename_group", group_id=group_id, name=" 本周 ")
        ordered = call("sidebar.reorder_group", group_id=group_id, direction="down")
        self.assertEqual(ordered["value"]["groups"], [{"id": other, "name": "其他"}, {"id": group_id, "name": "本周"}])
        deleted = call("sidebar.delete_group", group_id=group_id)["value"]
        self.assertEqual(deleted["groups"], [{"id": other, "name": "其他"}])
        self.assertNotIn(project_chat["id"], deleted["chats"])
        placement, = deleted["projects"].values()
        self.assertNotIn("group_id", placement)
        self.assertGreater(placement["pinned_at"], 0)
        self.assertEqual(call("conversation.get", conversation_id=project_chat["id"])["meta"]["workspace_dir"],
                         str(workspace.resolve()))

    def test_app_chats_scope_and_explicit_move_keep_original_files(self):
        call = self.client.call
        a, b = "app.one", "app.two"
        def create(app):
            chat = call("conversation.create", workbench_app_id=app)
            call("draft.save", conversation_id=chat["id"], value={"text": "未发送草稿", "attachments": []})
            return chat
        keep, move, other = create(a), create(a), create(b)
        target = call("project.save", name="测试归属")
        independent = lambda: {r["id"] for r in call("conversation.scope_list", workbench_app_id=a)}
        self.assertEqual(independent(), {keep["id"], move["id"]})
        with self.assertRaisesRegex(RuntimeError, "未移动"):
            call("conversation.move_to_project", project_path=target["path"], workbench_app_id=a,
                 conversation_ids=[move["id"], other["id"]])
        self.assertEqual(independent(), {keep["id"], move["id"]})
        call("conversation.move_to_project", project_path=target["path"], workbench_app_id=a, conversation_ids=[move["id"]])
        self.assertEqual(independent(), {keep["id"]})
        self.assertEqual([row["id"] for row in call("conversation.scope_list", project_path=target["path"])], [move["id"]])
        location = call("conversation.location", conversation_id=move["id"], project_path=target["path"])
        self.assertTrue(location["in_project"])
        self.assertFalse(location["independent"])
        restored = call("conversation.get", conversation_id=move["id"])
        self.assertEqual(restored["meta"]["workspace_dir"], move["meta"]["workspace_dir"])
        self.assertEqual(restored["draft"]["text"], "未发送草稿")
        self.assertIn(move["id"], {row["id"] for row in call("conversation.search", query=target["name"])})
        new = call("conversation.create", project_path=target["path"], workbench_app_id=a)
        self.assertEqual(new["meta"]["workspace_dir"], target["path"])
        self.assertNotIn(new["id"], independent())

    def test_project_save_accepts_a_name_or_an_existing_folder(self):
        root = Path(self.client.call("settings.get")["project_workspace_root"])
        created = self.client.call("project.save", name="运营资料")
        self.assertEqual(Path(created["path"]), root / "运营资料")
        self.assertTrue(Path(created["path"]).is_dir())
        with self.assertRaisesRegex(RuntimeError, "已有同名文件夹"):
            self.client.call("project.save", name="运营资料")
        existing = Path(self.temp.name) / "shared"
        existing.mkdir()
        (existing / "notes.txt").write_text("已有资料", encoding="utf-8")
        associated = self.client.call("project.save", name="客户资料", path=str(existing))
        self.assertEqual(associated["name"], "客户资料")
        self.assertEqual(Path(associated["path"]), existing.resolve())
        self.assertEqual((existing / "notes.txt").read_text(encoding="utf-8"), "已有资料")
        self.assertEqual({project["name"] for project in self.client.call("project.list")}, {"运营资料", "客户资料"})

    def test_project_workspace_roots_follow_new_chats_and_survive_restart(self):
        a, b = (Path(self.temp.name, parent, "docs") for parent in ("client", "archive"))
        for folder in (a, b):
            folder.mkdir(parents=True)
            (folder / "README.md").write_text(folder.parent.name, encoding="utf-8")
        roots = [str(a), str(b)]
        c = self.client
        c.call("project.save", name="文档", path=str(b), workspace_roots=[*roots, str(a)])
        old = c.call("conversation.create", workspace_dir=str(b))["id"]
        with self.assertRaisesRegex(RuntimeError, "不可用"):
            c.call("project.edit", original_path=str(b), path=str(a), name="文档", workspace_roots=[*roots, str(a/"missing")])
        c.call("project.edit", original_path=str(b), path=str(a), name="文档", workspace_roots=roots)
        c.close()
        self.client = c = ServiceClient(self.temp.name)
        new = c.call("conversation.create", project_path=str(b))
        self.assertEqual(new["meta"]["workspace_roots"], roots)
        self.assertEqual(new["meta"]["workspace_dir"], str(a))
        self.assertEqual(c.call("conversation.get", conversation_id=old)["meta"]["workspace_dir"], str(b))
        tree = c.call("workspace.list", conversation_id=old)
        self.assertEqual([item["path"] for item in tree["files"]], roots)
        for folder in (a, b):
            entry, = c.call("workspace.list", conversation_id=old, path=str(folder))["files"]
            self.assertEqual(entry["path"], str(folder / "README.md"))
        self.submit(old, "核对工作区目录")
        c.wait_run(old)
        expected = "其他工作区文件夹: " + json.dumps([str(a)], ensure_ascii=False)
        self.assertTrue(any(expected in str(msg["content"]) for msg in Provider.requests[-1]["messages"]))
        (a / "README.md").unlink()
        a.rmdir()
        tree = c.call("workspace.list", conversation_id=old)
        self.assertEqual([item["unavailable"] for item in tree["files"]], [True, False])
        self.assertEqual(len(c.call("workspace.list", conversation_id=old, path=str(b))["files"]), 1)

    def test_project_edit_preserves_chat_workspaces_and_sidebar_placement(self):
        client = self.client
        original, target, occupied = (Path(self.temp.name, folder) for folder in ("project", "replacement", "occupied"))
        for directory in (original, target, occupied):
            directory.mkdir()
        notes = original / "notes.txt"
        notes.write_text("已有资料", encoding="utf-8")
        client.call("project.save", name="原项目", path=str(original))
        client.call("project.save", name="其他项目", path=str(occupied))
        chat = client.call("conversation.create", workspace_dir=str(original))
        client.call("conversation.rename", conversation_id=chat["id"], title="原项目聊天")
        group_id = uuid.uuid4().hex
        client.call("sidebar.create_group", group_id=group_id, name="资料整理", entry={"kind": "project", "id": str(original)})
        placement = client.call("sidebar.pin_project", path=str(original), pinned=True)
        before = client.call("project.list")
        params = {"original_path": str(original), "original_name": "原项目", "name": "编辑后的项目"}
        with self.assertRaisesRegex(RuntimeError, "已关联其他项目"):
            client.call("project.edit", **params, path=str(occupied))
        with self.assertRaisesRegex(RuntimeError, "工作目录不存在"):
            client.call("project.edit", **params, path=str(target / "missing"))
        self.assertEqual(client.call("project.list"), before)
        self.assertEqual(client.call("project.folder", path=str(original))["path"], str(original))
        with self.assertRaisesRegex(RuntimeError, "不在侧栏"):
            client.call("project.folder", path=str(Path(self.temp.name)))

        projects = client.call("project.edit", **params, path=str(target))
        project = next(item for item in projects if item["name"] == "编辑后的项目")
        self.assertEqual(project["path"], str(target))
        self.assertEqual(project["previous_paths"], [str(original)])
        self.assertEqual(client.call("project.edit", **params, path=str(target)), projects)
        self.assertEqual(client.call("project.folder", path=str(target))["path"], str(target))
        with self.assertRaisesRegex(RuntimeError, "项目已变化"):
            client.call("project.edit", **params, path=str(original))
        with self.assertRaisesRegex(RuntimeError, "已关联其他项目"):
            client.call("project.save", name="重复关联", path=str(original))
        self.assertEqual(notes.read_text(encoding="utf-8"), "已有资料")

        client.close()
        self.client = client = ServiceClient(self.temp.name)
        self.assertEqual(client.call("project.list"), projects)
        self.assertEqual(client.call("app.bootstrap")["sidebar"], placement)
        self.assertEqual(client.call("conversation.get", conversation_id=chat["id"])["meta"]["workspace_dir"], str(original))
        self.assertIn(chat["id"], {item["id"] for item in client.call("conversation.search", query="编辑后的项目")})
        layout = client.call("sidebar.pin_project", path=str(target), pinned=False)["value"]
        self.assertEqual(list(layout["projects"].values()), [{"path": str(original), "group_id": group_id, "pinned_at": 0}])
        client.call("project.archive", path=str(target))
        self.assertTrue(next(item for item in client.call("project.list") if item["path"] == str(target))["archived"])
        self.assertEqual(client.call("project.folder", path=str(target))["path"], str(target))

    def test_inferred_project_can_be_renamed_when_its_folder_is_unavailable(self):
        folder = Path(self.temp.name, "inferred")
        self.client.call("conversation.create", workspace_dir=str(folder))
        folder.rmdir()
        self.assertEqual(self.client.call("project.list"), [])
        with self.assertRaisesRegex(RuntimeError, "目录不可用"):
            self.client.call("project.folder", path=str(folder))
        project, = self.client.call("project.edit", original_path=str(folder), original_name="inferred",
                                    name="旧项目资料", path=str(folder))
        self.assertEqual(project["inferred_path"], str(folder))
        self.assertEqual(project["name"], "旧项目资料")
        self.assertFalse(folder.exists())

    def test_saved_method_uses_only_new_inputs_and_keeps_revisions_and_history(self):
        call = self.client.call
        project = Path(self.temp.name) / "project"
        project.mkdir()
        call("project.save", path=str(project), name="周报")
        original = call("conversation.create", project_path=str(project))["id"]
        old, fresh = Path(self.temp.name, "old.csv"), Path(self.temp.name, "new.csv")
        old.write_text("area,total\nold,99123\n", encoding="utf-8")
        fresh.write_text("area,total\nnew,6\n", encoding="utf-8")
        files = call("workspace.attach", conversation_id=original, paths=[str(old)])
        call("conversation.send", conversation_id=original, request_id=uuid.uuid4().hex, message_id=uuid.uuid4().hex,
             text="用 old.csv 按区域汇总销售额\n只输出前 5 条\n地区,销售额\n东,99123", model_id=self.model_id, attachments=files)
        self.client.wait_run(original)
        self.submit(original, "再加一列退款占比")
        self.client.wait_run(original)
        self.submit(original, "去掉合计行")
        prior = self.client.wait_run(original)
        answer = next(row for row in reversed(prior["messages"]) if row["role"] == "assistant")
        draft = call("favorites.from_answer", conversation_id=original, message_id=answer["id"])
        self.assertEqual(draft["project"]["path"], str(project))
        extraction = call("studio.extract", conversation_id=original, message_id=answer["id"], model_id=self.model_id)
        for _ in range(200):
            finished = call("jobs.get", id=extraction["job_id"])
            if finished["status"] in ("completed", "failed"):
                break
            time.sleep(.05)
        self.assertEqual(finished["status"], "completed", finished)
        request = Provider.requests[-1]
        self.assertFalse(request.get("tools"))
        self.assertEqual(len(request["messages"]), 1)
        self.assertIn("去掉合计行", str(request["messages"]))
        self.assertTrue(draft["requires_files"])
        self.assertIn("按区域汇总", draft["prompt"])
        self.assertIn("只输出前 5 条", draft["prompt"])
        self.assertIn("退款占比", draft["prompt"])
        self.assertIn("去掉合计行", draft["prompt"])
        for text in ("old.csv", "地区,销售额", "99123", "本地流式验证"):
            self.assertNotIn(text, draft["prompt"])
        self.assertFalse(call("favorites.list"))
        value = dict(name="销售周报", reusable=True, requires_files=True, prompt=draft["prompt"],
                     execution_mode="workspace", workspace_dir=str(project))
        saved = call("favorites.save", value=value, request_id="save-method")
        self.assertEqual(call("favorites.save", value=value, request_id="save-method"), saved)
        self.assertIsNone(saved["schedule"])
        with self.assertRaisesRegex(RuntimeError, "同名"):
            call("favorites.save", value=value)
        with self.assertRaisesRegex(RuntimeError, "需要新资料"):
            call("favorites.run", id=saved["id"])
        with self.assertRaisesRegex(RuntimeError, "定时执行"):
            call("favorites.save", value=dict(id=saved["id"], revision=1,
                                              schedule={"schedule_type":"daily", "time_of_day":"09:00", "enabled":True}))
        trial = dict(id=saved["id"], request_id="use-method", revision=1, paths=[str(fresh)], prompt="仅统计本周退款")
        receipt = call("favorites.reuse", **trial)
        self.assertNotEqual(original, receipt["conversation_id"])
        self.assertEqual(call("favorites.reuse", **trial)["run_id"], receipt["run_id"])
        with self.assertRaisesRegex(RuntimeError, "已经提交"):
            call("favorites.reuse", **{**trial, "prompt":"另一个任务"})
        result = self.client.wait_run(receipt["conversation_id"])
        self.assertEqual(result["run"]["status"], "completed")
        self.assertEqual(result["title"], saved["name"])
        self.assertEqual(result["meta"]["workspace_dir"], str(project))
        user, = [row for row in result["messages"] if row["role"] == "user"]
        self.assertEqual(user["meta"]["display_content"], trial["prompt"])
        path, = user["meta"]["user_added_files"]
        self.assertNotEqual(path, str(fresh))
        self.assertEqual(Path(path).read_bytes(), fresh.read_bytes())
        self.assertNotIn("old.csv", str(user["content"]))
        self.assertEqual(call("favorites.list"), [saved])
        updated = call("favorites.save", value=dict(id=saved["id"], revision=1, prompt="以后附上退款占比"))
        self.assertEqual(updated["revision"], 2)
        self.assertTrue(updated["requires_files"])
        prior_method, = call("studio.versions", id=saved["id"])
        self.assertEqual(prior_method["prompt"], saved["prompt"])
        self.assertEqual(prior_method["revision"], 1)
        self.assertNotIn("workspace_dir", prior_method)
        with self.assertRaisesRegex(RuntimeError, "版本"):
            call("favorites.reuse", **{**trial, "request_id":"stale-request"})
        runs = call("favorites.history", task_id=saved["id"])
        self.assertEqual([(run["session_id"],run["task_revision"]) for run in runs], [(receipt["conversation_id"],1)])
        self.assertEqual(call("conversation.get", conversation_id=original)["messages"], prior["messages"])
        self.client.close()
        self.client = ServiceClient(self.temp.name)
        self.assertEqual(self.client.call("favorites.list"), [updated])
        self.assertEqual(self.client.call("favorites.history")[0]["session_id"], receipt["conversation_id"])

    def test_automation_resolves_only_task_inputs_and_keeps_the_template(self):
        call = self.client.call
        prompt = "【当前日期】 【当前项目】对照【填写：编号】和【填写：编号】"
        task = call("favorites.save", value={"name": "核对项目", "prompt": prompt})
        with self.assertRaisesRegex(RuntimeError, "编号"):
            call("favorites.run", id=task["id"], request_id="missing")
        with self.assertRaisesRegex(RuntimeError, "定时执行"):
            call("favorites.save", value={"id": task["id"], "revision": task["revision"],
                 "schedule": {"enabled": True, "schedule_type": "daily", "time_of_day": "09:00"}})
        values = {"id": task["id"], "revision": task["revision"], "fields": {"编号": "A-【当前项目】"},
                  "request_id": "same-input"}
        receipt = call("favorites.run", **values)
        view = self.client.wait_run(receipt["conversation_id"])
        self.assertEqual(view["run"]["status"], "completed")
        content = next(m["content"] for m in view["messages"] if m["role"] == "user")
        self.assertRegex(content, r"\d{4}-\d{2}-\d{2} 独立聊天对照A-【当前项目】和A-【当前项目】")
        self.assertEqual(call("favorites.run", **values)["run_id"], receipt["run_id"])
        with self.assertRaisesRegex(RuntimeError, "已经提交"):
            call("favorites.run", **{**values, "fields": {"编号": "new"}})
        self.assertEqual(call("favorites.list")[0]["prompt"], prompt)

    def test_automation_uses_real_worker_and_discloses_builtin_guidance_before_first_call(self):
        task = self.client.call("favorites.save", value={"name": "自动分析", "prompt": "AUTOMATION-CHECK 分析销售数据并核对指标口径", "skill_names": ["data-analysis"]})
        result = self.client.call("favorites.run", id=task["id"], request_id="automation-replay")
        self.assertTrue(result["run_id"])
        conversation = self.client.wait_run(result["conversation_id"])
        self.assertEqual(conversation["run"]["status"], "completed")
        replay = self.client.call("favorites.run", id=task["id"], request_id="automation-replay")
        self.assertEqual(replay["run_id"], result["run_id"])
        request = next(value for value in reversed(Provider.requests) if any("AUTOMATION-CHECK" in str(m.get("content")) for m in value["messages"] if m["role"] == "user"))
        system = "\n".join(str(m.get("content")) for m in request["messages"] if m["role"] == "system")
        self.assertIn("本轮可用的内置技能", system)
        self.assertIn("task-automation", system)
        self.assertIn("质量、指标变化与独立复核", system)
        self.client.call("favorites.delete", id=task["id"], revision=task["revision"])
        self.assertTrue(any(row["favorite_id"] == task["id"] for row in self.client.call("favorites.history")))
        self.assertEqual(self.client.call("conversation.get", conversation_id=result["conversation_id"])["run"]["status"], "completed")

    def test_builtin_template_guidance_is_loaded_without_manual_skill_selection(self):
        cid = self.client.call("conversation.create")["id"]
        self.submit(cid, "TEMPLATE-CATALOG-CHECK 把参考 PPT 保存为可复用模板 Skill")
        self.assertEqual(self.client.wait_run(cid)["run"]["status"], "completed")
        request = next(value for value in reversed(Provider.requests) if any("TEMPLATE-CATALOG-CHECK" in str(m.get("content")) for m in value["messages"] if m["role"] == "user"))
        system = "\n".join(str(m.get("content")) for m in request["messages"] if m["role"] == "system")
        self.assertIn("用一组代表性的新内容试做", system)

    def test_automation_tool_launches_a_distinct_real_worker(self):
        task = self.client.call("favorites.save", value={"name": "工具启动", "prompt": "CHILD-AUTOMATION-RESULT"})
        cid = self.client.call("conversation.create")["id"]
        self.client.call("settings.permission", enabled=True)
        self.submit(cid, "AUTOMATION-TOOL:" + task["id"])
        parent = self.client.wait_run(cid)
        self.assertEqual(parent["run"]["status"], "completed")
        rows = self.client.call("favorites.history")
        row = next(item for item in rows if item["favorite_id"] == task["id"])
        self.assertNotEqual(row["session_id"], cid)
        self.assertTrue(row["run_id"])
        child = self.client.wait_run(row["session_id"])
        self.assertEqual(child["run"]["status"], "completed")
        request = next(value for value in reversed(Provider.requests) if any(m["role"] == "tool" and
                       m.get("tool_call_id") == "automation-tool-call" for m in value["messages"]))
        receipt = next(m["content"] for m in request["messages"] if m["role"] == "tool" and m.get("tool_call_id") == "automation-tool-call")
        self.assertIn(row["run_id"], receipt)

    def test_automation_once_schedule_runs_and_restart_does_not_repeat(self):
        original = Path(self.temp.name, "original")
        current = Path(self.temp.name, "current")
        original.mkdir()
        current.mkdir()
        self.client.call("project.save", path=str(original), name="计划")
        self.client.call("project.edit", original_path=str(original), original_name="计划", path=str(current), name="计划")
        original.rmdir()
        task = self.client.call("favorites.save", value={"name": "单次触发", "prompt": "ONCE-SCHEDULE-RESULT",
            "execution_mode": "workspace", "workspace_dir": str(original),
            "schedule": {"enabled": True, "schedule_type": "once", "delay_seconds": 1}})
        deadline = time.monotonic() + 18
        rows = []
        while time.monotonic() < deadline:
            rows = self.client.call("favorites.history")
            if rows and rows[0]["status"] == "completed":
                break
            time.sleep(.15)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["status"], "completed")
        cid = rows[0]["session_id"]
        self.assertNotIn(cid, [c["id"] for c in self.client.call("conversation.list")])
        self.assertEqual(self.client.call("conversation.get", conversation_id=cid)["meta"]["sidebar_visibility"], "schedule_only")
        self.assertEqual(self.client.call("conversation.get", conversation_id=cid)["meta"]["workspace_dir"], str(current))
        self.assertEqual(self.client.call("favorites.list")[0]["workspace_dir"], str(original))
        self.assertFalse(self.client.call("favorites.list")[0]["schedule"]["enabled"])
        self.client.close()
        self.client = ServiceClient(self.temp.name)
        self.assertEqual(self.client.call("favorites.history"), rows)
        trial = self.client.call("favorites.run", id=task["id"], source="schedule", request_id="manual-trial")
        self.assertEqual(self.client.wait_run(trial["conversation_id"])["meta"]["workspace_dir"], str(current))
        self.assertFalse(original.exists())
        self.assertIn(trial["conversation_id"], [c["id"] for c in self.client.call("conversation.list")])
        self.assertFalse(self.client.call("favorites.list")[0]["schedule"]["enabled"])

    def test_project_design_threads_are_visible_only_in_host_history(self):
        call = self.client.call
        project = call("project.save", name="访谈项目")
        other = call("project.save", name="调研")
        start = call("conversation.create", project_path=other["path"])
        with self.assertRaisesRegex(RuntimeError, "设计所属项目"):
            call("creation.open", conversation_id=start["id"], new_design=True, app_id="app.study",
                 project_path=project["path"], design_project=other["path"])
        design = call("creation.open", conversation_id=start["id"], new_design=True, app_id="app.study",
                      app_name="访谈排期", project_path=project["path"], design_project=project["path"])
        cid = design["conversation_id"]
        row = call("conversation.get", conversation_id=cid)
        self.assertEqual(row["meta"]["workbench_project_path"], project["path"])
        self.assertEqual(row["meta"]["workspace_source"], "chat")
        self.assertNotEqual(row["meta"]["workspace_dir"], project["path"])
        self.assertTrue(row["meta"]["creation_session"])
        self.assertEqual(row["title"], "修改 · 访谈排期")
        self.assertEqual(call("studio.origin", conversation_id=cid)["meta"]["workbench_project_path"], project["path"])
        call("conversation.send", conversation_id=cid, request_id=uuid.uuid4().hex, message_id=uuid.uuid4().hex,
             text="把标题改短", model_id=self.model_id, creation_scope="整个界面")
        finished = self.client.wait_run(cid)
        self.assertEqual(finished["run"]["status"], "completed")
        self.assertEqual(finished["title"], row["title"])
        self.assertEqual(call("conversation.links", ids=[cid]), [])
        side = call("conversation.side_open", conversation_id=cid, source_id=cid, draft_id=uuid.uuid4().hex)["id"]
        self.submit(side, "核对这里的修改")
        self.assertEqual(self.client.wait_run(side)["run"]["status"], "completed")
        self.assertFalse(call("conversation.location", conversation_id=cid, project_path=project["path"])["in_project"])
        self.assertFalse(call("conversation.scope_list", project_path=project["path"], include_empty=True))
        self.assertFalse(call("conversation.scope_list", workbench_app_id="app.study", include_empty=True))
        self.assertFalse(call("conversation.scope_list", project_path=other["path"], include_designs=True))
        self.assertEqual([r["id"] for r in call("conversation.scope_list", project_path=project["path"], include_designs=True)], [cid])
        self.assertIn(cid, [r["id"] for r in call("conversation.search", query=project["name"])])
        fresh = call("creation.open", conversation_id=cid, restart=True)["conversation_id"]
        self.assertEqual(call("conversation.location", conversation_id=fresh)["design_project"], project["path"])
        self.assertNotIn("creation_session_id", call("conversation.get", conversation_id=start["id"])["meta"])
        solo = call("creation.open", conversation_id=start["id"], new_design=True, app_id="app.study")
        self.assertIsNone(call("conversation.location", conversation_id=solo["conversation_id"])["design_project"])
        self.assertEqual(call("studio.origin", conversation_id=solo["conversation_id"])["meta"], {"workspace_source": "chat"})
        regular = call("creation.open", conversation_id=start["id"])
        self.assertEqual(call("conversation.location", conversation_id=regular["conversation_id"])["design_project"], other["path"])
        call("project.archive", path=project["path"])
        with self.assertRaisesRegex(RuntimeError, "项目不可用"):
            call("creation.open", conversation_id=start["id"], new_design=True, app_id="app.study", project_path=project["path"])

    def test_creation_sessions_preserve_source_and_enforce_mode_lifecycle(self):
        from core.chat_storage import ChatStorage
        from core.desktop_store import DesktopStore
        c = self.client
        source = c.call("conversation.create")["id"]
        c.call("draft.save", conversation_id=source, value={"text": "保留原任务", "attachments": []})
        c.call("conversation.preferences", conversation_id=source, value={"mode": "grilling"})
        design = c.call("creation.open", conversation_id=source)
        cid = design["conversation_id"]
        self.assertNotEqual(cid, source)
        self.assertEqual(c.call("creation.open", conversation_id=source), design)
        independent = c.call("creation.open", conversation_id=source, new_design=True)
        self.assertNotEqual(independent["conversation_id"], cid)
        self.assertNotEqual(independent["workspace"], design["workspace"])
        self.assertEqual(c.call("creation.open", conversation_id=source), design)
        binding = c.call("studio.origin", conversation_id=cid)
        self.assertEqual(binding["id"], source)
        self.assertNotIn("messages", binding)
        self.assertEqual(c.call("creation.open", conversation_id=cid), design)
        self.assertEqual(c.call("conversation.get", conversation_id=cid)["meta"]["mode"], "execution")
        original = c.call("conversation.get", conversation_id=source)
        self.assertEqual(original["draft"]["text"], "保留原任务")
        self.assertEqual(original["meta"]["mode"], "grilling")
        with self.assertRaisesRegex(RuntimeError, "退出创造模式"):
            c.call("conversation.preferences", conversation_id=cid, value={"mode": "grilling"})
        params = dict(conversation_id=cid, request_id=uuid.uuid4().hex, message_id=uuid.uuid4().hex,
                      text="创建一个阅读主题", model_id=self.model_id, creation_scope="主题")
        c.call("conversation.send", **params)
        c.call("modes.enable", id="cowork.creation", enabled=False)
        finished = c.wait_run(cid)
        self.assertEqual(finished["run"]["status"], "completed")
        self.assertTrue(c.call("conversation.send", **params)["accepted"])
        self.assertEqual(len([m for m in finished["messages"] if m["role"] == "user"]), 1)
        self.assertEqual(finished["messages"][0]["meta"]["display_content"], params["text"])
        with self.assertRaisesRegex(RuntimeError, "已停用"):
            c.call("creation.open", conversation_id=source)
        with self.assertRaisesRegex(RuntimeError, "已停用"):
            self.submit(cid)
        data = Path(c.call("settings.get")["data_dir"])
        storage = ChatStorage(str(data / "chat_history" / "chat_history.sqlite"))
        context = json.loads(DesktopStore(storage).get_run(params["request_id"])["payload"])["runtime_context"]
        self.assertTrue(context["creation_session"])
        self.assertEqual(context["mode"], "execution")
        request = next(value for value in reversed(Provider.requests)
                       if any(params["text"] in str(message.get("content")) for message in value["messages"]))
        self.assertTrue(any("[创造模式" in str(m.get("content")) for m in request["messages"] if m["role"] == "user"))
        self.assertFalse(any("[创造模式" in str(m.get("content")) for m in request["messages"] if m["role"] in {"system", "developer"}))
        c.call("modes.enable", id="cowork.creation", enabled=True)
        c.call("modes.enable", id="cowork.grilling", enabled=False)
        with self.assertRaisesRegex(RuntimeError, "已停用"):
            self.submit(source)
        c.call("conversation.preferences", conversation_id=source, value={"mode": "execution"})
        self.submit(source)
        self.assertEqual(c.wait_run(source)["run"]["status"], "completed")

    def test_creation_theme_candidates_are_isolated_and_survive_reopening(self):
        from core.theme_service import ThemeRepository
        from core.theme_tokens import default_design_tokens
        c = self.client
        ids = [c.call("creation.open", conversation_id=c.call("conversation.create")["id"])["conversation_id"] for _ in range(2)]
        data = c.call("settings.get")["data_dir"]
        previews = [ThemeRepository(data, preview_session=cid).write_preview(name="候选 " + str(i),
                    overrides={"tokens": {"primary": "#2255aa"}}, default_tokens=default_design_tokens(), session_id=cid)
                    for i, cid in enumerate(ids)]
        self.assertIsNone(c.call("themes.preview")["preview"])
        for cid, preview in zip(ids, previews):
            self.assertEqual(c.call("themes.preview", conversation_id=cid)["preview"]["preview_id"], preview["preview_id"])
            self.assertEqual(c.call("creation.open", conversation_id=cid)["conversation_id"], cid)
        with self.assertRaisesRegex(RuntimeError, "主题预览不存在"):
            c.call("themes.commit_preview", conversation_id=ids[1], id=previews[0]["preview_id"], revision=previews[0]["revision"], name="错误候选")
        c.call("themes.commit_preview", conversation_id=ids[0], id=previews[0]["preview_id"], revision=previews[0]["revision"], name="已应用")
        self.assertIsNone(c.call("themes.preview", conversation_id=ids[0])["preview"])
        self.assertEqual(c.call("themes.preview", conversation_id=ids[1])["preview"]["preview_id"], previews[1]["preview_id"])
        self.assertEqual(len([t for t in c.call("themes.list")["themes"] if not t.get("builtin")]), 1)

    def test_builtin_html_expert_selection_reaches_run_and_stays_in_its_conversation(self):
        from core.chat_storage import ChatStorage
        from core.desktop_store import DesktopStore

        c = self.client
        expert = next(item for item in c.call("experts.list") if item["id"] == "builtin-html-creator")
        selection = {"id": expert["id"], "name": expert["name"]}
        cid = c.call("conversation.create")["id"]
        other = c.call("conversation.create")["id"]
        c.call("conversation.preferences", conversation_id=cid, value={"conversation_agent": selection})
        self.assertEqual(c.call("conversation.get", conversation_id=cid)["meta"]["conversation_agent"], selection)
        self.assertFalse(c.call("conversation.get", conversation_id=other)["meta"].get("conversation_agent"))
        params = self.submit(cid, text="核对 HTML 专家角色")
        finished = c.wait_run(cid)
        self.assertEqual(finished["run"]["status"], "completed")
        data = Path(c.call("settings.get")["data_dir"])
        storage = ChatStorage(str(data / "chat_history" / "chat_history.sqlite"))
        context = json.loads(DesktopStore(storage).get_run(params["request_id"])["payload"])["runtime_context"]
        self.assertEqual(context["agent_profile_id"], expert["id"])
        self.assertIn(expert["system_prompt"], context["agent_system_prompt"])
        request = next(value for value in reversed(Provider.requests)
                       if any("核对 HTML 专家角色" in str(message.get("content")) for message in value["messages"]))
        self.assertIn("你是 HTML 创作专家", json.dumps(request["messages"], ensure_ascii=False))
        before = storage.get_messages(cid)
        c.call("conversation.preferences", conversation_id=cid, value={"conversation_agent": {}})
        self.assertEqual(storage.get_messages(cid), before)
        ordinary = self.submit(cid, text="已切回普通助手")
        self.assertEqual(c.wait_run(cid)["run"]["status"], "completed")
        ordinary_context = json.loads(DesktopStore(storage).get_run(ordinary["request_id"])["payload"])["runtime_context"]
        self.assertNotEqual(ordinary_context.get("agent_profile_id"), expert["id"])
        self.assertIn("普通助手", ordinary_context["agent_system_prompt"])

    def test_retired_ppt_chat_preserves_history_and_sends_without_special_workflow(self):
        from core.chat_storage import ChatStorage
        from core.desktop_store import DesktopStore

        conversation = self.client.call("conversation.create")
        cid = conversation["id"]
        data = Path(self.client.call("settings.get")["data_dir"])
        storage = ChatStorage(str(data / "chat_history" / "chat_history.sqlite"))
        template = Path(conversation["meta"]["workspace_dir"]) / "original.pptx"
        template.write_bytes(b"original-file-kept")
        legacy = {"ppt_agent_mode": True, "ppt_agent_strategy": "frontend_slides",
                  "ppt_agent_template_file": str(template), "ppt_agent_output_format": "pptx",
                  "workflow_mode": "office_html_first", "office_output_profile": "ppt"}
        storage.update_conversation_meta(cid, legacy)
        storage.replace_messages(cid, [
            {"id": "old-user", "role": "user", "content": "原演示需求"},
            {"id": "old-answer", "role": "assistant", "content": "已有演示成果"},
        ])
        before = storage.get_messages(cid)
        loaded = self.client.call("conversation.get", conversation_id=cid)
        self.assertTrue(loaded["meta"]["ppt_agent_mode"])
        self.assertEqual(loaded["messages"], before)

        params = self.submit(cid, text="继续整理我的演示资料")
        finished = self.client.wait_run(cid)
        self.assertEqual(finished["run"]["status"], "completed")
        payload = json.loads(DesktopStore(storage).get_run(params["request_id"])["payload"])
        context = payload["runtime_context"]
        self.assertFalse(any(key.startswith("ppt_agent_") for key in context))
        self.assertEqual(context["workflow_mode"], "")
        self.assertEqual(storage.get_messages(cid)[:len(before)], before)
        self.assertEqual(template.read_bytes(), b"original-file-kept")
        for key, value in legacy.items():
            self.assertEqual(storage.get_conversation_meta(cid)[key], value)

    def test_message_context_snapshot_is_stable_and_absent_from_provider_projection(self):
        from core.agent import _clean_reasoning_content_by_turn
        cid = self.client.call("conversation.create")["id"]
        source = self.client.call("conversation.create")["id"]
        self.submit(source)
        self.client.wait_run(source)
        reference = self.client.call("conversation.reference", conversation_id=cid, source_id=source)
        preferences = {"selected_skill_names": ["documents"], "conversation_refs": [reference],
                       "knowledge_refs": [{"source": "weknora", "title": "发送时的资料"}]}
        params = dict(conversation_id=cid, request_id=uuid.uuid4().hex, message_id=uuid.uuid4().hex,
                      text="记录本轮选择", model_id=self.model_id, preferences=preferences)
        self.client.call("conversation.send", **params)
        self.client.wait_run(cid)
        original = self.client.call("conversation.get", conversation_id=cid)["messages"][0]
        self.assertEqual(original["meta"]["ui_context"], {"skills": ["documents"], "knowledge": [{"title": "发送时的资料"}]})
        self.assertEqual(original["meta"]["conversation_refs"][0]["id"], reference["id"])
        self.client.call("conversation.preferences", conversation_id=cid, value={"selected_skill_names": [], "knowledge_refs": []})
        reopened = self.client.call("conversation.get", conversation_id=cid)["messages"][0]
        self.assertEqual(reopened["meta"]["ui_context"], original["meta"]["ui_context"])
        without = {**original, "meta": {key: value for key, value in original["meta"].items() if key != "ui_context"}}
        self.assertEqual(_clean_reasoning_content_by_turn([original], drop_meta=True),
                         _clean_reasoning_content_by_turn([without], drop_meta=True))
        request = next(value for value in reversed(Provider.requests)
                       if any("记录本轮选择" in str(message.get("content")) for message in value["messages"]))
        self.assertNotIn("ui_context", json.dumps(request))
        self.assertTrue(all("meta" not in message for message in request["messages"]))

    def test_edit_and_retry_keep_original_skills_after_composer_selection_changes(self):
        cid = self.client.call("conversation.create")["id"]
        first = dict(conversation_id=cid, request_id=uuid.uuid4().hex, message_id=uuid.uuid4().hex,
                     text="常用任务原请求", model_id=self.model_id, skills=["documents"])
        self.client.call("conversation.send", **first)
        self.client.wait_run(cid)
        self.client.call("conversation.preferences", conversation_id=cid, value={"selected_skill_names": []})
        for text in ("修改常用任务请求", "再次修改请求"):
            current = self.client.call("conversation.get", conversation_id=cid)["messages"][0]
            prepared = self.client.call("history.prepare", conversation_id=cid, message_id=current["id"])
            request_id = uuid.uuid4().hex
            self.client.call("conversation.send", conversation_id=cid, request_id=request_id, message_id=uuid.uuid4().hex,
                             text=text, model_id=self.model_id, consume_draft=False,
                             rewrite={"hash": prepared["hash"], "revision": prepared["revision"], "message_id": current["id"]})
            self.client.wait_run(cid)
            rewritten = self.client.call("conversation.get", conversation_id=cid)["messages"][0]
            self.assertEqual(rewritten["meta"]["ui_context"]["skills"], ["documents"])
            inspection = self.client.call("task.inspect", conversation_id=cid, run_id=request_id)
            self.assertEqual(inspection["current_context"]["skills"], [])
            self.assertEqual(inspection["submitted_context"]["skills"], ["documents"])

    def test_durable_send_deduplication_and_isolation(self):
        first = self.client.call("conversation.create")
        second = self.client.call("conversation.create")
        params = self.submit(first["id"])
        self.client.call("conversation.send", **params)
        result = self.client.wait_run(first["id"])
        self.assertEqual(result["id"], first["id"])
        self.assertEqual(result["title"], "普通验证")
        self.assertEqual(result["meta"]["selected_model_id"], self.model_id)
        self.assertEqual(result["meta"]["workspace_dir"], first["meta"]["workspace_dir"])
        self.assertEqual(result["run"]["status"], "completed", result["run"])
        self.assertEqual(sum(m["id"] == params["message_id"] for m in result["messages"]), 1)
        self.assertTrue(any("本地流式验证" in str(m.get("content")) for m in result["messages"]))
        self.assertEqual(self.client.call("conversation.get", conversation_id=second["id"])["messages"], [])
        with self.assertRaises(RuntimeError):
            self.client.call("conversation.send", **{**params, "text": "不同内容"})
        self.client.close()
        self.client = ServiceClient(self.temp.name)
        self.assertEqual(self.client.call("conversation.get", conversation_id=first["id"])["messages"], result["messages"])

    def test_stop_guidance_and_crash_recovery(self):
        cid = self.client.call("conversation.create")["id"]
        params = self.submit(cid, "SLOW")
        self.client.until(lambda v: v.get("event") == "runtime" and v.get("data", {}).get("type") == "content")
        message = {"id": uuid.uuid4().hex, "role": "user", "content": "补充内容", "meta": {"kind": "user_guidance", "turn_id": params["request_id"]}}
        answer = self.client.call("conversation.steer", conversation_id=cid, run_id=params["request_id"], message=message)
        self.assertTrue(answer["message_committed"])
        self.client.call("conversation.stop", conversation_id=cid, run_id=params["request_id"])
        value = self.client.wait_run(cid)
        self.assertEqual(value["run"]["status"], "interrupted")
        self.assertTrue(any(m["id"] == message["id"] for m in value["messages"]))
        self.assertTrue(any(e.get("payload", {}).get("type") == "content" for e in value["events"]))
        self.submit(cid, "SLOW AGAIN")
        self.client.until(lambda v: v.get("event") == "runtime" and v.get("data", {}).get("type") == "content")
        self.client.close(kill=True)
        self.client = ServiceClient(self.temp.name)
        recovered = self.client.call("conversation.get", conversation_id=cid)
        self.assertEqual(recovered["run"]["status"], "interrupted")
        self.assertTrue(any(e.get("payload", {}).get("delta", "").startswith("保留") for e in recovered["events"]))

    def test_guidance_finishes_without_conflicting_with_its_durable_receipt(self):
        cid = self.client.call("conversation.create")["id"]
        params = self.submit(cid, "GUIDANCE-CHECK")
        self.client.until(lambda v: v.get("event") == "runtime" and v.get("data", {}).get("type") == "content")
        message = {"id": uuid.uuid4().hex, "role": "user", "content": "按补充要求继续",
                   "meta": {"kind": "user_guidance", "turn_id": params["request_id"]}}
        result = self.client.call("conversation.steer", conversation_id=cid, run_id=params["request_id"], message=message)
        self.assertTrue(result["accepted"] and result["message_committed"])
        value = self.client.wait_run(cid)
        self.assertEqual(value["run"]["status"], "completed", value["run"].get("error"))
        saved = [m for m in value["messages"] if m["id"] == message["id"]]
        self.assertEqual(len(saved), 1)
        self.assertEqual(saved[0]["content"], message["content"])
        self.assertEqual(saved[0]["meta"]["request_id"], params["request_id"])
        self.client.close()
        self.client = ServiceClient(self.temp.name)
        self.assertEqual(self.client.call("conversation.get", conversation_id=cid)["messages"], value["messages"])

    def test_stop_immediately_after_acceptance(self):
        cid = self.client.call("conversation.create")["id"]
        params = self.submit(cid, "SLOW")
        self.client.call("conversation.stop", conversation_id=cid, run_id=params["request_id"])
        value = self.client.wait_run(cid)
        self.assertEqual(value["run"]["status"], "interrupted")
        self.assertEqual(sum(m["id"] == params["message_id"] for m in value["messages"]), 1)

    def test_context_setting_is_saved_for_next_run(self):
        self.assertEqual(self.client.call("settings.get")["context_policy"], {"enabled": True, "target_tokens": 1000000})
        cid = self.client.call("conversation.create")["id"]
        params = self.submit(cid, "SLOW")
        settings = self.client.call("settings.context", target_tokens=300000)
        self.assertTrue(settings["context_policy"]["enabled"])
        # An uncertain send receipt can be retried without accepting twice,
        # even after the policy changed. The active run retains its snapshot.
        response = self.client.call("conversation.send", **params)
        self.assertEqual(response["run"]["id"], params["request_id"])
        self.client.call("conversation.stop", conversation_id=cid, run_id=params["request_id"])
        with self.assertRaises(RuntimeError):
            self.client.call("settings.context", target_tokens=999999)

    def test_worker_reads_another_chat_without_switching_or_mutating_it(self):
        c = self.client
        source = c.call("conversation.create")["id"]
        original = self.submit(source, "蓝色纸船项目改到周四")
        saved = c.wait_run(source)["messages"]
        c.call("conversation.rename", conversation_id=source, title="例会决定")
        for target in (0, 300000):
            c.call("settings.context", target_tokens=target)
            cid = c.call("conversation.create")["id"]
            start = len(Provider.requests)
            self.submit(cid, "RECALL-CHAT")
            result = c.wait_run(cid)
            self.assertEqual(result["run"]["status"], "completed", result["run"])
            tools = {t["function"]["name"] for t in Provider.requests[start]["tools"]}
            self.assertTrue({"history_read", "history_search"} <= tools)
            self.assertEqual(Provider.requests[start]["tools"][-1]["function"]["name"], "conversation_communicate")
            inventory = [m["content"] for m in Provider.requests[start]["messages"]
                         if "当前可用工具清单" in str(m.get("content"))]
            self.assertIn("conversation_communicate", str(inventory))
            rows = [m["result_obj"] for m in result["messages"] if m["role"] == "tool"]
            self.assertEqual(rows[-1]["content"], original["text"])
            ref = rows[-1]["history_source"]
            self.assertEqual((ref["title"], ref["message_id"]), ("例会决定", original["message_id"]))
            c.call("conversation.location", conversation_id=source, history_source=ref)
            with self.assertRaisesRegex(RuntimeError, "修改"):
                c.call("conversation.location", conversation_id=source, history_source={**ref, "digest": "changed"})
            self.assertEqual(c.call("conversation.get", conversation_id=source, display_window=True)["messages"], saved)

    def test_truncated_checkpoint_retries_then_ends_the_run_with_history_and_file(self):
        selected = self.client.call("settings.get")
        model = next(item for item in selected["models"] if item["id"] == self.model_id)
        self.client.call("settings.save_model", channel_id=model["channel_id"], model_id=model["id"],
                         model_name=model["model_name"], base_url=model["base_url"], context_window_tokens=70000)
        self.client.call("settings.context", target_tokens=0)
        cid = self.client.call("conversation.create")["id"]
        self.submit(cid, "CONTEXT-LONG-HISTORY")
        self.assertEqual(self.client.wait_run(cid)["run"]["status"], "completed")
        self.submit(cid, "CONTEXT-FOLLOW-UP")
        self.assertEqual(self.client.wait_run(cid)["run"]["status"], "completed")
        artifact = self.client.call("workspace.create", conversation_id=cid, name="报告.md", text="已完成的报告")
        self.client.call("settings.context", target_tokens=300000)
        before = len(Provider.requests)
        sent = self.submit(cid, "CONTEXT-RESUME")
        failed = self.client.wait_run(cid)
        self.assertEqual(failed["run"]["status"], "failed")
        self.assertIn("输出达到上限", failed["run"]["error"])
        self.assertEqual([request.get("max_tokens") for request in Provider.requests[before:]], [8192, 16384, 16384, 16384])
        events = (event.get("payload", event) for event in failed["events"])
        final = next(event for event in events if event.get("type") == "final" and event.get("run_id") == sent["request_id"])
        self.assertEqual(final["result"]["context_recovery"], "new_chat")
        self.assertEqual(sum(message["id"] == sent["message_id"] for message in failed["messages"]), 1)
        self.assertTrue(any(message.get("content") == "早期历史。" * 6500 for message in failed["messages"]))
        self.assertEqual(Path(artifact["path"]).read_text(encoding="utf-8"), "已完成的报告")

    def test_edit_recovery_conflict_and_workspace_boundary(self):
        cid = self.client.call("conversation.create")["id"]
        original = self.client.call("workspace.create", conversation_id=cid, name="文档.md", text="原始内容")
        self.client.call("draft.save", conversation_id=cid, value={"text": "草稿", "attachments": []})
        self.client.call("view.save", conversation_id=cid, value={"editors": [{"path": original["path"], "text": "未保存编辑", "fingerprint": original["fingerprint"]}]})
        Path(original["path"]).write_text("外部修改", encoding="utf-8")
        self.client.close()
        self.client = ServiceClient(self.temp.name)
        value = self.client.call("conversation.get", conversation_id=cid)
        self.assertEqual(value["draft"]["text"], "草稿")
        reopened = self.client.call("file.open", conversation_id=cid, path=original["path"], expected_fingerprint=original["fingerprint"])
        self.assertTrue(reopened["conflict"])
        with self.assertRaises(RuntimeError):
            self.client.call("file.save", conversation_id=cid, id=reopened["id"], payload="未保存编辑")
        self.assertEqual(Path(original["path"]).read_text(encoding="utf-8"), "外部修改")
        external = self.client.call("file.open", conversation_id=cid, path=str(ROOT / "README.md"))
        self.assertEqual(external["payload"]["kind"], "text")
        with self.assertRaisesRegex(RuntimeError, "工作目录"):
            self.client.call("workspace.create", conversation_id=cid, name=str(ROOT / "forbidden.md"))

    def test_history_edit_guard_undo_branch_and_reference(self):
        cid = self.client.call("conversation.create")["id"]
        params = self.submit(cid)
        original = self.client.wait_run(cid)
        prepared = self.client.call("history.prepare", conversation_id=cid, message_id=params["message_id"])
        guard = {key: prepared[key] for key in ("hash", "revision")}
        edited = self.client.call("history.edit", conversation_id=cid, message_id=params["message_id"], guard=guard, text="修改后的输入")
        self.assertEqual(len(edited["conversation"]["messages"]), 1)
        self.assertEqual(edited["conversation"]["messages"][0]["content"], "修改后的输入")
        self.assertEqual(edited["conversation"]["events"], [])
        self.assertIsNone(edited["conversation"]["run"])
        with self.assertRaises(RuntimeError):
            self.client.call("history.delete", conversation_id=cid, message_id=params["message_id"], guard=guard)
        restored = self.client.call("history.undo", conversation_id=cid, undo=edited["undo"])
        self.assertEqual(restored["messages"], original["messages"])
        answer = next(message for message in reversed(original["messages"]) if message["role"] == "assistant")
        branch = self.client.call("conversation.branch", conversation_id=cid, message_id=answer["id"])
        self.assertFalse({message["id"] for message in branch["messages"]} & {message["id"] for message in original["messages"]})
        reference = self.client.call("conversation.reference", conversation_id=branch["id"], source_id=cid)
        self.assertTrue(Path(reference["snapshot_path"]).is_relative_to(Path(branch["meta"]["workspace_dir"])))
        self.assertIn("普通验证", Path(reference["snapshot_path"]).read_text(encoding="utf-8"))

    def test_opening_owns_initial_input_and_edits_while_layout_is_independent(self):
        call = self.client.call
        cid = call("conversation.create")["id"]
        initial = {"text": "待核对", "attachments": [{"path": "source", "name": "资料"}]}
        call("draft.save", conversation_id=cid, revision=-1, value=initial)
        editor = {"path": "notes", "saved": "原文", "text": "未保存"}
        edits = {"reviewEdits": {"id": {"patch": {"title": "修改"}}},
                 "agents": {"section": "agents", "drafts": {"agent": {"text": "问题"}}},
                 "creationPlan": {"goal": "需求"}, "sideTabs": [{"id": "side"}]}
        legacy = {"editors": [editor, {"path": "old", "text": "old", "saved": "old"}],
                  "workspaceOpen": True, "workspace": edits}
        call("view.save", conversation_id=cid, revision=-1, value=legacy)
        opened = call("conversation.get", conversation_id=cid, display_window=True, activate=True)
        self.assertEqual(opened["view"], legacy)
        self.assertEqual(opened["initial_input"]["value"], initial)
        refresh = call("conversation.get", conversation_id=cid, display_window=True)
        self.assertTrue({"view", "view_revision", "draft", "initial_input"}.isdisjoint(refresh))
        self.assertFalse(call("input.imported", conversation_id=cid, revision=42)["removed"])
        self.assertTrue(call("input.imported", conversation_id=cid, revision=opened["initial_input"]["revision"])["removed"])
        layout = {"openFiles": ["clean"], "workspaceOpen": False, "scrollTop": 99,
                  "workspace": {"agents": {"section": "agents", "agentId": "other"}, "width": 55}}
        call("view.layout", conversation_id=cid, value=layout)
        restored = call("conversation.get", conversation_id=cid, display_window=True, activate=True)
        self.assertNotIn("initial_input", restored)
        self.assertEqual(restored["view_revision"], opened["view_revision"])
        self.assertEqual(restored["view"]["editors"], [{"path": "clean"}, editor])
        self.assertEqual(restored["view"]["workspace"], {**edits, "width": 55, "agents": {**edits["agents"], "agentId": "other"}})
        self.assertEqual(restored["view"]["scrollTop"], 99)
        newer = {**editor, "text": "更新内容"}
        call("view.save", conversation_id=cid, revision=opened["view_revision"], value={"editors": [newer]})
        with self.assertRaisesRegex(RuntimeError, "工作区已有更新"):
            call("view.save", conversation_id=cid, revision=opened["view_revision"], value={})
        call("view.layout", conversation_id=cid, value={"openFiles": [], "scrollTop": 5})
        self.assertEqual(call("view.get", conversation_id=cid)["editors"], [newer])

    def test_draft_revisions_and_multiple_models_survive_updates(self):
        cid = self.client.call("conversation.create")["id"]
        saved = self.client.call("draft.save", conversation_id=cid, revision=-1, value={"text": "初稿", "attachments": []})
        self.assertEqual(saved["revision"], 0)
        with self.assertRaises(RuntimeError):
            self.client.call("draft.save", conversation_id=cid, revision=-1, value={"text": "过时草稿", "attachments": []})
        self.assertEqual(self.client.call("conversation.get", conversation_id=cid)["draft"]["text"], "初稿")
        settings = self.client.call("settings.get")
        selected = next(model for model in settings["models"] if model["id"] == self.model_id)
        updated = self.client.call("settings.save_model", channel_id=selected["channel_id"], model_name="fixture-second", base_url=selected["base_url"])
        self.assertTrue(any(model["id"] == self.model_id for model in updated["models"]))
        self.assertTrue(any(model["model_name"] == "fixture-second" for model in updated["models"]))
        params = dict(conversation_id=cid, request_id=uuid.uuid4().hex, message_id=uuid.uuid4().hex,
                      model_id=self.model_id, text="发送初稿", draft_revision=saved["revision"])
        receipt = self.client.call("conversation.send", **params)
        self.assertEqual(receipt["draft"]["value"]["text"], "")
        self.assertEqual(receipt["draft"]["revision"], 1)
        self.client.call("draft.save", conversation_id=cid, revision=1, value={"text": "下一条消息", "attachments": []})
        self.client.call("conversation.send", **params)
        self.assertEqual(self.client.call("conversation.get", conversation_id=cid)["draft"]["text"], "下一条消息")
        self.client.wait_run(cid)

    def test_side_chat_snapshot_retry_visibility_and_restore(self):
        call = self.client.call
        owner = call("conversation.create")
        cid = owner["id"]
        self.submit(cid, "首轮放量 10%")
        original = self.client.wait_run(cid)
        draft = uuid.uuid4().hex
        params = dict(conversation_id=cid, draft_id=draft, source_id=cid, title="回滚条件")
        side = call("conversation.side_open", **params)["id"]
        self.assertEqual(call("conversation.side_open", **params)["id"], side)
        self.submit(cid, "改为 20%")
        self.client.wait_run(cid)
        snapshot = call("conversation.get", conversation_id=side, display_window=True)
        self.assertEqual(snapshot["meta"]["workspace_dir"], owner["meta"]["workspace_dir"])
        self.assertEqual(snapshot["meta"]["side_snapshot"]["count"], len(original["messages"]))
        self.assertNotIn("改为 20%", str(snapshot["messages"]))
        old_request = uuid.uuid4().hex
        receipt = call("conversation.receipt", conversation_id=side, request_id=old_request, replace_unaccepted=True)
        self.assertTrue(receipt["rejected"])
        with self.assertRaisesRegex(RuntimeError, "已由编辑后的消息替代"):
            call("conversation.send", conversation_id=side, request_id=old_request, message_id=uuid.uuid4().hex, text="旧草稿")
        self.submit(side, "检查回滚")
        self.client.wait_run(side)
        call("conversation.rename", conversation_id=side, title="校对")
        self.assertEqual(call("conversation.side_list", conversation_id=cid), [{"id": side, "title":"校对"}])
        call("conversation.archive", conversation_id=cid)
        self.assertTrue(call("conversation.location", conversation_id=side)["archived"])
        with self.assertRaisesRegex(RuntimeError, "已归档"):
            call("conversation.promote_sidebar", conversation_id=side)
        self.assertEqual(call("conversation.location", conversation_id=side)["owner_conversation_id"], cid)
        call("conversation.restore", conversation_id=cid)
        call("conversation.promote_sidebar", conversation_id=side)
        self.assertIsNone(call("conversation.location", conversation_id=side)["owner_conversation_id"])
        blank = call("conversation.side_open", conversation_id=cid, draft_id=uuid.uuid4().hex)["id"]
        self.assertFalse(call("conversation.get", conversation_id=blank)["messages"])
        call("conversation.delete", conversation_id=cid)
        self.assertTrue(call("conversation.location", conversation_id=blank)["archived"])
        self.assertFalse(call("conversation.location", conversation_id=side)["archived"])

    def test_side_chat_can_inherit_explicit_stopped_answer(self):
        call = self.client.call
        cid = call("conversation.create")["id"]
        params = self.submit(cid, "SLOW")
        self.client.until(lambda e: e.get("event") == "runtime" and e.get("data", {}).get("type") == "content")
        call("conversation.stop", conversation_id=cid, run_id=params["request_id"])
        stopped = self.client.wait_run(cid)
        answer = next(m for m in stopped["messages"] if m["role"] == "assistant" and m.get("content"))
        with self.assertRaisesRegex(RuntimeError, "来源还没有完整回答"):
            call("conversation.side_open", conversation_id=cid, source_id=cid, draft_id=uuid.uuid4().hex)
        side = call("conversation.side_open", conversation_id=cid, source_id=cid, draft_id=uuid.uuid4().hex, message_id=answer["id"])
        snapshot = call("conversation.get", conversation_id=side["id"])["meta"]["side_snapshot"]
        self.assertEqual(snapshot["message_id"], answer["id"])
        self.assertIn("保留这部分回答", snapshot["excerpt"])
        self.assertTrue(snapshot["partial"])

    def test_linked_personal_chats_and_side_background(self):
        call = self.client.call
        a, b, c = [call("conversation.create")["id"] for _ in range(3)]
        for text in ("第一问", "第二问"):
            self.submit(a, text)
            self.client.wait_run(a, "completed")
        preview = call("conversation.side_context", conversation_id=a, source_id=a)
        self.assertEqual(preview["questions"], ["第一问", "第二问"])
        self.submit(a, "第三问")
        self.client.wait_run(a, "completed")
        side = call("conversation.side_open", conversation_id=a, source_id=a, draft_id=uuid.uuid4().hex,
                    message_id=preview["message_id"])["id"]
        self.assertEqual(call("conversation.side_context", conversation_id=side)["turn"], 2)
        self.assertEqual(call("conversation.side_context", conversation_id=side, index=1)["question"], "第二问")
        call("conversation.rename", conversation_id=b, title="研究")
        link = "cowork://chats/" + b
        self.submit(side, "左边在聊什么？参考 " + link)
        completed = self.client.wait_run(side, "completed")
        message = next(m for m in completed["messages"] if m.get("meta", {}).get("chat_links"))
        self.assertEqual(message["meta"]["chat_links"], {b: "研究"})
        self.assertIn(a, message["content"])
        self.assertIn("所属主聊天", message["content"])
        self.assertNotIn("第三问", str(completed["messages"]))
        self.assertFalse(call("conversation.get", conversation_id=b)["messages"])
        copied = call("conversation.copy", conversation_id=side, kind="markdown")
        self.assertIn("@研究", copied)
        self.assertNotIn("第一问", copied)
        self.assertNotIn("本次聊天关系", copied)
        self.assertEqual(call("conversation.questions", conversation_id=side)["items"][0]["text"],
                         "左边在聊什么？参考 @研究")
        self.assertEqual(call("conversation.copy", conversation_id=side, kind="workspace"),
                         completed["meta"]["workspace_dir"])

        # The chat on the left, the source of the snapshot and a link can be three different chats.
        owner = call("conversation.create", workspace_dir=completed["meta"]["workspace_dir"])["id"]
        other = call("conversation.side_open", conversation_id=owner, source_id=a, draft_id=uuid.uuid4().hex)["id"]
        self.submit(other, "左边呢？结合 " + link)
        latest = self.client.wait_run(other, "completed")
        submitted = next(m for m in latest["messages"] if m.get("meta", {}).get("chat_links"))
        self.assertIn(owner, submitted["content"])
        self.assertIn(a, submitted["content"])
        self.assertEqual(submitted["meta"]["chat_links"], {b:"研究"})
        self.assertEqual(latest["meta"]["branch_origin"]["session_id"], a)

        def invoke(cid, action, **params):
            self.submit(cid, "COMM:" + json.dumps(dict(action=action, target=link, **params)) + "\n" + link)
            messages = self.client.wait_run(cid, "completed")["messages"]
            return next(m["result_obj"] for m in reversed(messages) if m["role"] == "tool")
        for action in ("inspect", "subscribe"):
            self.assertIn("仅限主聊天与所属侧聊", invoke(c, action)["error"])
        self.assertEqual(invoke(c, "send", type="notify", message="仅留言")["delivery"], "stored")
        self.assertIsNone(call("conversation.get", conversation_id=b)["run"])
        question = invoke(c, "send", type="ask", message="回滚条件？")
        self.assertEqual(question["delivery"], "delivered")
        self.client.wait_run(b, "completed")
        result = self.client.wait_run(c, "completed")
        replies = [m["meta"]["communication"] for m in result["messages"] if m.get("meta", {}).get("communication")]
        self.assertEqual([m["reply_to"] for m in replies], [question["message_id"]])
        call("conversation.archive", conversation_id=b)
        self.assertTrue(call("conversation.links", ids=[b])[0]["archived"])
        self.assertIn("error", invoke(c, "send", type="ask", message="归档"))
        call("conversation.delete", conversation_id=b)
        self.assertEqual(call("conversation.links", ids=[b]), [])
        with self.assertRaisesRegex(RuntimeError, "不可访问"):
            self.submit(a, link)

    def test_side_communication_ask_reply_and_isolation(self):
        call = self.client.call
        owner = call("conversation.create")["id"]
        side = call("conversation.side_open", conversation_id=owner, draft_id=uuid.uuid4().hex)["id"]
        other = call("conversation.create")["id"]
        def send(cid, **args):
            self.submit(cid, "COMM:" + json.dumps(args))
            return self.client.wait_run(cid, "completed")["messages"]
        def result(messages):
            return next(m["result_obj"] for m in reversed(messages) if m["role"] == "tool")
        denied = result(send(side, action="send", type="ask", target=other, message="跨会话"))
        self.assertIn("error", denied)
        self.assertFalse(call("conversation.get", conversation_id=other)["messages"])
        message = result(send(side, action="send", type="ask", message="回滚条件？"))
        self.assertIn("message_id", message, message)
        response = self.client.wait_run(owner, "completed")
        self.assertIn("已送达", result(response["messages"]).get("content", ""), result(response["messages"]))
        with self.assertRaisesRegex(RuntimeError, "协作消息"):
            call("history.prepare", conversation_id=owner, message_id=message["message_id"])
        received = self.client.wait_run(side, "completed")
        reply, = [m["meta"]["communication"] for m in received["messages"] if m.get("meta", {}).get("communication")]
        self.assertEqual((reply["type"], reply["reply_to"], reply["text"]), ("reply",message["message_id"],"回滚阈值为 1%"))
        self.assertFalse(call("conversation.questions", conversation_id=owner)["items"])
        self.assertEqual(len(call("conversation.questions", conversation_id=side)["items"]), 2)
        again = result(send(owner, action="send", type="reply", reply_to=message["message_id"], message="回滚阈值为 1%"))
        self.assertIn("已保存", again["content"])
        result(send(owner, action="send", type="notify", message="结论已采纳"))
        stored = call("conversation.get", conversation_id=side)
        self.assertEqual(stored["run"]["id"], received["run"]["id"])
        self.assertEqual(stored["messages"][-1]["meta"]["communication"]["text"], "结论已采纳")
        self.assertEqual(sum(bool(m.get("meta", {}).get("communication")) for m in stored["messages"]), 2)
        self.submit(side, "继续处理")
        self.assertTrue(any(m["id"] == stored["messages"][-1]["id"]
                            for m in self.client.wait_run(side, "completed")["messages"]))

    def test_side_communication_late_reply_does_not_enter_new_task(self):
        call = self.client.call
        owner = call("conversation.create")["id"]
        side = call("conversation.side_open", conversation_id=owner, draft_id=uuid.uuid4().hex)["id"]
        Provider.release_task.clear()
        self.addCleanup(Provider.release_task.set)
        self.submit(side, 'COMM:{"action":"send","type":"ask","message":"DELAY-REPLY"}')
        self.client.wait_run(side, "completed")
        self.client.wait_run(owner, "running")
        self.submit(side, "新的用户任务")
        current = self.client.wait_run(side, "completed")
        Provider.release_task.set()
        answered = self.client.wait_run(owner, "completed")
        result = next(m["result_obj"] for m in answered["messages"] if m["role"] == "tool")
        self.assertIn("已切换任务", result["error"])
        reopened = call("conversation.get", conversation_id=side)
        self.assertEqual(reopened["messages"], current["messages"])
        late, = reopened["render_messages"][0]["meta"]["late_replies"]
        self.assertEqual(late["text"], "回滚阈值为 1%")

    def test_side_supervision_main_initiates_and_stop_does_not_restart(self):
        call = self.client.call
        owner = call("conversation.create")["id"]
        side = call("conversation.side_open", conversation_id=owner, draft_id=uuid.uuid4().hex)["id"]
        run = self.submit(owner, 'COMM:{"action":"subscribe","message":"HOLD-MAIN"}')
        self.client.until(lambda v: v.get("event") == "runtime" and v.get("conversation_id") == side
                          and v.get("data", {}).get("type") == "final")
        review = self.client.wait_run(side, "completed")
        self.assertEqual(review["supervision"]["run_id"], run["request_id"])
        self.assertEqual(review["messages"][0]["meta"]["communication"]["type"], "progress")
        call("conversation.stop", conversation_id=owner, run_id=run["request_id"])
        self.assertEqual(self.client.wait_run(owner)["run"]["status"], "interrupted")
        observed = call("conversation.get", conversation_id=side)
        self.assertIsNone(observed["supervision"])
        self.assertEqual(observed["run"]["id"], review["run"]["id"])
        self.submit(side, 'COMM:{"action":"send","type":"ask","message":"检查一下"}')
        answered = self.client.wait_run(side, "completed")
        last = next(m["result_obj"] for m in reversed(answered["messages"]) if m["role"] == "tool")
        self.assertEqual(last["delivery"], "stored")
        stopped = call("conversation.get", conversation_id=owner)
        self.assertEqual(stopped["run"]["id"], run["request_id"])
        self.assertTrue(stopped["messages"][-1]["meta"]["passive"])

    def test_side_supervision_stops_and_only_follows_subscribed_run(self):
        call = self.client.call
        owner = call("conversation.create")["id"]
        Provider.release_task.clear()
        self.addCleanup(Provider.release_task.set)
        original = self.submit(owner, "SUPERVISED")
        self.client.wait_run(owner, "running")
        sides = []
        for _ in range(2):
            side = call("conversation.side_open", conversation_id=owner, draft_id=uuid.uuid4().hex)["id"]
            self.submit(side, 'COMM:{"action":"subscribe","message":"核对回滚阈值"}')
            chat = self.client.wait_run(side, "completed")
            self.assertTrue(chat["supervision"], [m.get("result_obj") for m in chat["messages"]])
            self.assertEqual(chat["supervision"]["run_id"], original["request_id"])
            sides.append(chat)
        cancelled, watching = sides
        call("conversation.end_supervision", conversation_id=cancelled["id"], subscription_id=cancelled["supervision"]["id"])
        Provider.release_task.set()
        self.client.wait_run(owner, "completed")
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            after = call("conversation.get", conversation_id=watching["id"])
            if not after["supervision"]:
                break
            time.sleep(.05)
        self.assertIsNone(after["supervision"])
        self.assertNotEqual(after["run"]["id"], watching["run"]["id"])
        final = self.client.wait_run(watching["id"], "completed")
        summary, = [m for m in final["messages"] if m.get("meta", {}).get("communication")]
        self.assertEqual(summary["meta"]["communication"]["type"], "summary")
        self.assertIn("核对回滚阈值", summary["content"])
        self.assertIn("这是本地流式验证", summary["content"])
        self.assertEqual(call("conversation.get", conversation_id=cancelled["id"])["run"]["id"], cancelled["run"]["id"])

    def test_main_and_side_cannot_overwrite_another_editors_base_version(self):
        call = self.client.call
        owner = call("conversation.create")
        cid = owner["id"]
        side = call("conversation.side_open", conversation_id=cid, draft_id=uuid.uuid4().hex)["id"]
        path = Path(owner["meta"]["workspace_dir"]) / "notes.txt"
        path.write_text("共同基线", encoding="utf-8")
        writes = {}
        for session, text in [(cid, "主对话修改"), (side, "侧边聊天修改")]:
            file = call("file.open", conversation_id=session, path=str(path))
            writes[session] = {"conversation_id":session, "id":file["id"], "payload":text}
        for session, params in writes.items():
            self.client.proc.stdin.write(json.dumps({"id":session, "method":"file.save", "params":params})+"\n")
        self.client.proc.stdin.flush()
        replies = [self.client.until(lambda v: v.get("id") in writes) for _ in writes]
        saved, = [r for r in replies if r.get("result", {}).get("saved")]
        self.assertEqual(sum("error" in r for r in replies), 1)
        self.assertEqual(path.read_text(encoding="utf-8-sig"), writes[saved["id"]]["payload"])
        self.assertNotEqual(call("file.describe", conversation_id=cid, path=str(path))["fingerprint"], file["fingerprint"])

    def test_host_forms_restore_encrypted_without_saving_configuration(self):
        before = self.client.call("settings.get")
        value = {"form:model": {"value": {"api_key": "unsaved-test-secret", "name": "待保存"}, "saved": {"name": "原设置"}}}
        receipt = self.client.call("host.recovery.save", value=value, revision=-1)
        self.assertEqual(self.client.call("settings.get"), before)
        with self.assertRaises(RuntimeError):
            self.client.call("host.recovery.save", value={}, revision=-1)
        self.client.close()
        self.client = ServiceClient(self.temp.name)
        restored = self.client.call("host.recovery.get")
        self.assertEqual(restored, {"value": value, "revision": receipt["revision"]})
        import sqlite3
        from contextlib import closing
        database = Path(self.temp.name) / "chat_history/chat_history.sqlite"
        with closing(sqlite3.connect(database)) as db:
            encoded = db.execute("SELECT value FROM desktop_view_state WHERE key='host_forms'").fetchone()[0]
        self.assertNotIn("unsaved-test-secret", encoded)


class DesktopHistoryProjectionTests(unittest.TestCase):
    def setUp(self):
        from types import SimpleNamespace
        from core.desktop_service import DesktopService
        from core.desktop_store import DesktopChatStorage, DesktopStore
        self.temp = tempfile.TemporaryDirectory(dir=QA_ROOT)
        self.addCleanup(self.temp.cleanup)
        self.storage = DesktopChatStorage(str(Path(self.temp.name) / 'history.db'))
        self.storage.upsert_conversation('chat', title='分页历史')
        self.store = DesktopStore(self.storage)
        for turn in ['first', 'last']:
            self.store.accept({'conversation_id': 'chat', 'request_id': turn, 'message_id': 'u-' + turn,
                               'content': turn, 'display_text': turn})
            self.store.set_run(turn, 'completed')
        self.messages = [
            {'id': 'u-first' if i == 0 else 'u-last' if i == 21 else 'm' + str(i),
             'role': 'user' if i in {0, 21} else 'assistant', 'content': str(i),
             'meta': {'turn_id': 'first' if i < 21 else 'last'}} for i in range(91)]
        self.messages[2].update(role='tool', tool_call_id='same-call')
        self.storage.save_conversation('chat', self.messages)
        self.events = [
            {'sequence': 1, 'payload': {'type': 'content', 'run_id': 'first', 'source_message_id': 'm1', 'delta': '1'}},
            {'sequence': 2, 'payload': {'type': 'tool_result', 'run_id': 'first', 'source_message_id': 'm1', 'data': {'id': 'same-call'}}},
            {'sequence': 3, 'payload': {'type': 'tool_result', 'run_id': 'first', 'source_message_id': 'm1', 'data': {'id': 'not-saved'}}},
            {'sequence': 4, 'payload': {'type': 'thinking', 'run_id': 'first', 'delta': 'legacy'}},
            {'sequence': 5, 'payload': {'type': 'content', 'run_id': 'first', 'source_message_id': 'interrupted', 'delta': 'retained'}},
            {'sequence': 6, 'payload': {'type': 'turn_started', 'run_id': 'first'}, 'created_at': 100},
            {'sequence': 7, 'payload': {'type': 'final', 'run_id': 'first'}, 'created_at': 428},
            {'sequence': 1, 'payload': {'type': 'tool_result', 'run_id': 'last', 'source_message_id': 'm22', 'data': {'id': 'same-call'}}},
        ]
        service = self.service = DesktopService.__new__(DesktopService)
        service.storage, service.store = self.storage, self.store
        service.state = SimpleNamespace(runtime_journal=SimpleNamespace(
            get_run=lambda cid, run: {'run_id': run},
            read_events=lambda cid, run: [e for e in self.events if e['payload']['run_id'] == run]))
        service.files = SimpleNamespace(message_files=lambda cid, messages: messages)
        service.communication = SimpleNamespace(status=lambda cid: None)
        service.reviews = SimpleNamespace(entries=lambda cid: {}, summary=lambda entry: entry)
        service.media = SimpleNamespace(chat_tasks=lambda cid, messages, include_recent=True: [])

    def test_page_marks_saved_sources_outside_window_without_changing_events_or_pagination(self):
        import copy
        original = copy.deepcopy(self.events)
        page = self.service.conversation('chat')
        self.assertEqual((len(page['messages']), page['ledger_start'], page['before'], page['has_more']), (80, 11, 11, True))
        self.assertEqual([e.get('persisted_position') for e in page['events']], [1, 2, None, None, None, None, None, None])
        self.assertEqual(self.events, original)
        older = self.service.conversation('chat', before=page['before'])
        self.assertEqual((len(older['messages']), older['ledger_start'], older['has_more']), (11, 0, False))
        self.assertEqual(older['events'][0]['persisted_position'], 1)
        self.assertEqual([m['id'] for m in older['messages'] + page['messages']], [m['id'] for m in self.messages])

    def test_background_completion_is_visible_outside_the_display_window(self):
        self.messages[2].update(result_obj={"background_tool":True,"task_id":"job","status":"running"})
        self.messages[-1].update(meta={"kind":"tool_completion","task_id":"job","turn_id":"last","hidden":True},
                                 result_obj={"status":"completed","content":"完成"})
        self.storage.save_conversation("chat",self.messages)
        with self.storage._connect() as db:
            page=self.store.message_window("chat",around="m2",limit=5,connection=db)
            rendered=self.store.project_window(db,"chat",page,[],True)
        self.assertEqual(next(m for m in rendered if m["id"]=="m2")["result_obj"]["status"],"completed")
        self.assertNotIn("m90",[m["id"] for m in rendered])

    def test_guidance_turn_at_a_display_edge_keeps_its_interleaving_context(self):
        self.messages[5].update(role="user", meta={"same_turn_guidance":True,"turn_id":"first"})
        self.storage.save_conversation("chat",self.messages)
        page=self.store.message_window("chat",around="m9",limit=4,whole_turns=True)
        self.assertEqual([m["id"] for m in page["messages"]],[m["id"] for m in self.messages[:21]])
        self.assertNotIn("m5",[item["id"] for item in self.store.questions("chat")["items"]])

    def test_usage_includes_older_requests_speed_context_and_unopened_files(self):
        from core.desktop_conversations import ConversationRuntime
        from core.desktop_workbench import DesktopFiles
        from core.turn_files import TurnFileStore
        from types import SimpleNamespace

        root = Path(self.temp.name).resolve()
        (root / "report.pdf").touch()
        self.messages[1]["content"] = str(root / "report.pdf")
        self.storage.save_conversation("chat", self.messages)
        first = [
            {"type":"observability","data":{"type":"provider_request_start","request_id":"a"}},
            {"type":"content","delta":"中文","created_at":2},
            {"type":"observability","created_at":4,"data":{"type":"provider_request_finish","request_id":"a","status":"completed"}},
            {"type":"observability","data":{"type":"system_prompt","context_usage":{"total":23}}},
            {"type":"observability","data":{"type":"llm_usage","usage":{"request_id":"a","input_tokens":17,"output_tokens":2}}},
        ]
        journal = SimpleNamespace(display_events=lambda db,cid,rid,compact:
            [{"sequence":i+1,"payload":e} for i,e in enumerate(first if rid=="first" else [{"type":"final"}])])
        history = TurnFileStore(root)
        service = SimpleNamespace(usage_checkpoint=None,storage=self.storage,state=SimpleNamespace(runtime_journal=journal),
            files=SimpleNamespace(history_store=lambda:history,workspace_paths=lambda cid:(root,[root]),
                                  display_file_references=DesktopFiles.display_file_references))
        from unittest.mock import Mock
        journal.display_events = Mock(wraps=journal.display_events)
        service.files.display_file_references = Mock(wraps=service.files.display_file_references)
        def summary_for_chat():
            journal.display_events.reset_mock()
            return ConversationRuntime.usage_summary(service,"chat")
        summary = summary_for_chat()
        base = summary["events"][0]["data"]
        self.assertEqual((base["input"],base["output"],base["speed"]["rate"]),(17,2,1))
        self.assertEqual(summary["events"][1]["data"]["context_usage"]["total"],23)
        self.assertEqual(summary["files"],[{"path":str(root/"report.pdf"),"name":"report.pdf"}])
        self.assertEqual(summary_for_chat(),summary)
        self.assertEqual([call.args[2] for call in journal.display_events.call_args_list],["last"])
        self.assertEqual(service.files.display_file_references.call_count,1)

        extra = {"path":str(root/"confirmed.pdf"),"name":"confirmed.pdf"}
        history.references("chat","m3",[extra])
        self.store.accept({"conversation_id":"chat","request_id":"next","message_id":"u-next","content":"继续","display_text":"继续"})
        updated = summary_for_chat()
        self.assertEqual(updated["latest"],"next")
        self.assertEqual([call.args[2] for call in journal.display_events.call_args_list],["last","next"])
        self.assertEqual(updated["files"],[extra,*summary["files"]])
        self.assertEqual(updated["events"][0],summary["events"][0])
        self.assertEqual(service.files.display_file_references.call_count,1)

        from core.conversation_integrity import canonical_ledger_messages_hash
        current = self.storage.get_messages("chat")
        self.storage.rewrite_conversation_safely("chat",[m for m in current if m["id"] not in {"u-first","m1","m3"}],
            expected_messages_hash=canonical_ledger_messages_hash(current),
            expected_revision=self.storage.get_conversation_record("chat")["meta"].get("history_save_revision",0))
        rewritten = summary_for_chat()
        self.assertEqual(rewritten["files"],[])
        self.assertEqual(rewritten["events"][0]["data"]["count"],0)


    def test_direct_windows_and_question_directory_share_ledger_positions(self):
        around = self.service.conversation("chat", around="m50", limit=10)
        self.assertEqual([m["id"] for m in around["messages"]], ["m"+str(i) for i in range(45,55)])
        self.assertEqual(self.service.conversation("chat", after=around["after"],limit=3)["messages"][0]["id"],"m55")
        self.assertIn("u-last", [m["id"] for m in self.service.conversation("chat", run_id="last",limit=4)["messages"]])
        self.assertEqual([item["id"] for item in self.store.questions("chat")["items"]], ["u-last","u-first"])

    def test_provenance_is_conversation_scoped_and_uses_the_message_page_snapshot(self):
        self.storage.upsert_conversation('other', title='其他会话')
        self.storage.save_conversation('other', [{'id': 'interrupted', 'role': 'assistant', 'content': 'other', 'meta': {'turn_id': 'first'}}])
        self.assertIsNone(self.service.conversation('chat')['events'][4]['persisted_position'])
        self.storage.save_conversation('other', [])
        original_reader = self.service.state.runtime_journal.read_events
        appended = {'id': 'interrupted', 'role': 'assistant', 'content': 'retained', 'meta': {'turn_id': 'first'}}
        def persist_during_read(cid, run):
            self.storage.save_conversation('chat', [*self.messages, appended])
            return original_reader(cid, run)
        self.service.state.runtime_journal.read_events = persist_during_read
        # Commit after the page SELECT: its provenance must still see that page's snapshot.
        page = self.service.conversation('chat')
        self.assertEqual(page['total'], 91)
        self.assertIsNone(page['events'][4]['persisted_position'])
        self.service.state.runtime_journal.read_events = original_reader
        refreshed = self.service.conversation('chat')
        self.assertEqual(refreshed['total'], 92)
        self.assertEqual(refreshed['events'][4]['persisted_position'], 91)


class DesktopTransactionTests(unittest.TestCase):
    def test_search_reports_preparation_and_retries_the_shared_index(self):
        from types import SimpleNamespace
        from unittest.mock import patch
        from core.desktop_conversations import ConversationActions
        from core.desktop_store import DesktopChatStorage, DesktopStore
        with tempfile.TemporaryDirectory(dir=QA_ROOT) as directory:
            storage = DesktopChatStorage(str(Path(directory) / "history.db"))
            storage.save_conversation("old", [{"role": "user", "content": "旧记录中的关键词"}], title="历史聊天")
            service = SimpleNamespace(storage=storage, store=DesktopStore(storage),
                                      config=SimpleNamespace(get_projects=lambda: []))
            actions = ConversationActions(service)
            prepare = storage.prepare_sidebar_search
            entered, release = threading.Event(), threading.Event()
            starts = []

            def delayed_prepare(cancel_check=None):
                if cancel_check:
                    starts.append(True)
                    if len(starts) == 1:
                        entered.set()
                        if not release.wait(5):
                            raise TimeoutError("test preparation was not released")
                        raise OSError("模拟索引准备失败")
                return prepare(cancel_check)

            def search(**params):
                return actions.dispatch("conversation.search", {"query": "关键词", "defer_index": True, **params})

            def complete(result):
                deadline = time.monotonic() + 5
                while result == {"status": "preparing"} and time.monotonic() < deadline:
                    time.sleep(.01)
                    result = search()
                return result

            try:
                with patch.object(storage, "prepare_sidebar_search", delayed_prepare):
                    self.assertEqual(search(query="旧关键词"), {"status": "preparing"})
                    self.assertTrue(entered.wait(5))
                    self.assertEqual(search(), {"status": "preparing"})
                    self.assertEqual(len(starts), 1)
                    release.set()
                    with self.assertRaisesRegex(OSError, "模拟索引准备失败"):
                        complete(search())
                    self.assertEqual(len(starts), 1)
                    self.assertEqual([row["id"] for row in complete(search(retry_index=True))], ["old"])
                    self.assertEqual(len(starts), 2)
                    self.assertEqual([row["id"] for row in search(defer_index=False)], ["old"])
            finally:
                release.set()
                actions.close()

    def test_child_controls_keep_session_and_submission_identity(self):
        from types import SimpleNamespace
        from unittest.mock import Mock
        from core.desktop_store import DesktopChatStorage, DesktopStore
        from core.desktop_conversations import ConversationActions
        from core.engines import EngineRegistry
        with tempfile.TemporaryDirectory(dir=QA_ROOT) as directory:
            storage = DesktopChatStorage(str(Path(directory) / 'history.db'))
            storage.upsert_conversation('chat', title='当前任务', meta={})
            storage.upsert_conversation('other', title='其他任务', meta={})
            storage.upsert_agent('child', 'chat', name='核对资料', status='running', meta={'execution_owner':'daemon'})
            service = SimpleNamespace(storage=storage, store=DesktopStore(storage), config=Mock(),
                request_agent=Mock(return_value={'result':{'accepted':True,'message_id':'supplement'}}))
            service.state = SimpleNamespace(engines=EngineRegistry(service.config))
            actions = ConversationActions(service)
            request = {'conversation_id':'chat','agent_id':'child','message_id':'supplement','content':'保留来源'}
            result = actions.dispatch('agent.send', request)
            self.assertTrue(result['accepted'])
            self.assertEqual(service.request_agent.call_args.args[0], {
                'action':'subagent_control','session_id':'chat','operation':'send',
                'agent_id':'child','message_id':'supplement','content':'保留来源'})
            with self.assertRaisesRegex(ValueError, '不属于当前会话'):
                actions.dispatch('agent.send', {**request,'conversation_id':'other'})
            self.assertEqual(service.request_agent.call_count, 1)
            service.request_agent.side_effect = ConnectionError('暂时断开')
            with self.assertRaises(ConnectionError):
                actions.dispatch('agent.send', request)
            self.assertEqual(service.request_agent.call_count, 2)
            service.request_agent.side_effect = None
            actions.dispatch('agent.stop', {'conversation_id':'chat','agent_id':'child','run_id':'child-run'})
            self.assertEqual(service.request_agent.call_args.args[0]['run_id'], 'child-run')
            self.assertEqual(service.request_agent.call_args.args[0]['operation'], 'interrupt')

    def test_history_projection_uses_durable_draft_and_preferences_without_mutation(self):
        from core.desktop_store import DesktopChatStorage, DesktopStore
        with tempfile.TemporaryDirectory(dir=QA_ROOT) as directory:
            storage = DesktopChatStorage(str(Path(directory) / 'history.db'))
            store = DesktopStore(storage)
            for cid in ['empty', 'draft', 'skills', 'cleared', 'file']:
                storage.upsert_conversation(cid, title='新对话', meta={'workspace_dir': directory})
            storage.update_conversation_meta('skills', {'selected_skill_names':['chosen']})
            storage.update_conversation_meta('cleared', {'selected_skill_names':[]})
            store.put_state('view:cleared', {'selectedSkills':['stale']})
            store.put_state('draft:draft', {'text':'保留我的输入', 'attachments':[]})
            store.put_state('view:file', {'editors':[{'text':'未保存', 'saved':''}]})
            before = storage.list_conversation_summaries()
            result = {item['id']: item for item in store.summarize_conversations(before)}
            self.assertFalse(result['empty']['has_content'])
            self.assertFalse(result['cleared']['has_content'])
            self.assertTrue(result['skills']['has_content'])
            self.assertTrue(result['file']['has_content'])
            self.assertEqual(result['draft']['display_title'], '未发送 · 保留我的输入')
            self.assertEqual(storage.list_conversation_summaries(), before)

    def test_parallel_task_snapshot_matches_request_and_turn_aliases_and_restores_progress(self):
        from types import SimpleNamespace
        from unittest.mock import Mock
        from core.desktop_store import DesktopChatStorage
        from core.desktop_conversations import ConversationActions
        from core.engines import EngineRegistry
        with tempfile.TemporaryDirectory(dir=QA_ROOT) as directory:
            storage = DesktopChatStorage(str(Path(directory) / 'history.db'))
            storage.upsert_conversation('chat', title='并行查询', meta={})
            def message(identity, meta):
                return {'id': identity, 'role': 'assistant', 'meta': meta,
                        'tool_calls': [{'id': identity, 'function': {'name': 'parallel_tools', 'arguments': '{"calls":[{"name":"text_file_read","args":{"path":"a.txt"}}]}'}}]}
            storage.replace_messages('chat', [message('request-call', {'request_id':'request', 'turn_id':'different'}),
                message('legacy-call', {'request_id':'', 'turn_id':'turn'}), message('ui-call', {'ui_turn_id':'turn'}),
                message('unrelated', {'request_id':'other', 'turn_id':'other'})])
            run = {'id':'request', 'conversation_id':'chat', 'status':'running', 'payload':json.dumps({'turn_id':'turn'})}
            progress = {'type':'parallel_tool_subcall', 'tool_call_id':'request-call', 'run_id':'request',
                        'index':0, 'name':'text_file_read', 'status':'ok', 'preview':'已读取', 'duration':.1}
            journal = Mock()
            journal.read_events.return_value = [{'payload':{'type':'observability', 'data':progress}},
                                               {'payload':{'type':'observability', 'data':{**progress, 'preview':'最新摘要'}}}]
            store = Mock()
            store.get_run.return_value = run
            service = SimpleNamespace(storage=storage, store=store, config=Mock(), state=SimpleNamespace(runtime_journal=journal),
                                      public_run=lambda value:value, workspace=lambda cid:Path(directory))
            service.state.engines = EngineRegistry(service.config)
            actions = ConversationActions(service)
            self.addCleanup(actions.close)
            snapshot = actions.task_snapshot('chat', 'request')
            self.assertEqual([item['id'] for item in snapshot['calls']], ['request-call','legacy-call','ui-call'])
            self.assertEqual(snapshot['calls'][0]['subcall_progress'][0]['preview'], '最新摘要')
            store.get_run.assert_called_once_with('request')
            journal.read_events.assert_called_once_with('chat','request')
            journal.read_events.return_value = []
            store.get_run.return_value = None
            historical = actions.task_snapshot('chat', 'turn')
            self.assertEqual([item['id'] for item in historical['calls']], ['legacy-call','ui-call'])

    def test_task_inspection_returns_call_details_and_keeps_request_snapshot_scoped(self):
        from types import SimpleNamespace
        from unittest.mock import Mock
        from core.desktop_store import DesktopChatStorage, DesktopStore
        from core.desktop_conversations import ConversationActions
        from core.engines import EngineRegistry
        from core.request_snapshot import RequestSnapshotStore
        with tempfile.TemporaryDirectory(dir=QA_ROOT) as directory:
            storage = DesktopChatStorage(str(Path(directory) / 'history.db'))
            store = DesktopStore(storage)
            storage.upsert_conversation('chat', title='核对', meta={'selected_skill_names':['selected-now']})
            storage.upsert_conversation('other', title='其他', meta={})
            storage.replace_messages('chat', [
                {'id':'a','role':'assistant','tool_calls':[{'id':'call','function':{'name':'read_file','arguments':'{"path":"a.txt"}'}}]},
                {'id':'t','role':'tool','tool_call_id':'call','content':'读取失败','result_obj':{'error':'文件不存在'},'meta':{'duration':1.2}},
            ])
            service = SimpleNamespace(storage=storage, store=store, config=Mock(),
                state=SimpleNamespace(runtime_journal=Mock()), public_run=lambda run: run, workspace=lambda cid: Path(directory))
            service.config.get_chat_history_dir.return_value = directory
            service.config.get_selected_model_id.return_value = 'model'
            service.state.engines = EngineRegistry(service.config)
            actions = ConversationActions(service)
            snapshot = actions.dispatch('task.inspect', {'conversation_id':'chat'})
            self.assertEqual(snapshot['calls'][0]['arguments'], {'path':'a.txt'})
            self.assertEqual(snapshot['calls'][0]['status'], 'failed')
            self.assertEqual(snapshot['calls'][0]['elapsed_ms'], 1200)
            self.assertEqual(snapshot['current_context']['skills'], ['selected-now'])
            self.assertIsNone(snapshot['submitted_context'])
            requests = RequestSnapshotStore(directory)
            requests.capture('chat','old','previous-request','responses',{'model':'model','input':[]})
            requests.capture('chat','run','request','responses',{'model':'model','input':[{'role':'user','content':'完整内容'}],'api_key':'never-return'})
            full = actions.dispatch('task.context', {'conversation_id':'chat','run_id':'run'})
            self.assertEqual(full['parameters']['input'][0]['content'], '完整内容')
            self.assertNotIn('api_key', full['parameters'])
            with self.assertLogs('desktop.conversations', level='INFO') as logs:
                with self.assertRaisesRegex(ValueError, '后续请求.*返回当前任务'):
                    actions.dispatch('task.context', {'conversation_id':'chat','run_id':'old'})
            self.assertIn('requested_run=old snapshot_run=run reason=run_mismatch', logs.output[0])
            self.assertEqual(actions.dispatch('task.context', {'conversation_id':'chat','run_id':'run'}), full)
            with self.assertRaises(ValueError):
                actions.dispatch('task.context', {'conversation_id':'other'})

    def test_regeneration_rolls_back_history_when_dispatch_cannot_commit(self):
        from core.desktop_store import DesktopChatStorage, DesktopStore
        from core.conversation_integrity import canonical_ledger_messages_hash
        with tempfile.TemporaryDirectory(dir=QA_ROOT) as directory:
            storage = DesktopChatStorage(str(Path(directory) / "history.db"))
            store = DesktopStore(storage)
            storage.upsert_conversation("chat", title="保留原历史", meta={})
            original = [{"id": "user", "role": "user", "content": "原请求"}, {"id": "answer", "role": "assistant", "content": "原成果"}]
            storage.replace_messages("chat", original)
            original = storage.get_messages("chat")
            with storage._connect() as db:
                db.execute("CREATE TRIGGER fail_dispatch BEFORE INSERT ON desktop_runs BEGIN SELECT RAISE(ABORT, 'simulated disk error'); END")
            with self.assertRaises(Exception):
                store.accept({"conversation_id": "chat", "request_id": "retry", "message_id": "replacement", "content": "新请求", "display_text": "新请求",
                    "rewrite": {"hash": canonical_ledger_messages_hash(original), "revision": 0, "message_id": "user"}})
            self.assertEqual(storage.get_messages("chat"), original)
            self.assertIsNone(store.get_run("retry"))
            self.assertIsNone(store.get_state("history_undo:retry"))

    def test_message_and_run_roll_back_together(self):
        from core.desktop_store import DesktopChatStorage, DesktopStore
        with tempfile.TemporaryDirectory(dir=QA_ROOT) as directory:
            storage = DesktopChatStorage(str(Path(directory) / "history.db"))
            store = DesktopStore(storage)
            storage.upsert_conversation("chat", title="新对话", meta={})
            with storage._connect() as db:
                db.execute("CREATE TRIGGER fail_dispatch BEFORE INSERT ON desktop_runs BEGIN SELECT RAISE(ABORT, 'simulated disk error'); END")
            with self.assertRaises(Exception):
                store.accept({"conversation_id": "chat", "request_id": "run", "message_id": "message", "content": "不应部分保存", "display_text": "不应部分保存"})
            self.assertEqual(storage.get_messages("chat"), [])
            self.assertIsNone(store.get_run("run"))
            self.assertEqual(storage.get_conversation_record("chat")["title"], "新对话")


if __name__ == "__main__":
    unittest.main()
