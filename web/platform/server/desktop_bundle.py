"""Windows v2 release format shared by the packer, bootstrapper, updater and enterprise server.

The ZIP contains an immediately runnable launcher, a bounded XZ index and solid
groups. A minus sign in a file recipe identifies a block present at that path
in every release since FIRST. No installed executable is ever run by the reader.
"""
from __future__ import annotations

import hashlib
import json
import lzma
from pathlib import Path
import re
import shutil
import stat
import tempfile
import zipfile

FIRST = "5.5.1"
MANIFEST = "latest-desktop-windows-x64-v2.json"
ROOT = "Cowork/"
SETUP = ".cowork-setup/"
INDEX = SETUP + "index.xz"
HELPER = SETUP + "prepare.exe"
LAUNCHER = "deepseek-cowork.exe"
IDENTITY = "desktop-release.json"
INVENTORY = "desktop-files.json"
DSH = "resources/service/_internal/core/engines/dsh/dsh-runtime.zip"
DSH_META = DSH[:-3] + "json"
CONNECTION = "enterprise_connection.json"
BRAND = "enterprise_brand.json"
FIXED = (2020, 1, 1, 0, 0, 0)
MIB = 1024 * 1024
MAX_GROUP = 96 * MIB
MAX_INDEX = 48 * MIB
SHA = re.compile("[0-9a-f]{64}")
VERSION = re.compile(r"\d+\.\d+\.\d+")
# Translating to a four-symbol alphabet gives stable, content-defined boundaries
# across shifted binary and textual data. Min/max also bound degenerate inputs.
_ALPHABET = bytes((i ^ (i >> 3) ^ (i >> 5)) & 3 for i in range(256))
_ANCHOR = bytes([2, 0, 1, 3, 2, 3, 0])


def chunks(data):
    if len(data) <= 16384:
        yield data
        return
    labels = data.translate(_ALPHABET)
    start = 0
    while start < len(data):
        end = min(start + 65536, len(data))
        pos = labels.find(_ANCHOR, start + 8192, end)
        if pos >= 0:
            end = pos + len(_ANCHOR)
        yield data[start:end]
        start = end


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode()


def sha(data):
    return hashlib.sha256(data).hexdigest()


def file_hash(path):
    with Path(path).open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def filename(version, kind):
    stem = "cowork-desktop" if kind == "full" else "cowork-desktop-update"
    return f"{stem}-v{version}-windows-x64.zip"


def version_key(version):
    if not isinstance(version, str) or not VERSION.fullmatch(version):
        raise ValueError("安装包版本号无效。")
    return tuple(map(int, version.split(".")))


def require(ok, message="安装包的文件索引无效，请重新获取完整安装包。"):
    if not ok:
        raise ValueError(message)


def validate_manifest(record):
    require(isinstance(record, dict) and type(record.get("schema_version")) is int and record["schema_version"] == 2 and record.get("app_layout") == "electron"
            and record.get("target_os") == "windows" and record.get("arch") == "x64"
            and isinstance(record.get("notes", ""), str), "新版工作台更新清单格式无效。")
    version, packages = record.get("version"), record.get("packages")
    require(version_key(version) >= version_key(FIRST) and isinstance(packages, dict)
            and set(packages) in ({"full"}, {"full", "incremental"}))
    for kind, item in packages.items():
        require(isinstance(item, dict) and item.get("filename") == filename(version, kind)
                and type(item.get("size")) is int and item["size"] > 0
                and isinstance(item.get("sha256"), str) and SHA.fullmatch(item["sha256"]), "安装包名称、大小或校验值无效。")
        if kind == "incremental":
            require(version != FIRST and item.get("minimum_version") == FIRST
                    and isinstance(item.get("baseline_id"), str) and SHA.fullmatch(item["baseline_id"]))
    return record


def safe(name):
    require(isinstance(name, str) and len(name) <= 256 and all(
        part and part[-1] not in ". " and not re.search(r'[\\:*?"<>|\x00-\x1f]', part)
        and not re.fullmatch(r"(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?", part, re.I)
        for part in name.split("/")), "安装包文件路径无效。")
    require(name.split("/")[0].lower() not in {"user_data", ".cowork-update", ".git", ".env", ".cowork-expand"},
            "安装包包含保留目录。")
    return name


