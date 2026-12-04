import json
import copy
import itertools
import logging


def align_source_fragments(content, fragments):
    """Return contiguous source ranges and the undisplayed suffix, or None.

    Callers establish message identity before calling. Prefer exact raw text;
    legacy fragments may differ only in boundary whitespace. Never search past
    a non-whitespace character or normalize characters inside a fragment.
    """
    content = str(content or "")
    fragments = [str(fragment or "") for fragment in fragments]
    exact = content.startswith("".join(fragments))
    ranges, offset = [], 0
    for fragment in fragments:
        start = offset
        if exact or content.startswith(fragment, offset):
            offset += len(fragment)
        elif fragment.strip():
            while offset < len(content) and content[offset].isspace():
                offset += 1
            core = fragment.strip()
            if not content.startswith(core, offset):
                return None
            offset += len(core)
            trailing = fragment[len(fragment.rstrip()):]
            if trailing and content.startswith(trailing, offset):
                offset += len(trailing)
            # Unproven trailing whitespace belongs to the next range/suffix;
            # consuming it here can discard the next live stage's indentation.
        # Empty legacy anchors carry identity, not evidence of source coverage.
        ranges.append((start, offset))
    return ranges, content[offset:]


def tool_preview(message):
    """Keep long tool output in its detail view while retaining inline status and artifact fields."""
    if message.get("role") != "tool":
        return message
    def clip(value, head=False):
        if isinstance(value, str) and len(value) > 8192:
            return value[:8192] if head else value[-8192:]
        return value

    def preview_result(value, head=False):
        if not isinstance(value, dict):
            return clip(value, head)
        result = value.copy()
        for key in ("output", "stdout", "stderr", "content", "text", "result", "output_preview"):
            if key in result:
                result[key] = clip(result[key], head)
        if isinstance(result.get("content_parts"), list):
            result["content_parts"] = [dict(part, text=clip(part["text"], head))
                if isinstance(part, dict) and "text" in part else part for part in result["content_parts"]]
        return result

    body = preview_result(message)
    for field in ("reasoning", "reasoning_content"):
        if field in body:
            body[field] = clip(body[field])
    if "result_obj" in body:
        obj = body["result_obj"] = preview_result(body["result_obj"])
        if isinstance(obj, dict) and isinstance(obj.get("results"), list):
            obj["results"] = [dict(row, result=preview_result(row["result"], head=True))
                if isinstance(row, dict) and "result" in row else row for row in obj["results"]]
    return body


