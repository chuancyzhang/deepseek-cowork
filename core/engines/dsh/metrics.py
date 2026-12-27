"""Map native, disjoint per-attempt counters into the host's inclusive input counts."""
from __future__ import annotations

import time


def count(value):
    return value if type(value) is int and value >= 0 else None


def normalize_usage(raw, identity):
    if not isinstance(raw, dict):
        return None
    output, plain = count(raw.get("outputTokens")), count(raw.get("inputTokens"))
    if plain is None or output is None:
        return None
    read, write = count(raw.get("cacheReadTokens")), count(raw.get("cacheWriteTokens"))
    incoming = plain + (read or 0) + (write or 0)
    total = count(raw.get("totalTokens"))
    if total is not None and total >= incoming + output:
        incoming = total - output
    usage = dict(request_id=identity, input_tokens=incoming, output_tokens=output,
                 prompt_tokens=incoming, completion_tokens=output, total_tokens=incoming + output,
                 cache_metrics_status="available" if read is not None else "unavailable")
    if read is not None:
        usage["cached_input_tokens"] = read
    if write is not None:
        usage["cache_write_input_tokens"] = write
    if count(raw.get("reasoningTokens")) is not None:
        usage["reasoning_tokens"] = raw["reasoningTokens"]
    return usage


class AttemptMetrics:
    """A request is identified within its run, never by the current UI selection."""
    def __init__(self, worker):
        self.worker = worker
        self.open = None
        self.seen = set()
        self.totals = {}

    def emit(self, kind, **data):
        self.worker.observability_signal.emit(dict(type=kind, turn_id=self.worker.turn_id,
            run_id=self.worker.request_id, timestamp=time.time(), engine="dsh", **data))

    def start(self, attempt):
        identity = f"{self.worker.request_id}:{attempt}"
        if self.open == identity or identity in self.seen:
            return
        self.finish("interrupted")
        self.open = identity
        self.emit("provider_request_start", request_id=identity,
                  model=getattr(self.worker, "model", ""), provider="dsh")

    def record(self, data):
        child = data.get("child")
        identity = (f"{self.worker.request_id}:{child}:{data['seq']}" if child
                    else self.open or f"{self.worker.request_id}:seq:{data.get('seq')}")
        value = normalize_usage(data.get("usage"), identity)
        if value is None or identity in self.seen:
            return
        self.seen.add(identity)
        if child:
            value["agent_id"] = child
        value["model"] = getattr(self.worker, "model", "")
        for key in ("prompt_tokens", "completion_tokens", "total_tokens", "cached_input_tokens"):
            if key in value:
                self.totals[key] = self.totals.get(key, 0) + value[key]
        self.emit("llm_usage", usage=value)

    def finish(self, status):
        if self.open is None:
            return
        identity, self.open = self.open, None
        self.emit("provider_request_finish" if status == "completed" else "provider_request_error",
                  request_id=identity, status=status)
