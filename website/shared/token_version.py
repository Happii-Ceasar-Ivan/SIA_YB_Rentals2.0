"""B6-6: access-token revocation by version (stdlib only, so it is unit-testable on the host).

The customer service stores `authz:tv:<user id>` = users.token_version in Redis when a staff account is
disabled, changes role/branch or gets a reset, or a customer deletes the account. The gateway refuses an
access token (any role) whose claim `tv` is lower. The key lives ACCESS_TTL_S + 60 s: after that every older token has expired anyway.
Redis down: the gateway FAILS CLOSED for every token (503). When the customer service cannot write the
version (3 tries), the admin call answers 503 ("saved, cut-off not confirmed"); a repeat of the call, and a
republisher that runs at start-up and every minute, write it again (B6 review M3). The write only ever RAISES
the stored value (Lua compare-and-set), so out-of-order publishes and republishes cannot lower it.
"""
import asyncio

TTL_S = 15 * 60 + 60
PUBLISH_TRIES = 3
PUBLISH_BACKOFF_S = (0.1, 0.3)

# KEYS[1] = key, ARGV[1] = version, ARGV[2] = ttl seconds. Sets only when absent or not higher than the new value.
RAISE_LUA = """
local cur = redis.call('GET', KEYS[1])
if cur and tonumber(cur) > tonumber(ARGV[1]) then return 0 end
redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
return 1
"""


def key(user_id: str) -> str:
    return f"authz:tv:{user_id}"


async def is_revoked(redis, user_id: str, tv: int) -> bool:
    """True when a stored version for this user is higher than the token's `tv`. Redis errors propagate."""
    stored = await redis.get(key(user_id))
    return stored is not None and int(tv) < int(stored)


async def publish(redis, user_id: str, tv: int) -> None:
    """Raise the stored version of `user_id` to `tv` (never lowers it). Redis errors propagate."""
    await redis.eval(RAISE_LUA, 1, key(user_id), int(tv), TTL_S)


async def publish_with_retry(redis, user_id: str, tv: int, errors: tuple, tries: int = PUBLISH_TRIES,
                             backoff=PUBLISH_BACKOFF_S) -> bool:
    """`publish` up to `tries` times with a short pause; True when stored, False when every try failed."""
    for n in range(tries):
        try:
            await publish(redis, user_id, tv)
            return True
        except errors:
            if n < tries - 1:
                await asyncio.sleep(backoff[min(n, len(backoff) - 1)])
    return False
