"""Produce deterministic Windows full bundles and universal cumulative deltas."""
import concurrent.futures
import hashlib
import lzma
import os
from pathlib import Path
import re
import tempfile
import zipfile

from web.platform.server import desktop_bundle as fmt


def previous_index(output, version):
    """Only the immediately preceding published full package is needed, never N patches."""
    if version == fmt.FIRST:
        return None
    explicit = os.environ.get("COWORK_PREVIOUS_FULL")
    candidates = {}
    for file in output.glob("cowork-desktop-v*-windows-x64.zip"):
        match = re.fullmatch(r"cowork-desktop-v(\d+\.\d+\.\d+)-windows-x64\.zip", file.name)
        if match and fmt.version_key(fmt.FIRST) <= fmt.version_key(match[1]) < fmt.version_key(version):
            candidates[fmt.version_key(match[1])] = file
    if not explicit and not candidates:
        raise ValueError("缺少上次发布的标准完整包，请设置 COWORK_PREVIOUS_FULL。")
    path = Path(explicit) if explicit else candidates[max(candidates)]
    with zipfile.ZipFile(path) as archive:
        package = fmt.Bundle(archive)
        old = package.index
        if (package.kind != "full" or fmt.CONNECTION in package.inventory
                or fmt.version_key(old["version"]) >= fmt.version_key(version)
                or candidates and fmt.version_key(old["version"]) < max(candidates)):
            raise ValueError("请指定上一正式版本的标准完整包。")
    print(f"[Packaging] Common block inventory: {path}")
    return old


def _compress(parts, native):
    filters = [{"id": lzma.FILTER_X86}] if native else []
    filters.append({"id": lzma.FILTER_LZMA2, "preset": 5, "dict_size": 32 * fmt.MIB})
    return lzma.compress(b"".join(parts), filters=filters)


def _groups(blobs, needed):
    # Keep common bytes out of delta groups, including blocks deduplicated across paths.
    buckets = {}
    for digest, (kind, native, data) in blobs.items():
        if digest in needed:
            kind = "new"
        buckets.setdefault((kind, native), []).append(data)
    for (kind, native), items in sorted(buckets.items()):
        parts, size = [], 0
        for data in items:
            if size + len(data) > fmt.MAX_GROUP:
                yield kind, native, parts
                parts, size = [], 0
            parts.append(data)
            size += len(data)
        if parts:
            yield kind, native, parts


def _write_blocks(output, index, blobs, needed):
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        tasks = []
        for number, (kind, native, parts) in enumerate(_groups(blobs, needed)):
            key = f"{fmt.SETUP}{kind}-{number:04}.xz"
            tasks.append((key, [len(p) for p in parts], pool.submit(_compress, parts, native)))
        for key, sizes, result in tasks:
            data = result.result()
            fmt.put(output, key, data)
            index["groups"][key] = [fmt.sha(data), sizes]
            print(f"[Packaging] {key}: {sum(sizes)} -> {len(data)}", flush=True)


def _inner(source, blobs):
    records = []
    with zipfile.ZipFile(source) as archive:
        for member in archive.infolist():
            refs = []
            with archive.open(member) as stream:
                first = True
                while piece := stream.read(fmt.MIB):
                    if first:
                        native = piece.startswith(b"MZ")
                        first = False
                    digest = fmt.sha(piece)
                    blobs.setdefault(digest, ("dsh", native, piece))
                    refs.append(digest)
            records.append([member.filename, member.file_size, refs])
    return records


def write(dist, paths, target, version, previous):
    bootstrap = (dist / "cowork-prepare.exe").read_bytes()
    original = previous["files"] if previous else {}
    prior_stable = set(previous["stable"]) if previous else set()
    index = dict(schema=2, kind="full", version=version, delta=previous is not None, helper=fmt.sha(bootstrap),
                 groups={}, files={}, inner=[], stable=[])
    direct, needed, blobs = {}, set(), {}
    # Common membership is an intersection, never just a comparison to the last build.
    baseline = hashlib.sha256()
    for name in sorted(paths, key=lambda n: (Path(n).suffix, Path(n).name, n)):
        if name in ("cowork-prepare.exe", fmt.INVENTORY):
            continue
        path = dist / name
        if name == fmt.DSH:
            index["files"][name] = [path.stat().st_size, fmt.file_hash(path)]
            continue
        data = path.read_bytes()
        row = index["files"][name] = [len(data), fmt.sha(data)]
        if name in (fmt.LAUNCHER, fmt.IDENTITY):
            direct[name] = data
            continue
        old = original.get(name)
        if previous is None or (name in prior_stable and old and old[:2] == row):
            index["stable"].append(name)
        common = {s[1:] for s in old[2] if s.startswith("-")} if old and len(old) == 3 else set()
        refs = []
        for piece in fmt.chunks(data):
            digest = fmt.sha(piece)
            shared = previous is None or digest in common
            if shared:
                baseline.update(fmt.encode([name, digest]))
            elif name != fmt.DSH_META:
                needed.add(digest)
            refs.append(("-" if shared else "") + digest)
            blobs.setdefault(digest, ("base", data.startswith(b"MZ"), piece))
        row.append(refs)
    index["baseline_id"] = baseline.hexdigest()
    index["inner"] = _inner(dist / fmt.DSH, blobs)
    with zipfile.ZipFile(target, "w") as archive:
        for name, data in direct.items():
            fmt.put(archive, name, data)
        fmt.put(archive, fmt.HELPER, bootstrap)
        _write_blocks(archive, index, blobs, needed)
        fmt.put(archive, fmt.INDEX, lzma.compress(fmt.encode(index), preset=3))
    blobs.clear()
    # Exercise exactly the reader shipped in the launcher before making a release visible.
    with zipfile.ZipFile(target) as archive, tempfile.TemporaryDirectory() as directory:
        bundle = fmt.Bundle(archive)
        files, raw = bundle.installed_files()
        bundle.restore(Path(directory), sorted(files, key=lambda n: n == fmt.DSH), raw)
    return fmt.file_hash(target)


def package_info(path, version, kind, baseline=None):
    info = dict(filename=fmt.filename(version, kind), size=path.stat().st_size, sha256=fmt.file_hash(path))
    if kind == "incremental":
        info.update(minimum_version=fmt.FIRST, baseline_id=baseline)
    return info
