"""Redis rate limits for login, sign-up and password reset (B1-6).

Fixed windows: 60 s for login failures, 1 h for sign-up and reset. Keys start with
`rl:`; the account key holds a hash of the email, never the email itself.
Availability policy: FAIL CLOSED (B6). If Redis is unreachable every call raises
StoreUnavailable and main.py answers 503; the request is never let through unchecked.

Do not change function names, signatures or limit constants: main.py calls them.
"""
import hashlib
import logging

import redis.asyncio as aioredis
from redis.exceptions import RedisError

log = logging.getLogger("ratelimit")

class StoreUnavailable(Exception):
    """The rate-limit store (Redis) cannot be reached: the caller answers 503."""


LOGIN_FAILS_PER_ACCOUNT = 5     # per 60 s: the 6th attempt for that account gets 429
LOGIN_FAILS_PER_IP = 30         # per 60 s
SIGNUPS_PER_IP = 10             # per hour
RESETS_PER_IP = 10              # per hour
RETRY_AFTER_S = 60

LOGIN_WINDOW_S = 60
HOUR_S = 3600


def _acct_key(email: str) -> str:
    digest = hashlib.sha256(email.lower().encode("utf-8")).hexdigest()[:32]
    return f"rl:login:acct:{digest}"


def _ip_key(kind: str, ip: str) -> str:
    return f"rl:{kind}:ip:{ip}"


async def _hit(r: aioredis.Redis, key: str, window_s: int) -> int:
    """INCR the key and make sure it has a TTL, atomically. Returns the new count."""
    pipe = r.pipeline(transaction=True)
    pipe.incr(key)
    pipe.expire(key, window_s, nx=True)
    count, _ = await pipe.execute()
    return int(count)


async def login_blocked(r: aioredis.Redis, ip: str, email: str) -> bool:
    """True if this account or this IP already reached its failed-login limit."""
    try:
        acct, by_ip = await r.mget(_acct_key(email), _ip_key("login", ip))
    except (RedisError, OSError) as exc:
        log.error("rate limit store unavailable (login_blocked): %s", type(exc).__name__)
        raise StoreUnavailable() from None
    return int(acct or 0) >= LOGIN_FAILS_PER_ACCOUNT or int(by_ip or 0) >= LOGIN_FAILS_PER_IP


async def record_login_failure(r: aioredis.Redis, ip: str, email: str) -> None:
    """Count one failed login for the account and the IP (fixed 60 s windows)."""
    try:
        await _hit(r, _acct_key(email), LOGIN_WINDOW_S)
        await _hit(r, _ip_key("login", ip), LOGIN_WINDOW_S)
    except (RedisError, OSError) as exc:
        log.error("rate limit store unavailable (record_login_failure): %s", type(exc).__name__)
        raise StoreUnavailable() from None


async def _allow(r: aioredis.Redis, kind: str, ip: str, limit: int) -> bool:
    try:
        return await _hit(r, _ip_key(kind, ip), HOUR_S) <= limit
    except (RedisError, OSError) as exc:
        log.error("rate limit store unavailable (%s): %s", kind, type(exc).__name__)
        raise StoreUnavailable() from None


async def allow_signup(r: aioredis.Redis, ip: str) -> bool:
    """Count one sign-up attempt for the IP; False once the hourly limit is passed."""
    return await _allow(r, "signup", ip, SIGNUPS_PER_IP)


async def allow_reset(r: aioredis.Redis, ip: str) -> bool:
    """Count one password-reset request for the IP; False once the hourly limit is passed."""
    return await _allow(r, "reset", ip, RESETS_PER_IP)


async def _window_left(r: aioredis.Redis, kind: str, ident: str, window_s: int) -> int:
    """Seconds left in one fixed window (the key's TTL); the whole window if the key has none."""
    try:
        left = int(await r.ttl(_ip_key(kind, ident)))
    except (RedisError, OSError) as exc:
        log.error("rate limit store unavailable (%s_retry_after): %s", kind, type(exc).__name__)
        raise StoreUnavailable() from None
    return left if left > 0 else window_s


async def signup_retry_after(r: aioredis.Redis, ip: str) -> int:
    """Seconds left in this IP's hourly sign-up window (what Retry-After should say)."""
    return await _window_left(r, "signup", ip, HOUR_S)


