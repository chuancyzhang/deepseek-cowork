"""Short SQL transactions; model streams never hold database connections."""
from __future__ import annotations

from contextlib import contextmanager
import logging
import time
import uuid

from sqlalchemy import Boolean, Float, Integer, JSON, String, Text, UniqueConstraint, create_engine, select, event, inspect, update, text
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker
from sqlalchemy.pool import StaticPool

SCHEMA_VERSION = 14
log = logging.getLogger(__name__)


def uid():
    return uuid.uuid4().hex


class Base(DeclarativeBase):
    pass


class Platform(Base):
    __tablename__ = "platform"
    id: Mapped[int] = mapped_column(primary_key=True, default=1)
    platform_id: Mapped[str] = mapped_column(String(128))
    name: Mapped[str] = mapped_column(String(80))
    public_url: Mapped[str] = mapped_column(Text)
    config_version: Mapped[int] = mapped_column(default=1)
    session_seconds: Mapped[int | None] = mapped_column(Integer)
    model_authorization: Mapped[dict] = mapped_column(JSON, default=dict, server_default="{}")
    default_model_id: Mapped[str] = mapped_column(String(32), default="", server_default="")
    catalog_revision: Mapped[int] = mapped_column(default=0)
    schema_version: Mapped[int] = mapped_column(default=1)


class PlatformBranding(Base):
    __tablename__ = "platform_branding"
    id: Mapped[int] = mapped_column(primary_key=True)
    display_name: Mapped[str] = mapped_column(String(40), default="")
    images: Mapped[dict] = mapped_column(JSON, default=dict)
    revision: Mapped[int] = mapped_column(default=1)
    updated_at: Mapped[float] = mapped_column(Float, default=time.time)
    updated_by: Mapped[str] = mapped_column(String(32), default="")


class BrandImage(Base):
    __tablename__ = "brand_images"
    sha256: Mapped[str] = mapped_column(String(64), primary_key=True)
    png: Mapped[bytes]
    unreferenced_at: Mapped[float | None] = mapped_column(Float, nullable=True)


class ModelUsageDay(Base):
    __tablename__ = "model_usage_days"
    day: Mapped[str] = mapped_column(String(10), primary_key=True)
    requests: Mapped[int] = mapped_column(Integer, nullable=False)


class Department(Base):
    __tablename__ = "departments"
    __table_args__ = (UniqueConstraint("parent_id", "name"),)
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    name: Mapped[str] = mapped_column(String(80))
    parent_id: Mapped[str] = mapped_column(String(32), default="")


class Member(Base):
    __tablename__ = "members"
    __table_args__ = (UniqueConstraint("provider_id", "subject"),)
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    provider_id: Mapped[str] = mapped_column(String(128))
    subject: Mapped[str] = mapped_column(String(512))
    name: Mapped[str] = mapped_column(String(256))
    email: Mapped[str] = mapped_column(String(512), default="")
    role: Mapped[str] = mapped_column(String(16), default="member")
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    revision: Mapped[int] = mapped_column(default=1)
    default_model_id: Mapped[str] = mapped_column(String(32), default="")
    department_id: Mapped[str] = mapped_column(String(32), default="")
    created_at: Mapped[float] = mapped_column(Float, default=time.time)
    last_login_at: Mapped[float] = mapped_column(Float, default=time.time)


class LocalAdministrator(Base):
    __tablename__ = "local_administrator"
    id: Mapped[int] = mapped_column(primary_key=True, default=1)
    member_id: Mapped[str] = mapped_column(String(32), unique=True)
    username: Mapped[str] = mapped_column(String(64))
    password_hash: Mapped[str] = mapped_column(Text)
    salt: Mapped[str] = mapped_column(String(64))


class Installation(Base):
    __tablename__ = "installation"
    id: Mapped[int] = mapped_column(primary_key=True, default=1)
    completed: Mapped[bool] = mapped_column(Boolean, default=False)
    failures: Mapped[int] = mapped_column(default=0)
    locked_until: Mapped[float] = mapped_column(Float, default=0)


class DatabaseAccount(Base):
    __tablename__ = "database_accounts"
    __table_args__ = (UniqueConstraint("provider_id", "username"),)
    member_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    provider_id: Mapped[str] = mapped_column(String(128))
    username: Mapped[str] = mapped_column(String(64))
    password_hash: Mapped[str] = mapped_column(Text)
    salt: Mapped[str] = mapped_column(String(64))
    revision: Mapped[int] = mapped_column(default=1)
    failures: Mapped[int] = mapped_column(default=0)
    locked_until: Mapped[float] = mapped_column(Float, default=0)


