"""A private, multiplexed pipe to one pinned DSH Host. Never replay commands."""
from __future__ import annotations

import json
import logging
import os
from pathlib import Path
import queue
import subprocess
import threading
import uuid

from core.process_utils import subprocess_kwargs_no_window

log = logging.getLogger("runtime.dsh")
BRIDGE = Path(__file__).with_name("host.mjs")


class HarnessHost:
    def __init__(self, generation, profile, version, *, home=None):
        self.pending = {}
        self.listeners = {}
        self.lock = threading.RLock()
        self.write_lock = threading.Lock()
        self.generation = Path(generation)
        node = self.generation / "node_modules/node-win-x64/bin/node.exe"
        home = self.home = Path(home) if home else self.generation / "home"
        home.mkdir(parents=True, exist_ok=True)
        env = {k: v for k, v in os.environ.items() if not k.upper().startswith(
            ("DSH_", "DEEPSEEK_", "NODE_OPTIONS", "ELECTRON_", "OPENAI_", "ANTHROPIC_"))}
        env.update(DSH_HOME=str(home), DSH_CLIENT_VERSION=version,
                   PATH=str(node.parent) + os.pathsep + env.get("PATH", ""))
        if profile:
            env["DEEPSEEK_API_KEY"] = profile["api_key"]
            env["DEEPSEEK_BASE_URL"] = profile["endpoint"]
        self.process = subprocess.Popen([str(node), str(BRIDGE), str(self.generation)], cwd=home,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            env=env, **subprocess_kwargs_no_window())
        self.dead = threading.Event()
        self.errors = []
        self._pumps = [threading.Thread(target=fn, daemon=True, name="dsh-" + fn.__name__)
                       for fn in (self._read, self._diagnostics)]
        for thread in self._pumps:
            thread.start()
        try:
            value = self.call("init", timeout=120, managed=bool(profile and profile.get("managed")))
            if value != {"protocol": 1, "version": version}:
                raise RuntimeError("DSH 引擎版本或桥接协议不匹配。")
            log.info("dsh_host_ready version=%s pid=%s", version, self.process.pid)
        except Exception:
            self.close()
            raise

    @property
    def alive(self):
        return not self.dead.is_set() and self.process.poll() is None

    def _diagnostics(self):
        # Plugin logs may contain prompts or credentials. Only retain codes.
        import re
        for line in self.process.stderr:
            code = re.search(rb'\b(?:ERR_[A-Z_]+|EACCES|ENOENT|EADDRINUSE|MODULE_NOT_FOUND)\b', line)
            if code:
                self.errors[:] = [code[0].decode()]

    def _read(self):
        try:
            for line in self.process.stdout:
                if not line.startswith(b"@cowork "):
                    continue
                event = json.loads(line[8:])
                with self.lock:
                    target = (self.pending.get(event["id"]) if "id" in event
                              else self.listeners.get((event["run"], event["session"])))
                    if target is not None:
                        target.put(event)
        except (OSError, ValueError, KeyError, TypeError) as exc:
            log.error("dsh_pipe_error kind=%s", type(exc).__name__)
        finally:
            self.dead.set()
            with self.lock:
                message = "DSH 连接已断开，已收到的内容已保留。请检查任务结果后重试。"
                if self.errors:
                    message += " " + self.errors[-1]
                for target in (*self.pending.values(), *self.listeners.values()):
                    target.put({"error": message})
                log.info("dsh_disconnected active=%d", len(self.listeners))

    def call(self, action, *, timeout=45, **params):
        identity = uuid.uuid4().hex
        response = queue.Queue()
        with self.lock:
            if not self.alive:
                raise RuntimeError("DSH 进程不可用，请检查引擎状态。")
            self.pending[identity] = response
        try:
            payload = json.dumps({"id": identity, "action": action, **params}, ensure_ascii=False).encode() + b"\n"
            with self.write_lock:
                self.process.stdin.write(payload)
                self.process.stdin.flush()
            event = response.get(timeout=timeout)
            if "error" in event:
                raise RuntimeError("DSH · " + str(event["error"])[:600])
            return event["value"]
        except queue.Empty:
            raise TimeoutError(f"DSH {action} 未在规定时间内响应。请核对任务状态，未自动重新提交。") from None
        finally:
            with self.lock:
                self.pending.pop(identity, None)

    def listen(self, run, session):
        with self.lock:
            if not self.alive:
                raise RuntimeError("DSH 已退出。")
            key = (run, session)
            if key in self.listeners:
                raise RuntimeError("此任务已绑定 DSH。")
            self.listeners[key] = queue.Queue()
            return self.listeners[key]

    def detach(self, run, session):
        with self.lock:
            self.listeners.pop((run, session), None)

    def abort_run(self, run, session):
        """Do not release a failed worker while native tools can still start."""
        if self.process.poll() is not None:
            return
        try:
            response = self.call("settle", run=run, session=session, timeout=8)
            if response.get("stopped") is True:
                log.info("dsh_native_stopped run=%s", run)
                return
        except (OSError, RuntimeError, ValueError, AttributeError) as exc:
            log.error("dsh_stop_unconfirmed run=%s cause=%s", run, type(exc).__name__)
        # The control pipe no longer establishes ownership. Retire this process,
        # notifying every attached worker through the existing disconnect path.
        log.error("dsh_host_retired run=%s pid=%s", run, self.process.pid)
        self.dead.set()
        if self.process.poll() is None:
            self.process.kill()
            self.process.wait(timeout=6)
        raise RuntimeError("DSH 未确认停止，已关闭本机引擎进程。请检查受影响任务的文件后再继续。")

    def close(self):
        if self.process.poll() is None:
            try:
                self.process.stdin.close()
                self.process.wait(timeout=6)
            except (OSError, subprocess.TimeoutExpired):
                self.process.kill()
                self.process.wait()
        for thread in self._pumps:
            thread.join(timeout=1)
        for pipe in (self.process.stdin, self.process.stdout, self.process.stderr):
            if not pipe.closed:
                pipe.close()
