"""Version 2: collaboration facts, separate from private conversation storage."""
import json
import re
import time

from sqlalchemy import Boolean, Float, ForeignKey, Integer, JSON, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from .database import Base, uid


class TeamSpace(Base):
    __tablename__ = "team_spaces"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    name: Mapped[str] = mapped_column(String(120))
    description: Mapped[str] = mapped_column(Text, default="")
    owner_id: Mapped[str] = mapped_column(ForeignKey("members.id"))
    state: Mapped[str] = mapped_column(String(16), default="active")
    model_mode: Mapped[str] = mapped_column(String(16), default="authorized")
    model_ids: Mapped[list] = mapped_column(JSON, default=list)
    allow_personal: Mapped[bool] = mapped_column(Boolean, default=False)
    skills: Mapped[list] = mapped_column(JSON, default=list)
    revision: Mapped[int] = mapped_column(Integer, default=1)
    description_revision: Mapped[int] = mapped_column(Integer, default=1)
    event_version: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[float] = mapped_column(Float, default=time.time)
    updated_at: Mapped[float] = mapped_column(Float, default=time.time)


class SpaceMember(Base):
    __tablename__ = "team_space_members"
    space_id: Mapped[str] = mapped_column(ForeignKey("team_spaces.id"), primary_key=True)
    member_id: Mapped[str] = mapped_column(ForeignKey("members.id"), primary_key=True)
    role: Mapped[str] = mapped_column(String(16), default="member")
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    revision: Mapped[int] = mapped_column(Integer, default=1)
    joined_at: Mapped[float] = mapped_column(Float, default=time.time)


class SpaceInvite(Base):
    __tablename__ = "team_space_invites"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    space_id: Mapped[str] = mapped_column(ForeignKey("team_spaces.id"), index=True)
    recipient_id: Mapped[str] = mapped_column(ForeignKey("members.id"), index=True)
    sender_id: Mapped[str] = mapped_column(ForeignKey("members.id"))
    role: Mapped[str] = mapped_column(String(16), default="member")
    state: Mapped[str] = mapped_column(String(16), default="pending")
    revision: Mapped[int] = mapped_column(Integer, default=1)
    created_at: Mapped[float] = mapped_column(Float, default=time.time)
    expires_at: Mapped[float] = mapped_column(Float)


class SpacePlan(Base):
    __tablename__ = "team_space_plans"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    space_id: Mapped[str] = mapped_column(ForeignKey("team_spaces.id"), index=True)
    title: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text, default="")
    author_id: Mapped[str] = mapped_column(ForeignKey("members.id"))
    assignee_id: Mapped[str] = mapped_column(String(32), default="")
    state: Mapped[str] = mapped_column(String(16), default="pending")
    priority: Mapped[str] = mapped_column(String(16), default="normal")
    inputs: Mapped[list] = mapped_column(JSON, default=list)
    outcomes: Mapped[list] = mapped_column(JSON, default=list)
    completion: Mapped[str] = mapped_column(Text, default="")
    revision: Mapped[int] = mapped_column(Integer, default=1)
    updated_by: Mapped[str] = mapped_column(String(32))
    created_at: Mapped[float] = mapped_column(Float, default=time.time)
    updated_at: Mapped[float] = mapped_column(Float, default=time.time)


class SpaceComment(Base):
    __tablename__ = "team_space_comments"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    space_id: Mapped[str] = mapped_column(ForeignKey("team_spaces.id"), index=True)
    target_kind: Mapped[str] = mapped_column(String(16))
    target_id: Mapped[str] = mapped_column(String(32))
    author_id: Mapped[str] = mapped_column(ForeignKey("members.id"))
    body: Mapped[str] = mapped_column(Text)
    state: Mapped[str] = mapped_column(String(16), default="active")
    revision: Mapped[int] = mapped_column(Integer, default=1)
    created_at: Mapped[float] = mapped_column(Float, default=time.time)
    updated_at: Mapped[float] = mapped_column(Float, default=time.time)


