"""Build the Windows offline DSH runtime from the app lock, never from a user profile."""
import os
from pathlib import Path
import shutil
import sys
import tempfile
import threading
import zipfile

from core.engines.dsh import release
from core.engines.dsh.transport import HarnessHost


def build(output):
    output.mkdir(parents=True, exist_ok=True)
    cancelled = threading.Event()
    staging = Path(tempfile.mkdtemp(dir=output.parent))
    try:
        runtime = staging / "runtime"
        release.install(runtime, release.VERSION, cancelled, print)
        host = HarnessHost(runtime, None, release.VERSION, home=staging / "probe")
        try:
            host.call("check")
        finally:
            host.close()
        release.verify_session(runtime, release.VERSION, cancelled)
        archive = staging / "dsh-runtime.zip"
        size = 0
        with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as bundle:
            tree = Path(release.long_path(runtime))
            for path in sorted(tree.rglob("*")):
                relative = path.relative_to(tree)
                if path.is_symlink() or path.is_junction():
                    raise ValueError(f"Unexpected link in DSH release: {relative}")
                if path.is_dir():
                    continue
                if (relative.parts[0] not in ("bridge", "node_modules", "package.json", "package-lock.json")
                        or path.name in (".env", ".credentials.yaml", ".npmrc")):
                    raise ValueError(f"Unexpected file in DSH release: {relative}")
                info = zipfile.ZipInfo(relative.as_posix(), (2020, 1, 1, 0, 0, 0))
                info.compress_type = zipfile.ZIP_DEFLATED
                with path.open("rb") as source, bundle.open(info, "w") as target:
                    shutil.copyfileobj(source, target, 1024 * 1024)
                size += path.stat().st_size
        manifest = {"version": release.VERSION, "lock": release.checksum(runtime / "package-lock.json"),
                    "sha256": release.checksum(archive), "unpacked": size, "compressed": archive.stat().st_size}
        os.replace(archive, output / archive.name)
        release.write_json(output / "dsh-runtime.json", manifest)
        print("Bundled offline DSH:", release.bundle_info(output))
    finally:
        shutil.rmtree(release.long_path(staging))


if __name__ == "__main__":
    build(Path(sys.argv[1]).resolve())