def is_brand(name):
    return name in (BRAND, CONNECTION) or re.fullmatch(r"enterprise-brand/[0-9a-f]{64}\.png", name)


def put(archive, name, data):
    info = zipfile.ZipInfo(ROOT + safe(name), FIXED)
    info.create_system = 3
    info.external_attr = 0o100644 << 16
    archive.writestr(info, data)


def unpack(data, limit):
    try:
        decoder = lzma.LZMADecompressor(format=lzma.FORMAT_XZ, memlimit=128 * MIB)
        plain = decoder.decompress(data, max_length=limit + 1)
        require(decoder.eof and not decoder.unused_data and len(plain) <= limit)
        return plain
    except lzma.LZMAError as exc:
        raise ValueError("压缩数据校验失败，请重新获取安装包。") from exc


def read_index(data):
    try:
        record = json.loads(unpack(data, MAX_INDEX))
        require(isinstance(record, dict) and record.get("schema") == 2
                and record["kind"] in ("full", "incremental")
                and version_key(record["version"]) >= version_key(FIRST)
                and SHA.fullmatch(record["baseline_id"]))
        return record
    except (TypeError, KeyError, RecursionError) as exc:
        raise ValueError("安装包索引损坏。") from exc


def reduced(index):
    """Make the update view from the full bundle, without unpacking any program."""
    require(index["delta"] and index["kind"] == "full")
    stable = set(index["stable"])
    files = {k: (row[:2] if k in stable else row) for k, row in index["files"].items()
             if k not in (DSH, DSH_META)}
    groups = {k: row for k, row in index["groups"].items() if k.startswith(SETUP + "new-")}
    return dict(index, files=files, groups=groups, inner=[], stable=[], kind="incremental", helper="")


def rewrite(archive, output, *, incremental=False, additions=None):
    """Only transport data changes here. Brand files never enter a shared block set."""
    index = read_index(archive.read(ROOT + INDEX))
    if incremental:
        index = reduced(index)
    names = [LAUNCHER, IDENTITY] + ([] if incremental else [HELPER])
    with zipfile.ZipFile(output, "w") as target:
        for name in names + sorted(index["groups"]):
            put(target, name, archive.read(ROOT + name))
        put(target, INDEX, lzma.compress(encode(index), preset=3) if incremental else archive.read(ROOT + INDEX))
        for name, data in sorted((additions or {}).items()):
            require(is_brand(name))
            put(target, name, data)


