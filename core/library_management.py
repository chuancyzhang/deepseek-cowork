"""WeKnora document library actions. Preserve model credentials on the server."""
import logging
from pathlib import Path

from core.knowledge_library import KnowledgeError, response_data, rows, segment, weknora_import_supported

log = logging.getLogger("desktop.library")


def _purpose(p):
    mode = p.get("mode", "wiki")
    level = p.get("level", "standard")
    count = p.get("count", 3)
    if mode not in ("rag", "wiki", "research") or level not in ("focused", "standard", "exhaustive") or count not in (1, 2, 3, 5):
        raise ValueError("请重新选择建库方式。")
    return {"indexing_strategy": {"vector_enabled": True, "keyword_enabled": True,
                                  "wiki_enabled": mode != "rag", "graph_enabled": False},
            "wiki_config": {"auto_generate": p.get("auto", True) is True, "extraction_granularity": level},
            "question_generation_config": {"enabled": mode == "research", "question_count": count}}


def _model_options(request):
    return [{"id": str(x["id"]), "name": x.get("display_name") or x.get("name") or x["id"],
             "type": x["type"], "default": bool(x.get("is_default"))}
            for x in rows(request("GET", "/api/v1/models"))
            if x.get("id") and x.get("type") in ("Embedding", "KnowledgeQA") and x.get("status") != "disabled"]


def _create(p, request):
    models = _model_options(request)
    selected = {}
    for field, kind, label in (("embedding_model_id", "Embedding", "向量"), ("summary_model_id", "KnowledgeQA", "对话")):
        choices = [x for x in models if x["type"] == kind]
        if not choices:
            raise ValueError(f"请先在 WeKnora 中配置{label}模型，再创建知识库。")
        model_id = p.get(field) or next((x["id"] for x in choices if x["default"]), choices[0]["id"])
        if not any(x["id"] == model_id for x in choices):
            raise ValueError(f"{label}模型已不可用，请重新选择。")
        selected[field] = model_id
    config = _purpose(p)
    chunking = {"chunk_size": 512, "chunk_overlap": 80, "separators": ["\n\n", "\n", "。", "！", "？", "；"],
                "strategy": "heading" if p.get("chunk") == "heading" else "auto", "enable_parent_child": p.get("parent_child", True) is True,
                "parent_chunk_size": 4096, "child_chunk_size": 384}
    data = response_data(request("POST", "/api/v1/knowledge-bases",
                                 json={"name": p["name"].strip(), "type": "document", "chunking_config": chunking,
                                       **selected, **config}))
    if not isinstance(data, dict) or not data.get("id"):
        raise KnowledgeError("outcome_unknown", "未确认建库结果，请刷新知识库列表核对。")
    return data


def manage(provider, scope, action, p, cancelled):
    def request(method, route, **kwargs):
        return provider.request(scope, method, route, cancelled=cancelled.is_set, **kwargs)

    if action in ("kb_create", "kb_update") and not 1 <= len(str(p.get("name") or "").strip()) <= 100:
        raise ValueError("请输入 1 到 100 个字的知识库名称。")
    if action == "kb_options":
        return {"models": _model_options(request)}
    if action == "kb_create":
        return _create(p, request)
    kb = segment(p["collection"])
    route = f"/api/v1/knowledge-bases/{kb}"
    if action == "wiki_list":
        data = response_data(request("GET", f"/api/v1/knowledgebase/{kb}/wiki/pages",
                                     params={"page": max(1, int(p.get("page", 1))), "page_size": 40}))
        if not isinstance(data, dict) or not isinstance(data.get("pages"), list):
            raise ValueError("未能读取 Wiki 目录，请检查当前知识库的 Wiki 设置。")
        return data
    if action == "wiki_read":
        return provider.wiki(scope, p["collection"], p["slug"], cancelled.is_set)
    if action == "kb_update" or action == "kb_delete":
        owned = rows(request("GET", "/api/v1/knowledge-bases", params={"creator": "mine"}))
        if not any(str(v.get("id")) == p["collection"] for v in owned):
            raise ValueError("只能管理自己创建的知识库。")
        current = response_data(request("GET", route))
        if current.get("name") != p.get("original"):
            raise ValueError("知识库名称已变更，请刷新后再操作。")
        if action == "kb_delete":
            request("DELETE", route)
            return {"deleted": p["collection"]}
        # Keep unrelated settings, including cloud storage, graph and custom Wiki instructions.
        config = {}
        if "wiki" in p:
            wiki = _purpose(p)["wiki_config"]
            config = {"indexing_strategy": {**(current.get("indexing_strategy") or {}), "wiki_enabled": p["wiki"] is True},
                      "wiki_config": {**(current.get("wiki_config") or {}), **wiki}}
        request("PUT", route, json={"name": p["name"].strip(), "description": current.get("description", ""), "config": config})
        return {"saved": True}
    ids = list(dict.fromkeys(p.get("ids") or []))
    if not ids or any(not isinstance(i, str) or not i for i in ids):
        raise ValueError("请先选择文件。")
    if action == "kb_remove":
        result = response_data(request("POST", "/api/v1/knowledge/batch-delete", json={"kb_id": p["collection"], "ids": ids}))
        return {"submitted": True, "result": result}
    if action == "kb_move":
        target = p.get("target")
        if not target or target == p["collection"]:
            raise ValueError("请选择其他知识库。")
        for identifier in ids:
            document = response_data(request("GET", "/api/v1/knowledge/" + segment(identifier)))
            if str(document.get("knowledge_base_id")) != p["collection"] or document.get("parse_status") != "completed":
                raise ValueError("只能移动当前知识库中已完成解析的文件，请刷新后核对。")
        data = response_data(request("POST", "/api/v1/knowledge/move", json={
            "source_kb_id": p["collection"], "target_kb_id": target, "knowledge_ids": ids, "mode": "reparse"}))
        if not isinstance(data, dict) or not data.get("task_id"):
            raise ValueError("移动结果待确认，请刷新后核对原库与目标库。")
        return {"task_id": data["task_id"]}
    raise ValueError("此操作不适用于当前资料库。")


