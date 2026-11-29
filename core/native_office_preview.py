"""Offline Office preview snapshots. Inspection and display share immutable bytes."""
from __future__ import annotations

import hashlib
from io import BytesIO
import json
import logging
import os
from pathlib import Path
import time
import threading
import uuid
import zipfile
from xml.etree import ElementTree as ET

from .document_preview import source_bytes, session_preview_root
from .workbench import WorkbenchError

log = logging.getLogger(__name__)
NATIVE_EXTENSIONS = {".docx", ".pptx", ".xlsx", ".xls"}
MAX_BYTES = 25 * 1024 * 1024
MAX_EXPANDED_BYTES = 150 * 1024 * 1024
MAX_ENTRIES = 5000
MAX_SLIDES = 500
SCHEMA_VERSION = 3
_lock = threading.RLock()
_leases: dict[str, Path] = {}


def inspect_package(data: bytes, extension: str) -> list[str]:
    if data.startswith(b"\xd0\xcf\x11\xe0"):
        if extension == ".xls":
            return []
        raise WorkbenchError("encrypted_office", "此文件已加密，请在本机应用中打开并另存为未加密文件。")
    warnings = set()
    try:
        with zipfile.ZipFile(BytesIO(data)) as archive:
            entries = archive.infolist()
            if len(entries) > MAX_ENTRIES or sum(item.file_size for item in entries) > MAX_EXPANDED_BYTES:
                raise WorkbenchError("preview_too_large", "文件展开后的内容过多，请使用打印版式或本机应用。")
            if len({item.filename for item in entries}) != len(entries):
                raise WorkbenchError("invalid_office", "文件包含重复的内容部件，请在本机应用中重新保存。")
            required = {".docx": "word/document.xml", ".pptx": "ppt/presentation.xml", ".xlsx": "xl/workbook.xml"}.get(extension)
            if not required or required not in archive.namelist():
                raise WorkbenchError("invalid_office", "文件内容与扩展名不符，无法预览。")
            slides = sheets = cells = 0
            for item in entries:
                name = item.filename.lower()
                if item.flag_bits & 1:
                    raise WorkbenchError("encrypted_office", "此文件已加密，请在本机应用中打开。")
                if name.startswith("ppt/slides/slide") and name.endswith(".xml"):
                    slides += 1
                if name.endswith((".emf", ".wmf", ".tif", ".tiff")):
                    warnings.add("部分矢量图或特殊图片可能无法完整显示。")
                if "/embeddings/" in name or "vbaproject" in name:
                    warnings.add("嵌入对象和宏不在预览中运行。")
                if "/diagrams/" in name:
                    warnings.add("SmartArt 的外观可能与原文件不同。")
                if extension == '.xlsx' and name.startswith(('xl/drawings/', 'xl/charts/', 'xl/pivottables/')):
                    warnings.add('图表、图片和数据透视表的完整外观请查看打印版式。')
                if not name.endswith((".xml", ".rels")):
                    continue
                if item.file_size > 16 * 1024 * 1024:
                    raise WorkbenchError("preview_too_large", "单个文档部件过大，请使用打印版式或本机应用。")
                xml = archive.read(item)  # Validates CRC while reading the exact snapshot.
                if b"<!DOCTYPE" in xml.upper() or b"<!ENTITY" in xml.upper():
                    raise WorkbenchError("invalid_office", "文件包含不支持的 XML 声明，请在本机应用中重新保存。")
                tree = ET.fromstring(xml)
                if name.startswith('xl/worksheets/sheet') and name.endswith('.xml'):
                    sheets += 1
                    for element in tree.iter():
                        if element.tag.rsplit('}', 1)[-1] != 'c':
                            continue
                        cells += 1
                        children = {child.tag.rsplit('}', 1)[-1]: child for child in element}
                        value = children.get('v')
                        if 'f' in children and (value is None or not value.text and element.get('t') != 'str'):
                            warnings.add('部分公式没有保存计算结果，对应单元格显示为空；请在本机应用重新计算并保存。')
                    if sheets > 50 or cells > 250000:
                        raise WorkbenchError('preview_too_large', '工作表或单元格过多，请使用打印版式或本机应用。')
                if name.endswith(".rels"):
                    for relation in tree:
                        if relation.get("TargetMode") == "External" and not relation.get("Type", "").endswith("/hyperlink"):
                            warnings.add("外部链接的图片和数据未加载。")
                if extension == ".docx":
                    tags = {element.tag.rsplit('}', 1)[-1] for element in tree.iter()}
                    if tags & {'oMath', 'oMathPara'}:
                        warnings.add("公式的排版可能与原文件不同。")
                    if tags & {'comment', 'commentReference', 'ins', 'del', 'moveFrom', 'moveTo'}:
                        warnings.add("此文档包含批注或修订，完整审阅请使用打印版式或本机应用。")
                    if 'altChunk' in tags:
                        warnings.add("嵌入的 HTML 内容未显示。")
            if slides > MAX_SLIDES:
                raise WorkbenchError("preview_too_large", f"幻灯片超过 {MAX_SLIDES} 页，请使用本机应用。")
    except (zipfile.BadZipFile, ET.ParseError, KeyError, RuntimeError, NotImplementedError) as exc:
        raise WorkbenchError("invalid_office", "文件损坏或尚未保存完整，请稍后刷新。") from exc
    return sorted(warnings)


