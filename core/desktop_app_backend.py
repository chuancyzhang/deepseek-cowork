"""Run one approved workbench entry point on demand. This is local code, not a security sandbox."""
import ast
import base64
import hashlib
import json
import logging
import os
from pathlib import Path
import re
import signal
import subprocess
import tempfile
import threading

from core.credential_protection import create_credential_protector
from core.process_utils import subprocess_kwargs_no_window, terminate_process_tree
from core.sandbox_runtime import build_sandbox_env, get_runtime_executable

log = logging.getLogger("desktop.app_backend")
TIMEOUT = 35
MAX_RESULT = 4 * 1024 * 1024

# Keep the code, parameters and credentials off the command line. Print output
# from third-party libraries is not part of the result or a desktop log.
_RUN = """
import json, sys, traceback
request = json.load(sys.stdin)
out = sys.stdout
sys.stdout = sys.stderr
namespace = {"__name__": "backend", "__file__": "backend.py"}
try:
    exec(compile(request["source"], "backend.py", "exec"), namespace)
    result = namespace["main"](request["params"], request["secrets"])
    payload = json.dumps({"result": result}, ensure_ascii=False, allow_nan=False)
except Exception as exc:
    lines = [frame.lineno for frame in traceback.extract_tb(exc.__traceback__) if frame.filename == "backend.py"]
    payload = json.dumps({"error": type(exc).__name__, "line": lines[-1] if lines else 0})
out.write(payload)
"""


class BackendError(ValueError):
    pass


def check_source(source):
    try:
        tree = ast.parse(source, "backend.py")
        compile(tree, "backend.py", "exec")
    except SyntaxError as error:
        raise BackendError(f"backend.py 第 {error.lineno} 行存在语法错误。") from None
    if not any(isinstance(n, ast.FunctionDef) and n.name == "main" and
               len(n.args.posonlyargs + n.args.args) == 2 for n in tree.body):
        raise BackendError("请在 backend.py 中定义 def main(params, secrets)。")