def scan_upload(paths, cancelled, progress):
    import hashlib
    import os
    from core.desktop_jobs import JobCancelled
    from core.local_library import EXCLUDED

    items, seen, skipped, unsupported = [], set(), [], []
    def add(path, parent):
        if cancelled.is_set():
            raise JobCancelled("已停止扫描。")
        if path.is_symlink() or not path.is_file():
            skipped.append(path.name)
            return
        if not weknora_import_supported(path):
            unsupported.append(f"{parent}/{path.name}" if parent else path.name)
            return
        info = path.stat()
        if len(items) % 25 == 0:
            progress(f"正在核对第 {len(items) + 1} 份资料…")
        digest = hashlib.sha256()
        with path.open("rb") as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b""):
                if cancelled.is_set():
                    raise JobCancelled("已停止扫描。")
                digest.update(block)
        identity = (parent, digest.hexdigest())
        items.append({"path": str(path), "name": path.name, "folder": parent, "size": info.st_size,
                      "digest": identity[1], "duplicate": identity in seen})
        seen.add(identity)

    def inaccessible(error):
        raise ValueError("无法读取部分目录，请检查访问权限后重试。") from error

    for raw in paths:
        path = Path(raw)
        if not path.is_absolute() or not path.exists() or path.is_symlink() or getattr(path, "is_junction", lambda: False)():
            raise ValueError("请选择有效的本机文件或文件夹。")
        if not path.is_dir():
            add(path, "")
            continue
        for current, dirs, names in os.walk(path, onerror=inaccessible, followlinks=False):
            parent = Path(current)
            dirs[:] = sorted(d for d in dirs if not d.startswith(".") and d not in EXCLUDED
                             and not (parent / d).is_symlink() and not getattr(parent / d, "is_junction", lambda: False)())
            for name in sorted(names):
                if not name.startswith((".", "~$")):
                    add(parent / name, parent.relative_to(path.parent).as_posix())
    log.info("library_scan files=%s skipped=%s unsupported=%s", len(items), len(skipped), len(unsupported))
    return {"files": items, "skipped": skipped, "unsupported": unsupported}


def submit_files(provider, scope, p, cancelled, progress):
    files = p["files"]
    results, failed = [], []
    for index, entry in enumerate(files):
        if cancelled.is_set():
            break
        folder = "/".join(s for s in [p.get("parent"), entry["folder"]] if s)
        progress(f"正在上传 {index + 1} / {len(files)}")
        try:
            task = provider.upload(scope, entry["path"], p["collection"], folder, expected_digest=entry["digest"])
            results.append({"path": entry["path"], "id": task["knowledge_id"], "folder": folder})
        except (KnowledgeError, OSError, ValueError) as error:
            failed.append({"path": entry["path"], "reason": str(error)})
            if getattr(error, "code", "") in ("identity_changed", "workspace_changed", "not_connected", "unauthenticated", "forbidden"):
                break
    log.info("library_batch finished submitted=%s failed=%s total=%s", len(results), len(failed), len(files))
    return {"submitted": results, "failed": failed}
