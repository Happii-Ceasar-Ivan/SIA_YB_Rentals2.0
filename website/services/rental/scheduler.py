"""Scheduler process (own container, `python -m rental.scheduler`). Checks every TICK_S seconds and
runs whatever hours are missing (jobs.catch_up). It holds no state: every hour it ran is a row in
rental.job_runs, so a restart or a second instance changes nothing. Events it writes to
rental.outbox are published by the rental API's relay."""
import asyncio
import logging
import os
from datetime import datetime, timezone

import httpx

from rental import jobs
from shared.common import create_pool
from shared.logging import outgoing_headers, setup_logging

setup_logging("rental-scheduler")
log = logging.getLogger("scheduler")
TICK_S = int(os.environ.get("RENTAL_SCHEDULER_TICK_SECONDS", "30"))


def make_sweep(client: httpx.AsyncClient):
    async def sweep() -> dict:
        r = await client.post("/internal/v1/pms/sweep", headers=outgoing_headers())
        r.raise_for_status()
        return r.json()
    return sweep


async def main() -> None:
    pool = await create_pool()
    async with httpx.AsyncClient(base_url=os.environ["FLEET_URL"], timeout=10.0) as client, \
            httpx.AsyncClient(base_url=os.environ["BILLING_URL"], timeout=8.0) as billing:
        sweep = make_sweep(client)

        async def invoice_status(invoice_id: str):
            return await jobs.billing_invoice_status(billing, invoice_id)

        while True:
            try:
                done = await jobs.catch_up(pool, datetime.now(timezone.utc), sweep, invoice_status=invoice_status)
                if any(done.values()):
                    log.info("hours run", extra=done)
            except Exception:                   # DB or fleet down: the missing hours are retried next tick
                log.exception("scheduler tick failed")
            await asyncio.sleep(TICK_S)


if __name__ == "__main__":
    asyncio.run(main())
