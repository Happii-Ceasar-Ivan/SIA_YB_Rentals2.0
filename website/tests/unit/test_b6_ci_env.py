"""B6-4: tools/ci_env.py turns .env.example into a throwaway .env with no placeholder left."""
import base64
from pathlib import Path

from cryptography.hazmat.primitives import serialization as ser
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from tools.ci_env import build

EXAMPLE = (Path(__file__).resolve().parents[2] / ".env.example").read_text(encoding="utf-8")


def parse(text: str) -> dict:
    return dict(l.split("=", 1) for l in text.splitlines() if "=" in l and not l.startswith("#"))


def test_no_placeholder_left_and_same_names():
    text, names = build(EXAMPLE)
    assert "change-me" not in text
    assert set(parse(text)) == set(parse(EXAMPLE))
    assert names and all(parse(EXAMPLE)[n].startswith("change-me") for n in names)


def test_jwt_pair_matches_and_secrets_long_enough_and_random():
    a, b = parse(build(EXAMPLE)[0]), parse(build(EXAMPLE)[0])
    dec = lambda v: base64.urlsafe_b64decode(v + "=" * (-len(v) % 4))
    key = Ed25519PrivateKey.from_private_bytes(dec(a["JWT_PRIVATE_KEY"]))
    assert key.public_key().public_bytes(ser.Encoding.Raw, ser.PublicFormat.Raw) == dec(a["JWT_PUBLIC_KEY"])
    assert all(len(v) >= 16 for k, v in a.items() if k.endswith("_PASSWORD"))
    assert a["POSTGRES_PASSWORD"] != b["POSTGRES_PASSWORD"]
    assert a["RABBITMQ_USER"] == parse(EXAMPLE)["RABBITMQ_USER"]   # non-placeholder lines are copied unchanged
