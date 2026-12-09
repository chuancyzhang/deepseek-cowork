"""Exact-token compatibility only. No sensitive-data recognition or scanning."""
from __future__ import annotations

import re
from .vault import TokenVault

TOKEN = re.compile(r"\[\[CW:[a-f0-9]{12}:[a-z_0-9]+:[a-f0-9]{16}\]\]")
# Host-owned implementations only; never infer safe fields from third-party schemas.
SAFE_FIELDS = {
    "text_file_read": {"path"}, "document_read": {"path", "file_path"},
    "workspace_list_files": {"path"}, "document_copy": {"path"}, "document_render": {"path"},
}


class Restorer:
    def __init__(self, scope, data_dir=None):
        self.vault = TokenVault(scope, data_dir)
        self.values = None

    def restore(self, text):
        if self.values is None:
            self.values = self.vault.read()
        return TOKEN.sub(lambda match: self.values.get(match[0], match[0]), text)


def resolve_arguments(name, arguments, restore, *, trusted=False):
    if not isinstance(arguments, dict):
        return {"status": "original_required", "arguments": arguments}
    if trusted and name == "apply_patch" and isinstance(arguments.get("patch"), str):
        from core.apply_patch import parse_patch
        # Check the parsed operations here. Resolve only data lines after parsing at execution.
        restore_patch_data(parse_patch(arguments["patch"]), restore)
        return {"status": "complete", "arguments": arguments}
    allowed = SAFE_FIELDS.get(name, set()) if trusted else set()
    result = dict(arguments)
    for key, value in arguments.items():
        if "[[CW:" not in str(value):
            continue
        if key not in allowed or not isinstance(value, str):
            return {"status": "original_required", "arguments": arguments}
        result[key] = restore(value)
        if "[[CW:" in result[key]:
            return {"status": "original_required", "arguments": arguments}
    return {"status": "complete", "arguments": result}


def restore_patch_data(operations, restore):
    from pathlib import Path

    def replace(text):
        result = restore(text)
        if "[[CW:" in result:
            raise ValueError("无法还原数据占位符。")
        return result

    for op in operations:
        if "[[CW:" not in str(op):
            continue
        if (op.move_path or "[[CW:" in op.path or
                Path(op.path).suffix.lower() not in {".csv", ".tsv", ".json", ".txt", ".md"}):
            raise ValueError("仅允许在本地数据文件正文中还原占位符。")
        op.contents = replace(op.contents)
        for chunk in op.chunks:
            if chunk.context is not None:
                chunk.context = replace(chunk.context)
            chunk.old_lines = [replace(line) for line in chunk.old_lines]
            chunk.new_lines = [replace(line) for line in chunk.new_lines]
