"""Enterprise-wide client protection policy."""
import uuid

import re2
from fastapi import APIRouter, Request
from sqlalchemy import JSON, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Mapped, mapped_column

from .database import Base
from .security import PlatformError


class SecurityPolicy(Base):
    __tablename__ = "data_security_policy"
    id: Mapped[int] = mapped_column(primary_key=True)
    revision: Mapped[int]
    rules: Mapped[dict] = mapped_column(JSON)


def policy(database):
    with database.transaction() as db:
        row = db.get(SecurityPolicy, 1)
        return {**row.rules, "revision": row.revision} if row else {"enabled": False, "revision": 0}


def check_revision(database, payload):
    revision = payload.pop("data_security_revision", None)
    current = policy(database)
    if revision is None:
        if current["enabled"]:
            raise PlatformError("data_security_upgrade", "企业已启用数据安全，请升级客户端。", 426)
    elif revision != current["revision"]:
        raise PlatformError("data_security_changed", "企业数据安全策略已更新，请刷新授权。", 409)


def compile_rule(pattern):
    try:
        if isinstance(pattern, str) and pattern.strip():
            compiled = re2.compile(pattern)
            if not compiled.search(""):
                return compiled
    except re2.error:
        pass
    raise PlatformError("invalid_rule", "请输入有效且不匹配空文本的 RE2 表达式。")


def normalize(body):
    result = {k: body.get(k) is True for k in ("enabled", "tokenize", "credential_warning", "skill_check", "mcp_check")}
    categories = body.get("categories", {})
    items = body.get("custom_rules", [])
    if not isinstance(categories, dict) or not isinstance(items, list):
        raise PlatformError("invalid_policy", "数据类别或自定义规则格式不正确。")
    result["categories"] = {k: categories.get(k) is True for k in
                            ("id_card", "phone", "bank_card", "email", "landline", "passport", "credit_code", "ip")}
    rules = []
    ids = set()
    for item in items:
        if not isinstance(item, dict) or not isinstance(item.get("name"), str):
            raise PlatformError("invalid_rule", "自定义规则格式不正确。")
        name = item["name"].strip()
        if not name:
            raise PlatformError("invalid_rule", "请填写规则名称。")
        compile_rule(item.get("pattern"))
        rule_id = item.get("id")
        if not isinstance(rule_id, str) or not rule_id.strip() or rule_id in ids:
            rule_id = uuid.uuid4().hex
        ids.add(rule_id)
        rules.append({"id": rule_id, "name": name,
                      "pattern": item["pattern"], "enabled": item.get("enabled") is True})
    result["custom_rules"] = rules
    if result["enabled"] and result["tokenize"] and not (
            any(result["categories"].values()) or any(r["enabled"] for r in rules)):
        raise PlatformError("no_rules", "请至少启用一条脱敏规则。")
    return result


def router(database, principal, read_json):
    routes = APIRouter(prefix="/api/v1/admin/data-security")

    @routes.get("")
    def get(request: Request):
        principal(request, admin=True)
        return policy(database)

    @routes.post("/test")
    async def preview(request: Request):
        principal(request, admin=True)
        body = await read_json(request, 65536)
        text = body.get("text", "")
        if not isinstance(text, str):
            raise PlatformError("invalid_rule", "测试内容必须是文本。")
        return {"preview": compile_rule(body.get("pattern")).sub(lambda _: "[已脱敏]", text)}

    @routes.put("")
    async def save(request: Request):
        actor = principal(request, admin=True)["id"]
        body = await read_json(request, 65536)
        rules = normalize(body)
        revision = body.get("revision", 0)
        if type(revision) is not int:
            raise PlatformError("invalid_policy", "策略版本必须是整数。")
        with database.transaction() as db:
            insert = sqlite_insert if database.engine.dialect.name == "sqlite" else pg_insert
            db.execute(insert(SecurityPolicy).values(id=1, revision=0, rules={}).on_conflict_do_nothing())
            if not db.execute(update(SecurityPolicy).where(SecurityPolicy.id == 1, SecurityPolicy.revision == revision)
                              .values(rules=rules, revision=revision + 1)).rowcount:
                raise PlatformError("policy_changed", "策略已被其他管理员修改，请刷新后重试。", 409)
            database.audit(db, "data_security.policy_updated", member_id=actor, target=str(revision + 1),
                           outcome="enabled" if rules["enabled"] else "disabled")
        return {**rules, "revision": revision + 1}

    return routes