class Bundle:
    """Read either an extracted portable package or its unopened outer ZIP."""

    def __init__(self, source):
        self.source = source
        if isinstance(source, zipfile.ZipFile):
            members = source.infolist()
            require(len(members) <= 4096)
            for info in members:
                require(info.filename.startswith(ROOT) and info.compress_type == zipfile.ZIP_STORED
                        and stat.S_IFMT(info.external_attr >> 16) in (0, stat.S_IFREG)
                        and not info.flag_bits & 1)
            names = [safe(m.filename[len(ROOT):]) for m in members]
        else:
            names = [LAUNCHER, IDENTITY]
            for prefix in (SETUP, "enterprise-brand/"):
                folder = source / prefix
                if folder.exists():
                    require(not folder.is_symlink() and not folder.is_junction())
                    names += [safe(prefix + p.name) for p in folder.iterdir()]
            names += [k for k in (CONNECTION, BRAND) if (source / k).exists()]
        require(len(set(n.casefold() for n in names)) == len(names))
        self.names = set(names)
        self.direct = {}
        self.inventory = {}
        try:
            self.index = read_index(self.read(INDEX, 24 * MIB))
            self.kind = self.index["kind"]
            self._validate()
        except (TypeError, KeyError, IndexError, AttributeError, RecursionError) as exc:
            raise ValueError("安装包索引损坏。") from exc

    def read(self, name, limit):
        require(name in self.names)
        if isinstance(self.source, zipfile.ZipFile):
            info = self.source.getinfo(ROOT + name)
            require(info.file_size <= limit)
            return self.source.read(info)
        path = self.source / name
        require(not path.is_symlink() and path.is_file() and path.stat().st_size <= limit)
        return path.read_bytes()

    def _validate(self):
        index = self.index
        full = self.kind == "full"
        require(isinstance(index["delta"], bool) and index["delta"] == (index["version"] != FIRST)
                and isinstance(index["stable"], list) and set(index["stable"]) <= index["files"].keys()
                and isinstance(index["inner"], list))
        expected = {INDEX, IDENTITY, LAUNCHER}
        if full:
            require(sha(self.read(HELPER, 64 * MIB)) == index["helper"])
            expected.add(HELPER)
        else:
            require(index["delta"] and index["version"] != FIRST and not index["inner"])
        for key, row in index["groups"].items():
            require(re.fullmatch(r"\.cowork-setup/(base|new|dsh)-\d{4}\.xz", key)
                    and (full or key.startswith(SETUP + "new-")) and SHA.fullmatch(row[0])
                    and all(type(s) is int and 0 <= s <= MAX_GROUP for s in row[1])
                    and sum(row[1]) <= MAX_GROUP)
            expected.add(key)
        for key in self.names:
            if key in (LAUNCHER, IDENTITY) or is_brand(key):
                data = self.read(key, 4 * MIB if key == LAUNCHER else MIB)
                if key.startswith("enterprise-brand/"):
                    require(key == "enterprise-brand/" + sha(data) + ".png")
                self.direct[key] = data
                expected.add(key)
        require(expected == self.names and (CONNECTION in expected) == (BRAND in expected))
        self.identity = json.loads(self.direct[IDENTITY])
        require(self.identity == dict(schema_version=1, app_layout="electron", target="windows-x64",
                                     runtime_exe="cowork-app.exe", version=index["version"]))
        require(len(index["files"]) <= 50000 and len(index["inner"]) <= 100000)
        for name, row in index["files"].items():
            require(safe(name) and name.split("/")[0].casefold() not in
                    {SETUP.rstrip("/"), INVENTORY, CONNECTION, BRAND, "enterprise-brand"}
                    and not is_brand(name) and type(row[0]) is int and 0 <= row[0] <= 1024 * MIB
                    and SHA.fullmatch(row[1]) and len(row) in (2, 3))
            if len(row) == 3:
                require(isinstance(row[2], list) and all(SHA.fullmatch(s.removeprefix("-")) for s in row[2]))
            elif full:
                require(name in (LAUNCHER, IDENTITY, DSH))
            self.inventory[name] = dict(size=row[0], sha256=row[1])
        require({IDENTITY, LAUNCHER, "cowork-app.exe", "resources/app.asar",
                 "resources/service/cowork-service.exe"} <= self.inventory.keys())
        require((DSH in self.inventory) == full and (DSH_META in self.inventory) == full)
        if not full:
            require(not {DSH, DSH_META}.intersection(name.casefold() for name in self.inventory))
        for name, data in self.direct.items():
            actual = dict(size=len(data), sha256=sha(data))
            if name in (LAUNCHER, IDENTITY):
                require(self.inventory[name] == actual)
            self.inventory[name] = actual
        require(len({name.casefold() for name in [*self.inventory, INVENTORY]}) == len(self.inventory) + 1
                and sum(row["size"] for row in self.inventory.values()) <= 4 * 1024 * MIB)
        if full:
            require(index["inner"] and sum(s for _, s, _ in index["inner"]) <= 2 * 1024 * MIB)
            for name, size, refs in index["inner"]:
                require(type(size) is int and size >= 0 and isinstance(refs, list)
                        and all(isinstance(ref, str) and SHA.fullmatch(ref) for ref in refs)
                        and name.split("/")[0] in {"bridge", "node_modules", "package.json", "package-lock.json"}
                        and not any(part in ("", ".", "..") for part in name.split("/"))
                        and "\\" not in name and ":" not in name)
        self.total = sum(sum(row[1]) for row in index["groups"].values())
        require(self.total <= 5 * 1024 * MIB)

    def installed_files(self, previous=None):
        inventory = dict(self.inventory)
        if self.kind == "incremental":
            require(previous, "缺少已安装版本清单，请使用完整安装包。")
            for name in (DSH, DSH_META):
                if name in previous:
                    inventory[name] = previous[name]
        raw = encode({"schema_version": 1, "files": {k: v for k, v in inventory.items() if k != CONNECTION}})
        require(len(raw) <= 16 * MIB)
        inventory[INVENTORY] = dict(size=len(raw), sha256=sha(raw))
        return inventory, raw

    def _load(self, cache, check, progress):
        offsets = {}
        for number, (name, (digest, sizes)) in enumerate(self.index["groups"].items()):
            check()
            data = self.read(name, MAX_GROUP + MIB)
            require(sha(data) == digest, "安装包数据块校验失败，请重新获取安装包。")
            size = sum(sizes)
            block = memoryview(unpack(data, size))
            require(len(block) == size)
            offset = cache.tell()
            cache.write(block)
            for length in sizes:
                offsets[sha(block[:length])] = (offset, length)
                block = block[length:]
                offset += length
            progress("正在解压程序文件…", int(45 * (number + 1) / len(self.index["groups"])))
        return offsets

    def restore(self, folder, names, inventory_bytes, *, original=None, check=lambda: None,
                progress=lambda message, percent: None):
        """Write only into a new staging directory; never mutate the live installation."""
        needed = self.total + sum(self.inventory[name]["size"] for name in names if name in self.inventory)
        if shutil.disk_usage(folder).free < needed:
            raise ValueError(f"磁盘空间不足，请至少留出 {(needed + MIB - 1) // MIB} MB 后重试。")
        with tempfile.TemporaryFile(dir=folder) as cache:
            offsets = self._load(cache, check, progress)

            def content(refs, old):
                for ref in refs:
                    digest = ref.removeprefix("-")
                    if digest in offsets:
                        offset, length = offsets[digest]
                        cache.seek(offset)
                        yield cache.read(length)
                    else:
                        require(digest in old, "本地程序文件缺失或已改变，请使用完整安装包修复。")
                        yield old[digest]

            for i, name in enumerate(names):
                check()
                require(name in self.inventory or name == INVENTORY)
                path = folder / name
                path.parent.mkdir(parents=True, exist_ok=True)
                with path.open("x+b") as dest:
                    if name == INVENTORY:
                        dest.write(inventory_bytes)
                    elif name in self.direct:
                        dest.write(self.direct[name])
                    elif name == DSH:
                        progress("正在还原内置执行引擎…", 90)
                        with zipfile.ZipFile(dest, "w") as archive:
                            for member, length, refs in self.index["inner"]:
                                check()
                                info = zipfile.ZipInfo(member, FIXED)
                                info.create_system = 0
                                info.compress_type = zipfile.ZIP_DEFLATED
                                with archive.open(info, "w") as out:
                                    size = 0
                                    for piece in content(refs, {}):
                                        size += len(piece)
                                        require(size <= length)
                                        out.write(piece)
                                    require(size == length)
                    else:
                        row = self.index["files"][name]
                        require(len(row) == 3, "本地程序文件缺失或已改变，请使用完整安装包修复。")
                        old = {}
                        if self.kind == "incremental" and any(s.startswith("-") for s in row[2]):
                            require(original is not None and name in original, "缺少更新所需的原文件，请使用完整安装包。")
                            with open(original[name]["full_path"], "rb") as source:
                                require(original[name]["size"] <= 1024 * MIB, "本地程序文件过大，请使用完整安装包。")
                                old = {sha(chunk): chunk for chunk in chunks(source.read())}
                        for piece in content(row[2], old):
                            require(dest.tell() + len(piece) <= row[0])
                            dest.write(piece)
                    if name != INVENTORY:
                        expected = self.inventory[name]
                        length = dest.tell()
                        dest.seek(0)
                        require(length == expected["size"] and hashlib.file_digest(dest, "sha256").hexdigest() == expected["sha256"],
                                "还原后文件校验失败：" + name)
                if i % 100 == 0:
                    progress("正在校验还原文件…", 45 + int(45 * (i + 1) / len(names)))
