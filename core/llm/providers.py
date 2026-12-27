from abc import ABC, abstractmethod
import base64
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import logging
import mimetypes
import os
import json
import time
import httpx
from urllib.parse import urlparse
from .deepseek import (
    DEFAULT_DEEPSEEK_REASONING_EFFORT,
    DEFAULT_DEEPSEEK_THINKING_ENABLED,
    DEEPSEEK_RESPONSES_REPLAY_INPUT_KEY,
    build_deepseek_request_options,
    is_deepseek_request,
    is_official_deepseek_api,
    normalize_reasoning_effort,
)
from .responses_replay import RESPONSES_REPLAY_INPUT_KEY
from .chat_completions_stream import iter_chat_completions_events
from core.conversation_integrity import ensure_tool_call_sequence
from core.tool_images import build_responses_tool_output, build_chat_tool_image_message, build_messages_tool_output
from core.data_security import SecurityError, guard as security_guard, protected_stream, project_provider_request
from core.request_snapshot import capture_provider_request

log = logging.getLogger(__name__)

API_PROTOCOL_CHAT_COMPLETIONS = "chat_completions"
API_PROTOCOL_RESPONSES = "responses"
SUPPORTED_OPENAI_API_PROTOCOLS = (
    API_PROTOCOL_CHAT_COMPLETIONS,
    API_PROTOCOL_RESPONSES,
)
GPT_5_6_CONTEXT_WINDOW_TOKENS = 1_050_000
DEEPSEEK_RESPONSES_REPLAY_ITEM_TYPES = {
    "reasoning",
    "message",
    "function_call",
    "web_search_call",
    "image_generation_call",
}
TRANSIENT_PROVIDER_ERROR_MARKERS = (
    "network_error",
    "network error",
    "stream_read_error",
    "fetch failed",
    "temporary failure in name resolution",
    "name resolution",
    "connection refused",
    "concurrency limit exceeded",
    "upstream request failed",
    "upstream unavailable",
    "stream ended without",
    "temporarily unavailable",
    "service unavailable",
    "server overloaded",
    "our servers are currently overloaded",
    "too many requests",
    "rate limit",
    "request timeout",
    "timed out",
    "connection reset",
    "connection aborted",
    "connection closed",
    "connection error",
    "remote protocol error",
    "incomplete chunked read",
    "peer closed connection without sending complete message body",
    "server disconnected",
    "ssl error",
    "bad gateway",
    "gateway timeout",
    "http 429",
    "status code: 429",
    "status code: 502",
    "status code: 503",
    "status code: 504",
    "status code: 500",
    "http 500",
)
MODEL_API_TRANSIENT_MAX_RETRIES = 5
MODEL_API_RETRY_BASE_DELAY_SECONDS = 0.5
MODEL_API_RETRY_MAX_DELAY_SECONDS = 8.0
MODEL_API_RETRY_AFTER_MAX_SECONDS = 30.0
MODEL_API_STREAM_IDLE_TIMEOUT_SECONDS = 60.0
# DeepSeek may queue inference for 10 minutes. Leave a transport margin;
# this is a read-idle timeout, not a deadline for the whole generation.
DEEPSEEK_API_READ_TIMEOUT_SECONDS = 660.0
SEMANTIC_PROVIDER_CHUNK_TYPES = {
    "reasoning",
    "content",
    "content_snapshot",
    "tool_call",
    "response_items",
    "server_tool_status",
    "output_image",
}
RESPONSES_WEB_SEARCH_TOOL_TYPES = {
    "web_search",
    "web_search_2025_08_26",
}


class ProviderStreamError(RuntimeError):
    """Error reported as a provider stream chunk before a valid terminal."""


def _deepseek_keep_alive_timeout(base_url, timeout):
    if not is_official_deepseek_api(base_url):
        return timeout
    adjusted = httpx.Timeout(timeout)
    if adjusted.read is not None:
        adjusted.read = max(adjusted.read, DEEPSEEK_API_READ_TIMEOUT_SECONDS)
    # SDKs already ignore SSE comments and accept leading JSON whitespace.
    # Each received network chunk resets the read wait, including keep-alives.
    return adjusted


def _exception_status_code(error):
    for value in (
        getattr(error, "status_code", None),
        getattr(getattr(error, "response", None), "status_code", None),
    ):
        try:
            if value is not None:
                return int(value)
        except (TypeError, ValueError):
            continue
    return None


def is_transient_model_api_error(error):
    """Return whether an API transport/upstream failure is safe to retry."""

    from core.enterprise_client import EnterpriseError
    from core.team_space_storage import TeamSpaceError
    if isinstance(error, (TeamSpaceError, EnterpriseError, SecurityError)):
        # Account changes and loss of authorization require the user to resume.
        return False

    status_code = _exception_status_code(error)
    if status_code in {408, 425, 429} or (
        status_code is not None and 500 <= status_code <= 599
    ):
        return True
    if isinstance(
        error,
        (TimeoutError, ConnectionError, httpx.TimeoutException, httpx.NetworkError,
         httpx.RemoteProtocolError),
    ):
        return True
    text = str(error or "").strip().lower()
    if text and any(marker in text for marker in TRANSIENT_PROVIDER_ERROR_MARKERS):
        return True
    cause = getattr(error, "__cause__", None) or getattr(error, "__context__", None)
    return bool(cause is not None and cause is not error and is_transient_model_api_error(cause))


def _capture_projected_request(params, protocol, context):
    if (context or {}).get("security_run") is not None:
        # A gateway version conflict must not queue the rejected body for audit.
        context["pending_capture"] = (params, protocol)
    else:
        capture_provider_request(params, protocol, context)


def _guard_provider_request(provider):
    from core.team_spaces import guard_space_request
    guard_space_request(provider)
    guard = getattr(provider, "enterprise_capability_guard", None)
    if guard is not None:
        guard()


def _retry_after_seconds(error):
    headers = getattr(error, "headers", None)
    response = getattr(error, "response", None)
    if headers is None and response is not None:
        headers = getattr(response, "headers", None)
    raw = None
    if headers is not None:
        try:
            raw = headers.get("retry-after") or headers.get("Retry-After")
        except Exception:
            raw = None
    if raw is None:
        return None
    try:
        seconds = float(str(raw).strip())
    except (TypeError, ValueError):
        try:
            retry_at = parsedate_to_datetime(str(raw).strip())
            if retry_at.tzinfo is None:
                retry_at = retry_at.replace(tzinfo=timezone.utc)
            seconds = (retry_at - datetime.now(timezone.utc)).total_seconds()
        except (TypeError, ValueError, OverflowError):
            return None
    return max(0.0, min(float(seconds), MODEL_API_RETRY_AFTER_MAX_SECONDS))


def _retry_cancelled(request_context):
    callback = (request_context or {}).get("abort_check")
    if not callable(callback):
        return False
    return bool(callback())


def _wait_before_model_retry(delay_seconds, request_context):
    deadline = time.monotonic() + max(0.0, float(delay_seconds or 0.0))
    while True:
        if _retry_cancelled(request_context):
            return False
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return True
        time.sleep(min(remaining, 0.1))


def _close_provider_stream(stream):
    close = getattr(stream, "close", None)
    if not callable(close):
        return False
    close()
    return True


def _register_provider_stream(request_context, stream):
    callback = (request_context or {}).get("register_stream")
    if not callable(callback):
        return True
    accepted = callback(stream)
    if accepted is False:
        if not _close_provider_stream(stream):
            raise RuntimeError("Provider stream cannot be cancelled safely: close() is unavailable.")
        return False
    return True


def _release_provider_stream(request_context, stream):
    callback = (request_context or {}).get("release_stream")
    if callable(callback):
        callback(stream)


def _iter_registered_provider_stream(request_context, stream):
    try:
        yield from stream
    finally:
        try:
            _close_provider_stream(stream)
        finally:
            _release_provider_stream(request_context, stream)


