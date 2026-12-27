"""Windows x64 DSH generations. Installation never mutates the active home."""
from __future__ import annotations

import base64
import hashlib
import json
import os
from pathlib import Path
import platform
import queue
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import uuid
import zipfile

from core.host.jobs import JobCancelled
from core.process_utils import subprocess_kwargs_no_window

HERE = Path(__file__).parent
PACKAGES = json.loads((HERE / "package.json").read_text(encoding="utf-8"))["dependencies"]
VERSION = PACKAGES["@deepseek-ai/dsh"]
REGISTRY = "https://registry.npmjs.org/"
NPM = ("npm/-/npm-11.11.0.tgz",
       "sha512-82gRxKrh/eY5UnNorkTFcdBQAGpgjWehkfGVqAGlJjejEtJZGGJUqjo3mbBTNbc5BTnPKGVtGPBZGhElujX5cw==")


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(uuid.uuid4().hex + ".tmp")
    try:
        with temp.open("w", encoding="utf-8") as file:
            json.dump(data, file, ensure_ascii=False)
            file.flush()
            os.fsync(file.fileno())
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def cancelled_check(cancelled):
    if cancelled.is_set():
        raise JobCancelled("已取消准备，原有引擎和聊天数据保持不变。")


def version_key(version):
    match = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta|rc)\.(\d+))?", version)
    if not match:
        raise ValueError("无法识别 DSH 版本。")
    major, minor, patch, kind, rev = match.groups()
    return int(major), int(minor), int(patch), ("alpha", "beta", "rc", None).index(kind), int(rev or 0)


def upstream_version(current):
    import requests
    with requests.get(REGISTRY + "-/package/@deepseek-ai%2fdsh/dist-tags", timeout=20) as response:
        response.raise_for_status()
        latest = response.json()["latest"]
    return max((current, latest, VERSION), key=version_key)


def _extract(archive, directory, cancelled):
    import requests
    url, expected = archive
    digest = hashlib.sha512()
    with tempfile.TemporaryFile(dir=directory) as file:
        with requests.get(REGISTRY + url, stream=True, timeout=(15, 60)) as response:
            response.raise_for_status()
            for chunk in response.iter_content(256 * 1024):
                cancelled_check(cancelled)
                digest.update(chunk)
                file.write(chunk)
        if "sha512-" + base64.b64encode(digest.digest()).decode() != expected:
            raise RuntimeError("DSH 安装组件校验失败，请重新下载。")
        file.seek(0)
        with tarfile.open(fileobj=file, mode="r:gz") as tgz:
            tgz.extractall(directory, filter="data")


def _run(command, cwd, env, cancelled):
    with tempfile.TemporaryFile(dir=cwd) as output:
        with subprocess.Popen(command, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                              stdout=output, stderr=output, **subprocess_kwargs_no_window()) as proc:
            while proc.poll() is None:
                if cancelled.wait(.3):
                    proc.kill()
                    proc.wait()
                    cancelled_check(cancelled)
            if proc.returncode:
                output.seek(0)
                codes = re.findall(rb"\b(?:ERR_[A-Z_]+|E[A-Z]{3,30})\b", output.read())
                detail = codes[-1].decode() if codes else str(proc.returncode)
                raise RuntimeError(f"安装 DSH 依赖失败（{detail}），请检查网络与磁盘后重试。")


