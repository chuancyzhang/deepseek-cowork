"""Submission snapshots using the existing desktop conversation conventions.

Enterprise selections are resolved here before the message is accepted, then
the worker loads the pinned resources through the existing capability paths.
"""
import logging
import mimetypes
import os
from pathlib import Path
import re

from core.audio_attachments import is_audio_attachment
from core.clarify_mode import normalize_run_context, normalize_selected_skill_names
from core.conversation_actions import append_reference_context
from core.conversation_agents import agent_role_context, builtin_agent_profiles

log = logging.getLogger("desktop.submission")


def is_image(path):
    return mimetypes.guess_type(str(path))[0] in {"image/png", "image/jpeg", "image/webp", "image/gif"}


def referenced_images(text, workspace, existing):
    root = Path(workspace).resolve()
    candidates = [match.group("path").strip("()[]{}<>\"'`") for match in re.finditer(
        r"(?P<path>[^\s\"'，。；;：:]+?\.(?:png|jpg|jpeg|webp|gif))", text, re.IGNORECASE)]
    result, seen = [], {os.path.normcase(str(Path(path).resolve())) for path in existing}
    def add(path):
        path = Path(path).resolve()
        key = os.path.normcase(str(path))
        if key not in seen and path.is_relative_to(root) and path.is_file() and is_image(path):
            seen.add(key)
            result.append(str(path))
    for candidate in candidates:
        add(root / candidate)
    names = {Path(candidate).name for candidate in candidates if not Path(candidate).is_absolute()}
    if names:
        for index, (folder, _dirs, files) in enumerate(os.walk(root)):
            if index >= 800:
                break
            for name in names.intersection(files):
                add(Path(folder) / name)
    return result


def media_image_inputs(config):
    if not config.is_skill_enabled("multimedia", default_enabled=False):
        return False
    from core.multimedia import configuration
    return bool(configuration(config)["bindings"].get("image_generate"))


def user_payload(text, paths, *, workspace, supports_vision=False, keep_audio_local=False, media_images=False,
                 references=(), branch_file_map=None):
    text = str(text or "").strip()
    paths = list(dict.fromkeys(os.path.normpath(str(path)) for path in paths))
    if any(not Path(path).is_file() for path in paths):
        raise ValueError("附件已不存在，请恢复文件或重新添加。输入内容已保留。")
    images_from_text = referenced_images(text, workspace, paths)
    paths.extend(images_from_text)
    images = [path for path in paths if is_image(path)]
    if images and not supports_vision and not media_images:
        raise ValueError("当前模型未配置图片理解。图片已保留，请切换到支持图片的模型后再发送。")
    if keep_audio_local and any(is_audio_attachment(path) for path in paths):
        raise ValueError("语音转文字已下线，该音频原先仅用于转写，尚未向模型发送。请移除音频后发送文字；输入与附件仍保留。")
    visible = paths
    blocks = []
    if visible:
        lines = ["[用户添加的文件]", "以下文件由用户通过“添加文件”手动附加，请优先视为本轮任务的重要输入："]
        for path in visible:
            lines.extend([f"- 文件名: {os.path.basename(path) or path}", f"  路径: {path}"])
        blocks.append("\n".join(lines))
    if text:
        blocks.append(text)
    parts = [{"type": "text", "text": text}] if text else []
    for path in [path for path in visible if path in images] + [path for path in visible if path not in images]:
        parts.append({"type": "input_image" if path in images and supports_vision else "input_file", "path": path,
                      "name": os.path.basename(path) or path, "source": "user_added"})
    meta = {"display_content": text}
    if paths:
        meta["user_added_files"] = paths
    if images:
        meta.update(user_added_images=images, vision_requested=bool(supports_vision))
        if not supports_vision and media_images:
            meta["multimedia_images"] = True
    if images_from_text:
        meta["workspace_referenced_images"] = images_from_text
    return append_reference_context({"content": "\n\n".join(blocks).strip(), "display_content": text,
        "attachments": [{"path": path, "name": os.path.basename(path)} for path in paths],
        "content_parts": parts or None, "meta": meta or None}, references, branch_file_map)