def project_visible_messages(messages, *, start=0, end=None, timeline_events=(), completion_records=()):
    """Join provider rounds onto display anchors, without changing the ledger.

    Range arguments address ORIGINAL ledger rows, not the shorter projection.
    This keeps lazy history paging stable when late tool results move to anchors.
    Identity lookup is bounded by ordinary user messages; guidance is a display
    boundary inside that turn, not a new provider conversation.
    """
    if not isinstance(messages, (list, tuple)):
        messages = list(messages or [])
    start, end, _ = slice(start, end).indices(len(messages))
    if start >= end:
        return []

    def starts_scope(message):
        return (
            isinstance(message, dict)
            and message.get("role") == "user"
            and not _is_hidden_context_message(message)
            and not is_same_turn_guidance_message(message)
        )

    # Project complete scopes so sources and late results outside the requested
    # span can still join its anchors, without traversing unrelated turns.
    scope_start = start
    while scope_start > 0 and not starts_scope(messages[scope_start]):
        scope_start -= 1
    scope_end = end
    while scope_end < len(messages) and not starts_scope(messages[scope_end]):
        scope_end += 1
    completion_sources = messages
    messages = messages[scope_start:scope_end]
    # Display projections only. Never mutate provider/native replay history.
    messages = [
        {**message, "content": message["meta"]["security_display_content"]}
        if isinstance(message, dict) and message.get("role") == "assistant"
        and isinstance(message.get("meta"), dict) and "security_display_content" in message["meta"]
        else message for message in messages
    ]
    # Completion events update display copies of the original tool cards only.
    # The provider ledger retains its immutable running acknowledgement.
    completed_tasks = {}
    interrupted_tools = {
        str(event.get("tool_call_id")): event for event in timeline_events
        if isinstance(event, dict) and event.get("tool_call_id")
        and event.get("status") in {"interrupted", "cancelled", "failed", "stopped"}
    }
    for message in itertools.chain(completion_sources, completion_records):
        if not isinstance(message, dict):
            continue
        meta = message.get("meta") or {}
        result = message.get("result_obj") or {}
        if meta.get("kind") == "tool_completion":
            completed_tasks[meta.get("task_id")] = (message.get("result_obj"), meta,
                                                     meta.get("result_text", ""))
        elif (isinstance(result, dict) and result.get("background_tool") is True
              and result.get("status") == "completed"):
            value = result.get("result")
            completed_tasks[result.get("task_id")] = (value, {}, "")
    for index, message in enumerate(messages):
        result = message.get("result_obj") if isinstance(message, dict) else None
        if not isinstance(result, dict) or result.get("background_tool") is not True:
            continue
        completion = completed_tasks.get(result.get("task_id"))
        if completion is None and str(message.get("tool_call_id")) in interrupted_tools:
            value = {"status": "unknown", "content": "工具执行已中断，结果尚未确认；请先只读核实。"}
            completion = (value, {}, "")
        if result.get("status") not in {"running", "queued"} or completion is None:
            continue
        value, completion_meta, text = completion
        projected_message = copy.deepcopy(message)
        projected_message["result_obj"] = value if isinstance(value, dict) else None
        projected_message["content"] = text or (json.dumps(value, ensure_ascii=False, default=str)
                                                if isinstance(value, dict) else str(value))
        projected_message["meta"] = {**(message.get("meta") or {}),
                                     **{key: completion_meta[key] for key in ("start_time", "end_time", "duration")
                                        if key in completion_meta}}
        messages[index] = projected_message
    start -= scope_start
    end -= scope_start
    slots = [[message] for message in messages]
    fragments = {}
    scopes = []
    scope = -1
    for index, message in enumerate(messages):
        if isinstance(message, dict):
            if starts_scope(message):
                scope = index
            meta = message.get("meta") or {}
            source = str(meta.get("ui_source_message_id") or "")
            if source and meta.get("ui_visible_fragment"):
                fragments.setdefault((scope, source), []).append(index)
        scopes.append(scope)

    tool_anchors = {}
    for index, message in enumerate(messages):
        if not isinstance(message, dict) or message.get("role") != "assistant":
            continue
        if (message.get("meta") or {}).get("ui_visible_fragment"):
            continue
        source = str(message.get("id") or "")
        anchors = fragments.get((scopes[index], source), [])
        if not anchors:
            continue
        content = str(message.get("content") or "")
        aligned = align_source_fragments(content, [messages[i].get("content") for i in anchors])
        if aligned is None:
            logging.getLogger(__name__).warning(
                "history_projection_source_conflict source_id=%s ledger_index=%s anchors=%s",
                source, index + scope_start, [anchor + scope_start for anchor in anchors],
            )
            continue  # Preserve both records when the identity/content contract fails.
        ranges, remainder = aligned
        for anchor, (begin, finish) in zip(anchors, ranges):
            slots[anchor][0] = copy.deepcopy(slots[anchor][0])
            slots[anchor][0]["content"] = content[begin:finish]
        first = slots[anchors[0]][0]
        last = slots[anchors[-1]][0]
        last["content"] = str(last.get("content") or "") + remainder
        # Each fragment retains its own text and original stage/group identity.
        for anchor in anchors:
            fragment = slots[anchor][0]
            fragment["content_parts"] = [
                {"type": "text", "text": str(fragment.get("content") or "")}
            ] + [part for part in fragment.get("content_parts") or []
                 if isinstance(part, dict) and part.get("type") != "text"]
        for part in message.get("content_parts") or []:
            if isinstance(part, dict) and part.get("type") != "text" and part not in last["content_parts"]:
                last["content_parts"].append(copy.deepcopy(part))
        if message.get("reasoning_content") or message.get("reasoning"):
            first["reasoning_content"] = message.get("reasoning_content") or message.get("reasoning")
        calls = message.get("tool_calls") or []
        if calls:
            last["tool_calls"] = copy.deepcopy(calls)
            last.setdefault("meta", {})["ui_reply_kind"] = "stage"
        for call in calls:
            if isinstance(call, dict) and call.get("id"):
                tool_anchors[(scopes[index], str(call["id"]))] = anchors[-1]
        slots[index] = []

    for index, message in enumerate(messages):
        if not isinstance(message, dict) or message.get("role") != "tool":
            continue
        anchor = tool_anchors.get((scopes[index], str(message.get("tool_call_id") or "")))
        if anchor is not None:
            slots[anchor].append(message)
            slots[index] = []

    # Records written before empty stages became anchors may contain tool-only
    # rounds. Place those by their explicit group and canonical round order,
    # never by text equality or by counting UI stages.
    group_anchors = {}
    for anchors in fragments.values():
        for anchor in anchors:
            meta = messages[anchor].get("meta") or {}
            group = str(meta.get("ui_turn_group_id") or "")
            if group:
                group_anchors.setdefault((scopes[anchor], group), []).append(anchor)
    results = {}
    for index, message in enumerate(messages):
        if isinstance(message, dict) and message.get("role") == "tool":
            results.setdefault((scopes[index], str(message.get("tool_call_id") or "")), []).append(index)
    before = {}
    after = {}
    next_linked = {}
    following_anchors = {}
    for index in range(len(messages) - 1, -1, -1):
        message = messages[index]
        if not isinstance(message, dict) or message.get("role") != "assistant":
            continue
        meta = message.get("meta") or {}
        group_key = (scopes[index], str(meta.get("ui_turn_group_id") or ""))
        next_linked[index] = following_anchors.get(group_key)
        linked = fragments.get((scopes[index], str(message.get("id") or "")), [])
        for anchor in reversed(linked):
            group = str((messages[anchor].get("meta") or {}).get("ui_turn_group_id") or "")
            if group:
                following_anchors[(scopes[index], group)] = anchor
    for index, message in enumerate(messages):
        if not isinstance(message, dict) or message.get("role") != "assistant" or not slots[index]:
            continue
        meta = message.get("meta") or {}
        if meta.get("ui_visible_fragment") or (scopes[index], str(message.get("id") or "")) in fragments:
            continue
        group = str(meta.get("ui_turn_group_id") or "")
        anchors = group_anchors.get((scopes[index], group), [])
        if not anchors:
            continue
        next_anchor = next_linked.get(index)
        target = next_anchor if next_anchor is not None else max(anchors)
        bundle = [message]
        for call in message.get("tool_calls") or []:
            if not isinstance(call, dict):
                continue
            for result_index in results.get((scopes[index], str(call.get("id") or "")), []):
                bundle.extend(slots[result_index])
                slots[result_index] = []
        (before if next_anchor is not None else after).setdefault(target, []).extend(bundle)
        slots[index] = []
    for anchor in set(before) | set(after):
        slots[anchor] = before.get(anchor, []) + slots[anchor] + after.get(anchor, [])
    _restore_projected_thinking(slots, timeline_events)
    # Preserve ledger offsets until after projection/paging. Internal user-role
    # context is neither a conversational boundary nor a visible user question.
    projected = [message for slot in slots[start:end] for message in slot]
    visible = [message for message in projected if not _is_hidden_context_message(message)]
    logging.getLogger(__name__).debug(
        "history_projection_completed start=%s end=%s visible_count=%s hidden_count=%s",
        start + scope_start, end + scope_start, len(visible), len(projected) - len(visible),
    )
    return visible


