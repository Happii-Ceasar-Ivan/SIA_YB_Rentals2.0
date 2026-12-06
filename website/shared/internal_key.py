"""Internal service key (B6-1b, D-44). Pure module: no FastAPI import, so host unit tests
and the test hook can use it.

Every service-to-service call (and every gateway -> service call) carries
`X-Internal-Key` = hex HMAC-SHA256(INTERNAL_SERVICE_SECRET, label). The services refuse
any request without it (shared/internal_guard.py), so "no identity headers" now means
"a trusted caller holding the key", not "anything on the Docker network".
"""
import hashlib
import hmac
import os

HEADER = "X-Internal-Key"
ENV_VAR = "INTERNAL_SERVICE_SECRET"
MIN_SECRET_LEN = 16
PLACEHOLDER_PREFIX = "change-me"     # the value in .env.example: public in git, so never a valid key
_LABEL = b"yb-internal-service-key-v1"


def derive_key(secret: bytes) -> str:
    return hmac.new(secret, _LABEL, hashlib.sha256).hexdigest()


def valid(presented: str | None, expected: str) -> bool:
    """Constant-time check of the presented header value."""
    if presented is None or not expected:
        return False
    return hmac.compare_digest(presented.encode("utf-8", "replace"), expected.encode("utf-8"))


def key_from_env(environ=os.environ) -> str:
    """The derived key, or RuntimeError when the secret is missing or shorter than 16 chars
    (callers that serve requests use this at start-up: fail closed)."""
    secret = environ.get(ENV_VAR) or ""
    if len(secret) < MIN_SECRET_LEN:
        raise RuntimeError(f"{ENV_VAR} is missing or shorter than {MIN_SECRET_LEN} characters")
    if secret.startswith(PLACEHOLDER_PREFIX):
        raise RuntimeError(f"{ENV_VAR} still holds the .env.example placeholder; generate one "
                           "(python tools/env_secret.py INTERNAL_SERVICE_SECRET)")
    return derive_key(secret.encode("utf-8"))
