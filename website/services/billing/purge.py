"""B7X-3: retention purge of the billing schema (D-65, D-67). Dry-run by default.

Money records are DELETED 3 years after the LATEST date related to the invoice (never a PENDING invoice or a
PENDING refund). One invoice tree goes together: lines, refunds, payments, then the invoice (FK order). An invoice
with any younger child is not selected. Invoice audit rows go after 2 years, like every other service.
"""
from datetime import datetime, timezone

from shared.purge import REF, Step, dry_run_default, run_db_purge

Y3 = f"{REF} - interval '3 years'"

# Invoices whose whole tree is older than 3 years against REF ($1). Evaluated per batch.
_SELECT = f"""
SELECT i.id FROM billing.invoices i
WHERE i.status <> 'PENDING'
  AND greatest(i.created_at, i.paid_at, i.voided_at,
        (SELECT max(p.received_at) FROM billing.payments p WHERE p.invoice_id = i.id),
        (SELECT max(greatest(r.requested_at, r.completed_at)) FROM billing.refunds r WHERE r.invoice_id = i.id),
        (SELECT max(l.created_at) FROM billing.invoice_lines l WHERE l.invoice_id = i.id)) < {Y3}
  AND NOT EXISTS (SELECT 1 FROM billing.refunds r WHERE r.invoice_id = i.id AND r.status = 'PENDING')
"""


async def _invoice_trees(conn, now, dry_run, batch, max_batches):
    counts = {"invoice_lines": 0, "refunds": 0, "payments": 0, "invoices": 0}
    if dry_run:
        ids = f"({_SELECT})"
        for t, col in (("invoice_lines", "invoice_id"), ("refunds", "invoice_id"), ("payments", "invoice_id")):
            counts[t] = await conn.fetchval(f"SELECT count(*) FROM billing.{t} WHERE {col} IN {ids}", now)
        counts["invoices"] = await conn.fetchval(f"SELECT count(*) FROM ({_SELECT}) s", now)
        return counts, False
    for _ in range(max_batches):
        ids = [r["id"] for r in await conn.fetch(f"{_SELECT} ORDER BY i.id LIMIT $2", now, batch)]
        if not ids:
            return counts, False
        # one statement per table: the waiver self-FK of invoice_lines is checked at statement end
        for t in ("invoice_lines", "refunds", "payments"):
            counts[t] += int((await conn.execute(f"DELETE FROM billing.{t} WHERE invoice_id = ANY($1::uuid[])", ids)).split()[-1])
        counts["invoices"] += int((await conn.execute("DELETE FROM billing.invoices WHERE id = ANY($1::uuid[])", ids)).split()[-1])
        if len(ids) < batch:
            return counts, False
    return counts, bool(await conn.fetchval(f"SELECT EXISTS ({_SELECT})", now))


STEPS = [
    Step("invoice_trees", "invoices", "id", "", _invoice_trees),
    Step("audit_log", "audit_log", "id", f"occurred_at < {REF} - interval '2 years'"),
]


async def run_purge(pool, now: datetime | None = None, dry_run: bool | None = None,
                    batch: int = 500, max_batches: int = 20) -> dict:
    return await run_db_purge(pool, "billing", now or datetime.now(timezone.utc),
                              dry_run_default() if dry_run is None else dry_run, STEPS, batch, max_batches)
