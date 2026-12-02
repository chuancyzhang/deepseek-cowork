"""Synchronize a package-bound brand. The renderer never requests remote images."""
import hashlib
import json
import logging
import os
from pathlib import Path
import re
import struct
import threading
import uuid
from urllib.parse import urlsplit

import httpx

from core.enterprise_connection import read_connection
from core.platform_runtime import platform_runtime

log = logging.getLogger(__name__)
SLOTS = {"light", "dark", "backed", "favicon"}
MAX_PNG = 128 * 1024


def tenant_key(connection):
    return hashlib.sha256((connection["platform_id"] + "\n" + connection["platform_url"]).encode()).hexdigest()


def valid_brand(brand):
    if not isinstance(brand, dict):
        return False
    name = brand.get("display_name")
    images = brand.get("images")
    return (type(brand.get("revision")) is int and 0 < brand["revision"] <= 2**53-1
            and isinstance(name, str) and len(name) <= 40 and not any(ord(c) < 32 for c in name)
            and isinstance(images, dict) and set(images) <= SLOTS
            and all(isinstance(h, str) and re.fullmatch("[0-9a-f]{64}", h) for h in images.values()))


def valid_png(blob, digest, size):
    return (len(blob) <= MAX_PNG and blob.startswith(b"\x89PNG\r\n\x1a\n")
            and blob[12:16] == b"IHDR" and blob[16:24] == struct.pack(">II", size, size)
            and hashlib.sha256(blob).hexdigest() == digest)


def read_limited(path, limit):
    with path.open("rb") as stream:
        return stream.read(limit + 1)


def local_revision(manifest, conn):
    try:
        brand = json.loads(read_limited(manifest, 8192))
        if (not valid_brand(brand) or brand.get("schema_version") != 1
                or any(brand.get(k) != conn[k] for k in ("platform_id", "platform_url"))):
            return 0
        for slot, digest in brand["images"].items():
            png = read_limited(manifest.parent / "enterprise-brand" / (digest + ".png"), MAX_PNG)
            if not valid_png(png, digest, 32 if slot == "favicon" else 128):
                return 0
        return brand["revision"]
    except (OSError, ValueError):
        return 0


def atomic_write(target, blob):
    target.parent.mkdir(parents=True, exist_ok=True)
    temp = target.with_name(uuid.uuid4().hex + ".tmp")
    try:
        temp.write_bytes(blob)
        temp.replace(target)
    finally:
        temp.unlink(missing_ok=True)


def download(client, url, limit):
    with client.stream("GET", url) as response:
        response.raise_for_status()
        buf = bytearray()
        for chunk in response.iter_bytes(16384):
            if len(buf) + len(chunk) > limit:
                raise ValueError("brand_resource_too_large")
            buf.extend(chunk)
        return bytes(buf)


class BrandingSync:
    def __init__(self, data_dir, publish):
        self.root = Path(data_dir) / "enterprise-branding"
        self.publish = publish
        self.lock = threading.Lock()

    def start(self):
        install = os.environ.get("COWORK_DESKTOP_INSTALL_DIR")
        if not install or not (Path(install) / "enterprise_connection.json").is_file() or not self.lock.acquire(False):
            return
        def run():
            try:
                self.sync(Path(install))
            except (OSError, ValueError, httpx.HTTPError) as exc:
                log.warning("branding.sync_failed reason=%s", type(exc).__name__)
            finally:
                self.lock.release()
        threading.Thread(target=run, name="enterprise-branding", daemon=True).start()

    def sync(self, install, transport=None):
        conn = read_connection(install)
        if not conn:
            return
        url = conn["platform_url"]
        folder = platform_runtime.filesystem_path(self.root / tenant_key(conn))
        manifest = folder / "manifest.json"
        local = max(local_revision(manifest, conn), local_revision(install / "enterprise_brand.json", conn))
        with httpx.Client(transport=transport, timeout=10, follow_redirects=False,
                          trust_env=urlsplit(url).hostname not in {"localhost", "127.0.0.1", "::1"}) as client:
            info = json.loads(download(client, url + "/api/v1/platform-info", 128 * 1024))
            if not isinstance(info, dict) or info.get("platform_id") != conn["platform_id"]:
                raise ValueError("brand_platform_mismatch")
            brand = info.get("branding")
            if brand is None:
                return  # Older platforms do not publish a display identity.
            if not valid_brand(brand):
                raise ValueError("invalid_brand_manifest")
            if brand["revision"] <= local:
                return
            for slot, digest in brand["images"].items():
                target = folder / "enterprise-brand" / (digest + ".png")
                size = 32 if slot == "favicon" else 128
                if target.exists() and valid_png(read_limited(target, MAX_PNG), digest, size):
                    continue
                blob = download(client, url + "/api/v1/branding/assets/" + digest + ".png", MAX_PNG)
                if not valid_png(blob, digest, size):
                    raise ValueError("invalid_brand_asset")
                atomic_write(target, blob)
        if read_connection(install) != conn or local_revision(manifest, conn) > brand["revision"]:
            return
        snapshot = {k: brand[k] for k in ("display_name", "images", "revision")}
        snapshot.update(schema_version=1, platform_id=conn["platform_id"], platform_url=url)
        atomic_write(manifest, json.dumps(snapshot, ensure_ascii=False).encode())
        log.info("branding.synced platform=%s revision=%s", conn["platform_id"], brand["revision"])
        self.publish({"event": "branding_changed"})