def retry_model_api_stream(stream_factory, request_context=None):
    """Stream provider output immediately and retry only before semantic output.

    Once content, reasoning, tool-call state, replay state, or a server-tool
    status has been published, replaying the request could duplicate visible
    text or side effects.  Fail that attempt explicitly instead of reconnecting.
    """

    context = request_context if isinstance(request_context, dict) else {}
    max_retries = context.get("max_retries", MODEL_API_TRANSIENT_MAX_RETRIES)
    for attempt_index in range(max_retries + 1):
        if _retry_cancelled(context):
            return
        emitted_semantic_output = False
        completed_terminal_seen = False
        failed_terminal_chunks = []
        reported_error = None
        try:
            for chunk in stream_factory(attempt_index):
                if not isinstance(chunk, dict):
                    continue
                chunk_type = str(chunk.get("type") or "")
                if chunk_type == "error":
                    reported_error = ProviderStreamError(
                        str(chunk.get("content") or "Unknown provider stream error")
                    )
                    reported_error.error_type = str(chunk.get("error_type") or "ProviderStreamError")
                    break
                if chunk_type in SEMANTIC_PROVIDER_CHUNK_TYPES:
                    emitted_semantic_output = True
                if (
                    chunk_type == "provider_terminal"
                    and str(chunk.get("status") or "") == "completed"
                ):
                    completed_terminal_seen = True
                if (
                    chunk_type == "provider_terminal"
                    and str(chunk.get("status") or "") != "completed"
                    and not emitted_semantic_output
                ):
                    failed_terminal_chunks.append(chunk)
                    continue
                yield chunk
            if reported_error is not None:
                raise reported_error
            if failed_terminal_chunks:
                for chunk in failed_terminal_chunks:
                    yield chunk
            return
        except Exception as exc:
            if _retry_cancelled(context):
                return
            can_retry = bool(
                attempt_index < max_retries
                and (context.get("tools_disabled") or not emitted_semantic_output)
                and not completed_terminal_seen
                and is_transient_model_api_error(exc)
            )
            if not can_retry:
                for chunk in failed_terminal_chunks:
                    yield chunk
                failure = {"type": "error", "content": str(exc),
                           "error_type": getattr(exc, "error_type", type(exc).__name__)}
                if "max_retries" in context:
                    failure["status_code"] = _exception_status_code(exc)
                yield failure
                return
            retry_number = attempt_index + 1
            retry_after = _retry_after_seconds(exc)
            delay_seconds = (
                retry_after
                if retry_after is not None
                else min(
                    MODEL_API_RETRY_BASE_DELAY_SECONDS * (2 ** attempt_index),
                    MODEL_API_RETRY_MAX_DELAY_SECONDS,
                )
            )
            yield {
                "type": "provider_retry",
                "attempt": retry_number,
                "request_attempt": attempt_index + 1,
                "next_request_attempt": attempt_index + 2,
                "max_request_attempts": max_retries + 1,
                "max_retries": max_retries,
                "reason": str(exc),
                "delay_seconds": delay_seconds,
            }
            if not _wait_before_model_retry(delay_seconds, context):
                return


def normalize_openai_api_protocol(value):
    protocol = str(value or "").strip().lower().replace("-", "_")
    aliases = {
        "chat": API_PROTOCOL_CHAT_COMPLETIONS,
        "chat_completion": API_PROTOCOL_CHAT_COMPLETIONS,
        "chat_completions": API_PROTOCOL_CHAT_COMPLETIONS,
        "response": API_PROTOCOL_RESPONSES,
        "responses": API_PROTOCOL_RESPONSES,
    }
    return aliases.get(protocol, API_PROTOCOL_CHAT_COMPLETIONS)


def is_gpt_5_6_model(model_name):
    name = str(model_name or "").strip().lower()
    return name == "gpt-5.6" or name.startswith("gpt-5.6-")

class LLMProvider(ABC):
    provider_name = ""
    model_name = ""
    base_url = ""
    api_protocol = ""
    supports_vision = False
    requires_responses_replay = False
    requires_deepseek_responses_replay = False
    enterprise_replay_scope = ""
    client = None
    data_security_run = None

    def close(self):
        """Release provider resources; stateless implementations need no cleanup."""

    @abstractmethod
    def chat_stream(self, messages, tools=None, prompt_cache_key=None, request_context=None):
        """
        Yields chunks of response.
        Each chunk should be a dict with:
        - type: 'content' | 'reasoning' | 'tool_call' | 'usage' | 'error'
          | 'response_items' | 'server_tool_status' | 'provider_request'
          | 'provider_terminal'
        - content: str (for content/reasoning)
        - tool_call: dict (for tool_call, partial or complete)
        `response_items` carries provider output items needed for stateless replay;
        `server_tool_status` reports provider-executed tools without local execution.
        """
        pass

    def test_connection(self, timeout=20):
        raise NotImplementedError("当前模型服务未实现连接测试。")


SUPPORTED_VISION_MIME_TYPES = {
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/gif",
}

MAX_INLINE_FILE_BYTES = 128 * 1024
TEXT_ATTACHMENT_MIME_PREFIXES = ("text/",)
TEXT_ATTACHMENT_MIME_TYPES = {
    "application/json",
    "application/javascript",
    "application/xml",
    "application/x-yaml",
}
TEXT_ATTACHMENT_EXTENSIONS = {
    ".bat",
    ".cmd",
    ".conf",
    ".config",
    ".csv",
    ".ini",
    ".js",
    ".json",
    ".log",
    ".md",
    ".py",
    ".rs",
    ".sh",
    ".toml",
    ".ts",
    ".txt",
    ".xml",
    ".yaml",
    ".yml",
}


def _guess_image_mime_type(path):
    guessed, _encoding = mimetypes.guess_type(path)
    guessed = str(guessed or "").strip().lower()
    return guessed if guessed in SUPPORTED_VISION_MIME_TYPES else ""


def _build_data_url_from_path(path):
    mime_type = _guess_image_mime_type(path)
    if not mime_type or not os.path.isfile(path):
        return None
    with open(path, "rb") as handle:
        encoded = base64.b64encode(handle.read()).decode("ascii")
    return f"data:{mime_type};base64,{encoded}"


def _is_text_attachment(path):
    guessed, _encoding = mimetypes.guess_type(path)
    guessed = str(guessed or "").strip().lower()
    if guessed.startswith(TEXT_ATTACHMENT_MIME_PREFIXES) or guessed in TEXT_ATTACHMENT_MIME_TYPES:
        return True
    return os.path.splitext(str(path or ""))[1].lower() in TEXT_ATTACHMENT_EXTENSIONS


def _attachment_display_name(part, path):
    name = str(part.get("name") or "").strip() if isinstance(part, dict) else ""
    return name or os.path.basename(path) or path


def _build_file_attachment_text(part):
    path = str(part.get("path") or "").strip()
    name = _attachment_display_name(part, path)
    if not path:
        return f"[Attached file: {name}]\nError: missing local file path."
    if not os.path.isfile(path):
        return f"[Attached file: {name}]\nPath: {path}\nError: file does not exist."
    try:
        size = os.path.getsize(path)
    except OSError as exc:
        return f"[Attached file: {name}]\nPath: {path}\nError: could not stat file: {exc}"
    if size > MAX_INLINE_FILE_BYTES:
        return (
            f"[Attached file: {name}]\n"
            f"Path: {path}\n"
            f"Size: {size} bytes\n"
            "Content was not inlined because the file is larger than 131072 bytes. "
            "Use an appropriate file-reading tool if the exact content is needed."
        )
    if not _is_text_attachment(path):
        return (
            f"[Attached file: {name}]\n"
            f"Path: {path}\n"
            f"Size: {size} bytes\n"
            "Content was not inlined because this file type is not treated as plain text. "
            "Use an appropriate document or file-reading tool if the exact content is needed."
        )
    try:
        with open(path, "r", encoding="utf-8") as handle:
            content = handle.read()
    except UnicodeDecodeError:
        try:
            with open(path, "r", encoding="utf-8-sig") as handle:
                content = handle.read()
        except UnicodeDecodeError as exc:
            return f"[Attached file: {name}]\nPath: {path}\nError: could not decode as UTF-8 text: {exc}"
    except OSError as exc:
        return f"[Attached file: {name}]\nPath: {path}\nError: could not read file: {exc}"
    return f"[Attached file: {name}]\nPath: {path}\nContent:\n{content}"


def _extract_image_paths(content_parts):
    image_paths = []
    for part in content_parts or []:
        if not isinstance(part, dict):
            continue
        if str(part.get("type") or "").strip().lower() != "input_image":
            continue
        path = str(part.get("path") or "").strip()
        if path:
            image_paths.append(path)
    return image_paths


