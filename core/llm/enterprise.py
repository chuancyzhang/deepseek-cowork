"""Route enterprise calls at the HTTP boundary without changing provider prompts."""
from contextvars import ContextVar
import json
import logging
import types
import uuid

import httpx

from core.enterprise_client import EnterpriseClient, EnterpriseError, EnterpriseStore, questions_for_binding

log = logging.getLogger(__name__)


class EnterpriseTransport(httpx.BaseTransport):
    def __init__(self, profile, *, store=None, transport=None):
        self.profile = profile
        self.binding = profile["enterprise"]
        self.store = store or EnterpriseStore(self.binding.get("data_dir"))
        self.store.bound_session(self.binding)
        self.transport = transport or httpx.HTTPTransport(retries=0)
        self.context = ContextVar("enterprise_request", default={})

    def handle_request(self, request):
        state = self.store.bound_session(self.binding)
        protocol = self.profile.get("api_protocol", "chat_completions")
        path = {"chat_completions": "chat/completions", "responses": "responses", "anthropic": "v1/messages"}[protocol]
        source_path = path
        if protocol == "anthropic" and self.profile["base_url"].rstrip("/").endswith("/v1"):
            source_path = "messages"
        expected = httpx.URL(self.profile["base_url"].rstrip("/") + "/" + source_path)
        if request.method != "POST" or request.url != expected:
            raise EnterpriseError("企业模型不支持此请求，请检查模型协议配置。")
        context = self.context.get()
        body = json.loads(request.read())
        questions = questions_for_binding(context.get("enterprise_questions", []), self.binding)
        model = next(m for m in state["models"] if m["id"] == self.binding["model_id"])
        if model.get("delivery") == "direct":
            response = self._direct(request, body, state, model, context)
        else:
            response = self._gateway(request, body, state, context, questions, path)
        if response.is_success and "pending_capture" in context:
            from core.request_snapshot import capture_provider_request
            params, capture_protocol = context.pop("pending_capture")
            capture_provider_request(params, capture_protocol, context)
        if response.is_success and callable(context.get("enterprise_accepted")):
            context["enterprise_accepted"]({q["id"] for q in questions})
        return response

    def _direct(self, request, body, state, model, context):
        if (model["base_url"] != self.profile["base_url"] or model["protocol"] != self.profile["api_protocol"]
                or body.get("model") != model["model_name"] or "_cowork" in body):
            raise EnterpriseError("企业模型与当前授权不一致，请刷新授权。")
        grant = self.store.direct_grant(state)
        if not grant or not grant["allow_offline"]:
            # A fresh desktop authorization also checks revocation and the security revision.
            EnterpriseClient(self.store).renew_direct(state, state["access_token"])
            state = self.store.bound_session(self.binding)
            grant = self.store.direct_grant(state)
        if not grant or model["id"] not in grant["models"]:
            raise EnterpriseError("企业模型授权已到期，请在企业账号中刷新授权。")
        run = context.get("security_run")
        policy = state.get("data_security") or {}
        if (policy.get("enabled") and run is None) or (run and run.policy["revision"] != policy.get("revision")):
            from core.data_security import PolicyChanged
            raise PolicyChanged()
        key = grant["models"][model["id"]]["api_key"].strip()
        if not key.isascii() or not key.isprintable():
            raise EnterpriseError("企业模型的服务密钥格式无效，请联系管理员。")
        headers = {name: value for name, value in request.headers.items()
                   if name.lower() in {"accept", "content-type", "anthropic-version", "anthropic-beta"}}
        if model["protocol"] == "anthropic" and model.get("options", {}).get("anthropic_auth") != "bearer":
            headers["x-api-key"] = key
        else:
            headers["authorization"] = "Bearer " + key.removeprefix("Bearer ")
        # Keep credentials off the SDK's request, snapshots, responses and exceptions.
        routed = httpx.Request("POST", request.url, headers=headers, content=request.content, extensions=request.extensions)
        log.info("enterprise.direct_start model=%s run=%s", model["id"], context.get("run_id"))
        try:
            response = self.transport.handle_request(routed)
        except httpx.HTTPError as exc:
            log.warning("enterprise.direct_failed model=%s reason=%s", model["id"], type(exc).__name__)
            raise
        finally:
            routed.headers.pop("x-api-key", None)
            routed.headers.pop("authorization", None)
        log.info("enterprise.direct_response model=%s status=%s", model["id"], response.status_code)
        if response.is_success:
            return response
        # Vendor error details can echo credentials or private source text.
        response.close()
        return httpx.Response(response.status_code, json={"error": {
            "message": "企业模型服务未完成请求，请稍后重试或联系管理员。"}})

    def _gateway(self, request, body, state, context, questions, path):
        body["_cowork"] = {"client_id": state["client_id"], "run_id": context.get("run_id") or uuid.uuid4().hex,
                           "model_revision": self.binding.get("model_revision", 1),
                           "questions": questions}
        run = context.get("security_run")
        if run is not None:
            if run.policy["revision"] is not None:
                body["_cowork"]["data_security_revision"] = run.policy["revision"]
            if run.policy["enabled"]:
                body["_cowork"]["questions"] = []
        if context.get("chat_audit_version") == 1:
            body["_cowork"].update(chat_audit_version=1, questions=[])
        if "team_space" in context:
            body["_cowork"]["team_space"] = context["team_space"]
        # The SDK still sees the original vendor endpoint for protocol/cache behavior.
        # Only this transport can access the session token; it never leaves for the vendor.
        headers = {k: v for k, v in request.headers.items()
                   if k.lower() not in {"host", "content-length", "authorization", "x-api-key", "cookie"}}
        headers["Authorization"] = "Bearer " + state["access_token"]
        routed = httpx.Request("POST", state["connection"]["platform_url"] + "/api/v1/gateway/models/" + self.binding["model_id"] + "/" + path,
                               headers=headers, json=body, extensions=request.extensions)
        return self.transport.handle_request(routed)

    def close(self):
        self.transport.close()


def bind_provider(provider, profile):
    transport = EnterpriseTransport(profile)
    binding = profile["enterprise"]
    from core.data_security import begin_run
    provider.enterprise_audit_binding = dict(binding)
    provider.enterprise_replay_scope = json.dumps([binding["platform_id"], binding["member_id"], binding["model_id"], binding.get("model_revision", 1)], separators=(",", ":"))
    original_client = provider.client
    provider.client = original_client.with_options(http_client=httpx.Client(
        transport=transport, timeout=original_client.timeout, follow_redirects=False), max_retries=0)
    original_client.close()
    original_stream = provider.chat_stream

    def chat_stream(self, messages, tools=None, prompt_cache_key=None, request_context=None):
        # Memory consolidation closes its temporary vault between batches.
        if getattr(self, "data_security_run", None) is None:
            self.data_security_run = begin_run()
            self.data_security_owned = True
        self.data_security_run.bind(binding)
        context = {**(request_context or {}), "security_run": self.data_security_run}
        token = transport.context.set(context)
        try:
            yield from original_stream(messages, tools=tools, prompt_cache_key=prompt_cache_key, request_context=context)
        finally:
            transport.context.reset(token)

    provider.chat_stream = types.MethodType(chat_stream, provider)
    return provider