class LoginEntry(Base):
    __tablename__ = "login_entry"
    id: Mapped[int] = mapped_column(primary_key=True, default=1)
    provider_id: Mapped[str] = mapped_column(String(128))
    revision: Mapped[int] = mapped_column(default=1)


class AuthSource(Base):
    __tablename__ = "auth_sources"
    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    name: Mapped[str] = mapped_column(String(80))
    mode: Mapped[str] = mapped_column(String(16))
    config: Mapped[dict] = mapped_column(JSON)
    secret: Mapped[str] = mapped_column(Text)
    enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    revision: Mapped[int] = mapped_column(default=1)
    verified_revision: Mapped[int] = mapped_column(default=0)


class LoginTransaction(Base):
    __tablename__ = "login_transactions"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    provider_id: Mapped[str] = mapped_column(String(128))
    source_snapshot: Mapped[str] = mapped_column(Text)
    mode: Mapped[str] = mapped_column(String(16))
    challenge: Mapped[str] = mapped_column(String(128), default="")
    browser_hash: Mapped[str] = mapped_column(String(64), default="")
    state_hash: Mapped[str] = mapped_column(String(64), unique=True)
    transient_secret: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(24), default="pending")
    member_id: Mapped[str] = mapped_column(String(32), default="")
    error: Mapped[str] = mapped_column(String(80), default="")
    created_at: Mapped[float] = mapped_column(Float, default=time.time)
    expires_at: Mapped[float] = mapped_column(Float, index=True)


class LoginSession(Base):
    __tablename__ = "login_sessions"
    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    member_id: Mapped[str] = mapped_column(String(32), index=True)
    kind: Mapped[str] = mapped_column(String(16))
    csrf_hash: Mapped[str] = mapped_column(String(64), default="")
    created_at: Mapped[float] = mapped_column(Float, default=time.time)
    expires_at: Mapped[float] = mapped_column(Float, index=True)


class Model(Base):
    delivery: Mapped[str] = mapped_column(String(12), default="gateway", server_default="gateway")
    available_to_all: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("false"))
    department_ids: Mapped[list] = mapped_column(JSON, default=list)
    __tablename__ = "models"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    name: Mapped[str] = mapped_column(String(128))
    provider: Mapped[str] = mapped_column(String(16))
    protocol: Mapped[str] = mapped_column(String(32))
    model_name: Mapped[str] = mapped_column(String(256))
    base_url: Mapped[str] = mapped_column(Text)
    secret: Mapped[str] = mapped_column(Text)
    options: Mapped[dict] = mapped_column(JSON, default=dict)
    enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    revision: Mapped[int] = mapped_column(default=1)
    tested_revision: Mapped[int] = mapped_column(default=0)


class ModelGrant(Base):
    __tablename__ = "model_grants"
    member_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    model_id: Mapped[str] = mapped_column(String(32), primary_key=True)


class Question(Base):
    __tablename__ = "questions"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    member_id: Mapped[str] = mapped_column(String(32), index=True)
    client_id: Mapped[str] = mapped_column(String(64))
    submission_id: Mapped[str] = mapped_column(String(128))
    model_id: Mapped[str] = mapped_column(String(32))
    body: Mapped[str] = mapped_column(Text)
    received_at: Mapped[float] = mapped_column(Float, index=True)
    expires_at: Mapped[float] = mapped_column(Float, index=True)


class ClientRelease(Base):
    __tablename__ = "client_releases"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    state: Mapped[str] = mapped_column(String(24), default="draft")
    stage: Mapped[str] = mapped_column(String(24), default="")
    revision: Mapped[int] = mapped_column(default=1)
    generation: Mapped[str] = mapped_column(String(32), default=uid)
    app_version: Mapped[str] = mapped_column(String(32))
    target_os: Mapped[str] = mapped_column(String(16), default="windows")
    arch: Mapped[str] = mapped_column(String(16), default="x64")
    app_layout: Mapped[str] = mapped_column(String(16), default="electron", server_default="electron")
    notes: Mapped[str] = mapped_column(Text, default="")
    brand_snapshot: Mapped[dict] = mapped_column(JSON, default=dict)
    source_sha256: Mapped[str] = mapped_column(String(64), default="")
    source_bytes: Mapped[int] = mapped_column(Integer, default=0)
    report: Mapped[dict] = mapped_column(JSON, default=dict)
    snapshot: Mapped[dict] = mapped_column(JSON, default=dict)
    output_sha256: Mapped[str] = mapped_column(String(64), default="")
    output_bytes: Mapped[int] = mapped_column(Integer, default=0)
    recommended: Mapped[bool] = mapped_column(Boolean, default=False)
    error: Mapped[str] = mapped_column(Text, default="")
    created_by: Mapped[str] = mapped_column(String(32))
    created_at: Mapped[float] = mapped_column(Float, default=time.time)
    published_at: Mapped[float | None] = mapped_column(Float, nullable=True)


