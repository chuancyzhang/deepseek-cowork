"""Published display identity, independent of the enterprise connection contract."""
import base64
import binascii
import hashlib
import html
import io
import time
import warnings

from PIL import Image, ImageOps
from sqlalchemy import select, update

from .database import BrandImage, ClientRelease, PlatformBranding
from .security import PlatformError

DEFAULT_NAME = "DeepSeek Cowork"
MAX_UPLOAD = 2 * 1024 * 1024
PIXEL_LIMIT = 16_000_000
Image.MAX_IMAGE_PIXELS = PIXEL_LIMIT


def published(db, *, lock=False):
    query = select(PlatformBranding).where(PlatformBranding.id == 1)
    return db.scalar(query.with_for_update() if lock else query)


def describe(row):
    return {"revision": row.revision, "display_name": row.display_name,
            "name": row.display_name or DEFAULT_NAME, "images": dict(row.images),
            "is_default": not row.display_name and not row.images}


def image_url(prefix, digest):
    return f"{prefix}/api/v1/branding/assets/{digest}.png"


def with_asset_urls(brand, prefix):
    return {**brand, "assets": {slot: {"sha256": digest, "url": image_url(prefix, digest)}
                                for slot, digest in brand["images"].items()}}


def chrome(brand, prefix):
    images = brand["images"]
    icon = image_url(prefix, images["favicon"]) if images.get("favicon") else prefix + "/assets/brand-default.svg"
    favicon = f'<link rel="icon" href="{html.escape(icon, quote=True)}">'
    light = image_url(prefix, images["light"]) if images.get("light") else prefix + "/assets/brand-default.svg"
    dark = images.get("dark") or images.get("backed")
    source = (f'<source media="(prefers-color-scheme: dark)" srcset="{html.escape(image_url(prefix, dark), quote=True)}">'
              if dark else "")
    picture = f'<picture class="brand-picture">{source}<img width="28" height="28" alt="" src="{html.escape(light, quote=True)}"></picture>'
    return favicon, picture


def png_bytes(image):
    out = io.BytesIO()
    image.save(out, format="PNG")
    return out.getvalue()


def normalize_image(value, slot):
    try:
        if not isinstance(value, str) or len(value) > 4 * ((MAX_UPLOAD + 2) // 3):
            raise ValueError()
        raw = base64.b64decode(value, validate=True)
        if not 0 < len(raw) <= MAX_UPLOAD:
            raise ValueError()
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(raw), formats=["PNG", "WEBP", "JPEG"]) as source:
                if max(source.size) > 4096 or source.width * source.height > PIXEL_LIMIT or getattr(source, "n_frames", 1) != 1:
                    raise ValueError()
                image = ImageOps.exif_transpose(source).convert("RGBA")
        image.thumbnail((128, 128), Image.Resampling.LANCZOS)
        canvas = Image.new("RGBA", (128, 128))
        canvas.alpha_composite(image, ((128 - image.width) // 2, (128 - image.height) // 2))
        result = {slot: png_bytes(canvas)}
        if slot == "light":
            result["favicon"] = png_bytes(canvas.resize((32, 32), Image.Resampling.LANCZOS))
            backed = Image.new("RGBA", canvas.size, "#e7eaed")
            backed.alpha_composite(canvas)
            result["backed"] = png_bytes(backed)
        return result
    except (ValueError, OSError, SyntaxError, binascii.Error,
            Image.DecompressionBombWarning, Image.DecompressionBombError):
        raise PlatformError("invalid_brand_image", "请选择 2 MiB 以内的单帧 PNG、WebP 或 JPEG，单边不超过 4096px，总像素不超过 1600 万。") from None


def publish(database, actor, payload):
    revision = payload.get("expected_revision")
    reset = payload.get("reset", False)
    name = payload.get("display_name", "")
    if (type(revision) is not int or type(reset) is not bool or not isinstance(name, str)
            or len(name.strip()) > 40 or any(ord(char) < 32 for char in name)):
        raise PlatformError("invalid_branding", "请核对品牌修订及显示名称（最多 40 字）。")
    images = payload.get("images", {})
    if not isinstance(images, dict) or set(images) - {"light", "dark"}:
        raise PlatformError("invalid_branding", "图片设置无效。")
    changes = {}
    for slot, data in images.items():
        if data is None:
            for key in (("light", "backed", "favicon") if slot == "light" else ("dark",)):
                changes[key] = None
        else:
            changes.update(normalize_image(data, slot))
    with database.transaction() as db:
        row = published(db, lock=True)
        refs = {} if reset else dict(row.images)
        def conflict():
            return PlatformError("brand_conflict", "品牌已由其他管理员更新，请核对最新版本后再次发布。", 409)
        if row.revision != revision:
            raise conflict()
        for slot, png in changes.items():
            if reset:
                break
            if png is None:
                refs.pop(slot, None)
                continue
            digest = hashlib.sha256(png).hexdigest()
            refs[slot] = digest
            asset = db.get(BrandImage, digest)
            if asset is None:
                db.add(BrandImage(sha256=digest, png=png))
                db.flush()
            else:
                asset.unreferenced_at = None
        changed = db.execute(update(PlatformBranding).where(PlatformBranding.id == 1, PlatformBranding.revision == revision)
            .values(images=refs, display_name="" if reset else name.strip(), revision=revision + 1,
                    updated_by=actor, updated_at=time.time())).rowcount
        if changed != 1:
            raise conflict()
        database.audit(db, "branding.reset" if reset else "branding.published", member_id=actor, target=str(revision + 1))
        return describe(db.get(PlatformBranding, 1, populate_existing=True))


def cleanup(db, now):
    current = published(db, lock=True)
    keep = set(current.images.values())
    snapshots = db.scalars(select(ClientRelease.brand_snapshot).where(ClientRelease.state.in_(("draft", "processing"))))
    for snapshot in snapshots:
        keep.update((snapshot or {}).get("images", {}).values())
    # Only load image metadata while finding unreferenced hashes.
    for digest, since in db.execute(select(BrandImage.sha256, BrandImage.unreferenced_at)):
        if digest in keep:
            if since is not None:
                db.get(BrandImage, digest).unreferenced_at = None
        elif since is None:
            db.get(BrandImage, digest).unreferenced_at = now
        elif since <= now - 86400:
            db.delete(db.get(BrandImage, digest))
