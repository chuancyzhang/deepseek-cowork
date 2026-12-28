"""One host-owned service for saved tasks, UI actions and scheduled execution."""
from __future__ import annotations

import copy
from datetime import datetime
import hashlib
import json
import logging
import os
import re
import threading
import time
import uuid

from core.favorites_manager import favorite_effective_prompt, favorite_run_issue, normalize_favorite, schedule_timezone

log = logging.getLogger("desktop.automation")

# These markers belong to a saved task only. Never expand chat text, stored snippets or credentials.
TASK_INPUT = re.compile(r"【(?:填写：(?P<label>[^【】\r\n]{1,48})|(?P<auto>当前日期|当前项目))】")


def render_task_prompt(prompt, values=None, *, project_name="", schedule=None):
    labels = {match["label"] for match in TASK_INPUT.finditer(prompt) if match["label"]}
    if values is None:
        values = {}
    if not isinstance(values, dict) or values.keys() - labels:
        raise ValueError("填写项已变化，请重新打开任务。")
    if labels and schedule is not None:
        raise ValueError("定时执行无法临时填写内容。请单独填写计划内容，或移除手动填写项。")
    for key in labels:
        if not isinstance(values.get(key), str) or not values[key].strip():
            raise ValueError(f"请填写「{key}」。")
        if len(values[key]) > 2000:
            raise ValueError(f"「{key}」最多填写 2000 个字符。")

    def replace(match):
        if match["label"]:
            return values[match["label"]].strip()
        if match["auto"] == "当前日期":
            return datetime.now(schedule_timezone(schedule)).date().isoformat()
        return project_name or "独立聊天"

    return TASK_INPUT.sub(replace, prompt)

TASK_FIELDS = frozenset({"name", "description", "prompt", "skill_names", "execution_mode", "workspace_dir",
                         "schedule", "reusable", "requires_files", "model_id"})
SCHEDULE_FIELDS = frozenset({"enabled", "timezone", "schedule_type", "time_of_day", "weekdays", "day_of_month",
    "interval_minutes", "one_time_at", "run_at", "delay_seconds", "cron_expression", "prompt_mode", "custom_prompt", "delivery", "model_id"})
TRIGGER_FIELDS = frozenset({"timezone", "schedule_type", "time_of_day", "weekdays", "day_of_month",
    "interval_minutes", "one_time_at", "run_at", "delay_seconds", "cron_expression"})


class TaskConflict(ValueError):
    pass


_REFINEMENT = re.compile(r"^(?:请|帮我|这次|以后)*(?:再|增加|加上|加一|补充|改成|改为|换成|去掉|不要|继续|还要|另加)")


def _task_instruction(message, workspace):
    """Suggest a short, editable request, never a copy of the generated answer."""
    from core.skill_from_conversation import sanitize_conversation_messages
    meta = message.get("meta") or {}
    files = meta.get("desktop_attachments") or meta.get("user_added_files") or []
    # Old user messages can contain an expanded file or reference snapshot.
    raw = meta.get("display_content", "" if files or meta.get("conversation_refs") else message.get("content"))
    if not isinstance(raw, str):
        return "", bool(files)
    # Only suggest the introductory instructions. Stop at pasted material
    # rather than copying unstructured rows after a table or code block.
    text = raw.strip()
    for file in files:
        name = file.get("name") if isinstance(file, dict) else os.path.basename(str(file))
        if name:
            text = text.replace(name, "本次提供的文件")
    lines = []
    for row in text.splitlines():
        line = row.strip()
        if not line:
            if lines:
                break
            continue
        if len(lines) >= 12 or len(line) > 500:
            break
        if re.search(r'[\\/\t|<>@]|[A-Za-z0-9_-]{24,}|\.[a-zA-Z]{2,6}(?![a-zA-Z])|^\s*[\[{]|^\x60{3}', line):
            break
        if re.search(r'^[^,，:：]{1,40}[,，:：]\s*[-+￥¥$]?\d|^[^,]+,[^,]+,|\d{7,}', line):
            break
        if lines and not re.match(r'^(?:[-*•]|\d+[.、）)]|请|按|保留|需要|先|再|只|同时|每|对|将|给|提供|排序|输出|列出|汇总|统计|生成|标记|格式|要求|不要|不含|如果)', line):
            break
        _cleaned, findings = sanitize_conversation_messages([{"content": line}], workspace_dir=workspace)
        if findings:
            break
        lines.append(line)
    return "\n".join(lines), bool(files)


