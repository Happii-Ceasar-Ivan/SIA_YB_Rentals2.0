"""Gateway rate limits for the public search, quote and booking routes (B6, NFR-SEC).

Fixed 60 s windows in Redis, same style as customer/ratelimit.py. Keys start with `rl:gw:`
and hold only the client IP (the TCP peer) or the signed-in user id, never an email.
FAIL CLOSED: a Redis error is raised to the caller, which answers 503.
"""
import os

WINDOW_S = 60


def _limit(name: str, default: int) -> int:
    try:
        v = int(os.environ.get(name, default))
    except ValueError:
        return default
    return v if v > 0 else default


LIMITS = {
    "availability": _limit("RL_AVAILABILITY_PER_MIN", 60),      # per IP
    "showcase": _limit("RL_SHOWCASE_PER_MIN", 30),              # per IP, 3D sample cars
    "quote": _limit("RL_QUOTE_PER_MIN", 60),                    # per IP
    "booking_user": _limit("RL_BOOKING_USER_PER_MIN", 10),      # per signed-in user
    "booking_ip": _limit("RL_BOOKING_IP_PER_MIN", 60),          # per IP
    "desk_lookup_user": _limit("RL_DESK_LOOKUP_USER_PER_MIN", 30),   # B7-4 booking lookup, per signed-in user
}
# (method, upstream path template) -> [(limit name, who is counted)]
RULES = {
    ("GET", "/v1/vehicles/availability"): [("availability", "ip")],
    ("GET", "/v1/vehicles/showcase"): [("showcase", "ip")],
    ("POST", "/v1/quotes"): [("quote", "ip")],
    ("POST", "/v1/reservations"): [("booking_ip", "ip"), ("booking_user", "user")],
    ("GET", "/v1/branches/{id}/bookings"): [("desk_lookup_user", "user")],
}


def key(name: str, scope: str, who: str) -> str:
    return f"rl:gw:{name}:{scope}:{who}"


async def hit(r, k: str, window_s: int = WINDOW_S) -> tuple[int, int]:
    """Count one hit; returns (count, seconds left in the window). Raises on any Redis error."""
    pipe = r.pipeline(transaction=True)
    pipe.incr(k)
    pipe.expire(k, window_s, nx=True)
    pipe.ttl(k)
    count, _, ttl = await pipe.execute()
    return int(count), (int(ttl) if int(ttl) > 0 else window_s)


async def check(r, name: str, scope: str, who: str, limit: int | None = None) -> int | None:
    """None while within the limit, else the Retry-After seconds."""
    limit = LIMITS[name] if limit is None else limit
    count, ttl = await hit(r, key(name, scope, who))
    return None if count <= limit else ttl