def _build_openai_user_content(text_content, content_parts, supports_vision=False):
    content = []
    if text_content:
        content.append({"type": "text", "text": text_content})
    file_attachment_count = 0
    for part in content_parts or []:
        if not isinstance(part, dict):
            continue
        if str(part.get("type") or "").strip().lower() != "input_file":
            continue
        file_attachment_count += 1
        content.append({"type": "text", "text": _build_file_attachment_text(part)})
    if not supports_vision:
        if file_attachment_count == 0:
            return []
        return content
    for path in _extract_image_paths(content_parts):
        data_url = _build_data_url_from_path(path)
        if not data_url:
            content.append({
                "type": "text",
                "text": f"[Attached image]\nPath: {path}\nError: image could not be read or is not a supported image type.",
            })
            continue
        content.append(
            {
                "type": "image_url",
                "image_url": {
                    "url": data_url,
                    "detail": "auto",
                },
            }
        )
    return content


def _build_openai_vision_content(text_content, content_parts):
    return _build_openai_user_content(text_content, content_parts, supports_vision=True)

class OpenAIProvider(LLMProvider):
    protocol_family = "openai-compatible"

    def __init__(
        self,
        api_key,
        base_url,
        model_name,
        thinking_enabled=DEFAULT_DEEPSEEK_THINKING_ENABLED,
        reasoning_effort=DEFAULT_DEEPSEEK_REASONING_EFFORT,
        supports_vision=False,
        supports_image_generation=False,
        stream_usage_enabled=True,
        prompt_cache_key_param="",
        api_protocol=API_PROTOCOL_CHAT_COMPLETIONS,
    ):
        from openai import OpenAI
        self.request_timeout = _deepseek_keep_alive_timeout(
            base_url,
            httpx.Timeout(
                connect=20.0,
                read=MODEL_API_STREAM_IDLE_TIMEOUT_SECONDS,
                write=60.0,
                pool=60.0,
            ),
        )
        client_kwargs = {
            "api_key": api_key,
            "base_url": base_url,
            "timeout": self.request_timeout,
        }
        if is_official_deepseek_api(base_url):
            # The application owns visible, cancellable, bounded retries.
            client_kwargs["max_retries"] = 0
        self.client = OpenAI(**client_kwargs)
        self.base_url = base_url
        self.model_name = model_name
        self.thinking_enabled = bool(thinking_enabled)
        self.reasoning_effort = normalize_reasoning_effort(reasoning_effort)
        self.supports_vision = bool(supports_vision)
        self.supports_image_generation = bool(supports_image_generation)
        self.stream_usage_enabled = bool(stream_usage_enabled)
        self.prompt_cache_key_param = str(prompt_cache_key_param or "").strip()
        self.api_protocol = normalize_openai_api_protocol(api_protocol)
        self.requires_responses_replay = self.api_protocol == API_PROTOCOL_RESPONSES
        self.requires_deepseek_responses_replay = bool(
            self.requires_responses_replay
            and is_official_deepseek_api(self.base_url)
        )
        self.provider_name = (
            "OpenAI Responses"
            if self.api_protocol == API_PROTOCOL_RESPONSES
            else "OpenAI Chat Completions"
        )

    def close(self):
        self.client.close()

    @staticmethod
    def _stream_request_metadata(stream, client_request_id=""):
        response = getattr(stream, "response", None) or getattr(stream, "_response", None)
        headers = getattr(response, "headers", None)
        provider_request_id = ""
        if headers is not None:
            try:
                provider_request_id = str(headers.get("x-request-id") or "")
            except Exception:
                provider_request_id = ""
        return {
            "client_request_id": str(client_request_id or ""),
            "provider_request_id": provider_request_id,
        }

    def chat_stream(self, messages, tools=None, prompt_cache_key=None, request_context=None):
        request_context = request_context if isinstance(request_context, dict) else {}
        provider_name = str(
            getattr(self, "provider_name", "") or "OpenAI Chat Completions"
        )
        try:
            ensure_tool_call_sequence(messages, context=f"{provider_name} request")
        except Exception as exc:
            yield {"type": "error", "content": str(exc)}
            return
        if self.supports_image_generation and self.api_protocol != API_PROTOCOL_RESPONSES:
            yield {
                "type": "error",
                "content": "图片生成能力仅支持 OpenAI Responses API，请修正模型协议配置。",
            }
            return
        if self.api_protocol == API_PROTOCOL_RESPONSES:
            stream_factory = lambda _attempt: self._responses_stream(
                messages,
                tools=tools,
                prompt_cache_key=prompt_cache_key,
                request_context=request_context,
            )
        else:
            stream_factory = lambda _attempt: self._chat_completions_stream(
                messages,
                tools=tools,
                prompt_cache_key=prompt_cache_key,
                request_context=request_context,
            )
        yield from retry_model_api_stream(protected_stream(self, stream_factory, request_context), request_context=request_context)

    def _chat_completions_stream(
        self,
        messages,
        tools=None,
        prompt_cache_key=None,
        request_context=None,
    ):
        request_context = request_context if isinstance(request_context, dict) else {}
        client_request_id = str(request_context.get("client_request_id") or "")[:512]
        clean_messages, cache_projection_count = self._prepare_chat_completions_messages(
            messages
        )
        params = {
            "model": self.model_name,
            "messages": clean_messages,
            "stream": True,
        }
        if tools:
            params["tools"] = tools
        if client_request_id:
            params["extra_headers"] = {"X-Client-Request-Id": client_request_id}
        if prompt_cache_key:
            self._apply_prompt_cache_key(params, prompt_cache_key)
        self._apply_stream_usage_options(params)
        if is_deepseek_request(self.model_name, self.base_url):
            params.update(build_deepseek_request_options(
                self.model_name,
                self.base_url,
                thinking_enabled=self.thinking_enabled,
                reasoning_effort=self.reasoning_effort,
            ))
        elif self.reasoning_effort:
            params["reasoning_effort"] = self.reasoning_effort

        params = project_provider_request(self, params, "chat_completions", request_context)
        if request_context.get("max_output_tokens"):
            output_parameter = (
                "max_completion_tokens"
                if urlparse(str(self.base_url)).hostname == "api.openai.com"
                else "max_tokens"
            )
            params[output_parameter] = int(request_context["max_output_tokens"])
        security_guard(self, lambda: _guard_provider_request(self))
        validate = request_context.get('validate_request')
        if callable(validate):
            validate('chat_completions', params)
        _capture_projected_request(params, "chat_completions", request_context)
        stream = self._create_chat_completion_stream(params)
        if not _register_provider_stream(request_context, stream):
            return
        try:
            yield {
                "type": "provider_request",
                **self._stream_request_metadata(stream, client_request_id),
                "protocol": self.api_protocol,
                "message_count": len(clean_messages),
                "chat_cache_projection_count": cache_projection_count,
            }
            yield from iter_chat_completions_events(
                stream,
                usage_payload=self._usage_payload,
                error_factory=ProviderStreamError,
            )
        finally:
            try:
                _close_provider_stream(stream)
            finally:
                _release_provider_stream(request_context, stream)

    def test_connection(self, timeout=20):
        timeout = _deepseek_keep_alive_timeout(self.base_url, timeout)
        if self.api_protocol == API_PROTOCOL_RESPONSES:
            params = {
                "model": self.model_name,
                "input": "Reply with OK.",
                "stream": False,
                "max_output_tokens": 8,
                "timeout": timeout,
            }
            if self.reasoning_effort:
                params["reasoning"] = {"effort": self.reasoning_effort}
            response = self.client.responses.create(**params)
            return str(getattr(response, "output_text", "") or "").strip()
        params = {
            "model": self.model_name,
            "messages": [{"role": "user", "content": "Reply with OK."}],
            "stream": False,
            "max_tokens": 8,
            "timeout": timeout,
        }
        if is_deepseek_request(self.model_name, self.base_url):
            params.update(build_deepseek_request_options(
                self.model_name,
                self.base_url,
                thinking_enabled=self.thinking_enabled,
                reasoning_effort=self.reasoning_effort,
            ))
        elif self.reasoning_effort:
            params["reasoning_effort"] = self.reasoning_effort
        response = self.client.chat.completions.create(**params)
        choices = getattr(response, "choices", None) or []
        if not choices:
            raise RuntimeError("服务未返回任何响应内容。")
        message = getattr(choices[0], "message", None)
        return str(getattr(message, "content", "") or "").strip()

    @staticmethod
    def _object_value(obj, name, default=None):
        if isinstance(obj, dict):
            return obj.get(name, default)
        return getattr(obj, name, default)

    @classmethod
    def _response_error_message(cls, value):
        if value is None:
            return ""
        if isinstance(value, str):
            return value.strip()
        for name in ("message", "reason", "detail", "code"):
            text = str(cls._object_value(value, name, "") or "").strip()
            if text:
                return text
        return ""

    @classmethod
    def _json_compatible(cls, value):
        if value is None or isinstance(value, (str, int, float, bool)):
            return value
        if isinstance(value, dict):
            return {
                str(key): cls._json_compatible(item)
                for key, item in value.items()
            }
        if isinstance(value, (list, tuple)):
            return [cls._json_compatible(item) for item in value]
        model_dump = getattr(value, "model_dump", None)
        if callable(model_dump):
            try:
                return cls._json_compatible(model_dump(mode="json", exclude_unset=True))
            except TypeError:
                return cls._json_compatible(model_dump())
        to_dict = getattr(value, "to_dict", None)
        if callable(to_dict):
            return cls._json_compatible(to_dict())
        attributes = getattr(value, "__dict__", None)
        if isinstance(attributes, dict):
            return cls._json_compatible({
                key: item for key, item in attributes.items()
                if not str(key).startswith("_")
            })
        raise TypeError(f"Responses API item contains a non-serializable {type(value).__name__} value.")

    def _normalize_deepseek_replay_items(self, raw_items, source="response"):
        if not isinstance(raw_items, (list, tuple)) or not raw_items:
            raise RuntimeError(
                "DeepSeek Responses completed without replayable output items; "
                "the stateless conversation cannot continue safely."
            )

        normalized = []
        has_tool_item = False
        for raw_item in raw_items:
            item = self._json_compatible(raw_item)
            if not isinstance(item, dict):
                raise RuntimeError(f"DeepSeek Responses {source} contains an invalid output item.")
            item_type = str(item.get("type") or "").strip()
            if item_type not in DEEPSEEK_RESPONSES_REPLAY_ITEM_TYPES:
                raise RuntimeError(
                    f"DeepSeek Responses returned unsupported replay item type: {item_type or 'empty'}."
                )

            if item_type == "reasoning":
                if not str(item.get("id") or "").strip():
                    raise RuntimeError("DeepSeek Responses reasoning item is missing id.")
                if not isinstance(item.get("summary"), list):
                    raise RuntimeError("DeepSeek Responses reasoning item is missing summary.")
                content = item.get("content")
                if not isinstance(content, list):
                    raise RuntimeError("DeepSeek Responses reasoning item is missing content.")
            elif item_type == "message":
                if (
                    str(item.get("role") or "") != "assistant"
                    or not isinstance(item.get("content"), list)
                ):
                    raise RuntimeError("DeepSeek Responses returned an invalid assistant message item.")
            elif item_type == "function_call":
                has_tool_item = True
                if (
                    not str(item.get("call_id") or "").strip()
                    or not str(item.get("name") or "").strip()
                    or not isinstance(item.get("arguments"), str)
                ):
                    raise RuntimeError("DeepSeek Responses returned an invalid function_call item.")
            elif item_type == "web_search_call":
                has_tool_item = True
                if (
                    not str(item.get("id") or "").strip()
                    or not str(item.get("status") or "").strip()
                    or not isinstance(item.get("action"), dict)
                ):
                    raise RuntimeError("DeepSeek Responses returned an invalid web_search_call item.")
            elif item_type == "image_generation_call":
                if (
                    not str(item.get("id") or "").strip()
                    or (
                        source != "history"
                        and (
                            not isinstance(item.get("result"), str)
                            or not str(item.get("result") or "").strip()
                        )
                    )
                ):
                    raise RuntimeError(
                        "DeepSeek Responses returned an invalid image_generation_call item."
                    )
            normalized.append(item)

        return normalized

    def _normalize_responses_replay_items(self, raw_items, source="response"):
        if self.requires_deepseek_responses_replay:
            return self._normalize_deepseek_replay_items(raw_items, source=source)
        if not isinstance(raw_items, (list, tuple)) or not raw_items:
            raise RuntimeError(
                "Responses completed without replayable output items; "
                "the append-only conversation cannot continue safely."
            )
        normalized = []
        for raw_item in raw_items:
            item = self._json_compatible(raw_item)
            if not isinstance(item, dict):
                raise RuntimeError(f"Responses {source} contains an invalid output item.")
            item_type = str(item.get("type") or "").strip()
            if not item_type:
                raise RuntimeError(f"Responses {source} contains an output item without type.")
            if item_type == "function_call" and (
                not str(item.get("call_id") or "").strip()
                or not str(item.get("name") or "").strip()
                or not isinstance(item.get("arguments"), str)
            ):
                raise RuntimeError("Responses returned an invalid function_call replay item.")
            normalized.append(item)
        return normalized

    def _responses_stream(self, messages, tools=None, prompt_cache_key=None, request_context=None):
        request_context = request_context if isinstance(request_context, dict) else {}
        client_request_id = str(request_context.get("client_request_id") or "")[:512]
        # Auxiliary structured requests consume only the committed final text.
        # Ordinary chat still publishes and protects its incremental content.
        defer_text = request_context.get("defer_text_until_completed") is True
        params = {
            "model": self.model_name,
            "input": self._prepare_responses_input(messages),
            "stream": True,
        }
        api_tools = [] if request_context.get("tools_disabled") else self._prepare_responses_tools(tools)
        if api_tools:
            params["tools"] = api_tools
        if self.reasoning_effort:
            params["reasoning"] = {"effort": self.reasoning_effort}
        if prompt_cache_key and not self.requires_deepseek_responses_replay:
            params["prompt_cache_key"] = str(prompt_cache_key)
        if client_request_id:
            params["extra_headers"] = {"X-Client-Request-Id": client_request_id}

        params = project_provider_request(self, params, "responses", request_context)
        if request_context.get("max_output_tokens"):
            params["max_output_tokens"] = int(request_context["max_output_tokens"])
        security_guard(self, lambda: _guard_provider_request(self))
        validate = request_context.get('validate_request')
        if callable(validate):
            validate('responses', params)
        _capture_projected_request(params, "responses", request_context)
        stream = self.client.responses.create(**params)
        if not _register_provider_stream(request_context, stream):
            return
        yield {
            "type": "provider_request",
            **self._stream_request_metadata(stream, client_request_id),
        }
        tool_indexes = {}
        tool_states = {}
        next_tool_index = 0
        streamed_output_text = ""
        leading_whitespace = []
        response_id = ""
        terminal_seen = False
        for event in _iter_registered_provider_stream(request_context, stream):
            event_type = str(self._object_value(event, "type", "") or "")
            provider_sequence = self._object_value(event, "sequence_number")
            if event_type == "response.created":
                response = self._object_value(event, "response")
                created_id = str(self._object_value(response, "id", "") or "")
                if leading_whitespace and response_id and created_id and response_id != created_id:
                    log.info(
                        "responses_discarded_unpublished_whitespace request_id=%s sequence=%s chars=%s",
                        client_request_id, provider_sequence, sum(map(len, leading_whitespace)),
                    )
                    leading_whitespace.clear()
                response_id = created_id or response_id
                yield {
                    "type": "provider_request",
                    "client_request_id": client_request_id,
                    "response_id": created_id,
                    "provider_sequence": provider_sequence,
                }
                continue
            if event_type in {"response.output_text.delta", "response.refusal.delta"}:
                delta = self._object_value(event, "delta", "")
                if delta:
                    text_delta = str(delta)
                    if not streamed_output_text:
                        # Publish leading whitespace only with the first substantive text.
                        if text_delta.isspace():
                            leading_whitespace.append(text_delta)
                            continue
                        if leading_whitespace:
                            text_delta = "".join(leading_whitespace) + text_delta
                            leading_whitespace.clear()
                    streamed_output_text += text_delta
                    if not defer_text:
                        yield {"type": "content", "content": text_delta}
                continue
            if event_type in {
                "response.reasoning_summary_text.delta",
                "response.reasoning_text.delta",
            }:
                delta = self._object_value(event, "delta", "")
                if delta:
                    yield {"type": "reasoning", "content": str(delta)}
                continue
            if event_type in {
                "response.web_search_call.in_progress",
                "response.web_search_call.searching",
                "response.web_search_call.completed",
            }:
                status = event_type.rsplit(".", 1)[-1]
                payload = {
                    "type": "server_tool_status",
                    "name": "web_search",
                    "status": status,
                }
                item_id = str(self._object_value(event, "item_id", "") or "")
                if item_id:
                    payload["id"] = item_id
                output_index = self._object_value(event, "output_index")
                if output_index is not None:
                    payload["output_index"] = output_index
                yield payload
                continue
            if event_type in {
                "response.image_generation_call.in_progress",
                "response.image_generation_call.generating",
                "response.image_generation_call.completed",
            }:
                payload = {
                    "type": "server_tool_status",
                    "name": "image_generation",
                    "status": event_type.rsplit(".", 1)[-1],
                }
                item_id = str(self._object_value(event, "item_id", "") or "")
                if item_id:
                    payload["id"] = item_id
                output_index = self._object_value(event, "output_index")
                if output_index is not None:
                    payload["output_index"] = output_index
                yield payload
                continue
            if event_type == "response.output_item.added":
                item = self._object_value(event, "item")
                if str(self._object_value(item, "type", "") or "") != "function_call":
                    continue
                item_id = str(self._object_value(item, "id", "") or "")
                output_index = self._object_value(event, "output_index", next_tool_index)
                try:
                    index = int(output_index)
                except (TypeError, ValueError):
                    index = next_tool_index
                next_tool_index = max(next_tool_index, index + 1)
                if item_id:
                    tool_indexes[item_id] = index
                call_id = str(self._object_value(item, "call_id", "") or item_id)
                name = str(self._object_value(item, "name", "") or "")
                initial_arguments = str(self._object_value(item, "arguments", "") or "")
                tool_states[index] = {
                    "id": call_id,
                    "name": name,
                    "arguments": initial_arguments,
                }
                payload = {"type": "tool_call", "index": index, "function": {}}
                if call_id:
                    payload["id"] = call_id
                if name:
                    payload["function"]["name"] = name
                if initial_arguments:
                    payload["function"]["arguments"] = initial_arguments
                yield payload
                continue
            if event_type == "response.function_call_arguments.delta":
                item_id = str(self._object_value(event, "item_id", "") or "")
                output_index = self._object_value(event, "output_index", 0)
                try:
                    fallback_index = int(output_index)
                except (TypeError, ValueError):
                    fallback_index = 0
                index = tool_indexes.get(item_id, fallback_index)
                delta = self._object_value(event, "delta", "")
                if delta:
                    state = tool_states.setdefault(
                        index,
                        {"id": "", "name": "", "arguments": ""},
                    )
                    state["arguments"] = str(state.get("arguments") or "") + str(delta)
                    yield {
                        "type": "tool_call",
                        "index": index,
                        "function": {"arguments": str(delta)},
                    }
                continue
            if event_type == "response.completed":
                response = self._object_value(event, "response")
                replay_items = self._normalize_responses_replay_items(
                    self._object_value(response, "output"),
                )
                completed_text_parts = []
                for item in replay_items:
                    if item.get("type") != "message":
                        continue
                    for part in item.get("content") or []:
                        if not isinstance(part, dict):
                            continue
                        part_type = str(part.get("type") or "")
                        if part_type == "output_text":
                            completed_text_parts.append(str(part.get("text") or ""))
                        elif part_type == "refusal":
                            completed_text_parts.append(
                                str(part.get("refusal") or part.get("text") or "")
                            )
                completed_output_text = "".join(completed_text_parts)
                if defer_text:
                    completed_id = str(self._object_value(response, "id", "") or "")
                    if response_id and completed_id != response_id:
                        raise RuntimeError("服务完成回执不属于当前响应，未接受最终正文。")
                    if streamed_output_text and completed_output_text != streamed_output_text:
                        log.info(
                            "responses_deferred_text_completed request_id=%s response_id=%s streamed_chars=%s completed_chars=%s",
                            client_request_id, completed_id, len(streamed_output_text), len(completed_output_text),
                        )
                    if completed_output_text:
                        yield {"type": "content", "content": completed_output_text}
                elif streamed_output_text and not completed_output_text.startswith(streamed_output_text):
                    raise RuntimeError(
                        "服务返回的最终正文与已接收内容不一致，已有内容已保留，请重试。"
                    )
                else:
                    missing_output_text = completed_output_text[len(streamed_output_text):]
                    if missing_output_text:
                        streamed_output_text += missing_output_text
                        yield {"type": "content", "content": missing_output_text}
                sanitized_replay_items = []
                for item in replay_items:
                    if item.get("type") != "image_generation_call":
                        sanitized_replay_items.append(item)
                        continue
                    item_id = str(item.get("id") or "").strip()
                    encoded_image = item.get("result")
                    if not item_id or not isinstance(encoded_image, str) or not encoded_image.strip():
                        raise RuntimeError(
                            "Responses returned an incomplete image_generation_call result."
                        )
                    yield {
                        "type": "output_image",
                        "item_id": item_id,
                        "image_base64": encoded_image,
                    }
                    sanitized_replay_items.append({
                        "type": "image_generation_call",
                        "id": item_id,
                    })
                replay_items = sanitized_replay_items
                for item in replay_items:
                    if item.get("type") != "function_call":
                        continue
                    call_id = str(item.get("call_id") or "")
                    name = str(item.get("name") or "")
                    arguments = str(item.get("arguments") or "")
                    matching_index = next(
                        (
                            index
                            for index, state in tool_states.items()
                            if str(state.get("id") or "") == call_id
                        ),
                        None,
                    )
                    if matching_index is None:
                        matching_index = next_tool_index
                        next_tool_index += 1
                        tool_states[matching_index] = {
                            "id": call_id,
                            "name": name,
                            "arguments": arguments,
                        }
                        yield {
                            "type": "tool_call",
                            "index": matching_index,
                            "id": call_id,
                            "function": {"name": name, "arguments": arguments},
                        }
                        continue
                    streamed = tool_states[matching_index]
                    streamed_name = str(streamed.get("name") or "")
                    streamed_arguments = str(streamed.get("arguments") or "")
                    if streamed_name and streamed_name != name:
                        raise RuntimeError(
                            f"Responses function_call name changed before completion: {call_id}."
                        )
                    if not arguments.startswith(streamed_arguments):
                        raise RuntimeError(
                            f"Responses function_call arguments diverged before completion: {call_id}."
                        )
                    missing_arguments = arguments[len(streamed_arguments):]
                    function_patch = {}
                    if not streamed_name:
                        function_patch["name"] = name
                    if missing_arguments:
                        function_patch["arguments"] = missing_arguments
                    if function_patch:
                        yield {
                            "type": "tool_call",
                            "index": matching_index,
                            "id": call_id,
                            "function": function_patch,
                        }
                yield {"type": "response_items", "items": replay_items}
                if self.requires_deepseek_responses_replay:
                    for item in replay_items:
                        if item.get("type") == "web_search_call" and item.get("status") == "failed":
                            reason = (
                                self._response_error_message(item.get("error"))
                                or self._response_error_message(item.get("action"))
                                or "DeepSeek did not return error details for the failed web search."
                            )
                            yield {
                                "type": "server_tool_status",
                                "name": "web_search",
                                "id": item.get("id") or "",
                                "status": "failed",
                                "reason": reason,
                            }
                usage_payload = self._usage_payload(response)
                if usage_payload:
                    yield {"type": "usage", "usage": usage_payload}
                terminal_seen = True
                yield {
                    "type": "provider_terminal",
                    "status": "completed",
                    "event_type": event_type,
                    "response_id": str(self._object_value(response, "id", "") or ""),
                    "provider_sequence": provider_sequence,
                }
                continue
            if event_type in {"response.failed", "response.incomplete", "error"}:
                response = self._object_value(event, "response")
                error = self._object_value(event, "error") or self._object_value(response, "error")
                message = self._object_value(error, "message", "") or self._object_value(response, "incomplete_details", "")
                terminal_seen = True
                yield {
                    "type": "provider_terminal",
                    "status": "incomplete" if event_type == "response.incomplete" else "failed",
                    "event_type": event_type,
                    "finish_reason": str(self._object_value(
                        self._object_value(response, "incomplete_details"), "reason", "") or ""),
                    "response_id": str(self._object_value(response, "id", "") or ""),
                    "provider_sequence": provider_sequence,
                    "error": str(message or ""),
                }
                raise RuntimeError(str(message or f"Responses API stream ended with {event_type}."))
        if not terminal_seen:
            raise RuntimeError("Responses API stream ended without a terminal event.")

    def _prepare_responses_tools(self, tools):
        prepared = []
        for tool in tools or []:
            if not isinstance(tool, dict):
                continue
            if tool.get("type") != "function":
                prepared.append(dict(tool))
                continue
            function = tool.get("function") if isinstance(tool.get("function"), dict) else tool
            name = str(function.get("name") or "").strip()
            if not name:
                raise ValueError("Responses API function tool is missing name.")
            entry = {
                "type": "function",
                "name": name,
                "parameters": function.get("parameters") or {"type": "object", "properties": {}},
            }
            description = str(function.get("description") or "").strip()
            if description:
                entry["description"] = description
            if "strict" in function:
                entry["strict"] = bool(function.get("strict"))
            prepared.append(entry)
        if self.requires_deepseek_responses_replay:
            deduped = []
            has_web_search = False
            for tool in prepared:
                tool_type = str(tool.get("type") or "") if isinstance(tool, dict) else ""
                if tool_type in RESPONSES_WEB_SEARCH_TOOL_TYPES:
                    if has_web_search:
                        continue
                    has_web_search = True
                deduped.append(tool)
            if not has_web_search:
                deduped.append({"type": "web_search"})
            prepared = deduped
        if self.supports_image_generation:
            has_image_generation = any(
                isinstance(tool, dict)
                and str(tool.get("type") or "") == "image_generation"
                for tool in prepared
            )
            if not has_image_generation:
                prepared.append({"type": "image_generation"})
        return prepared

    def _prepare_responses_input(self, messages):
        items = []
        for source_message in messages:
            # Tool parts belong inside their function result. Preserve them
            # before ordinary message preparation removes local content_parts.
            if str(source_message.get("role") or "").strip().lower() == "tool":
                call_id = str(source_message.get("tool_call_id") or "").strip()
                if not call_id:
                    raise ValueError("Responses API tool result is missing tool_call_id.")
                output = build_responses_tool_output(
                    source_message.get("content"),
                    source_message.get("content_parts"),
                    supports_vision=self.supports_vision,
                    tool_call_id=call_id,
                )
                items.append({"type": "function_call_output", "call_id": call_id, "output": output})
                continue
            message = self._prepare_messages([source_message])[0]
            role = str(message.get("role") or "").strip().lower()
            content = message.get("content")
            if role in {"system", "developer"}:
                items.append({"role": "developer", "content": self._responses_content(content, "input_text")})
                continue
            if role == "user":
                items.append({"role": "user", "content": self._responses_content(content, "input_text")})
                continue
            if role == "assistant":
                replay_items = message.get(RESPONSES_REPLAY_INPUT_KEY)
                if replay_items is None and self.requires_deepseek_responses_replay:
                    replay_items = message.get(DEEPSEEK_RESPONSES_REPLAY_INPUT_KEY)
                if self.requires_responses_replay and replay_items:
                    items.extend(self._normalize_responses_replay_items(replay_items, source="history"))
                    continue

                reasoning_content = str(message.get("reasoning_content") or "")
                if self.requires_deepseek_responses_replay and reasoning_content:
                    message_id = str(message.get("id") or "").strip()
                    if not message_id:
                        raise ValueError(
                            "DeepSeek Responses history contains reasoning_text without a stable assistant message id."
                        )
                    reasoning_id = message_id if message_id.startswith("rs_") else f"rs_{message_id}"
                    items.append({
                        "type": "reasoning",
                        "id": reasoning_id,
                        "summary": [],
                        "content": [{"type": "reasoning_text", "text": reasoning_content}],
                    })
                elif (
                    self.requires_deepseek_responses_replay
                    and message.get("tool_calls")
                    and (self.thinking_enabled or self.reasoning_effort)
                ):
                    raise ValueError(
                        "DeepSeek Responses 工具调用历史缺少 reasoning_text，无法安全续接。"
                        "请新建任务后重试；原历史不会被静默裁剪。"
                    )
                if content:
                    items.append({"role": "assistant", "content": self._responses_content(content, "output_text")})
                for tool_call in message.get("tool_calls") or []:
                    function = tool_call.get("function") if isinstance(tool_call.get("function"), dict) else {}
                    call_id = str(tool_call.get("id") or "").strip()
                    name = str(function.get("name") or "").strip()
                    if not call_id or not name:
                        raise ValueError("Responses API history contains an invalid function call.")
                    arguments = function.get("arguments")
                    if not isinstance(arguments, str):
                        arguments = json.dumps(arguments or {}, ensure_ascii=False)
                    items.append({
                        "type": "function_call",
                        "call_id": call_id,
                        "name": name,
                        "arguments": arguments,
                    })
                continue
            raise ValueError(f"Responses API does not support message role: {role or 'empty'}")
        return items

    def _responses_content(self, content, text_type):
        if isinstance(content, str):
            return [{"type": text_type, "text": content}]
        prepared = []
        for part in content or []:
            if not isinstance(part, dict):
                continue
            part_type = str(part.get("type") or "").strip().lower()
            if part_type == "text":
                prepared.append({"type": text_type, "text": str(part.get("text") or "")})
            elif part_type == "image_url":
                image_url = part.get("image_url") if isinstance(part.get("image_url"), dict) else {}
                url = str(image_url.get("url") or "").strip()
                if url:
                    prepared.append({
                        "type": "input_image",
                        "image_url": url,
                        "detail": str(image_url.get("detail") or "auto"),
                    })
        return prepared

    def _apply_prompt_cache_key(self, params, prompt_cache_key):
        key = str(prompt_cache_key or "").strip()
        if not key or not self.prompt_cache_key_param:
            return
        if self.prompt_cache_key_param == "prompt_cache_key":
            params["prompt_cache_key"] = key
        elif self.prompt_cache_key_param == "extra_body.prompt_cache_key":
            extra_body = dict(params.get("extra_body") or {})
            extra_body["prompt_cache_key"] = key
            params["extra_body"] = extra_body

    def _apply_stream_usage_options(self, params):
        if not self.stream_usage_enabled:
            return
        stream_options = dict(params.get("stream_options") or {})
        stream_options["include_usage"] = True
        params["stream_options"] = stream_options

    def _create_chat_completion_stream(self, params):
        return self.client.chat.completions.create(**params)

    def _usage_payload(self, chunk):
        usage = getattr(chunk, "usage", None)
        if usage is None and isinstance(chunk, dict):
            usage = chunk.get("usage")
        if usage is None:
            return None

        def _value(obj, name):
            if isinstance(obj, dict):
                return obj.get(name)
            return getattr(obj, name, None)

        payload = {}
        for source, target in (
            ("prompt_tokens", "input_tokens"),
            ("completion_tokens", "output_tokens"),
            ("total_tokens", "total_tokens"),
            ("input_tokens", "input_tokens"),
            ("output_tokens", "output_tokens"),
        ):
            value = _value(usage, source)
            if value is not None:
                payload[target] = value

        cached_tokens = None
        uncached_tokens = None
        cache_metrics_status = "unavailable"

        # DeepSeek Chat Completions exposes cache usage as top-level hit/miss
        # fields, while OpenAI-compatible responses commonly nest cached_tokens
        # under prompt/input token details.  Keep the schemas explicit so a
        # missing field cannot reuse a previous request's value.
        deepseek_hit = _value(usage, "prompt_cache_hit_tokens")
        deepseek_miss = _value(usage, "prompt_cache_miss_tokens")
        if deepseek_hit is not None or deepseek_miss is not None:
            cache_metrics_status = "deepseek_prompt_cache"
            if deepseek_hit is not None:
                cached_tokens = deepseek_hit
            if deepseek_miss is not None:
                uncached_tokens = deepseek_miss

        for details_name in ("prompt_tokens_details", "input_tokens_details"):
            if cached_tokens is not None:
                break
            details = _value(usage, details_name)
            if details is None:
                continue
            cached_tokens = _value(details, "cached_tokens")
            if cached_tokens is not None:
                cache_metrics_status = f"{details_name}.cached_tokens"
                break
        if cached_tokens is not None:
            payload["cached_input_tokens"] = cached_tokens
        if uncached_tokens is not None:
            payload["uncached_input_tokens"] = uncached_tokens

        input_tokens = payload.get("input_tokens")
        if input_tokens is None and cached_tokens is not None and uncached_tokens is not None:
            try:
                payload["input_tokens"] = int(cached_tokens) + int(uncached_tokens)
                input_tokens = payload["input_tokens"]
            except (TypeError, ValueError):
                pass
        if input_tokens is not None and cached_tokens is not None:
            try:
                input_count = int(input_tokens)
                cached_count = int(cached_tokens)
                payload["uncached_input_tokens"] = max(0, input_count - cached_count if uncached_tokens is None else int(uncached_tokens))
                payload["cache_hit_rate"] = cached_count / input_count if input_count > 0 else 0
            except (TypeError, ValueError):
                pass
        payload["cache_metrics_status"] = cache_metrics_status
        return payload

    def _prepare_messages(self, messages):
        # Deep copy and clean
        clean = []
        is_deepseek = bool(is_deepseek_request(self.model_name, self.base_url))
        for msg in messages:
            m = msg.copy()
            content_parts = m.pop("content_parts", None)
            # Remove internal keys
            m.pop("reasoning", None)
            
            # Most OpenAI-compatible providers reject reasoning_content entirely.
            # DeepSeek distinguishes an explicitly empty replay from an absent
            # field. Never drop a real empty string or invent one for missing data.
            if "reasoning_content" in m:
                if (
                    not is_deepseek
                    or not isinstance(m.get("reasoning_content"), str)
                    or m.get("role") != "assistant"
                ):
                    m.pop("reasoning_content", None)
            
            # Ensure tool_calls are correctly formatted if present
            if "tool_calls" in m and not m["tool_calls"]:
                del m["tool_calls"]
            
            # When tool_calls exist, OpenAI-compatible APIs expect content to be null
            if m.get("role") == "assistant" and "tool_calls" in m and not m.get("content"):
                m["content"] = None
            elif (
                m.get("role") == "user"
                and isinstance(content_parts, list)
            ):
                user_content = _build_openai_user_content(
                    m.get("content") or "",
                    content_parts,
                    supports_vision=self.supports_vision,
                )
                if user_content:
                    m["content"] = user_content
                
            clean.append(m)
        return clean

    def _prepare_chat_completions_messages(self, messages):
        """Prepare the final Chat wire messages without mutating the ledger.

        DeepSeek Chat templates treat later system/developer messages as prompt
        configuration.  Appending one can therefore rewrite the provider's
        token prefix even though the canonical message list is append-only.
        Keep only the leading system message in that role and project later
        configuration messages into the conversational tail.
        """

        clean = self._prepare_messages(messages)
        # Chat tool messages cannot contain images. Keep the complete tool-result
        # batch contiguous, then append its images only in this wire projection.
        with_images = []
        pending_images = []
        for source, message in zip(messages, clean):
            if source.get("role") != "tool":
                with_images.extend(pending_images)
                pending_images = []
            with_images.append(message)
            if source.get("role") == "tool" and source.get("content_parts"):
                pending_images.append(build_chat_tool_image_message(
                    source["content_parts"], supports_vision=self.supports_vision,
                    tool_call_id=source.get("tool_call_id") or "",
                ))
        clean = with_images + pending_images
        if not is_official_deepseek_api(self.base_url):
            return clean, 0

        projected = []
        projection_count = 0
        for index, message in enumerate(clean):
            item = message.copy()
            role = str(item.get("role") or "").strip().lower()
            if role in {"system", "developer"} and not (
                index == 0 and role == "system"
            ):
                item["role"] = "user"
                projection_count += 1
            projected.append(item)
        return projected, projection_count

