"""Regression checks for explicit, tool-free design and trial actions."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
import unittest
from unittest.mock import Mock, patch

from core.desktop_home import _request, model_object
from core.desktop_studio import DesktopStudio, evidence, table


class DesignActionTests(unittest.TestCase):
    def test_model_object_accepts_prose_and_mixed_case_fences_but_not_competing_answers(self):
        payload = {"rules": ["{测试}"], "nested": {"text": "标题"}}
        raw = json.dumps(payload)
        for example in (raw, "整理如下 " + raw + "，请核对。", "示例\n" + chr(96)*3 + "JSON\n" + raw + "\n" + chr(96)*3):
            self.assertEqual(model_object(example), payload)
        for example in (raw + "\n" + raw, "[" + raw + "]", "{" + raw, "没有结果"):
            with self.assertRaises(ValueError):
                model_object(example)

    def test_missing_inputs_fail_before_jobs_or_model_lookup(self):
        service = Mock()
        studio = DesktopStudio(service)
        for method, field in (("versions", "做法编号"), ("table", "表格路径"), ("simplify", "做法说明"),
                              ("plan", "设计想法"), ("trial", "做法说明"), ("extract", "来源对话"),
                              ("origin", "来源对话"), ("get", "保存范围")):
            with self.subTest(method=method), self.assertRaisesRegex(ValueError, field):
                studio.dispatch("studio." + method, {"kind": "examples"})
        with self.assertRaisesRegex(ValueError, "回答编号"):
            studio.dispatch("studio.extract", {"conversation_id": "one"})
        service.config.get_model_profile.assert_not_called()
        service.jobs.submit.assert_not_called()

    def test_missing_or_changed_chat_profile_never_falls_back(self):
        service = Mock()
        service.conversations.record.return_value = {"meta": {"selected_model_id": "A"}}
        service.config.get_selected_model_id.return_value = "B"
        service.config.get_model_profile.return_value = {"id": "B", "api_key": "fixture"}
        studio = DesktopStudio(service)
        with self.assertRaisesRegex(ValueError, "模型不可用"):
            studio.dispatch("studio.trial", {"conversation_id": "one", "prompt": "检查", "sample": "本机样例"})
        service.config.get_model_profile.assert_called_once_with("A")
        with self.assertRaisesRegex(ValueError, "资料没有发送"):
            studio.dispatch("studio.simplify", {"conversation_id": "one", "model_id": "B", "prompt": "检查"})
        service.jobs.submit.assert_not_called()

    def test_unreadable_documents_have_actionable_errors(self):
        with TemporaryDirectory() as root:
            for extension, hint in (("xlsx", "工作簿"), ("docx", "Word"), ("txt", "UTF-8"), ("md", "UTF-8"),
                                    ("json", "UTF-8"), ("csv", "UTF-8")):
                file = Path(root, "private." + extension)
                file.write_bytes(b"\xff\xff\xff")
                with self.subTest(file=extension), self.assertRaisesRegex(ValueError, hint) as failure:
                    evidence([str(file)], "")
                self.assertNotIn("private", str(failure.exception))
            sheet = Path(root, "private.xlsx")
            with patch("openpyxl.load_workbook") as load:
                load.return_value.worksheets = []
                with self.assertRaisesRegex(ValueError, "工作表"):
                    table(str(sheet))
                load.return_value.close.assert_called_once()
                load.side_effect = OSError("private details")
                with self.assertRaisesRegex(ValueError, "无法读取工作簿"):
                    table(str(sheet))

    def test_provider_failure_categories_never_include_response_text(self):
        with patch("core.llm.factory.LLMFactory.create_provider_from_profile") as create, \
             patch("core.data_security.close_provider_run"):
            for fields, reason in (({"status_code": 401}, "auth"), ({"error_type": "RateLimitError"}, "rate_limit"),
                                   ({"error_type": "APITimeoutError"}, "timeout"), ({"status_code": 502}, "server")):
                create.return_value.chat_stream.return_value = [dict(type="error", content="private-error", **fields)]
                with self.assertLogs("desktop.home", level="WARNING") as logs, self.assertRaises(ValueError) as error:
                    _request({}, "private-input", Event(), "试用做法")
                self.assertIn("reason=" + reason, logs.output[0])
                self.assertNotIn("private", str(logs.output) + str(error.exception))