class SpaceActivity(Base):
    __tablename__ = "team_space_activity"
    __table_args__ = (UniqueConstraint("space_id", "sequence"),)
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    space_id: Mapped[str] = mapped_column(ForeignKey("team_spaces.id"), index=True)
    sequence: Mapped[int] = mapped_column(Integer)
    actor_id: Mapped[str] = mapped_column(String(32))
    kind: Mapped[str] = mapped_column(String(64))
    target_kind: Mapped[str] = mapped_column(String(16))
    target_id: Mapped[str] = mapped_column(String(32))
    details: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[float] = mapped_column(Float, default=time.time)


class SpaceFolder(Base):
    __tablename__ = "team_space_folders"
    __table_args__ = (UniqueConstraint("space_id", "parent_id", "name"),)
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    space_id: Mapped[str] = mapped_column(ForeignKey("team_spaces.id"), index=True)
    parent_id: Mapped[str] = mapped_column(String(32), default="")
    name: Mapped[str] = mapped_column(String(200))
    author_id: Mapped[str] = mapped_column(String(32))


class SpaceUpload(Base):
    __tablename__ = "team_space_uploads"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    space_id: Mapped[str] = mapped_column(ForeignKey("team_spaces.id"), index=True)
    author_id: Mapped[str] = mapped_column(String(32))
    filename: Mapped[str] = mapped_column(String(200))
    size: Mapped[int] = mapped_column(Integer)
    sha256: Mapped[str] = mapped_column(String(64))
    state: Mapped[str] = mapped_column(String(16), default="pending")
    generation: Mapped[str] = mapped_column(String(32), default=uid)
    error: Mapped[str] = mapped_column(String(200), default="")
    created_at: Mapped[float] = mapped_column(Float, default=time.time)
    updated_at: Mapped[float] = mapped_column(Float, default=time.time)


class SpaceAsset(Base):
    __tablename__ = "team_space_assets"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    space_id: Mapped[str] = mapped_column(ForeignKey("team_spaces.id"), index=True)
    folder_id: Mapped[str] = mapped_column(String(32), default="")
    name: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text, default="")
    author_id: Mapped[str] = mapped_column(String(32))
    state: Mapped[str] = mapped_column(String(16), default="active")
    revision: Mapped[int] = mapped_column(Integer, default=1)
    latest: Mapped[int] = mapped_column(Integer, default=1)
    origin_share_id: Mapped[str] = mapped_column(String(32), default="")
    updated_at: Mapped[float] = mapped_column(Float, default=time.time)


class SpaceAssetRevision(Base):
    __tablename__ = "team_space_asset_revisions"
    __table_args__ = (UniqueConstraint("asset_id", "number"),)
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    space_id: Mapped[str] = mapped_column(ForeignKey("team_spaces.id"), index=True)
    asset_id: Mapped[str] = mapped_column(ForeignKey("team_space_assets.id"), index=True)
    number: Mapped[int] = mapped_column(Integer)
    upload_id: Mapped[str] = mapped_column(ForeignKey("team_space_uploads.id"), unique=True)
    author_id: Mapped[str] = mapped_column(String(32))
    size: Mapped[int] = mapped_column(Integer)
    sha256: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[float] = mapped_column(Float, default=time.time)


def is_shared_method(body):
    """Recognize Cowork exports, including legacy snapshots stored as manual shares."""
    try:
        data = json.loads(body)
    except (ValueError, RecursionError):
        return False
    if (not isinstance(data, dict) or set(data) != {"format", "kind", "payload"}
            or data["format"] != "cowork.shared.v1"):
        return False
    kind, item = data["kind"], data["payload"]
    if not isinstance(item, dict) or not isinstance(item.get("name"), str) or not item["name"].strip():
        return False
    if kind == "app":
        return (set(item) == {"name", "version", "count", "permissions", "hash", "sha256"}
                and len(item["name"]) <= 80 and isinstance(item["version"], str)
                and re.fullmatch(r"\d+\.\d+\.\d+", item["version"]) is not None
                and type(item["count"]) is int and 1 <= item["count"] <= 512
                and isinstance(item["permissions"], list) and len(item["permissions"]) <= 32
                and all(isinstance(v, str) and 0 < len(v) <= 64 for v in item["permissions"])
                and all(isinstance(item[k], str) and re.fullmatch(r"[a-f0-9]{64}", item[k]) for k in ("hash", "sha256")))
    if kind == "task":
        return (item.get("kind") == "cowork-task" and item.get("version") == 1
                and isinstance(item.get("requires_files"), bool) and isinstance(item.get("prompt"), str)
                and bool(item["prompt"].strip()))
    if kind == "expert":
        return (item.get("format") == "cowork.expert.v1" and isinstance(item.get("instructions"), str)
                and bool(item["instructions"].strip()))
    if kind == "kit":
        return isinstance(item.get("parts"), list) and bool(item["parts"])
    return (kind == "board" and isinstance(item.get("columns"), list) and bool(item["columns"])
            and isinstance(item.get("options"), list) and bool(item["options"]))