async def reset_retry_after(r: aioredis.Redis, ip: str) -> int:
    """Seconds left in this IP's hourly password-reset window (what Retry-After should say)."""
    return await _window_left(r, "reset", ip, HOUR_S)


ADMIN_CALLS_PER_ACTOR = 60      # per hour: user create / update / reset calls of one it_admin (B6-6)


async def allow_admin(r: aioredis.Redis, actor_id: str) -> bool:
    """Count one admin user-management call for this actor; False once the hourly limit is passed."""
    return await _allow(r, "admin", actor_id, ADMIN_CALLS_PER_ACTOR)


async def admin_retry_after(r: aioredis.Redis, actor_id: str) -> int:
    """Seconds left in this actor's hourly admin window (what Retry-After should say)."""
    try:
        left = int(await r.ttl(_ip_key("admin", actor_id)))
    except (RedisError, OSError) as exc:
        log.error("rate limit store unavailable (admin_retry_after): %s", type(exc).__name__)
        raise StoreUnavailable() from None
    return left if left > 0 else HOUR_S


EXPORTS_PER_USER = 3            # per 24 h: data exports of one customer (B7-6a, RA 10173)
DAY_S = 86400


async def allow_export(r: aioredis.Redis, uid: str) -> bool:
    """Count one data export for this customer; False once the 24 h limit is passed."""
    try:
        return await _hit(r, _ip_key("export", uid), DAY_S) <= EXPORTS_PER_USER
    except (RedisError, OSError) as exc:
        log.error("rate limit store unavailable (export): %s", type(exc).__name__)
        raise StoreUnavailable() from None


_GIVE_BACK = ("local n = tonumber(redis.call('GET', KEYS[1]) or '0') "
              "if n > 0 then return redis.call('DECR', KEYS[1]) end return 0")


async def refund_export(r: aioredis.Redis, uid: str) -> None:
    """Give back the slot of an export that failed (503): it must not use up the 3 per 24 h. Only lowers a
    counter that exists and is above 0, so it never makes a key without a TTL."""
    try:
        await r.eval(_GIVE_BACK, 1, _ip_key("export", uid))
    except (RedisError, OSError) as exc:
        log.error("rate limit store unavailable (refund_export): %s", type(exc).__name__)
        raise StoreUnavailable() from None


async def export_retry_after(r: aioredis.Redis, uid: str) -> int:
    """Seconds left in this customer's 24 h export window (what Retry-After should say)."""
    try:
        left = int(await r.ttl(_ip_key("export", uid)))
    except (RedisError, OSError) as exc:
        log.error("rate limit store unavailable (export_retry_after): %s", type(exc).__name__)
        raise StoreUnavailable() from None
    return left if left > 0 else DAY_S


DELETE_FAILS_PER_USER = 5       # per hour: wrong-password attempts on the deletion request of one customer (B7-6b)


async def delete_blocked(r: aioredis.Redis, uid: str) -> bool:
    """True once this customer made DELETE_FAILS_PER_USER wrong-password deletion attempts in the hour."""
    try:
        return int(await r.get(_ip_key("delete", uid)) or 0) >= DELETE_FAILS_PER_USER
    except (RedisError, OSError) as exc:
        log.error("rate limit store unavailable (delete_blocked): %s", type(exc).__name__)
        raise StoreUnavailable() from None


async def record_delete_failure(r: aioredis.Redis, uid: str) -> None:
    """Count one wrong-password deletion attempt for this customer (1 h window)."""
    try:
        await _hit(r, _ip_key("delete", uid), HOUR_S)
    except (RedisError, OSError) as exc:
        log.error("rate limit store unavailable (record_delete_failure): %s", type(exc).__name__)
        raise StoreUnavailable() from None


async def delete_retry_after(r: aioredis.Redis, uid: str) -> int:
    """Seconds left in this customer's hourly window (what Retry-After should say)."""
    try:
        left = int(await r.ttl(_ip_key("delete", uid)))
    except (RedisError, OSError) as exc:
        log.error("rate limit store unavailable (delete_retry_after): %s", type(exc).__name__)
        raise StoreUnavailable() from None
    return left if left > 0 else HOUR_S
