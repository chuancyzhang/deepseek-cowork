"""Submit or resume a Tencent Docs AI slide task without repeating submission."""
import argparse
import asyncio
import time

from mcp_support import call, connect, emit, error_text, run


async def generate(args):
    session_id = args.session_id
    try:
        async with connect() as session:
            if not args.poll_only:
                request = {"description": args.description}
                if args.reference_context:
                    request["reference_context"] = args.reference_context
                if session_id:
                    request["session_id"] = session_id
                created = await call(session, "create_slide", request)
                session_id = created.get("session_id")
                if not session_id:
                    raise ValueError("create_slide 未返回 session_id；提交结果不确定，请勿自动重复创建")
                emit("submitted", session_id=session_id, trace_id=created.get("trace_id", ""))
            deadline = time.monotonic() + args.wait_seconds
            while True:
                result = await call(session, "slide_progress", {"session_id": session_id})
                status = str(result.get("status", ""))
                if status == "completed":
                    if not result.get("file_url"):
                        raise ValueError("任务报告完成但缺少 file_url")
                    emit("completed", session_id=session_id, result=result)
                    return 0
                if status in {"failed", "not_found", "400008"}:
                    emit("failed", session_id=session_id, result=result)
                    return 1
                if status != "in_progress":
                    raise ValueError(f"未知任务状态：{status}")
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    emit("timeout", session_id=session_id,
                         recovery="使用 --poll-only --session_id 继续查询；远端任务未取消。")
                    return 2
                emit("in_progress", session_id=session_id)
                await asyncio.sleep(min(args.poll_interval, remaining))
    except Exception as exc:
        emit("failed", session_id=session_id or "", error=error_text(exc),
             recovery="已获得 session_id 时只恢复查询，不重复提交生成请求。")
        return 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--description")
    parser.add_argument("--reference_context", "--reference-context", default="")
    parser.add_argument("--session_id", "--session-id", default="")
    parser.add_argument("--poll-only", action="store_true")
    parser.add_argument("--wait-seconds", type=float, default=90)
    parser.add_argument("--poll-interval", type=float, default=20)
    args = parser.parse_args()
    if args.poll_only and (not args.session_id or args.description):
        parser.error("--poll-only 要求 session_id 且不能同时提供 description")
    if not args.poll_only and not args.description:
        parser.error("创建或编辑要求 --description；仅查询请使用 --poll-only")
    if not 0 <= args.wait_seconds <= 1200 or not 0 < args.poll_interval <= 60:
        parser.error("wait-seconds 范围为 0–1200，poll-interval 范围为大于 0 至 60")
    return run(generate(args))


if __name__ == "__main__":
    raise SystemExit(main())