def _restore_projected_thinking(slots, timeline_events):
    """Fill UI-only copies before paging, so each stage gets reasoning once."""
    if not timeline_events:
        return
    targets = {}
    existing = set()
    existing_sources = set()
    for slot in slots:
        for index, message in enumerate(slot):
            if not isinstance(message, dict) or message.get("role") != "assistant":
                continue
            meta = message.get("meta") or {}
            key = (
                str(meta.get("ui_turn_id") or meta.get("turn_id") or ""),
                str(meta.get("ui_turn_group_id") or ""),
                str(meta.get("ui_stage_id") or ""),
            )
            if not all(key):
                continue
            source = str((
                meta.get("ui_source_message_id")
                if meta.get("ui_visible_fragment") else message.get("id")
            ) or "")
            source_key = (key[0], source)
            targets.setdefault(key, (slot, index, source_key))
            if message.get("reasoning_content") or message.get("reasoning"):
                existing.add(key)
                if source:
                    existing_sources.add(source_key)
    targets = {
        key: target for key, target in targets.items()
        if key not in existing and target[2] not in existing_sources
    }
    if not targets:
        return
    thinking = {}
    for event in timeline_events:
        if not isinstance(event, dict) or event.get("kind") != "thinking":
            continue
        key = tuple(str(event.get(field) or "") for field in ("turn_id", "group_id", "stage_id"))
        if key in targets and str(event.get("text") or "").strip():
            thinking.setdefault(key, []).append(event)
    for key, events in thinking.items():
        reasoning = "".join(
            str(event.get("text") or "")
            for event in sorted(events, key=lambda item: int(item.get("sequence") or 0))
        )
        slot, index, _ = targets[key]
        message = dict(slot[index])
        message["reasoning_content"] = reasoning
        slot[index] = message
        logging.getLogger(__name__).debug(
            "history_projection_thinking_restored message_id=%s turn_id=%s group_id=%s stage_id=%s reasoning_len=%s",
            message.get("id"), *key, len(reasoning),
        )


