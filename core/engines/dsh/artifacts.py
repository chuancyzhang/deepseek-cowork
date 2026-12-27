"""Keep DSH-native deliverables and file mutations in Cowork's existing per-turn store."""
from contextlib import ExitStack
from contextvars import Context
import logging
from pathlib import Path

from core.turn_files import capture_mutation, capture_owner

log = logging.getLogger("runtime.dsh.files")


class Artifacts:
    def __init__(self, worker):
        self.worker = worker
        self.active = {}
        self.presented = []

    def _inside(self, cwd, path):
        if not path or not isinstance(path, str):
            return None
        root = Path(self.worker.workspace_dir).resolve()
        target = (Path(cwd) / path).resolve()
        return target if target != root and target.is_relative_to(root) else None

    def present(self, args):
        for item in args.get("files") or []:
            if isinstance(item, dict):
                target = self._inside(self.worker.workspace_dir, item.get("path"))
                if target and target.is_file() and str(target) not in self.presented:
                    self.presented.append(str(target))

    def begin(self, data):
        from core.apply_patch import parse_patch
        worker, key = self.worker, data["key"]

        def prepare():
            paths = [data.get("path")]
            if data["name"] == "apply_patch":
                paths = [name for op in parse_patch(data["patch"]) for name in (op.path, op.move_path)]
            targets = [target for path in paths if (target := self._inside(data["cwd"], path))]
            with ExitStack() as stack:
                if targets:
                    stack.enter_context(capture_owner(worker.config_manager, worker.session_id,
                                                      worker.request_id, worker.workspace_dir))
                    stack.enter_context(capture_mutation(*targets))
                return stack.pop_all()

        # Native tools may overlap and finish in any order. Give each its own context.
        context = Context()
        try:
            self.active[key] = (context, context.run(prepare))
            reply = {"ok": True}
        except Exception as exc:
            log.warning("capture_failed run=%s cause=%s", worker.request_id, type(exc).__name__)
            reply = {"error": "无法准备文件变更记录，请检查补丁及工作目录。"}
        try:
            worker._call("respond", key=key, value=reply)
        except RuntimeError:
            if not worker.is_stopped:
                raise

    def finish(self, key):
        entry = self.active.pop(key, None)
        if entry:
            context, stack = entry
            context.run(stack.close)

    def close(self):
        for key in list(self.active):
            self.finish(key)
