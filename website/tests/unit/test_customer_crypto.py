"""B1-1 / B1-3 unit tests: argon2id, AES-GCM field encryption, blind index, TOTP replay.
Uses throwaway keys generated here (never the .env values)."""
import asyncio
import base64
import os
import sys
from pathlib import Path

import pytest

_k = lambda: base64.urlsafe_b64encode(os.urandom(32)).decode().rstrip("=")
os.environ.update({"FIELD_ENC_KEY": _k(), "FIELD_ENC_KEY_ID": "1", "BLIND_INDEX_KEY": _k()})
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "services"))

import pyotp  # noqa: E402
from cryptography.exceptions import InvalidTag  # noqa: E402

from customer import crypto, mfa  # noqa: E402


def test_argon2id_hash_and_verify():
    h = asyncio.run(crypto.hash_password("Correct-Horse-Battery-9"))
    assert h.startswith("$argon2id$")
    assert asyncio.run(crypto.verify_password(h, "Correct-Horse-Battery-9"))
    assert not asyncio.run(crypto.verify_password(h, "wrong-password-123"))
    assert not asyncio.run(crypto.verify_password(None, "Correct-Horse-Battery-9"))  # unknown user
    assert not asyncio.run(crypto.verify_password("garbage", "x"))


def test_field_encryption_round_trip_and_binding():
    blob = crypto.encrypt("09171234567", "profiles.mobile:u1")
    assert b"0917" not in blob and len(blob) > 12 + 16
    assert crypto.decrypt(blob, "profiles.mobile:u1") == "09171234567"
    assert crypto.encrypt("x", "a") != crypto.encrypt("x", "a")  # random nonce
    with pytest.raises(InvalidTag):           # copied to another user's row
        crypto.decrypt(blob, "profiles.mobile:u2")
    with pytest.raises(InvalidTag):           # tampered
        crypto.decrypt(blob[:-1] + bytes([blob[-1] ^ 1]), "profiles.mobile:u1")
    with pytest.raises(ValueError):
        crypto.decrypt(blob, "profiles.mobile:u1", key_id=99)


def test_blind_index_normalises():
    assert crypto.blind_index("n01-23-456789") == crypto.blind_index("N0123456789")
    assert crypto.blind_index("N01-23-456789") != crypto.blind_index("N01-23-456788")
    assert len(crypto.blind_index("N01")) == 32


def test_totp_accepts_once_per_step_and_rejects_bad_codes():
    secret = mfa.new_secret()
    now = 1_900_000_000.0
    code = pyotp.TOTP(secret).at(now)
    step = mfa.match_step(secret, code, None, now=now)
    assert step == int(now // 30)
    assert mfa.match_step(secret, code, step, now=now) is None        # replay refused
    assert mfa.match_step(secret, pyotp.TOTP(secret).at(now + 30), step, now=now) == step + 1  # drift +1
    assert mfa.match_step(secret, pyotp.TOTP(secret).at(now + 90), None, now=now) is None    # too far
    for bad in ("", "12345", "abcdef", "1234567", None):
        assert mfa.match_step(secret, bad, None, now=now) is None