def _join_segments(segments):
    cleaned = []
    for segment in segments or []:
        text = str(segment or "")
        if not text:
            continue
        cleaned.append(text)
    return "\n\n".join(cleaned).strip()


def _normalize_tool_args(arguments):
    if isinstance(arguments, str):
        try:
            return json.loads(arguments)
        except json.JSONDecodeError:
            return arguments
    return arguments


def _is_hidden_context_message(message):
    if not isinstance(message, dict):
        return False
    meta = message.get("meta") if isinstance(message.get("meta"), dict) else {}
    return (
        bool(meta.get("hidden"))
        and meta.get("kind") in {
            "runtime_context",
            "runtime_context_update",
            "runtime_instruction",
            "tool_completion",
            "skill_context",
            "skill_context_update",
            "skill_state_update",
        }
    ) or bool(meta.get("embedded_agent_result")) or is_legacy_skill_change_notice_message(message)


def is_legacy_skill_change_notice_message(message):
    if not isinstance(message, dict):
        return False
    meta = message.get("meta") if isinstance(message.get("meta"), dict) else {}
    return bool(meta.get("ui_only")) and (
        isinstance(meta.get("skill_change"), dict)
        or bool(str(meta.get("skill_change_event_id") or "").strip())
    )


def is_same_turn_guidance_message(message):
    if not isinstance(message, dict):
        return False
    meta = message.get("meta") if isinstance(message.get("meta"), dict) else {}
    return bool(meta.get("same_turn_guidance"))


def is_ppt_agent_internal_stage_message(message):
    if not isinstance(message, dict):
        return False
    meta = message.get("meta") if isinstance(message.get("meta"), dict) else {}
    return bool(str(meta.get("ppt_agent_internal_stage") or "").strip()) and bool(
        str(meta.get("ppt_task_id") or "").strip()
    )


OFFICE_WORKFLOW_MODES = {"office_html_first", "office_file_conversion"}


def _is_office_draft_request(message):
    if not isinstance(message, dict):
        return False
    meta = message.get("meta") if isinstance(message.get("meta"), dict) else {}
    return meta.get("workflow_mode") in OFFICE_WORKFLOW_MODES


def _new_assistant_group():
    return {
        "messages": [],
        "reasoning_segments": [],
        "content_segments": [],
        "content_parts": [],
        "tool_order": [],
        "tools_by_id": {},
    }


def _ensure_tool_entry(group, tool_call_id, fallback_name="unknown_tool", fallback_args=None):
    tool_call_id = tool_call_id or f"tool-{len(group['tool_order'])}"
    if tool_call_id in group["tools_by_id"]:
        return group["tools_by_id"][tool_call_id]
    tool_entry = {
        "id": tool_call_id,
        "name": fallback_name,
        "args": fallback_args if fallback_args is not None else {},
        "result": "",
        "result_obj": None,
        "meta": {},
    }
    group["tool_order"].append(tool_call_id)
    group["tools_by_id"][tool_call_id] = tool_entry
    return tool_entry


