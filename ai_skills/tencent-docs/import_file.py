"""Prepare and upload a local file; async_import remains a separate MCP call."""
import argparse
import hashlib
from pathlib import Path
from urllib.parse import urlsplit
import httpx

from mcp_support import call, connect, emit, local_path, run


async def import_file(path):
    path = local_path(path)
    if not path.is_file() or path.stat().st_size <= 0:
        raise ValueError("导入文件不存在或为空")
    # Hash and upload the same open file; never pass file content through argv.
    with path.open("rb") as handle:
        metadata = {"file_name": path.name, "file_size": path.stat().st_size,
                    "file_md5": hashlib.file_digest(handle, "md5").hexdigest()}
        handle.seek(0)
        async with connect() as session:
            prepared = await call(session, "manage.pre_import", metadata)
        for key in ("upload_url", "file_key", "task_id"):
            if not prepared.get(key):
                raise ValueError(f"pre_import 未返回 {key}，尚未上传文件")
        url = urlsplit(prepared["upload_url"])
        if url.scheme != "https" or not url.netloc or url.username or url.password:
            raise ValueError("pre_import 返回了无效的 HTTPS 上传地址")
        emit("uploading", file_name=path.name, task_id=prepared["task_id"])
        # Upload uses a separate client without the MCP Authorization header.
        async def chunks():
            while chunk := handle.read(1024 * 1024):
                yield chunk
        try:
            async with httpx.AsyncClient(timeout=120, follow_redirects=False) as client:
                response = await client.put(prepared["upload_url"], content=chunks(), headers={
                    "Content-Type": "application/octet-stream", "Content-Length": str(metadata["file_size"])})
        except httpx.HTTPError as exc:
            raise RuntimeError(f"文件上传连接失败（{type(exc).__name__}），task_id={prepared['task_id']}") from None
        if not 200 <= response.status_code < 300:
            raise RuntimeError(f"文件上传失败（HTTP {response.status_code}），task_id={prepared['task_id']}")
    emit("import_ready", **metadata, file_key=prepared["file_key"], task_id=prepared["task_id"],
         next_tool="manage.async_import")
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file")
    args = parser.parse_args()
    return run(import_file(args.file))


if __name__ == "__main__":
    raise SystemExit(main())
