import asyncio
from contextlib import asynccontextmanager, redirect_stdout
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch


ROOT = Path(__file__).resolve().parents[1]
SKILL = ROOT / "ai_skills" / "tencent-docs"


def load(name):
    spec = importlib.util.spec_from_file_location(name, SKILL / (name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@asynccontextmanager
async def connection():
    yield object()


class TencentDocsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.support = load("mcp_support")
        with patch.dict(sys.modules, {"mcp_support": cls.support}):
            cls.importer = load("import_file")
            cls.ocr = load("ocr")
            cls.slides = load("generate_slide")

    def test_manifest_uses_five_host_services_and_only_native_script_entries(self):
        from core.skill_adapter import discover_skill_artifacts
        manifest = json.loads((SKILL / "skill.json").read_text(encoding="utf-8"))
        artifacts = discover_skill_artifacts(str(SKILL), manifest["script_entries"], manifest["script_refs"])
        entries = {entry["name"]: entry["runtime"] for entry in artifacts["script_entries"]}
        self.assertEqual(entries, {"import_file": "python", "ocr": "python", "generate_slide": "python", "aipage_pack": "node"})
        servers = manifest["mcp_server_presets"]
        self.assertEqual(len(servers), 5)
        self.assertEqual({s["url"] for s in servers}, set(self.support.SERVICES.values()))
        for server in servers:
            self.assertEqual(server["headers"], {"Authorization": "{{TENCENT_DOCS_TOKEN}}"})

    def test_mcp_protocol_and_business_failures_are_not_success(self):
        def result(payload, is_error=False):
            return SimpleNamespace(structuredContent=None, content=[SimpleNamespace(type="text", text=json.dumps(payload))], isError=is_error)
        for response in (result({"code": 403}), result({"success": False}), result({"error": "failed"}), result({"message": "bad"}, True)):
            with self.assertRaises(RuntimeError):
                self.support.decode_result(response)
        self.assertEqual(self.support.decode_result(result({"file_key": "key"})), {"file_key": "key"})
        with patch.dict(os.environ, {"TENCENT_DOCS_TOKEN": "secret-token"}):
            self.assertNotIn("secret-token", self.support.error_text(RuntimeError("secret-token failed")))

    def test_import_hashes_uploads_file_and_preserves_handoff_metadata(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "中文 file.docx"
            content = b"a" * 100_000
            path.write_bytes(content)
            seen = {}

            class UploadClient:
                def __init__(self, **kwargs):
                    seen["client"] = kwargs
                async def __aenter__(self):
                    return self
                async def __aexit__(self, *args):
                    pass
                async def put(self, url, content, headers):
                    seen["bytes"] = b"".join([part async for part in content])
                    seen["headers"] = headers
                    return SimpleNamespace(status_code=200)

            call = AsyncMock(return_value={"upload_url": "https://upload.example/file?signature=private", "file_key": "key", "task_id": "task"})
            output = io.StringIO()
            with patch.object(self.importer, "connect", connection), patch.object(self.importer, "call", call), \
                 patch.object(self.importer.httpx, "AsyncClient", UploadClient), redirect_stdout(output):
                self.assertEqual(asyncio.run(self.importer.import_file(str(path))), 0)
            self.assertEqual(seen["bytes"], content)
            self.assertNotIn("Authorization", seen["headers"])
            self.assertNotIn("headers", seen["client"])
            self.assertEqual(call.call_args.args[2]["file_md5"], hashlib.md5(content).hexdigest())
            result = json.loads(output.getvalue().splitlines()[-1])
            self.assertEqual(result["task_id"], "task")
            self.assertEqual(result["file_size"], len(content))
            self.assertEqual(result["next_tool"], "manage.async_import")
            self.assertNotIn("signature", output.getvalue())

    def test_ocr_large_payload_stays_in_process_and_relative_path_uses_workspace(self):
        with tempfile.TemporaryDirectory() as directory:
            (Path(directory) / "sample.png").write_bytes(b"x" * 100_000)
            args = SimpleNamespace(action="extract", images=["sample.png"], extract_type="accurate", positions=True, title="")
            call = AsyncMock(return_value={"text": "识别结果"})
            with patch.dict(os.environ, {"COWORK_WORKSPACE_DIR": directory}), patch.object(self.ocr, "connect", connection), \
                 patch.object(self.ocr, "call", call), redirect_stdout(io.StringIO()):
                self.assertEqual(asyncio.run(self.ocr.ocr(args)), 0)
            self.assertEqual(call.call_args.args[1], "ocr.extract")
            self.assertGreater(len(call.call_args.args[2]["image_base64"]), 100_000)

    def test_slide_resume_never_resubmits_and_timeout_keeps_session(self):
        args = SimpleNamespace(session_id="session", poll_only=True, description=None, reference_context="", wait_seconds=0, poll_interval=20)
        for response, expected in (({"status": "in_progress"}, 2), ({"status": "completed", "file_url": "https://docs.qq.com/slide/x"}, 0), ({"status": "failed"}, 1)):
            call = AsyncMock(return_value=response)
            output = io.StringIO()
            with patch.object(self.slides, "connect", connection), patch.object(self.slides, "call", call), redirect_stdout(output):
                self.assertEqual(asyncio.run(self.slides.generate(args)), expected)
            self.assertEqual([entry.args[1] for entry in call.call_args_list], ["slide_progress"])
            self.assertEqual(json.loads(output.getvalue().splitlines()[-1])["session_id"], "session")

    def test_slide_submits_once_and_retains_id_after_query_failure(self):
        args = SimpleNamespace(session_id="", poll_only=False, description="用户原话", reference_context="", wait_seconds=90, poll_interval=20)
        call = AsyncMock(side_effect=[{"session_id": "created"}, RuntimeError("network failed")])
        output = io.StringIO()
        with patch.object(self.slides, "connect", connection), patch.object(self.slides, "call", call), redirect_stdout(output):
            self.assertEqual(asyncio.run(self.slides.generate(args)), 1)
        self.assertEqual([entry.args[1] for entry in call.call_args_list], ["create_slide", "slide_progress"])
        self.assertEqual(json.loads(output.getvalue().splitlines()[-1])["session_id"], "created")
