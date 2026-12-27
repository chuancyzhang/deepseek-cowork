"""Engine selection and lifecycle. A queued run always uses its recorded snapshot."""
from __future__ import annotations

from collections.abc import Callable
import logging
import threading

from .base import EngineCapabilities, EngineSnapshot, EngineWorker, ExecutionEngine
from .cowork import CoworkEngine

log = logging.getLogger("runtime.engines")
DEFAULT_ENGINE = CoworkEngine.capabilities.id


class EngineRegistry:
    def __init__(self, config, cowork=None, *, inflight=None):
        self.config = config
        self._lock = threading.RLock()
        self._closed = False
        self._factories: dict[str, Callable[[], ExecutionEngine]] = {}
        self._engines: dict[str, ExecutionEngine] = {}

        def harness():
            from .dsh import HarnessEngine
            return HarnessEngine(config, inflight=inflight)

        self.register(DEFAULT_ENGINE, lambda: CoworkEngine(cowork))
        self.register("dsh", harness)

    def register(self, name: str, factory: Callable[[], ExecutionEngine]):
        with self._lock:
            if self._closed or not name or name in self._factories:
                raise ValueError("执行引擎已注册或注册中心不可用。")
            self._factories[name] = factory

    def get(self, name: str) -> ExecutionEngine:
        with self._lock:
            if self._closed:
                raise RuntimeError("应用正在退出。")
            if not isinstance(name, str) or name not in self._factories:
                raise ValueError("无法识别所选执行引擎，请在设置中重新选择。")
            if name not in self._engines:
                engine = self._factories[name]()
                if engine.capabilities.id != name:
                    raise ValueError("执行引擎标识与注册信息不匹配。")
                self._engines[name] = engine
            return self._engines[name]

    def capabilities(self) -> tuple[EngineCapabilities, ...]:
        with self._lock:
            return tuple(self.get(name).capabilities for name in self._factories)

    def snapshot(self, profile, context) -> EngineSnapshot:
        engine = self.get(self.config.get("execution_engine", DEFAULT_ENGINE))
        engine.capabilities.check_context(context)
        snapshot = engine.snapshot(profile, context)
        if snapshot["id"] != engine.capabilities.id:
            raise ValueError("执行引擎与任务记录不一致。")
        return snapshot

    def worker(self, snapshot, *args, **kwargs) -> EngineWorker:
        if snapshot is None:
            context = kwargs.get("run_context") or {}
            snapshot = self.snapshot(context.get("selected_model_profile") or {}, context)
        log.info("engine_run_start engine=%s version=%s session=%s run=%s",
                 snapshot["id"], snapshot.get("version", ""), kwargs.get("session_id"), kwargs.get("request_id"))
        return self.get(snapshot["id"]).worker(snapshot, *args, **kwargs)

    def stored_agents(self, storage, client=None):
        # Persistent child IDs belong to the original agent store, independent
        # of the current chat engine. Native activations stay with their run.
        from .cowork.subagent_control import SubagentControl
        return SubagentControl(storage, self.config, client)

    def close(self):
        with self._lock:
            if self._closed:
                return
            self._closed = True
            engines = tuple(self._engines.values())
        for engine in engines:
            engine.close()