class SpaceShare(Base):
    __tablename__ = "team_space_shares"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    space_id: Mapped[str] = mapped_column(ForeignKey("team_spaces.id"), index=True)
    author_id: Mapped[str] = mapped_column(String(32))
    plan_id: Mapped[str] = mapped_column(String(32), default="")
    title: Mapped[str] = mapped_column(String(200))
    content_type: Mapped[str] = mapped_column(String(16), default="result", server_default="result")
    state: Mapped[str] = mapped_column(String(16), default="active")
    revision: Mapped[int] = mapped_column(Integer, default=1)
    latest: Mapped[int] = mapped_column(Integer, default=1)
    created_at: Mapped[float] = mapped_column(Float, default=time.time)
    updated_at: Mapped[float] = mapped_column(Float, default=time.time)


class SpaceSnapshot(Base):
    __tablename__ = "team_space_snapshots"
    __table_args__ = (UniqueConstraint("share_id", "number"),)
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    space_id: Mapped[str] = mapped_column(ForeignKey("team_spaces.id"), index=True)
    share_id: Mapped[str] = mapped_column(ForeignKey("team_space_shares.id"), index=True)
    number: Mapped[int] = mapped_column(Integer)
    body: Mapped[str] = mapped_column(Text, default="")
    assets: Mapped[list] = mapped_column(JSON, default=list)
    source_state: Mapped[str] = mapped_column(String(24))
    source_ref: Mapped[str] = mapped_column(String(128), default="")
    created_at: Mapped[float] = mapped_column(Float, default=time.time)


class SpaceThread(Base):
    __tablename__ = "team_space_threads"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    space_id: Mapped[str] = mapped_column(ForeignKey("team_spaces.id"), index=True)
    title: Mapped[str] = mapped_column(String(200))
    author_id: Mapped[str] = mapped_column(ForeignKey("members.id"))
    sequence: Mapped[int] = mapped_column(default=0)
    updated_at: Mapped[float] = mapped_column(Float, default=time.time)


class SpaceMessage(Base):
    __tablename__ = "team_space_messages"
    __table_args__ = (UniqueConstraint("thread_id", "sequence"),)
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    space_id: Mapped[str] = mapped_column(ForeignKey("team_spaces.id"), index=True)
    thread_id: Mapped[str] = mapped_column(ForeignKey("team_space_threads.id"), index=True)
    sequence: Mapped[int] = mapped_column()
    author_id: Mapped[str] = mapped_column(ForeignKey("members.id"))
    body: Mapped[str] = mapped_column(Text)
    reply_to: Mapped[str | None] = mapped_column(String(32), unique=True)
    assets: Mapped[list] = mapped_column(JSON, default=list, server_default="[]")
    created_at: Mapped[float] = mapped_column(Float, default=time.time)


class SpaceLibrary(Base):
    __tablename__ = "team_space_libraries"
    space_id: Mapped[str] = mapped_column(ForeignKey("team_spaces.id"), primary_key=True)
    source: Mapped[dict] = mapped_column(JSON, default=dict)


class SpaceLibraryAccess(Base):
    """Permissions read by the centre from the configured LDAP knowledge service."""
    __tablename__ = "team_space_library_access"
    member_id: Mapped[str] = mapped_column(ForeignKey("members.id"), primary_key=True)
    grants: Mapped[list] = mapped_column(JSON, default=list)


class SpaceOperation(Base):
    __tablename__ = "team_space_operations"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    member_id: Mapped[str] = mapped_column(String(32), index=True)
    space_id: Mapped[str] = mapped_column(String(32), index=True)
    request_hash: Mapped[str] = mapped_column(String(64))
    result: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[float] = mapped_column(Float, default=time.time)


SPACE_TABLES = [table for table in Base.metadata.sorted_tables if table.name.startswith("team_space")]