def run_context(service, cid, payload, profile):
    from core.capabilities.skill_manager import RETIRED_SKILLS
    from core.long_context import desktop_policy
    from core.knowledge_sources import MultiSourceKnowledgeService
    meta = service.storage.get_conversation_meta(cid) or {}
    preferences = payload.get("preferences") or meta
    selection = preferences.get("conversation_agent")
    profiles = service.config.get_agent_profiles()
    profiles += builtin_agent_profiles(profiles)
    expert = next((item for item in profiles if item["id"] == (selection or {}).get("id")), None)
    skills = normalize_selected_skill_names(payload.get("skills", preferences.get("selected_skill_names", [])))
    binding = service.storage.get_team_space_binding(cid)
    if meta.get("team_space_required") and not binding:
        raise ValueError("空间会话归属不完整。历史已保留，请恢复原绑定后继续。")
    enterprise = None
    from core.enterprise_capabilities import is_enterprise_selection
    expert_key = (selection or {}).get("id")
    if is_enterprise_selection(expert_key) or any(is_enterprise_selection(key) for key in skills):
        from core.enterprise_capabilities import EnterpriseCapabilities
        from core.enterprise_client import EnterpriseClient, EnterpriseStore
        capabilities = EnterpriseCapabilities(EnterpriseClient(EnterpriseStore(service.config.data_dir)))
        enterprise, enterprise_expert, dependencies = capabilities.selection(
            skills, expert_key, model_binding=profile.get("enterprise"), space_binding=binding)
        if enterprise_expert:
            expert = {"id": expert_key, "name": enterprise_expert["name"],
                      "description": enterprise_expert["description"],
                      "system_prompt": enterprise_expert["config"]["instructions"]}
        skills = normalize_selected_skill_names(skills + dependencies)
        log.info("enterprise.capability_selection session=%s count=%d", cid, len(enterprise["items"]))
    agent = agent_role_context(selection, expert, workspace=str(service.workspace(cid)), message_id=payload["message_id"])
    if expert and expert.get("skill_names"):
        skills = normalize_selected_skill_names(skills + expert["skill_names"])
        agent["allowed_skill_names"] = [name for name in skills if name not in RETIRED_SKILLS]
    skills = [name for name in skills if name not in RETIRED_SKILLS]
    context = {**agent, "mode": preferences.get("mode", "execution"),
        "selected_skill_names": skills, "selected_model_id": profile["id"],
        "reasoning_effort": preferences.get("reasoning_effort", profile.get("reasoning_effort", "")),
        "workspace_mode": "project", "app_variable_access": True,
        "desktop_long_context": desktop_policy(service.config),
        "knowledge_context": MultiSourceKnowledgeService().snapshot(preferences.get("knowledge_refs"), cid),
        **({"team_space": binding} if binding else {}),
        **({"enterprise_capabilities": enterprise} if enterprise else {})}
    for key in ("clarify_mode_state", "pending_clarify_questions", "grill_round_count", "grill_cycle_count",
                "grill_execution_confirmed", "workflow_mode", "office_output_profile", "office_conversion_target",
                "office_source_files", "office_template_file"):
        if key in preferences:
            context[key] = preferences[key]
    if meta.get("ppt_agent_mode") or preferences.get("ppt_agent_mode"):
        context["ppt_agent_mode"] = True
        log.info("ppt_assistant_retired session=%s next_turn=ordinary_chat", cid)
    if len(meta.get("workspace_roots", [])) > 1 and not binding:
        context["workspace_roots"] = meta["workspace_roots"]
    if meta.get("creation_session"):
        context["creation_session"] = True
    return normalize_run_context(context)