class MoonshotProvider(OpenAIProvider):
    """
    Optimized Provider for Moonshot AI (Kimi 2.5)
    Reference: https://platform.moonshot.cn/docs/guide/use-kimi-api-to-complete-tool-calls
    """
    def __init__(
        self,
        api_key,
        base_url,
        model_name,
        thinking_enabled=DEFAULT_DEEPSEEK_THINKING_ENABLED,
        reasoning_effort=DEFAULT_DEEPSEEK_REASONING_EFFORT,
        supports_vision=False,
        supports_image_generation=False,
        stream_usage_enabled=True,
        prompt_cache_key_param="",
        api_protocol=API_PROTOCOL_CHAT_COMPLETIONS,
    ):
        # Ensure correct Base URL if user selects 'moonshot' but leaves default URL
        if not base_url or "api.openai.com" in base_url:
            base_url = "https://api.moonshot.cn/v1"
        super().__init__(
            api_key,
            base_url,
            model_name,
            thinking_enabled=thinking_enabled,
            reasoning_effort=reasoning_effort,
            supports_vision=supports_vision,
            supports_image_generation=supports_image_generation,
            stream_usage_enabled=stream_usage_enabled,
            prompt_cache_key_param=prompt_cache_key_param,
            api_protocol=api_protocol,
        )

    def _prepare_messages(self, messages):
        clean = []
        for msg in messages:
            m = msg.copy()
            content_parts = m.pop("content_parts", None)
            # Moonshot strictly does not support 'reasoning_content' or 'reasoning' fields
            m.pop("reasoning", None)
            m.pop("reasoning_content", None)
            
            # Kimi requires strictly valid tool_calls
            if "tool_calls" in m and not m["tool_calls"]:
                del m["tool_calls"]
                
            # Filter out empty content if tool_calls are present (Standard OpenAI allows it, but being explicit is safer)
            if m.get("role") == "assistant" and "tool_calls" in m and not m.get("content"):
                m["content"] = None # OpenAI SDK handles None as null, which is valid when tool_calls exist
            elif (
                m.get("role") == "user"
                and isinstance(content_parts, list)
            ):
                user_content = _build_openai_user_content(
                    m.get("content") or "",
                    content_parts,
                    supports_vision=self.supports_vision,
                )
                if user_content:
                    m["content"] = user_content

            clean.append(m)
        return clean

