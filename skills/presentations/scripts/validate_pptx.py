"""Read-only PPTX checks. Visual layout is reviewed on rendered slides."""
import argparse
import json
import os
from pathlib import Path
import posixpath
import sys
from urllib.parse import unquote
from xml.etree import ElementTree
from zipfile import ZipFile

from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE
from cowork_pptx.content import leaf_shapes, slide_text


def check_package(path):
    with ZipFile(path) as package:
        names = set(package.namelist())
        for name in names:
            data = package.read(name)  # also verifies CRC for binary parts
            if name.endswith(".xml"):
                ElementTree.fromstring(data)
            elif name.endswith(".rels"):
                base = posixpath.dirname(posixpath.dirname(name))
                for rel in ElementTree.fromstring(data):
                    if rel.get("TargetMode") == "External":
                        continue
                    target = unquote(rel.attrib["Target"].split("#")[0])
                    part = posixpath.normpath(posixpath.join(base, target)).lstrip("/")
                    if target and part not in names:
                        raise ValueError(f"{name} 缺少关联资源 {part}")


def bounds(shapes, x=0, y=0, sx=1, sy=1):
    """Map unrotated objects through the enclosing group transforms."""
    for shape in shapes:
        if shape.rotation or None in (shape.left, shape.top, shape.width, shape.height):
            continue
        left, top = x + sx * shape.left, y + sy * shape.top
        w, h = sx * shape.width, sy * shape.height
        if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
            xf = shape._element.grpSpPr.xfrm
            if xf is None or xf.chExt is None or xf.chOff is None or not xf.chExt.cx or not xf.chExt.cy:
                continue
            if xf.flipH or xf.flipV:
                continue
            ax, ay = w / xf.chExt.cx, h / xf.chExt.cy
            yield from bounds(shape.shapes, left - ax * xf.chOff.x, top - ay * xf.chOff.y, ax, ay)
        else:
            yield shape, left, top, w, h


def validate(path, *, expected_slides=None, size_mm=None, required_text=(), require_editable=False):
    check_package(path)
    deck = Presentation(path)
    width, height = deck.slide_width, deck.slide_height
    size = [round(width.mm, 2), round(height.mm, 2)]
    errors, warnings, pages = [], [], []
    if expected_slides is not None and len(deck.slides) != expected_slides:
        errors.append(f"预期 {expected_slides} 页，实际 {len(deck.slides)} 页")
    if size_mm and any(abs(a - b) > 0.1 for a, b in zip(size, size_mm)):
        errors.append(f"页面尺寸为 {size} mm，预期 {size_mm} mm")
    missing = set(required_text)
    for number, slide in enumerate(deck.slides, 1):
        shapes = list(leaf_shapes(slide.shapes))
        texts = sum(s.has_text_frame and bool(s.text.strip()) for s in shapes)
        tables = sum(s.has_table for s in shapes)
        charts = sum(s.has_chart for s in shapes)
        pictures = sum(s.shape_type == MSO_SHAPE_TYPE.PICTURE for s in shapes)
        if missing:
            visible = slide_text(slide)
            missing = {text for text in missing if text not in visible}
        full_image = False
        for shape, x, y, w, h in bounds(slide.shapes):
            if shape.shape_type == MSO_SHAPE_TYPE.PICTURE:
                area = max(0, min(x+w, width)-max(x, 0)) * max(0, min(y+h, height)-max(y, 0))
                full_image |= area >= width * height * .9
            if x < -.01*width or y < -.01*height or x+w > 1.01*width or y+h > 1.01*height:
                warnings.append(f"第 {number} 页 {shape.name} 超出页面，核对是否有意出血")
        if require_editable and full_image and not (tables or charts):
            if texts == 0:
                errors.append(f"第 {number} 页为整页图片，未找到可编辑文字、表格或图表")
            elif texts <= 2:
                warnings.append(f"第 {number} 页以整页图片为主，仅有 {texts} 个文本对象，请核对可编辑范围")
        pages.append(dict(page=number, texts=texts, pictures=pictures, tables=tables, charts=charts,
                          groups=sum(s.shape_type == MSO_SHAPE_TYPE.GROUP for s in slide.shapes)))
    errors.extend(f"页面未找到文字：{item}" for item in sorted(missing))
    return dict(ok=not errors, slide_count=len(pages), size_mm=size, slides=pages,
                errors=errors, warnings=warnings[:15], warning_count=len(warnings))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True)
    parser.add_argument("--expected-slides", type=int)
    parser.add_argument("--size-mm", nargs=2, type=float)
    parser.add_argument("--require-text", dest="required_text", action="append", default=[])
    parser.add_argument("--require-editable", action="store_true")
    options = vars(parser.parse_args())
    try:
        root = Path(os.environ["COWORK_WORKSPACE_DIR"]).resolve()
        path = (root / options.pop("input")).resolve(strict=True)
        if not path.is_relative_to(root):
            raise ValueError("请检查当前工作区内的 PPTX 副本")
        result = validate(path, **options)
    except Exception as exc:
        print(json.dumps({"ok": False, "error": f"{type(exc).__name__}: {exc}"}, ensure_ascii=False))
        return 2
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
