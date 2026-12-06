"""JWT (EdDSA / Ed25519) access + MFA-setup tokens, and opaque refresh tokens.

* Access token: aud "yb-api", 15 min, claims sub/role/branch/tv/jti. The gateway verifies
  it with the public key only; the private key exists only in this service.
* MFA setup token: aud "yb-mfa-setup", 5 min. It is NOT accepted by the gateway as an
  access token (different audience); only /auth/mfa/* in this service accept it.
* Refresh token: 32 random bytes (base64url), stored as SHA-256 in
  customer.refresh_tokens. Rotation and reuse detection live in main.py.
"""
import base64
import os
import secrets
import time
import uuid

import jwt
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

ISSUER = "yb-customer"
API_AUDIENCE = "yb-api"
MFA_AUDIENCE = "yb-mfa-setup"
ACCESS_TTL_S = 15 * 60
MFA_SETUP_TTL_S = 5 * 60
REFRESH_TTL_S = 14 * 24 * 3600


def _raw(name: str) -> bytes:
    v = os.environ[name]
    b = base64.urlsafe_b64decode(v + "=" * (-len(v) % 4))
    if len(b) != 32:
        raise RuntimeError(f"{name} must be base64url of a raw 32-byte Ed25519 key")
    return b


_private = Ed25519PrivateKey.from_private_bytes(_raw("JWT_PRIVATE_KEY"))
_public = Ed25519PublicKey.from_public_bytes(_raw("JWT_PUBLIC_KEY"))


def _sign(claims: dict, audience: str, ttl: int) -> str:
    now = int(time.time())
    return jwt.encode({**claims, "iss": ISSUER, "aud": audience, "iat": now, "exp": now + ttl,
                       "jti": uuid.uuid4().hex}, _private, algorithm="EdDSA")


def access_token(user_id: str, role: str, branch: str | None, tv: int = 0) -> str:
    """`tv` = users.token_version (B6-6): the gateway refuses a staff token older than the stored version."""
    claims = {"sub": user_id, "role": role, "tv": int(tv)}
    if branch:
        claims["branch"] = branch
    return _sign(claims, API_AUDIENCE, ACCESS_TTL_S)


def mfa_setup_token(user_id: str) -> str:
    return _sign({"sub": user_id}, MFA_AUDIENCE, MFA_SETUP_TTL_S)


def verify_mfa_setup_token(token: str) -> str | None:
    """Return the user id, or None if the token is invalid, expired or not a setup token."""
    try:
        claims = jwt.decode(token, _public, algorithms=["EdDSA"], audience=MFA_AUDIENCE,
                            issuer=ISSUER, options={"require": ["exp", "sub", "aud", "iss"]})
    except jwt.PyJWTError:
        return None
    return claims["sub"]


def new_refresh_token() -> str:
    return secrets.token_urlsafe(32)
