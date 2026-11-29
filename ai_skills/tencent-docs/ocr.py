"""Encode local images and call Tencent Docs OCR in the same Python process."""
import argparse
import base64
from pathlib import Path

from mcp_support import call, connect, emit, local_path, run


def build_request(args):
    if args.action == "extract" and len(args.images) != 1:
        raise ValueError("extract 只支持一张图片")
    if len(args.images) > 9:
        raise ValueError("最多支持九张图片")
    images = []
    total = 0
    for value in args.images:
        path = local_path(value)
        if path.suffix.lower() not in {".png", ".jpg", ".jpeg", ".bmp", ".webp"}:
            raise ValueError(f"不支持的图片格式：{path.suffix}")
        size = path.stat().st_size
        if not 0 < size <= 10 * 1024 * 1024:
            raise ValueError("图片必须非空且不超过 10 MB")
        total += size
        if total > 50 * 1024 * 1024:
            raise ValueError("图片总大小超过 50 MB")
        images.append({"image_base64": base64.b64encode(path.read_bytes()).decode("ascii")})
    if args.action == "extract":
        return {**images[0], "extract_type": args.extract_type, "with_positions": args.positions}
    return {"images": images, **({"title": args.title} if args.title else {})}


async def ocr(args):
    request = build_request(args)
    async with connect() as session:
        result = await call(session, "ocr." + args.action, request)
    emit("completed", result=result)
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["extract", "toword", "toexcel"])
    parser.add_argument("images", nargs="+")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--accurate", dest="extract_type", action="store_const", const="accurate")
    mode.add_argument("--efficient", dest="extract_type", action="store_const", const="efficient")
    parser.set_defaults(extract_type="basic")
    parser.add_argument("--positions", action="store_true")
    parser.add_argument("--title", default="")
    return run(ocr(parser.parse_args()))


if __name__ == "__main__":
    raise SystemExit(main())
