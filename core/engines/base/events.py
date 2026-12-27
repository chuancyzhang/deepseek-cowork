"""One event contract for engine workers, independent of the desktop wire format."""
from __future__ import annotations

from typing import Callable, Literal, TypedDict

from core.runtime.tasks import EventSource, TaskWorker


class Delta(TypedDict):
    type: Literal["thinking", "content"]
    delta: str


class Snapshot(TypedDict):
    type: Literal["content_snapshot"]
    content: str


class Publication(TypedDict):
    type: Literal["tool_call", "tool_result", "agent_state", "observability", "log"]
    data: object


EngineEvent = Delta | Snapshot | Publication


class EngineWorker(TaskWorker):
    """A task owns its signals. Delivery is synchronous and propagates write errors."""
    def __init__(self):
        super().__init__()
        self.thinking_signal = EventSource()
        self.content_signal = EventSource()
        self.content_snapshot_signal = EventSource()
        self.tool_call_signal = EventSource()
        self.tool_result_signal = EventSource()
        self.agent_state_signal = EventSource()
        self.observability_signal = EventSource()
        self.output_signal = EventSource()
        self.finished_signal = EventSource()

    def stop(self):
        raise NotImplementedError

    def steer(self, message, expected_turn_id=None):
        raise NotImplementedError

    def update_guidance(self, message_id, message, expected_turn_id=None):
        return {"accepted": False, "turn_id": getattr(self, "turn_id", expected_turn_id), "error": "已提交的补充消息无法修改。"}

    def delete_guidance(self, message_id, expected_turn_id=None):
        return {"accepted": False, "turn_id": getattr(self, "turn_id", expected_turn_id), "error": "已提交的补充消息无法撤回。"}

    def committed(self, messages):
        """Optional hook after the host has durably committed the final reply."""


def subscribe_engine_events(worker: EngineWorker, publish: Callable[[EngineEvent], None], *,
                            context_request: Callable[[dict], None], finish: Callable[[dict], None]):
    """Keep host-only requests and completion out of the public event stream."""
    worker.thinking_signal.subscribe(lambda text: publish({"type": "thinking", "delta": text}))
    worker.content_signal.subscribe(lambda text: publish({"type": "content", "delta": text}))
    # Legacy workers may only support incremental text.
    snapshot = getattr(worker, "content_snapshot_signal", None)
    if snapshot is not None:
        snapshot.subscribe(lambda text: publish({"type": "content_snapshot", "content": text}))
    worker.tool_call_signal.subscribe(lambda data: publish({"type": "tool_call", "data": data}))
    worker.tool_result_signal.subscribe(lambda data: publish({"type": "tool_result", "data": data}))
    worker.agent_state_signal.subscribe(lambda data: publish({"type": "agent_state", "data": data}))

    def observe(data):
        if data.get("type") == "context_storage_request":
            context_request(data)
        else:
            publish({"type": "observability", "data": data})

    worker.observability_signal.subscribe(observe)
    worker.output_signal.subscribe(lambda text: publish({"type": "log", "data": text}))
    worker.finished_signal.subscribe(finish)