def editable_task(value):
    """The UI sends a read model; only explicit editable fields cross the service boundary."""
    task = {key: copy.deepcopy(value[key]) for key in TASK_FIELDS if key in value}
    if isinstance(task.get("schedule"), dict):
        task["schedule"] = {key: value for key, value in task["schedule"].items() if key in SCHEDULE_FIELDS}
    return task


class TaskAutomationService:
    def __init__(self, host):
        self.host, self.config = host, host.config
        self.lock = threading.RLock()

    def tasks_with_models(self):
        # Capture the configured default for previous tasks once. A profile
        # without credentials on first startup has no usable selection yet.
        with self.lock:
            tasks = self.config.get_favorites()
            missing = [item for item in tasks if not item.get("model_id")]
            if missing:
                model_id = self.config.get_selected_model_id()
                profile = self.config.get_model_profile(model_id) if model_id else None
                if profile and profile.get("id") == model_id and (profile.get("api_key") or profile.get("enterprise")):
                    for item in missing:
                        item["model_id"] = model_id
                    self.config.set_favorites(tasks)
                    log.info("automation_models_migrated count=%d", len(missing))
            return tasks

    def _find(self, task_id):
        task = next((item for item in self.tasks_with_models() if item["id"] == task_id), None)
        if task is None:
            raise ValueError("任务不存在，请重新查询任务 ID。")
        return task

    def manager(self):
        return self.host.state.skill_catalog.snapshot().manager

    def project(self, task):
        # Existing favorites retain their saved directory. Validate the same
        # current project root that conversation.create resolves at launch.
        path = task.get("workspace_dir")
        if path and (task.get("reusable") or not os.path.isdir(path)):
            return self.host.sidebar.find_project(path)
        return None

    def from_answer(self, conversation_id, message_id):
        from core.conversation_actions import regeneration_source
        record = self.host.conversations.record(conversation_id)
        meta = record["meta"]
        if meta.get("team_space_required"):
            raise ValueError("团队空间里的内容不能保存为个人做法。")
        messages = self.host.storage.get_messages(conversation_id)
        source = regeneration_source(messages, message_id)
        workspace = meta.get("workspace_dir") or meta.get("workspace_path") or ""
        instruction, files = _task_instruction(source, workspace)
        # Only walk back through consecutive refinements of the same request.
        parts = [instruction]
        before = next(i for i, message in enumerate(messages) if message["id"] == source["id"])
        for row in reversed(messages[:before]):
            if files or len(parts) >= 4 or not _REFINEMENT.match(parts[0]):
                break
            flags = row.get("meta") or {}
            if row.get("role") != "user" or any(flags.get(flag) for flag in ("hidden", "ui_hidden", "context_hidden", "same_turn_guidance")):
                continue
            if "display_content" not in flags:
                break
            base, files = _task_instruction(row, workspace)
            if not base:
                break
            parts.insert(0, base)
        instruction = "\n".join(parts)
        project = self.host.sidebar.find_project(workspace) if workspace and meta.get("workspace_source") != "chat" else None
        if project and (project.get("archived") or project.get("hidden")):
            project = None
        label = re.sub(r"^(?:请|帮我|给我)*(?:(?:根据|使用|用|从)\s*本次提供的文件[，,\s]*)?", "", instruction)
        name = re.split(r"[，,。！？\n]", label, 1)[0][:24]
        log.info("automation_draft_ready session=%s message=%s requires_files=%s", conversation_id, message_id, files)
        return {"name": name, "prompt": instruction, "requires_files": files, "project": project,
                "task_id": meta.get("automation_task_id") or ""}

    def _check_name(self, task):
        # Old tasks could share a name. An answer can only update a specific
        # saved method by id + revision, never overwrite a namesake by inference.
        if not task.get("reusable"):
            return
        from core.sidebar_projects import project_paths
        project = self.project(task)
        paths = project_paths(project) if project else (task["workspace_dir"],)
        scope = {os.path.normcase(path) for path in paths}
        if any(other["id"] != task["id"] and other["name"].casefold() == task["name"].casefold()
               and os.path.normcase(other["workspace_dir"]) in scope for other in self.config.get_favorites()):
            raise TaskConflict("这里已有同名任务。请换个名称，或确认后更新已有的做法。")

    def issues(self, task, manager=None, run_context=None, *, include_delivery=True):
        problems = []
        if task.get("execution_mode") == "workspace":
            project = self.project(task)
            if task.get("reusable") and (not project or project.get("archived") or project.get("hidden")):
                problems.append({"field": "workspace_dir", "reason": "请恢复原项目，或为做法选择其他项目。"})
            elif not os.path.isdir(project["path"] if project else task.get("workspace_dir") or ""):
                problems.append({"field": "workspace_dir", "reason": "工作区不存在，请重新选择。"})
        for name in task.get("skill_names") or []:
            manager = manager or self.manager()
            state = manager.get_skill_readiness(name, run_context)
            if state["issues"]:
                problems.append({"field": "skill_names", "skill_name": name,
                                 "reason": state["message"], "issues": state["issues"]})
        delivery = ((task.get("schedule") or {}).get("delivery") or {}) if include_delivery else {}
        if delivery.get("enabled"):
            from core.favorite_delivery import FavoriteDeliveryService
            binding = FavoriteDeliveryService(self.host.storage).get_binding(delivery.get("binding_id"))
            if not binding or binding.get("status") != "active":
                problems.append({"field": "schedule.delivery", "reason": "消息接收目标尚未绑定或已失效，请在消息设置中完成绑定。"})
        return problems

    def validate(self, task, manager=None, run_context=None, *, include_delivery=True):
        problems = self.issues(task, manager, run_context, include_delivery=include_delivery)
        if problems:
            raise ValueError("；".join((p.get("skill_name", "") + "：" if p.get("skill_name") else "") + p["reason"] for p in problems))

    def check_model(self, model_id):
        from core.desktop_home import selected_profile
        try:
            profile = selected_profile(self.host, model_id)
            if profile.get("enterprise_unavailable"):
                raise ValueError
        except ValueError:
            log.warning("automation_model_unavailable")
            raise ValueError("所选模型不可用，未发送资料。请恢复模型配置或在「编辑任务」中重新选择。") from None

    def describe(self, task, *, include_issues=True):
        result = copy.deepcopy(task)
        result.pop("last_operation_id", None)
        result.pop("last_operation_hash", None)
        if include_issues:
            result["configuration_issues"] = self.issues(task)
        schedule = result.get("schedule")
        if schedule:
            zone = schedule_timezone(schedule)
            timestamp = schedule.get("next_run_at")
            schedule["next_run_iso"] = datetime.fromtimestamp(timestamp, zone).astimezone(zone).isoformat() if timestamp else ""
            schedule["timezone_label"] = schedule.get("timezone") if zone else "本机时区"
        return result

    def list(self, query="", schedule_status="all", *, include_issues=True):
        if schedule_status not in {"all", "enabled", "paused", "none"}:
            raise ValueError("计划筛选应为 all、enabled、paused 或 none。")
        # Startup already migrates model bindings. A read-only home snapshot
        # must not take the scheduler lock while a bound task waits for skills.
        items = self.tasks_with_models() if include_issues else self.config.get_favorites()
        query = str(query).strip().casefold()
        return [self.describe(item, include_issues=include_issues) for item in items if (not query or query in
            " ".join(str(item.get(key) or "") for key in ("name", "description", "prompt")).casefold())
            and (schedule_status == "all" or schedule_status == "none" and not item.get("schedule")
                 or schedule_status == "enabled" and (item.get("schedule") or {}).get("enabled")
                 or schedule_status == "paused" and item.get("schedule") and not item["schedule"].get("enabled"))]

    def get(self, task_id):
        with self.lock:
            task = self._find(task_id)
        return {"item": self.describe(task), "recent_runs": self.history(task_id, limit=5)}

    def versions(self, task_id):
        with self.lock:
            task = self._find(task_id)
            if not task.get("reusable"):
                raise ValueError("请选择已保存的做法。")
            # Ignore a staged snapshot if the corresponding config write failed.
            rows = self.host.store.get_state("method_versions:" + task_id, [])
            return [row for row in rows if row["revision"] < task["revision"]]

    @staticmethod
    def _check_revision(task, expected_revision):
        if isinstance(expected_revision, bool) or not isinstance(expected_revision, int) or expected_revision != task["revision"]:
            raise TaskConflict("任务已变化或缺少版本，请重新读取后合并修改；当前输入尚未保存。")

    def _schedule(self, previous, changes, now):
        if changes is None:
            return None
        if not isinstance(changes, dict) or set(changes) - SCHEDULE_FIELDS:
            raise ValueError("计划包含未知字段或运行状态字段；请只提交可编辑的计划参数。")
        if "enabled" in changes and not isinstance(changes["enabled"], bool):
            raise ValueError("enabled 必须为布尔值。")
        for key in ("interval_minutes", "day_of_month", "delay_seconds", "one_time_at"):
            if key in changes and (isinstance(changes[key], bool) or not isinstance(changes[key], int)):
                raise ValueError(f"{key} 必须为整数。")
        for key, maximum in (("interval_minutes", 1440), ("day_of_month", 31)):
            if key in changes and not 1 <= changes[key] <= maximum:
                raise ValueError(f"{key} 必须在 1 到 {maximum} 之间。")
        for key in ("timezone", "schedule_type", "time_of_day", "cron_expression", "run_at", "prompt_mode", "custom_prompt", "model_id"):
            if key in changes and not isinstance(changes[key], str):
                raise ValueError(f"{key} 必须为文本。")
        delivery = changes.get("delivery")
        if delivery is not None:
            if not isinstance(delivery, dict) or set(delivery) - {"enabled", "binding_id"}:
                raise ValueError("消息交付只接受 enabled 和 binding_id。")
            if "enabled" in delivery and not isinstance(delivery["enabled"], bool):
                raise ValueError("消息交付 enabled 必须为布尔值。")
            if "binding_id" in delivery and not isinstance(delivery["binding_id"], str):
                raise ValueError("消息交付 binding_id 必须为文本。")
        if "weekdays" in changes and (not isinstance(changes["weekdays"], list) or
            any(isinstance(day, bool) or not isinstance(day, int) for day in changes["weekdays"])):
            raise ValueError("weekdays 必须为星期整数列表。")
        result = copy.deepcopy(previous or {})
        changed = any(key in changes and changes[key] != result.get(key) for key in TRIGGER_FIELDS)
        if not previous:
            from tzlocal import get_localzone_name
            result.update(timezone=get_localzone_name(), enabled=False, created_at=now)
        result.update(copy.deepcopy(changes))
        if "delay_seconds" in changes and "run_at" in changes:
            raise ValueError("相对延时和绝对时间只能提供一个。")
        if ("delay_seconds" in changes or "run_at" in changes) and "one_time_at" in changes:
            raise ValueError("单次运行时间只能使用一种表示。")
        if "delay_seconds" in changes:
            delay = changes["delay_seconds"]
            if isinstance(delay, bool) or not isinstance(delay, int) or delay < 1:
                raise ValueError("延时必须是大于零的整数秒数。")
            result["one_time_at"] = now + delay
        if "run_at" in changes:
            instant = datetime.fromisoformat(str(changes["run_at"]).replace("Z", "+00:00"))
            if instant.tzinfo is None:
                raise ValueError("单次运行时间必须包含时区偏移，例如 2026-12-01T09:00:00+08:00。")
            result["one_time_at"] = int(instant.timestamp())
        if "delay_seconds" in changes or "run_at" in changes:
            if result.get("schedule_type") not in {None, "once"}:
                raise ValueError("相对延时或绝对时间仅适用于单次计划。")
            result["schedule_type"] = "once"
        result.pop("run_at", None)
        result.pop("delay_seconds", None)
        kind = result.get("schedule_type")
        if not kind:
            raise ValueError("请选择计划类型。")
        required = {"daily": ["time_of_day"], "weekly": ["time_of_day", "weekdays"],
                    "monthly": ["time_of_day", "day_of_month"], "interval": ["interval_minutes"],
                    "once": ["one_time_at"], "cron": ["cron_expression"]}.get(kind, [])
        if any(result.get(key) in (None, "", []) for key in required):
            raise ValueError("计划缺少必要参数：" + "、".join(required))
        enabling = result.get("enabled") and not (previous or {}).get("enabled")
        if kind == "once" and (changed or enabling or not previous) and int(result.get("one_time_at") or 0) <= now:
            raise ValueError("单次执行时间已过去，请设置未来时间。")
        if changed or enabling or not previous:
            result.pop("next_run_at", None)
            if kind == "interval":
                result["interval_anchor_at"] = now
        result["updated_at"] = now
        return result

    def save(self, task, task_id="", expected_revision=None, *, manager=None, run_context=None, operation_id=""):
        if not isinstance(task, dict) or set(task) - TASK_FIELDS:
            raise ValueError("任务包含未知字段或运行状态字段。")
        for key in ("name", "description", "prompt", "execution_mode", "workspace_dir", "model_id"):
            if key in task and not isinstance(task[key], str):
                raise ValueError(f"{key} 必须为文本。")
        for key in ("reusable", "requires_files"):
            if key in task and not isinstance(task[key], bool):
                raise ValueError(f"{key} 必须为布尔值。")
        if "skill_names" in task and (not isinstance(task["skill_names"], list) or
            any(not isinstance(name, str) or not name.strip() for name in task["skill_names"])):
            raise ValueError("skill_names 必须为非空技能标识组成的列表。")
        with self.lock:
            operation_key = "automation-save:" + operation_id if operation_id else ""
            fingerprint = hashlib.sha256(json.dumps([task, task_id, expected_revision], sort_keys=True, ensure_ascii=False).encode()).hexdigest()
            previous_operation = self.host.store.get_state(operation_key) if operation_key else None
            if previous_operation:
                if previous_operation["fingerprint"] != fingerprint:
                    raise TaskConflict("同一操作标识不能用于不同任务内容。")
                # The desired revision was already committed even if its tool receipt was lost.
                current = self._find(previous_operation["task_id"])
                if current.get("last_operation_id") == operation_id:
                    return self.describe(current)
                raise TaskConflict("该操作的任务已被再次修改，请读取当前版本。")
            generated_id = "fav-" + (uuid.uuid5(uuid.NAMESPACE_URL, "cowork-automation:" + operation_id).hex[:20]
                                      if operation_id else uuid.uuid4().hex[:12])
            candidate_id = task_id or generated_id
            old = next((item for item in self.config.get_favorites() if item["id"] == candidate_id), None)
            if old and operation_id and old.get("last_operation_id") == operation_id:
                if old.get("last_operation_hash") != fingerprint:
                    raise TaskConflict("同一操作标识不能用于不同任务内容。")
                return self.describe(old)
            if task_id and old is None:
                raise ValueError("任务不存在，请重新查询任务 ID。")
            if not task_id and old is not None:
                raise TaskConflict("该创建操作已完成且任务已变化，请重新查询。")
            if old:
                self._check_revision(old, expected_revision)
            now = int(time.time())
            updated = copy.deepcopy(old or {"id": generated_id, "created_at": now})
            updated.update(copy.deepcopy(task))
            if "model_id" in task and not task["model_id"].strip():
                raise ValueError("请选择任务模型。")
            if not updated.get("model_id"):
                updated["model_id"] = (run_context or {}).get("selected_model_id") or self.config.get_selected_model_id()
            if "schedule" in task:
                updated["schedule"] = self._schedule((old or {}).get("schedule"), task["schedule"], now)
            updated.update(updated_at=now, revision=(old or {}).get("revision", 0) + 1,
                           last_operation_id=operation_id, last_operation_hash=fingerprint)
            normalized = normalize_favorite(updated, now_ts=now)
            if old and bool(old.get("reusable")) != bool(normalized.get("reusable")):
                raise ValueError("不能将原任务改为另一种类型，请另存一份。")
            # Pausing/removing a broken plan remains possible without repairing its dependencies first.
            only_disable = bool(old and "schedule" in task and
                all(value == old.get(key) for key, value in task.items() if key != "schedule") and
                (task["schedule"] is None or task["schedule"].get("enabled") is False and
                 all(value == (old.get("schedule") or {}).get(key) for key, value in task["schedule"].items() if key != "enabled")))
            if not only_disable:
                for model in (normalized.get("model_id"), (normalized.get("schedule") or {}).get("model_id")):
                    if model and model not in ((old or {}).get("model_id"), ((old or {}).get("schedule") or {}).get("model_id")):
                        # Offline editing is allowed. A run still requires working credentials.
                        profile = self.config.get_model_profile(model)
                        if not profile or profile.get("id") != model:
                            raise ValueError("所选模型已不存在，请重新选择。")
                self._check_name(normalized)
                schedule = normalized.get("schedule") or {}
                if normalized.get("requires_files") and schedule.get("enabled") and schedule.get("prompt_mode") != "custom":
                    raise ValueError("定时执行无法临时选文件。请单独填写计划内容，注明从哪里获取资料。")
                if schedule.get("enabled"):
                    render_task_prompt(favorite_effective_prompt(normalized), schedule=schedule)
                self.validate(normalized, manager, run_context)
            # Snapshot only the committed method, never the new draft, attachments,
            # workspace or schedule. Repeating an interrupted save is idempotent.
            if old and old.get("reusable") and any(old[k] != normalized[k] for k in ("prompt", "requires_files")):
                versions = self.host.store.get_state("method_versions:" + task_id, [])
                if not versions or versions[0]["revision"] != old["revision"]:
                    prior = {k: old[k] for k in ("revision", "updated_at", "prompt", "requires_files")}
                    self.host.store.put_state("method_versions:" + task_id, [prior, *versions])
            with self.config.batch_save():
                self.config.upsert_favorite(normalized)
            if operation_key:
                self.host.store.put_state(operation_key, {"fingerprint": fingerprint, "task_id": normalized["id"]})
        log.info("automation_saved task=%s revision=%s", normalized["id"], normalized["revision"])
        self.host.publish({"event": "schedule_changed"})
        return self.describe(normalized)

    def set_schedule(self, task_id, expected_revision, action, schedule=None, **context):
        if action not in {"set", "enable", "pause", "remove"}:
            raise ValueError("计划操作应为 set、enable、pause 或 remove。")
        if action != "set" and schedule is not None:
            raise ValueError("只有 set 操作可以提供计划参数。")
        value = schedule if action == "set" else None if action == "remove" else {"enabled": action == "enable"}
        if action == "set" and not isinstance(value, dict):
            raise ValueError("设置计划时必须提供计划参数。")
        return self.save({"schedule": value}, task_id, expected_revision, **context)

    def delete(self, task_id, expected_revision):
        with self.lock, self.config.batch_save():
            task = self._find(task_id)
            self._check_revision(task, expected_revision)
            self.config.set_favorites([item for item in self.config.get_favorites() if item["id"] != task_id])
        log.info("automation_deleted task=%s history=preserved", task_id)
        self.host.publish({"event": "schedule_changed"})
        return {"deleted": True, "task_id": task_id, "history_preserved": True}

    def delivery_states(self, rows):
        from core.favorite_delivery import FavoriteDeliveryService
        return FavoriteDeliveryService(self.host.storage).history_states(rows)

    def history(self, task_id="", limit=20, status_filter="", *, result_filter=None, offset=0):
        if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 200:
            raise ValueError("记录数量必须是 1 到 200 的整数。")
        from core.interaction import interaction_service
        with self.lock:
            rows = self.config.get_favorite_run_history()
        if result_filter not in {None, "all", "issue"}:
            raise ValueError("请选择全部或仅异常。")
        rows = [row for row in rows if not task_id or row["favorite_id"] == task_id]
        states = self.delivery_states(rows)
        if not isinstance(offset, int) or offset < 0:
            raise ValueError("运行记录起始位置无效。")
        result = []
        for row in rows:
            row.update(states.get(row["id"], {}))
            if result_filter is not None:
                row["issue"] = favorite_run_issue(row)
                if result_filter == "issue" and not row["issue"]:
                    continue
            if status_filter and row["status"] != status_filter:
                continue
            if offset:
                offset -= 1
                continue
            if row["status"] == "running":
                pending = interaction_service.get_pending_request(row["session_id"])
                if pending:
                    row["waiting_for_input"] = True
            result.append(row)
            if len(result) >= limit:
                break
        return result

    def run(self, task_id, source="task", *, scheduled_at=0, operation_id="", manager=None, run_context=None, inputs=None):
        return self.host.scheduler.run(task_id, scheduled_at, source=source, operation_id=operation_id,
                                       manager=manager, run_context=run_context, inputs=inputs)