def checksum(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def bundle_info(folder=HERE):
    manifest = read_json(folder / "dsh-runtime.json")
    archive = folder / "dsh-runtime.zip"
    if (manifest.get("version") != VERSION or manifest.get("lock") != checksum(HERE / "package-lock.json")
            or not archive.is_file() or manifest.get("sha256") != checksum(archive)):
        raise RuntimeError("随应用提供的 DSH 运行包缺失或校验失败，请重新解压完整的 Cowork 安装包。")
    return manifest


def unpack_bundle(folder, target, cancelled, progress):
    progress("正在校验随应用提供的 DSH 运行包…")
    manifest = bundle_info(folder)
    cancelled_check(cancelled)
    target.mkdir(parents=True)
    with zipfile.ZipFile(folder / "dsh-runtime.zip") as archive:
        for index, member in enumerate(archive.infolist()):
            if index % 500 == 0:
                progress(f"正在准备内置 DSH 引擎… {index * 100 // len(archive.filelist)}%")
            cancelled_check(cancelled)
            name = member.filename
            parts = name.split("/")
            if (any(part in ("", ".", "..") for part in parts) or "\\" in name or ":" in name
                    or (parts[0] not in {"bridge", "node_modules"} and name not in {"package.json", "package-lock.json"})):
                raise ValueError("DSH 运行包文件路径无效。")
            destination = Path(long_path(target.joinpath(*parts)))
            destination.parent.mkdir(exist_ok=True, parents=True)
            with archive.open(member) as source, destination.open("xb") as output:
                shutil.copyfileobj(source, output, 1024 * 1024)
    if checksum(target / "package-lock.json") != manifest["lock"]:
        raise RuntimeError("DSH 运行包的依赖锁定文件不匹配。")


def install(target, version, cancelled, progress):
    if os.name != "nt" or platform.machine().lower() not in ("amd64", "x86_64"):
        raise RuntimeError("当前 DSH 运行包支持 Windows x64。")
    if version == VERSION and (getattr(sys, "frozen", False) or (HERE / "dsh-runtime.json").is_file()):
        return unpack_bundle(HERE, target, cancelled, progress)
    progress("正在准备独立的 Node.js 和包管理器…")
    target.mkdir(parents=True)
    with tempfile.TemporaryDirectory(dir=target.parent) as staging:
        staging = Path(staging)
        node = read_json(HERE / "package-lock.json")["packages"]["node_modules/node-win-x64"]
        _extract((node["resolved"].removeprefix(REGISTRY), node["integrity"]), staging, cancelled)
        executable = staging / "node.exe"
        shutil.move(staging / "package/bin/node.exe", executable)
        _extract(NPM, staging, cancelled)
        packages = {**PACKAGES, "@deepseek-ai/dsh": version, "@deepseek-ai/dsh-host-authentication-desktop": version}
        write_json(target / "package.json", {"private": True, "dependencies": packages})
        locked = version == VERSION
        if locked:
            shutil.copyfile(HERE / "package-lock.json", target / "package-lock.json")
        progress(f"正在安装 DSH {version} 及原生插件，首次下载需要几分钟…")
        env = {key: value for key, value in os.environ.items()
               if not key.upper().startswith(("NPM_CONFIG_", "NODE_OPTIONS", "DSH_", "DEEPSEEK_"))}
        env.update(PATH=str(staging) + os.pathsep + env.get("PATH", ""),
                   npm_config_cache=str(target.parent.parent / "npm-cache"), npm_config_userconfig=os.devnull)
        _run([executable, staging / "package/bin/npm-cli.js", "ci" if locked else "install", "--no-fund",
              "--no-audit", "--ignore-scripts", "--fetch-retries=2", "--registry=" + REGISTRY], target, env, cancelled)
    shutil.copytree(HERE / "client", target / "node_modules/@cowork/dsh-client")
    write_json(target / "bridge/package.json", {"name": "@cowork/dsh-runtime", "private": True, "version": version,
               "dependencies": {"@deepseek-ai/dsh": version, "@cowork/dsh-client": "1.0.0"}})
    for key, expected in packages.items():
        if read_json(target / "node_modules" / key / "package.json").get("version") != expected:
            raise RuntimeError("安装的 DSH 组件版本不一致。")


def long_path(path):
    """Win32 file APIs still enforce MAX_PATH for profile data under long workspace names."""
    value = os.path.abspath(path)
    if os.name != "nt" or value.startswith("\\\\?\\"):
        return value
    return "\\\\?\\UNC\\" + value[2:] if value.startswith("\\\\") else "\\\\?\\" + value


def sync_client(folder):
    """Refresh Cowork's own UI module when the desktop updates independently of DSH."""
    target = folder / "node_modules/@cowork/dsh-client/client.mjs"
    source = HERE / "client/client.mjs"
    if target.is_file() and target.read_bytes() != source.read_bytes():
        temp = target.with_suffix(".tmp")
        try:
            shutil.copyfile(source, temp)
            os.replace(temp, target)
        finally:
            temp.unlink(missing_ok=True)


def copy_home(source, target, *, replace_profile=False):
    # Preserve relative pnpm links. Never follow a symlink into another user's installation.
    if source.exists():
        ignored = shutil.ignore_patterns("*.lock", "*.pid")
        def skip(folder, names):
            entries = ignored(folder, names)
            if replace_profile and Path(folder) == Path(long_path(source / "profiles")):
                entries.add("desktop")
            return entries
        shutil.copytree(long_path(source), long_path(target), symlinks=True, ignore=skip)


def copy_runtime(source, target, cancelled):
    """Reimport the profile using the already installed runtime, including offline."""
    root = long_path(source)
    def skip(folder, names):
        cancelled_check(cancelled)
        return {"home"} if folder == root else set()
    shutil.copytree(root, long_path(target), symlinks=True, ignore=skip)


def verify_session(folder, version, cancelled):
    """Exercise a fresh managed session offline, never the user's profile or model."""
    from .transport import HarnessHost
    with tempfile.TemporaryDirectory(dir=long_path(folder.parent), prefix="check-") as directory:
        home = folder.parent / Path(directory).name
        host = HarnessHost(folder, {"managed": True, "endpoint": "http://127.0.0.1:1",
                                   "api_key": "offline-check"}, version, home=home)
        try:
            _exercise_session(host, home, cancelled)
        finally:
            host.close()


def _exercise_session(host, home, cancelled):
    from .model import native_chunks
    run = uuid.uuid4().hex
    session = host.call("open", cwd=str(home), model="cowork-offline-check")["sessionId"]
    events = host.listen(run, session)
    deadline = time.monotonic() + 35
    def command(action, **args):
        return host.call(action, run=run, session=session, timeout=8, **args)
    checked, result, rounds = False, False, 0
    try:
        command("prompt", request=run, content=[{"type": "text", "text": "Cowork offline compatibility check"}])
        while time.monotonic() < deadline:
            cancelled_check(cancelled)
            try:
                event = events.get(timeout=.25)
            except queue.Empty:
                continue
            if event.get("error"):
                raise RuntimeError(event["error"])
            kind, data = event["type"], event["data"]
            if kind == "model":
                rounds += 1
                names = {tool["name"] for tool in data["tools"]}
                if "cowork" not in names or names - {"cowork", "ask_user_question"} or rounds > 2:
                    raise RuntimeError("DSH 受控工具范围与当前应用不兼容。")
                if rounds == 1:
                    frame = {"type": "tool_call", "id": "test-call", "function": {
                        "name": "cowork", "arguments": '{"action":"search","query":"check"}'}}
                else:
                    if not checked or not any(m["role"] == "tool" and run in json.dumps(m["content"])
                                              for m in data["messages"]):
                        raise RuntimeError("DSH 未传回宿主工具结果。")
                    frame = {"type": "content", "content": "verified"}
                for chunk in native_chunks([frame, {"type": "usage", "usage": {"input_tokens": 2, "output_tokens": 1}},
                                            {"type": "provider_terminal", "status": "completed"}]):
                    command("model/frame", key=data["key"], chunk=chunk)
            elif kind == "cowork" and not checked and data["args"].get("action") == "search":
                checked = True
                command("respond", key=data["key"], value={"text": run})
            elif kind == "assistant/message":
                result = data["text"] == "verified" and (data.get("usage") or {}).get("outputTokens") == 1
            elif kind == "end":
                if data["kind"] == "completed" and checked and result and rounds == 2:
                    return
                break
            elif kind in ("approval/request", "user-questions/request", "cowork", "llm/retry"):
                break
        raise RuntimeError("DSH 离线自检未完成，请保留原版本并检查插件。")
    finally:
        host.detach(run, session)


def import_profile(target, source, cancelled):
    """Recreate external plugins from the user's manifest. Do not import sessions or credentials."""
    source = source.resolve()
    if not (source / "package.json").is_file():
        raise ValueError("未找到可导入的 DSH Profile。")
    manifest = read_json(source / "package.json")
    if not isinstance(manifest.get("dsh", {}).get("profile", {}).get("bundles"), list):
        raise ValueError("DSH Profile 缺少有效的插件清单。")
    profile = target / "home/profiles/desktop"
    if profile.exists():
        raise ValueError("当前版本已存在插件配置，请在原生插件管理器中添加插件。")
    profile.mkdir(parents=True)
    for key, spec in manifest.get("dependencies", {}).items():
        if spec.startswith(("link:", "file:")):
            method, path = spec.split(":", 1)
            manifest["dependencies"][key] = method + ":" + (source / path).resolve().as_posix()
    write_json(profile / "package.json", manifest)
    for name in ("cordis.yml", "cordis.patch.yml", "pnpm-lock.yaml", "pnpm-workspace.yaml"):
        if (source / name).is_file():
            shutil.copyfile(source / name, profile / name)
    if manifest.get("dependencies"):
        modules = target / "node_modules"
        node = modules / "node-win-x64/bin/node.exe"
        env = {**os.environ, "PATH": str(node.parent) + os.pathsep + os.environ.get("PATH", ""),
               "DSH_HOME": str(target / "home")}
        _run([node, "--expose-internals", modules / "pnpm/bin/pnpm.cjs", "install",
              "--ignore-scripts", "--no-frozen-lockfile"], profile, env, cancelled)
    return {name for name in manifest["dsh"]["profile"]["bundles"] if isinstance(name, str)}
