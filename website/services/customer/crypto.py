"""Passwords (argon2id) and field encryption for personal data (RA 10173).

* Passwords: argon2-cffi PasswordHasher (argon2id, RFC 9106 low-memory profile).
  Hashing runs in a worker thread so the event loop is not blocked.
* Fields (licence number, mobile, address, TOTP secret): AES-256-GCM with a random
  96-bit nonce; stored value = nonce || ciphertext+tag. The AAD binds a ciphertext to
  its column and owner, so a value copied into another row or column fails to decrypt.
  FIELD_ENC_KEY_ID is stored next to the value so the key can be rotated later.
* Blind index: HMAC-SHA256(BLIND_INDEX_KEY, normalised licence number) lets the DB
  enforce uniqueness without holding the plaintext.
Keys come from the environment (base64url of 32 bytes) and are never logged.
"""
import asyncio
import base64
import hashlib
import hmac
import os

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

_ph = PasswordHasher()  # argon2id, t=3, m=64 MiB, p=4
# Verified when the email is unknown, so both paths cost the same (no timing oracle).
_DUMMY_HASH = _ph.hash("not-a-real-password-" + base64.urlsafe_b64encode(os.urandom(12)).decode())


def _key(name: str) -> bytes:
    raw = os.environ[name]
    key = base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4))
    if len(key) != 32:
        raise RuntimeError(f"{name} must be base64url of exactly 32 bytes")
    return key


KEY_ID = int(os.environ.get("FIELD_ENC_KEY_ID", "1"))
_aes = AESGCM(_key("FIELD_ENC_KEY"))
_bidx_key = _key("BLIND_INDEX_KEY")


async def hash_password(password: str) -> str:
    return await asyncio.to_thread(_ph.hash, password)


async def verify_password(stored_hash: str | None, password: str) -> bool:
    def _verify() -> bool:
        try:
            return _ph.verify(stored_hash or _DUMMY_HASH, password) and stored_hash is not None
        except (VerifyMismatchError, VerificationError, InvalidHashError):
            return False
    return await asyncio.to_thread(_verify)


def encrypt(plaintext: str, aad: str) -> bytes:
    nonce = os.urandom(12)
    return nonce + _aes.encrypt(nonce, plaintext.encode(), aad.encode())


def decrypt(blob: bytes, aad: str, key_id: int = KEY_ID) -> str:
    if key_id != KEY_ID:  # only one key so far; rotation adds a key map here
        raise ValueError("unknown field encryption key id")
    blob = bytes(blob)
    return _aes.decrypt(blob[:12], blob[12:], aad.encode()).decode()


def normalise_licence(number: str) -> str:
    return "".join(ch for ch in number.upper() if ch.isalnum())


def blind_index(number: str) -> bytes:
    return hmac.new(_bidx_key, normalise_licence(number).encode(), hashlib.sha256).digest()


def sha256(value: str) -> bytes:
    """Lookup hash for high-entropy random tokens (refresh, reset)."""
    return hashlib.sha256(value.encode()).digest()
