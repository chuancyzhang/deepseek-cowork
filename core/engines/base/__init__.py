"""Contracts shared by execution engines. No provider, desktop or storage imports."""
from __future__ import annotations

from dataclasses import dataclass
from typing import NotRequired, Protocol, TypedDict

from .events import EngineEvent, EngineWorker, subscribe_engine_events


class EngineSnapshot(TypedDict):
    """Persisted at admission. Credentials and live objects never belong here."""
    id: str
    version: NotRequired[str]
    generation: NotRequired[str]
    managed: NotRequired[bool]


@dataclass(frozen=True, slots=True)
class EngineCapabilities:
    id: str
    label: str
    modes: tuple[str, ...] | None = None
    enterprise: bool = False
    team_spaces: bool = False
    creation: bool = False
    editable_guidance: bool = False
    native_plugins: bool = False
    requires_setup: bool = False

    def check_context(self, context: dict) -> None:
        if ((context.get("enterprise_capabilities") and not self.enterprise)
                or (context.get("team_space") and not self.team_spaces)):
            raise ValueError("当前对话需要企业授权或团队空间，请使用 Cowork 引擎。")
        if context.get("mode") == "grilling" and self.modes is not None and "grilling" not in self.modes:
            raise ValueError("拷问模式需要 Cowork 引擎。输入已保留，请在设置中切换引擎或退出拷问模式。")
        if ((self.modes is not None and context.get("mode", "execution") not in self.modes)
                or (context.get("creation_session") and not self.creation)):
            raise ValueError("此对话模式需要 Cowork 引擎，输入已保留。")


class ExecutionEngine(Protocol):
    capabilities: EngineCapabilities

    def ready(self) -> bool: ...
    def model_options(self, profile: dict) -> dict: ...
    def snapshot(self, profile: dict, context: dict) -> EngineSnapshot: ...
    def worker(self, snapshot: EngineSnapshot, messages, config_manager, workspace_dir, *,
               session_id, run_context, turn_id, request_id, skill_catalog_service,
               dependency_coordinator) -> EngineWorker: ...
    def shared_reply(self, snapshot, context, provider, resources, prompt, cancelled, progress, operation_id) -> str: ...
    def close(self) -> None: ...
