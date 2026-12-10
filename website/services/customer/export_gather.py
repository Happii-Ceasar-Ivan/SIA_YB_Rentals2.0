"""B7-6a: collect a customer's data export from this service and the peer services (pure, no web framework).

All or nothing: if any part fails, nothing is returned and the export slot is given back (B7-14)."""
import asyncio

from customer import ratelimit


class ExportUnavailable(Exception):
    """A peer service did not answer the export call in time (or answered wrongly): no data is returned."""


async def gather_export(redis, uid: str, own_fn, peer_fn, peers) -> tuple[dict | None, list[dict]]:
    """(own part, peer parts in the order of `peers`). Any failing part re-raises (ExportUnavailable for a peer) and gives
    the customer's quota slot back when nothing is delivered (a failed export or an unknown account)."""
    try:
        own, *parts = await asyncio.gather(own_fn(uid), *(peer_fn(n, uid) for n in peers))
    except Exception:
        await ratelimit.refund_export(redis, uid)
        raise
    if own is None:
        await ratelimit.refund_export(redis, uid)
        return None, []
    return own, parts