class AnthropicProvider(LLMProvider):
    api_protocol = "anthropic"

    def __init__(self, api_key, base_url, model_name, supports_vision=False):
        import anthropic
        from anthropic import Anthropic
        # The Messages SDK appends /v1/messages itself. Keep the configured
        # URL intact for enterprise authorization, but avoid /v1/v1 on wire.
        sdk_base = base_url
        if isinstance(base_url, str) and base_url.rstrip("/").endswith("/v1"):
            sdk_base = base_url.rstrip("/")[:-3]
        client_kwargs = {"base_url": sdk_base}
        cleaned_key = str(api_key or "").strip()
        if self._uses_bearer_auth(base_url):
            if cleaned_key.lower().startswith("bearer "):
                cleaned_key = cleaned_key[7:].strip()
            client_kwargs["auth_token"] = cleaned_key
            omit_header = getattr(anthropic, "omit", None)
            if omit_header is not None:
                client_kwargs["default_headers"] = {"X-Api-Key": omit_header}
        else:
            client_kwargs["api_key"] = cleaned_key
        self.request_timeout = _deepseek_keep_alive_timeout(
            base_url,
            httpx.Timeout(
                connect=20.0,
                read=MODEL_API_STREAM_IDLE_TIMEOUT_SECONDS,
                write=60.0,
                pool=60.0,
            ),
        )
        client_kwargs["timeout"] = self.request_timeout
        if is_official_deepseek_api(base_url):
            client_kwargs["max_retries"] = 0
        self.client = Anthropic(**client_kwargs)
        self.base_url = base_url
        self.model_name = model_name
        self.supports_vision = bool(supports_vision)

    def close(self):
        self.client.close()

    @staticmethod
    def _uses_bearer_auth(base_url):
        text = str(base_url or "").strip().lower().rstrip("/")
        return text.endswith("/coding/anthropic") or "/coding/anthropic/" in text

    def chat_stream(self, messages, tools=None, prompt_cache_key=None, request_context=None):
        request_context = request_context if isinstance(request_context, dict) else {}
        stream_factory = lambda _attempt: self._anthropic_stream(
            messages,
            tools=tools,
            request_context=request_context,
        )
        yield from retry_model_api_stream(protected_stream(self, stream_factory, request_context), request_context=request_context)

    def _anthropic_stream(self, messages, tools=None, request_context=None):
        system_prompt, api_messages = self._prepare_messages(messages)
        api_tools = self._convert_tools(tools) if tools else None
        kwargs = {
            "model": self.model_name,
            "messages": api_messages,
            "max_tokens": 8192,
        }
        if system_prompt:
            kwargs["system"] = system_prompt
        if api_tools:
            kwargs["tools"] = api_tools

        kwargs = project_provider_request(self, kwargs, "anthropic", request_context)
        if (request_context or {}).get("max_output_tokens"):
            kwargs["max_tokens"] = int(request_context["max_output_tokens"])
        security_guard(self, lambda: _guard_provider_request(self))
        validate = (request_context or {}).get('validate_request')
        if callable(validate):
            validate('anthropic', kwargs)
        _capture_projected_request(kwargs, "anthropic", request_context)
        with self.client.messages.stream(**kwargs) as stream:
            if not _register_provider_stream(request_context, stream):
                return
            yield {
                "type": "provider_request",
                "client_request_id": str(
                    (request_context or {}).get("client_request_id") or ""
                ),
            }
            terminal_seen = False
            checkpoint_request = bool((request_context or {}).get("tools_disabled"))
            response_id, stop_reason = "", ""
            usage = {}
            for event in _iter_registered_provider_stream(request_context, stream):
                if event.type == "message_stop":
                    terminal_seen = True
                elif event.type == "message_start":
                    response_id = str(getattr(getattr(event, "message", None), "id", "") or "")
                    initial = getattr(event.message, "usage", None)
                    plain = getattr(initial, "input_tokens", None)
                    read = getattr(initial, "cache_read_input_tokens", None)
                    write = getattr(initial, "cache_creation_input_tokens", None)
                    if isinstance(plain, int):
                        usage["input_tokens"] = plain + (read or 0) + (write or 0)
                        if isinstance(read, int):
                            usage["cached_input_tokens"] = read
                        if isinstance(write, int):
                            usage["cache_write_input_tokens"] = write
                elif event.type == "message_delta":
                    outgoing = getattr(getattr(event, "usage", None), "output_tokens", None)
                    if isinstance(outgoing, int):
                        usage["output_tokens"] = outgoing
                    stop_reason = str(getattr(getattr(event, "delta", None), "stop_reason", "") or stop_reason)
                elif event.type == "content_block_delta":
                    delta_type = getattr(event.delta, "type", "")
                    if delta_type == "text_delta":
                        yield {"type": "content", "content": event.delta.text}
                    elif delta_type == "input_json_delta":
                        yield {
                            "type": "tool_call",
                            "index": event.index,
                            "function": {
                                "arguments": getattr(event.delta, "partial_json", "") or ""
                            },
                        }
                elif event.type == "content_block_start":
                    if event.content_block.type == "tool_use":
                        yield {
                            "type": "tool_call",
                            "index": event.index,
                            "id": event.content_block.id,
                            "function": {
                                "name": event.content_block.name,
                                "arguments": "",
                            },
                        }
            if "input_tokens" in usage and "output_tokens" in usage:
                usage["total_tokens"] = usage["input_tokens"] + usage["output_tokens"]
                yield {"type": "usage", "usage": usage}
            if (checkpoint_request or is_official_deepseek_api(self.base_url)) and not terminal_seen:
                raise ProviderStreamError(
                    "Anthropic stream ended without a message_stop."
                )
            yield {
                "type": "provider_terminal",
                "status": ("incomplete" if checkpoint_request and stop_reason not in {
                    "end_turn", "stop_sequence", "tool_use"} else "completed"),
                "finish_reason": stop_reason or ("" if checkpoint_request else "end_turn"),
                "event_type": "message_stop" if terminal_seen else "",
                "response_id": response_id,
            }

    def test_connection(self, timeout=20):
        response = self.client.messages.create(
            model=self.model_name,
            messages=[{"role": "user", "content": "Reply with OK."}],
            max_tokens=8,
            timeout=_deepseek_keep_alive_timeout(self.base_url, timeout),
        )
        blocks = getattr(response, "content", None) or []
        text = "".join(str(getattr(block, "text", "") or "") for block in blocks).strip()
        if not text:
            raise RuntimeError("服务未返回任何响应内容。")
        return text

    def _prepare_messages(self, messages):
        """
        Convert OpenAI-style messages to Anthropic format.
        - Extract system message.
        - Convert 'image_url' content to Anthropic image block.
        - Merge consecutive tool results into the single user message required
          immediately after an assistant tool-use turn.
        """
        system_prompt = ""
        api_messages = []
        pending_tool_results = []

        def flush_tool_results():
            if not pending_tool_results:
                return
            api_messages.append({
                "role": "user",
                "content": list(pending_tool_results),
            })
            pending_tool_results.clear()
        
        for msg in messages:
            role = msg.get("role")
            content = msg.get("content")
            content_parts = msg.get("content_parts")

            if role == "tool":
                tool_call_id = str(msg.get("tool_call_id") or "").strip()
                if not tool_call_id:
                    raise ValueError("Anthropic tool result is missing tool_call_id.")
                pending_tool_results.append({
                    "type": "tool_result",
                    "tool_use_id": tool_call_id,
                    "content": build_messages_tool_output(content or "", content_parts,
                        supports_vision=self.supports_vision, tool_call_id=tool_call_id) if content_parts else (content or ""),
                })
                continue

            flush_tool_results()
            
            if role == "system":
                system_prompt += content + "\n"
                continue
                
            # Handle multi-modal content
            new_content = []
            if (
                role == "user"
                and isinstance(content_parts, list)
            ):
                content = _build_openai_user_content(
                    content or "",
                    content_parts,
                    supports_vision=self.supports_vision,
                ) or content
            if isinstance(content, str):
                new_content = content
            elif isinstance(content, list):
                for part in content:
                    if part.get("type") == "text":
                        new_content.append({"type": "text", "text": part["text"]})
                    elif part.get("type") == "image_url":
                        # Convert OpenAI image_url to Anthropic image
                        # OpenAI: {"url": "data:image/jpeg;base64,..."} or "https://..."
                        url = part["image_url"]["url"]
                        if url.startswith("data:"):
                            # Extract media type and base64
                            header, data = url.split(",", 1)
                            media_type = header.split(":")[1].split(";")[0]
                            new_content.append({
                                "type": "image",
                                "source": {
                                    "type": "base64",
                                    "media_type": media_type,
                                    "data": data
                                }
                            })
                        else:
                            # Anthropic usually requires base64 for images unless using specific integrations
                            # For now, we assume base64 data URIs are used for local images
                            # If it's a remote URL, we might need to fetch it (not implemented yet)
                            new_content.append({"type": "text", "text": f"[Image: {url}] (Remote images not fully supported in Anthropic adapter yet)"})
            
            # Assistant messages with tool calls
            if role == "assistant" and "tool_calls" in msg:
                # Anthropic expects tool_use blocks in content
                anthropic_content = []
                if msg.get("content"):
                     anthropic_content.append({"type": "text", "text": msg["content"]})
                
                for tc in msg["tool_calls"]:
                    args = tc["function"].get("arguments")
                    if isinstance(args, str):
                        args = args.strip()
                        if args:
                            try:
                                args = json.loads(args)
                            except json.JSONDecodeError as exc:
                                raise ValueError(
                                    f"历史工具参数损坏（消息 {msg.get('id', '')}，调用 {tc['id']}）。"
                                    "原历史和输入已保留；请从该轮用户消息编辑后重新生成，或从此前完整回答创建分支。"
                                ) from exc
                        else:
                            args = {}
                    elif args is None:
                        args = {}
                    if not isinstance(args, dict):
                        raise ValueError(f"历史工具参数必须是对象（调用 {tc['id']}）。原历史已保留，请编辑该轮后重新生成。")
                    anthropic_content.append({
                        "type": "tool_use",
                        "id": tc["id"],
                        "name": tc["function"]["name"],
                        "input": args
                    })
                
                api_messages.append({
                    "role": "assistant",
                    "content": anthropic_content
                })
                continue

            api_messages.append({
                "role": role,
                "content": new_content
            })

        flush_tool_results()
        return system_prompt.strip(), api_messages

    def _convert_tools(self, tools):
        """Convert OpenAI tool definitions to Anthropic format"""
        # OpenAI: {"type": "function", "function": {"name":..., "description":..., "parameters":...}}
        # Anthropic: {"name":..., "description":..., "input_schema":...}
        anthropic_tools = []
        for t in tools:
            if t["type"] == "function":
                f = t["function"]
                anthropic_tools.append({
                    "name": f["name"],
                    "description": f.get("description", ""),
                    "input_schema": f.get("parameters", {})
                })
        return anthropic_tools