def _finalize_assistant_group(group):
    if not group:
        return None
    tool_calls = [group["tools_by_id"][tool_id] for tool_id in group["tool_order"]]
    content = _join_segments(group["content_segments"])
    reasoning = "".join(str(item or "") for item in group["reasoning_segments"]).strip()
    content_parts = list(group["content_parts"])
    source_messages = list(group["messages"])
    if not (content or reasoning or tool_calls or source_messages):
        return None
    return {
        "type": "assistant",
        "content": content,
        "reasoning": reasoning,
        "content_parts": content_parts,
        "tool_calls": tool_calls,
        "messages": source_messages,
    }


def build_conversation_render_items(messages):
    messages = [message for message in project_visible_messages(messages) if isinstance(message, dict)]
    items = []
    assistant_group = None

    def flush_group():
        nonlocal assistant_group
        item = _finalize_assistant_group(assistant_group)
        if item:
            items.append(item)
        assistant_group = None

    for raw_message in messages or []:
        role = raw_message.get("role") or ""
        internal_ppt_stage = is_ppt_agent_internal_stage_message(raw_message)
        if role == "user":
            if internal_ppt_stage:
                continue
            if is_same_turn_guidance_message(raw_message):
                flush_group()
                items.append({"type": "guidance", "message": raw_message})
                continue
            flush_group()
            items.append({"type": "user", "message": raw_message})
            continue
        if role == "assistant":
            if assistant_group is None:
                assistant_group = _new_assistant_group()
            assistant_group["messages"].append(raw_message)
            reasoning = raw_message.get("reasoning_content") or raw_message.get("reasoning")
            if reasoning:
                assistant_group["reasoning_segments"].append(reasoning)
            content = "" if internal_ppt_stage else raw_message.get("content") or ""
            if content:
                assistant_group["content_segments"].append(content)
            content_parts = raw_message.get("content_parts")
            if isinstance(content_parts, list):
                assistant_group["content_parts"].extend(content_parts)
            for tool_call in raw_message.get("tool_calls") or []:
                if not isinstance(tool_call, dict):
                    continue
                function = tool_call.get("function") if isinstance(tool_call.get("function"), dict) else {}
                arguments = _normalize_tool_args(function.get("arguments"))
                tool_entry = _ensure_tool_entry(
                    assistant_group,
                    tool_call.get("id"),
                    fallback_name=function.get("name") or "unknown_tool",
                    fallback_args=arguments,
                )
                tool_entry["name"] = function.get("name") or tool_entry["name"]
                if function.get("arguments") is not None:
                    tool_entry["args"] = arguments
            continue
        if role == "tool":
            if assistant_group is None:
                assistant_group = _new_assistant_group()
            assistant_group["messages"].append(raw_message)
            tool_call_id = raw_message.get("tool_call_id")
            tool_entry = _ensure_tool_entry(assistant_group, tool_call_id)
            tool_entry["result"] = raw_message.get("content") or ""
            if raw_message.get("result_obj") is not None:
                tool_entry["result_obj"] = raw_message["result_obj"]
            meta = raw_message.get("meta")
            if isinstance(meta, dict) and meta:
                tool_entry["meta"] = meta
            continue
        flush_group()
        items.append({"type": role or "message", "message": raw_message})

    flush_group()
    return items


def build_conversation_render_spans(messages):
    spans = []
    group_start = None
    office_group_start = None

    def flush_group(end_index):
        nonlocal group_start
        if group_start is None:
            return
        spans.append({"start": group_start, "end": end_index})
        group_start = None

    def flush_office_group(end_index):
        nonlocal office_group_start, group_start
        if office_group_start is None:
            return False
        flush_group(end_index)
        spans.append({"start": office_group_start, "end": end_index})
        office_group_start = None
        return True

    for index, raw_message in enumerate(messages or []):
        if not isinstance(raw_message, dict):
            continue
        if _is_hidden_context_message(raw_message):
            continue
        role = raw_message.get("role") or ""
        if role == "user":
            if is_ppt_agent_internal_stage_message(raw_message):
                continue
            if is_same_turn_guidance_message(raw_message):
                if office_group_start is not None:
                    continue
                if group_start is None:
                    group_start = index
                continue
            flush_office_group(index)
            flush_group(index)
            if _is_office_draft_request(raw_message):
                office_group_start = index
                continue
            spans.append({"start": index, "end": index + 1})
            continue
        if office_group_start is not None:
            continue
        if group_start is None:
            group_start = index

    if office_group_start is not None:
        flush_office_group(len(messages or []))
    flush_group(len(messages or []))
    return spans
