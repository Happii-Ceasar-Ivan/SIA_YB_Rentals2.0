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


ADMIN_CALLS_PER_ACTOR = 60      # per hour: user create / update / reset calls of one it_admin (B6-6)


async def allow_admin(r: aioredis.Redis, actor_id: str) -> bool:
    """Count one admin user-management call for this actor; False once the hourly limit is passed."""
    return await _allow(r, "admin", actor_id, ADMIN_CALLS_PER_ACTOR)