def prepare_native_preview(path, scope: str, *, root=None, include_snapshot=True):
    # A returned grant already holds a lease, including the gap before FileHost
    # registers it. Releasing an older view cannot delete a newly prepared one.
    with _lock:
        try:
            result = _prepare_native_preview(path, scope, root=root, include_snapshot=include_snapshot)
        except Exception as exc:
            log.warning('native_preview_failed scope=%s format=%s reason=%s', scope, Path(path).suffix.lower(), getattr(exc,'code',type(exc).__name__))
            raise
        _leases[result['id']] = Path(result['payload']['preview_path'])
        result['payload']['native_lease'] = result['id']
        return result


def release_native_preview(lease: str):
    with _lock:
        snapshot = _leases.pop(lease, None)
        if snapshot is None or snapshot in _leases.values():
            return
        for path in (snapshot, snapshot.with_suffix(snapshot.suffix + '.json')):
            try:
                path.unlink(missing_ok=True)
            except OSError:
                log.warning('native_preview_cleanup_failed version=%s', snapshot.stem[:12], exc_info=True)


def read_native_sheet_snapshot(path):
    """Expand the sheet payload only after the library result is authorized."""
    try:
        snapshot = Path(path)
        return json.loads(snapshot.with_suffix(snapshot.suffix + '.json').read_text(encoding='utf-8'))['snapshot']
    except FileNotFoundError as exc:
        raise WorkbenchError('preview_missing', '预览快照已清理，请重新打开文件。') from exc


def _prepare_native_preview(path, scope: str, *, root=None, include_snapshot=True):
    started = time.perf_counter()
    path = Path(path)
    extension = path.suffix.lower()
    if extension not in NATIVE_EXTENSIONS:
        raise WorkbenchError("unsupported_preview", "此格式请在本机应用中打开或转换为新版 Office 文件。")
    if path.stat().st_size > MAX_BYTES:
        raise WorkbenchError("preview_too_large", "文件超过 25 MiB，请使用打印版式或本机应用。")
    data = source_bytes(path)
    if len(data) > MAX_BYTES:
        raise WorkbenchError("preview_too_large", "文件超过 25 MiB，请使用打印版式或本机应用。")
    fingerprint = hashlib.sha256(data).hexdigest()
    directory = Path(root) if root else session_preview_root(scope) / "native"
    directory.mkdir(parents=True, exist_ok=True)
    snapshot = directory / (fingerprint + extension)
    metadata = snapshot.with_suffix(extension + '.json')
    cached = None
    if snapshot.exists() and metadata.exists():
        try:
            candidate = json.loads(metadata.read_text(encoding="utf-8"))
            if candidate.get("schema") == SCHEMA_VERSION:
                cached = candidate
        except (OSError, ValueError):
            log.warning("native_preview_cache_invalid scope=%s version=%s", scope, fingerprint[:12])
    if cached is None:
        warnings = inspect_package(data, extension)
        temporary = directory / (uuid.uuid4().hex + ".tmp")
        try:
            temporary.write_bytes(data)
            os.replace(temporary, snapshot)
            cached = {"schema": SCHEMA_VERSION, "warnings": warnings}
            if extension in {".xls", ".xlsx"}:
                from .sheet_preview import load_sheet_preview
                sheet = load_sheet_preview(str(snapshot))
                cached["snapshot"] = sheet["snapshot"]
                if sheet.get("warning"):
                    cached["warnings"].append(sheet["warning"])
            temporary.write_text(json.dumps(cached, ensure_ascii=False), encoding="utf-8")
            os.replace(temporary, metadata)
        except Exception:
            if snapshot not in _leases.values():
                snapshot.unlink(missing_ok=True)
                metadata.unlink(missing_ok=True)
            raise
        finally:
            temporary.unlink(missing_ok=True)
    family = "word" if extension == ".docx" else "powerpoint" if extension == ".pptx" else "excel"
    payload = {"kind": "preview", "preview_kind": "office_native", "native_format": extension[1:],
               "office_family": family, "read_only": True, "preview_path": str(snapshot),
               "native_snapshot": True, "warnings": cached["warnings"]}
    if include_snapshot and "snapshot" in cached:
        payload["snapshot"] = cached["snapshot"]
    log.info("native_preview_prepared scope=%s format=%s version=%s bytes=%s elapsed_ms=%.1f",
             scope, extension, fingerprint[:12], len(data), (time.perf_counter() - started) * 1000)
    return {"id": uuid.uuid4().hex, "path": str(path), "name": path.name,
            "fingerprint": fingerprint, "payload": payload}
