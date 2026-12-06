"""B6-6: the access token carries `tv`; the gateway's revocation check (fake Redis)."""
import asyncio
import base64
import os
import sys
from pathlib import Path

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

_priv = Ed25519PrivateKey.generate()
_b64 = lambda b: base64.urlsafe_b64encode(b).decode().rstrip("=")
os.environ["JWT_PRIVATE_KEY"] = _b64(_priv.private_bytes(serialization.Encoding.Raw, serialization.PrivateFormat.Raw,
                                                         serialization.NoEncryption()))
os.environ["JWT_PUBLIC_KEY"] = _b64(_priv.public_key().public_bytes(serialization.Encoding.Raw,
                                                                    serialization.PublicFormat.Raw))
ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "services"))
sys.path.insert(0, str(ROOT))

import jwt  # noqa: E402

from customer import tokens  # noqa: E402
from shared import token_version  # noqa: E402


class FakeRedis:
    def __init__(self, data=None, fail=False):
        self.data, self.fail = data or {}, fail

    async def get(self, key):
        if self.fail:
            raise OSError("down")
        v = self.data.get(key)
        return None if v is None else str(v).encode()


def test_access_token_carries_tv():
    claims = jwt.decode(tokens.access_token("u1", "fleet_admin", None, 7), tokens._public, algorithms=["EdDSA"],
                        audience="yb-api")
    assert claims["tv"] == 7 and claims["role"] == "fleet_admin"
    assert jwt.decode(tokens.access_token("u1", "customer", None), tokens._public, algorithms=["EdDSA"],
                      audience="yb-api")["tv"] == 0


def test_tv_lower_than_stored_refused():
    r = FakeRedis({token_version.key("u1"): 3})
    assert asyncio.run(token_version.is_revoked(r, "u1", 2)) is True
    assert asyncio.run(token_version.is_revoked(r, "u1", 3)) is False       # a fresh login has the new version
    assert asyncio.run(token_version.is_revoked(r, "u1", 4)) is False
    assert asyncio.run(token_version.is_revoked(r, "other", 0)) is False    # nothing stored for this user


def test_redis_error_propagates_so_the_gateway_can_fail_closed():
    try:
        asyncio.run(token_version.is_revoked(FakeRedis(fail=True), "u1", 0))
    except OSError:
        return
    raise AssertionError("a Redis error must not be swallowed here")