class AppBackend:
    methods = frozenset({"backend.check", "backend.status", "backend.allow", "backend.disable", "backend.run", "backend.forget"})

    def __init__(self, service):
        self.service = service
        self.lock = threading.RLock()
        self.running = {}

    def close(self, app=None, scope=None):
        with self.lock:
            targets = [proc for proc, owner in self.running.items()
                       if (not app or owner[0] == app) and (not scope or owner[1] == scope)]
        for proc in targets:
            terminate_process_tree(proc)

    def dispatch(self, method, p):
        if method == "backend.check":
            check_source(p["source"])
            return {"checked": True}
        app = p.get("app")
        if not isinstance(app, str) or not re.fullmatch(r"[a-z][a-z0-9.-]{1,80}", app):
            raise BackendError("请选择已保存的应用。")
        project = p.get("project") or ""
        scope = hashlib.sha256(project.encode()).hexdigest()
        key = "app-backend:" + app
        store = self.service.store
        log.info("backend_start action=%s app=%s scope=%s", method, app, scope[:10])
        try:
            with self.lock:
                saved = store.versioned_state(key, {})
                entries = saved["value"]
                if method == "backend.forget":
                    if entries:
                        store.put_state(key, {}, saved["revision"])
                    self.close(app)
                    return {}
                source = p.get("source")
                if not isinstance(source, str) or not source or len(source.encode()) > 256 * 1024:
                    raise BackendError("请检查 backend.py，文件不能超过 256 KB。")
                version = hashlib.sha256((p["hash"] + "\0" + source).encode()).hexdigest()
                entry = entries.get(scope, {})
                current = entry.get("version") == version
                if method == "backend.status":
                    return {"enabled": current and entry["enabled"], "reviewed": current}
                if method in ("backend.allow", "backend.disable"):
                    enabled = method == "backend.allow"
                    if enabled:
                        check_source(source)
                    record = {"version": version, "enabled": enabled}
                    if enabled and p.get("secrets"):
                        secret = json.dumps(p["secrets"], ensure_ascii=False).encode()
                        protector = create_credential_protector(self.service.config.data_dir)
                        record["protected"] = base64.b64encode(protector.protect(secret)).decode("ascii")
                    entries[scope] = record
                    store.put_state(key, entries, saved["revision"])
                    if entry.get("enabled"):
                        self.close(app, scope)
                    log.info("backend_permission app=%s scope=%s enabled=%s", app, scope[:10], enabled)
                    return {"enabled": enabled, "reviewed": True}
                if method != "backend.run" or not current or not entry.get("enabled"):
                    raise BackendError("后台未启用，请在应用名菜单里打开「应用后台」。")
                secrets = {}
                if entry.get("protected"):
                    protector = create_credential_protector(self.service.config.data_dir)
                    secrets = json.loads(protector.unprotect(base64.b64decode(entry["protected"])))
            data = json.dumps({"source": source, "params": p.get("params", {}), "secrets": secrets},
                              allow_nan=False, ensure_ascii=False).encode()
            if len(data) > 1024 * 1024:
                raise BackendError("本次请求超过 1 MB，请减少传入的数据。")
            directory = Path(self.service.config.data_dir, "app_data", hashlib.sha256(app.encode()).hexdigest(), scope)
            directory.mkdir(parents=True, exist_ok=True)
            project_dir = None
            if project:
                active = self.service.sidebar.find_project(project)
                if not active or active.get("archived") or active.get("hidden"):
                    raise BackendError("当前项目不可用，请重新打开项目。")
                project_dir = active["path"]
            result = self._run(directory, data, app, scope, key, entry, project_dir)
            log.info("backend_complete app=%s scope=%s", app, scope[:10])
            return result
        except Exception as error:
            log.warning("backend_failed app=%s scope=%s action=%s reason=%s", app, scope[:10], method, type(error).__name__)
            if isinstance(error, BackendError):
                raise
            raise BackendError("应用后台操作失败，请检查运行环境、本机存储和凭据。") from None

    def _run(self, directory, data, app, scope, key, entry, project_dir):
        python = get_runtime_executable("python")
        if not python:
            raise BackendError("未找到 Python 运行环境，请检查安装。")
        env = build_sandbox_env(str(directory), skill_id="python-runner")
        keep = {"PATH", "SYSTEMROOT", "WINDIR", "TMP", "TEMP", "TMPDIR", "LANG", "LC_ALL",
                "PYTHONPATH", "PYTHONNOUSERSITE", "PYTHONUTF8", "PYTHONIOENCODING", "COWORK_PYTHON_DLL_DIRS",
                "SSL_CERT_FILE", "REQUESTS_CA_BUNDLE"}
        env = {k: v for k, v in env.items() if k.upper() in keep}
        if project_dir:
            env["COWORK_PROJECT_DIR"] = project_dir
        with tempfile.TemporaryFile() as output:
            with self.lock:
                if self.service.closing or self.service.store.get_state(key, {}).get(scope) != entry:
                    raise BackendError("应用后台已停止。")
                if len(self.running) >= 3:
                    raise BackendError("已有后台请求正在运行，请稍后重试。")
                proc = subprocess.Popen([python, "-P", "-B", "-X", "utf8", "-c", _RUN],
                                        cwd=directory, stdin=subprocess.PIPE, stdout=output, stderr=subprocess.DEVNULL,
                                        env=env, start_new_session=os.name != "nt", **subprocess_kwargs_no_window())
                self.running[proc] = (app, scope)
            job = None
            try:
                if os.name == "nt":
                    from core.workbench_terminal import WindowsProcessJob
                    job = WindowsProcessJob(proc.pid)
                proc.communicate(data, timeout=TIMEOUT)
            except subprocess.TimeoutExpired:
                raise BackendError("后台运行超时，已请求停止。请核对数据源，写入前请先确认上次结果。") from None
            finally:
                if job:
                    job.close()
                elif os.name != "nt":
                    try:
                        os.killpg(proc.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                if proc.poll() is None:
                    terminate_process_tree(proc)
                if proc.stdin:
                    proc.stdin.close()
                with self.lock:
                    self.running.pop(proc, None)
            if proc.returncode or self.service.store.get_state(key, {}).get(scope) != entry:
                raise BackendError("后台运行已中止，请检查应用状态后再试。")
            if output.seek(0, os.SEEK_END) > MAX_RESULT:
                raise BackendError("后台返回超过 4 MB，请让应用分批读取。")
            output.seek(0)
            try:
                response = json.load(output)
            except ValueError:
                raise BackendError("后台没有返回有效结果，请检查 backend.py 的 main 函数。") from None
            if "error" in response:
                line = int(response["line"])
                reason = response["error"]
                log.warning("backend_script_error app=%s line=%s type=%s", app, line,
                            reason if re.fullmatch("[A-Za-z]{1,60}", reason) else "Error")
                message = {"TimeoutError": "连接超时", "ModuleNotFoundError": "缺少依赖",
                           "PermissionError": "访问被拒绝", "FileNotFoundError": "找不到文件",
                           "ConnectionError": "连接失败"}.get(reason, "后台执行失败")
                raise BackendError(f"{message}，请在创造模式中检查 backend.py" + (f" 第 {line} 行。" if line else "。"))
            return response["result"]
