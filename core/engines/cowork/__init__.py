"""Cowork's model loop."""
from __future__ import annotations

from core.engines.base import EngineCapabilities


class CoworkEngine:
    capabilities = EngineCapabilities("cowork", "Cowork", enterprise=True, team_spaces=True,
                                      creation=True, editable_guidance=True)

    def __init__(self, factory=None):
        self.worker_factory = factory

    def ready(self):
        return True

    def model_options(self, profile):
        return {}

    def snapshot(self, profile, context):
        return {"id": self.capabilities.id}

    def shared_reply(self, snapshot, context, provider, resources, prompt, cancelled, progress, operation_id):
        from core.team_projects import _run_shared
        return _run_shared(provider, resources, prompt, cancelled, progress, operation_id)

    def worker(self, snapshot, *args, **kwargs):
        factory = self.worker_factory
        if factory is None:
            from .agent import LLMWorker
            factory = LLMWorker
        worker = factory(*args, **kwargs)
        if getattr(worker, "agent_manager", None) is not None:
            worker.agent_manager.execution_owner = "daemon"
        return worker

    def close(self):
        pass
