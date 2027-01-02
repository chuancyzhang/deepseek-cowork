"""Offline bootstrap. Only an empty install or an interrupted, identical build may resume."""
import os
from pathlib import Path
import shutil
import sys

from web.platform.server import desktop_bundle as fmt


def report(message, percent):
    print(f"{percent}|{message}", flush=True)


def expand(root, progress=report):
    bundle = fmt.Bundle(root)
    fmt.require(bundle.kind == "full", "请在已安装的 Cowork 中选择增量包。")
    inventory, raw = bundle.installed_files()
    work = root / ".cowork-expand"
    token = fmt.sha(raw)
    stage = work / token
    if work.exists():
        fmt.require(not work.is_symlink() and not work.is_junction() and not stage.is_symlink()
                    and not stage.is_junction() and all(child == stage for child in work.iterdir()),
                    "目录中有其他未完成的安装，请将完整包解压到空目录。")
        if stage.exists():
            shutil.rmtree(stage)
    stage.mkdir(parents=True)
    names = sorted(set(inventory) - bundle.direct.keys(), key=lambda k: k == fmt.DSH)
    bundle.restore(stage, names, raw, progress=progress)
    progress("正在完成安装…", 95)
    # Move top-level trees on the same volume. On restart only accept exact
    # matches from the interrupted commit, never merge with a different install.
    for item in list(stage.iterdir()):
        if item.name == fmt.INVENTORY:
            continue
        target = root / item.name
        if target.exists():
            for path in item.rglob("*") if item.is_dir() else [item]:
                if path.is_file():
                    rel = path.relative_to(stage)
                    actual = root / rel
                    fmt.require(actual.resolve().is_relative_to(root.resolve()) and actual.is_file()
                                and fmt.file_hash(actual) == inventory[rel.as_posix()]["sha256"],
                                "目录中存在其他版本文件，请将完整包解压到空目录。")
        else:
            item.rename(target)
    (stage / fmt.INVENTORY).replace(root / fmt.INVENTORY)
    shutil.rmtree(stage)
    work.rmdir()
    progress("程序文件已就绪。", 100)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        root = Path(sys.executable).resolve().parent.parent
        if os.name == "nt" and not str(root).startswith("\\\\?\\"):
            root = Path("\\\\?\\" + str(root))
        expand(root)
    except Exception as error:
        report(f"准备失败，已保留安装文件。请重新打开应用重试。{error}", -1)
        raise SystemExit(1)
