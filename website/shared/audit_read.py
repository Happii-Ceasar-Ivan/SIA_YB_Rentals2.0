"""B6-5 (FR-ADM-002): read side of the audit log, shared by the 7 services.

Each service exposes GET /internal/v1/audit (internal only) and calls `read_audit` on its OWN schema.
The notification service merges the pages of all services (`merge_page`). The schema name comes only
from SERVICES, never from a request. WHERE parts are fixed fragments; every value is an $n parameter.
"""
import json
from datetime import datetime, timezone

from pydantic import BaseModel, Field, field_validator

from shared.audit_merge import MANILA, SERVICES, manila_bounds, merge_page  # noqa: F401 (re-exported)

class AuditQuery(BaseModel):
    actor: str | None = Field(None, max_length=64)
    action: str | None = Field(None, max_length=64, pattern=r"^[a-z_.]+$")
    entity: str | None = Field(None, max_length=32, pattern=r"^[a-z_]+$")
    entity_id: str | None = Field(None, max_length=64)
    since: datetime | None = None        # tz-aware, inclusive
    until: datetime | None = None        # tz-aware, exclusive
    upto: int = Field(50, ge=1, le=1000)  # rows to return = offset + limit of the public call

    @field_validator("since", "until")
    @classmethod
    def _aware(cls, v):
        if v is not None and v.tzinfo is None:
            raise ValueError("needs a timezone")
        return v

async def read_audit(pool, schema: str, q: AuditQuery) -> dict:
    assert schema in SERVICES, "unknown audit schema"
    where, args = [], []

    def add(fragment: str, value) -> None:
        args.append(value)
        where.append(fragment.format(n=len(args)))

    if q.actor is not None:
        add("actor = ${n}", q.actor)
    if q.action is not None:
        add("starts_with(action, ${n})", q.action)
    if q.entity is not None:
        add("entity = ${n}", q.entity)
    if q.entity_id is not None:
        add("entity_id = ${n}", q.entity_id)
    if q.since is not None:
        add("occurred_at >= ${n}", q.since)
    if q.until is not None:
        add("occurred_at < ${n}", q.until)
    clause = ("WHERE " + " AND ".join(where)) if where else ""
    async with pool.acquire() as conn:
        rows = await conn.fetch(
            f"SELECT id, occurred_at, actor, action, entity, entity_id, details::text AS details "
            f"FROM {schema}.audit_log {clause} ORDER BY occurred_at DESC, id DESC LIMIT {int(q.upto)}", *args)
        total = await conn.fetchval(f"SELECT count(*) FROM {schema}.audit_log {clause}", *args)
    return {"items": [{"id": r["id"], "at": r["occurred_at"].astimezone(timezone.utc).isoformat(),
                       "actor": r["actor"], "action": r["action"], "entity": r["entity"],
                       "entity_id": r["entity_id"], "details": json.loads(r["details"] or "{}")} for r in rows],
            "total": int(total)}