class Operation(Base):
    __tablename__ = "operations"
    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    member_id: Mapped[str] = mapped_column(String(32))
    request_hash: Mapped[str] = mapped_column(String(64))
    result: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[float] = mapped_column(Float, default=time.time)


class AuditEvent(Base):
    __tablename__ = "audit_events"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    member_id: Mapped[str] = mapped_column(String(32), default="")
    action: Mapped[str] = mapped_column(String(80))
    target: Mapped[str] = mapped_column(String(128), default="")
    outcome: Mapped[str] = mapped_column(String(80), default="ok")
    created_at: Mapped[float] = mapped_column(Float, default=time.time, index=True)


class Database:
    def __init__(self, settings):
        options = {"pool_pre_ping": True, "hide_parameters": True}
        if settings.database_url.startswith("sqlite"):
            options["connect_args"] = {"check_same_thread": False}
            if ":memory:" in settings.database_url:
                options["poolclass"] = StaticPool
        else:
            options.update(pool_size=10, max_overflow=10, pool_timeout=15)
        self.engine = create_engine(settings.database_url, **options)
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)
        if self.engine.dialect.name == "sqlite":
            @event.listens_for(self.engine, "connect")
            def configure_sqlite(connection, _):
                connection.execute("PRAGMA foreign_keys=ON")
                connection.execute("PRAGMA busy_timeout=15000")

    @contextmanager
    def transaction(self):
        with self.sessions.begin() as session:
            yield session

    def migrate(self, settings):
        from . import capabilities  # Register capability tables for the standalone migration command.
        from . import chat_audit, data_security  # Register audit tables for the standalone migration command.
        from .team_space_tables import SPACE_TABLES, SpaceShare, SpaceSnapshot, is_shared_method
        # Validate ownership before DDL. Legacy releases are retained for audit,
        # but V4 removes them from distribution without touching business data.
        with self.engine.begin() as connection:
            platform = None
            if inspect(connection).has_table("platform"):
                platform = connection.execute(select(Platform.platform_id, Platform.schema_version, Platform.name,
                                                     Platform.public_url, Platform.config_version).where(Platform.id == 1)).mappings().first()
            if platform and platform["platform_id"] != settings.platform_id:
                raise ValueError("数据库属于其他 platform_id；不得复用为新企业实例。")
            if platform and platform["schema_version"] not in range(1, SCHEMA_VERSION + 1):
                raise ValueError("数据库结构版本不兼容，需执行对应版本迁移。")
            Base.metadata.create_all(connection, tables=[t for t in Base.metadata.sorted_tables if t not in SPACE_TABLES])
            for table, column, definition in [
                ("platform", "session_seconds", "INTEGER"),
                ("platform", "model_authorization", "JSON NOT NULL DEFAULT '{}'"),
                ("models", "delivery", "VARCHAR(12) NOT NULL DEFAULT 'gateway'"),
                ("platform", "default_model_id", "VARCHAR(32) NOT NULL DEFAULT ''"),
                ("client_releases", "brand_snapshot", "JSON NOT NULL DEFAULT '{}'"),
                ("members", "department_id", "VARCHAR(32) NOT NULL DEFAULT ''"),
                ("models", "available_to_all", "BOOLEAN NOT NULL DEFAULT FALSE"),
                ("models", "department_ids", "JSON NOT NULL DEFAULT '[]'"),
                ("enterprise_capabilities", "department_ids", "JSON NOT NULL DEFAULT '[]'"),
            ]:
                if column not in {c["name"] for c in inspect(connection).get_columns(table)}:
                    connection.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {definition}"))
            if platform and platform["schema_version"] < 10:
                default_id = connection.scalar(select(Platform.default_model_id).where(Platform.id == 1))
                if default_id:
                    migrated = connection.execute(update(Model).where(Model.id == default_id, Model.enabled)
                                                  .values(available_to_all=True))
                    if not migrated.rowcount:
                        connection.execute(update(Platform).where(Platform.id == 1).values(default_model_id=""))
            if platform and platform["schema_version"] < 8 and settings.session_seconds is None:
                # Preserve the implicit eight-hour policy of deployments upgraded from v7 or earlier.
                connection.execute(update(Platform).where(Platform.id == 1, Platform.session_seconds.is_(None))
                                   .values(session_seconds=8 * 3600))
            if not connection.scalar(select(PlatformBranding.id).where(PlatformBranding.id == 1)):
                connection.execute(PlatformBranding.__table__.insert().values(id=1))
            if platform is None:
                connection.execute(Platform.__table__.insert().values(id=1, platform_id=settings.platform_id,
                    name=settings.platform_name, public_url=settings.public_url, schema_version=1))
            if platform is None or platform["schema_version"] == 1:
                Base.metadata.create_all(connection, tables=SPACE_TABLES)
                connection.execute(update(Platform).where(Platform.id == 1).values(schema_version=2))
            elif platform["schema_version"] < 13:
                Base.metadata.create_all(connection, tables=SPACE_TABLES)
            if "assets" not in {c["name"] for c in inspect(connection).get_columns("team_space_messages")}:
                connection.execute(text("ALTER TABLE team_space_messages ADD COLUMN assets JSON NOT NULL DEFAULT '[]'"))
            if "content_type" not in {c["name"] for c in inspect(connection).get_columns("team_space_shares")}:
                connection.execute(text("ALTER TABLE team_space_shares ADD COLUMN content_type VARCHAR(16) NOT NULL DEFAULT 'result'"))
            if platform and platform["schema_version"] < 11:
                # A retry may encounter a column already created before an interrupted data migration.
                # Only old desktop exports used both a reserved title and a manual method envelope.
                legacy = select(SpaceShare.id, SpaceSnapshot.body).join(SpaceSnapshot,
                    (SpaceShare.id == SpaceSnapshot.share_id) & (SpaceShare.latest == SpaceSnapshot.number)
                ).where(SpaceShare.title.startswith("【做法】"), SpaceSnapshot.source_state == "manual")
                for page in connection.execute(legacy.execution_options(yield_per=100)).partitions(100):
                    ids = [sid for sid, body in page if is_shared_method(body)]
                    if ids:
                        connection.execute(update(SpaceShare).where(SpaceShare.id.in_(ids)).values(content_type="method"))
            # Existing releases are Qt packages; never expose them to Electron clients.
            if "app_layout" not in {column["name"] for column in inspect(connection).get_columns("client_releases")}:
                connection.execute(text("ALTER TABLE client_releases ADD COLUMN app_layout VARCHAR(16) NOT NULL DEFAULT 'qt'"))
            if platform and platform["schema_version"] < 4:
                retired = connection.execute(update(ClientRelease).where(ClientRelease.app_layout != "electron").values(
                    state="withdrawn", recommended=False, stage="retired",
                    error="旧版 Qt 客户端已停止分发，请使用 Electron 企业客户端。",
                    revision=ClientRelease.revision + 1)).rowcount
                if retired:
                    connection.execute(update(Platform).where(Platform.id == 1).values(catalog_revision=Platform.catalog_revision + 1))
                log.info("schema_migrated from_schema=%s to_schema=4 retired_releases=%s",
                         platform["schema_version"], retired)
            if platform and platform["schema_version"] < SCHEMA_VERSION:
                log.info("schema_migrated from_schema=%s to_schema=%s", platform["schema_version"], SCHEMA_VERSION)
            connection.execute(update(Platform).where(Platform.id == 1).values(schema_version=SCHEMA_VERSION))
            if platform and (platform["name"], platform["public_url"]) != (settings.platform_name, settings.public_url):
                connection.execute(update(Platform).where(Platform.id == 1).values(name=settings.platform_name,
                    public_url=settings.public_url, config_version=platform["config_version"] + 1))

    def audit(self, db, action, *, member_id="", target="", outcome="ok"):
        db.add(AuditEvent(action=action, member_id=member_id, target=target, outcome=outcome))

    def close(self):
        self.engine.dispose()
