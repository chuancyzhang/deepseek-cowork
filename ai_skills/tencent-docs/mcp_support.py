"""Shared in-process MCP transport. Not a registered script entry."""
import asyncio
from contextlib import asynccontextmanager
from datetime import timedelta
import json
import os
from pathlib import Path
import sys

import httpx
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client


SERVICES = {
    "tencent-docs": "https://docs.qq.com/openapi/mcp",
    "slide-mcp": "https://docs.qq.com/api/v6/slide/mcp",
    "doc-mcp": "https://docs.qq.com/api/v6/doc/mcp",
    "sheet-mcp": "https://docs.qq.com/api/v6/sheet/mcp",
    "form-mcp": "https://docs.qq.com/api/v6/form/mcp",
}


def local_path(value):
    path = Path(value).expanduser()
    if not path.is_absolute():
        workspace = os.environ.get("COWORK_WORKSPACE_DIR", "").strip()
        if not workspace:
            raise ValueError("相对路径要求 Cowork 当前工作区，请通过 run_skill_script 运行")
        path = Path(workspace) / path
    return path.resolve()


def emit(status, **fields):
    print(json.dumps({"status": status, **fields}, ensure_ascii=False), flush=True)


def error_text(exc):
    children = getattr(exc, "exceptions", None)
    text = "; ".join(error_text(child) for child in children) if children else str(exc)
    token = os.environ.get("TENCENT_DOCS_TOKEN", "")
    return text.replace(token, "[redacted]") if token else text


@asynccontextmanager
async def connect(service="tencent-docs", timeout=120):
    token = os.environ.get("TENCENT_DOCS_TOKEN", "").strip()
    if not token:
        raise ValueError("请在能力中心填写腾讯文档 Token 并保存。")
    async with httpx.AsyncClient(headers={"Authorization": token}, timeout=timeout, follow_redirects=False) as client:
        async with streamable_http_client(SERVICES[service], http_client=client) as (read, write, _):
            async with ClientSession(read, write, read_timeout_seconds=timedelta(seconds=timeout)) as session:
                await session.initialize()
                yield session


def decode_result(result):
    payload = getattr(result, "structuredContent", None)
    if payload is None:
        parts = [block.text for block in result.content if getattr(block, "type", "") == "text"]
        text = "\n".join(parts)
        try:
            payload = json.loads(text)
        except (ValueError, TypeError):
            payload = {"text": text}
    if getattr(result, "isError", False):
        raise RuntimeError("MCP 工具执行失败：" + json.dumps(payload, ensure_ascii=False))
    if not isinstance(payload, dict):
        raise ValueError("MCP 返回格式错误：预期对象")
    for key in ("code", "errcode", "retcode"):
        if key in payload and payload[key] not in (0, "0", 200, "200", None):
            raise RuntimeError("腾讯文档业务失败：" + json.dumps(payload, ensure_ascii=False))
    if payload.get("success") is False or payload.get("error"):
        raise RuntimeError("腾讯文档业务失败：" + json.dumps(payload, ensure_ascii=False))
    return payload


async def call(session, name, arguments):
    print(f"tencent-docs phase=call_start tool={name}", file=sys.stderr, flush=True)
    try:
        result = decode_result(await session.call_tool(name, arguments))
    except Exception:
        print(f"tencent-docs phase=call_error tool={name}", file=sys.stderr, flush=True)
        raise
    print(f"tencent-docs phase=call_done tool={name}", file=sys.stderr, flush=True)
    return result


def run(coroutine):
    try:
        return asyncio.run(coroutine)
    except Exception as exc:
        emit("failed", error=error_text(exc))
        return 1
