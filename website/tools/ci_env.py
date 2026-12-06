"""Make a throwaway .env for CI (or a fresh local checkout) from .env.example. Nothing is printed except the
output path and the NAMES that were generated; values never appear on screen.

    python tools/ci_env.py [OUT] [--force]      # OUT defaults to website/.env

Every value that starts with "change-me" is replaced with a random secret:
  JWT_PRIVATE_KEY / JWT_PUBLIC_KEY   a fresh Ed25519 pair (base64url of the raw 32-byte keys)
  FIELD_ENC_KEY, BLIND_INDEX_KEY     base64url of 32 random bytes
  MINIO_ROOT_USER                    random lowercase hex (no punctuation)
  everything else                    secrets.token_urlsafe(32) (>= 16 chars, as db/migrate.py requires)
Other lines (usernames, URLs, SITE_ORIGIN, ...) are copied unchanged. The result is never committed (.env is
git-ignored); an existing OUT is only overwritten with --force.
"""
import base64
import secrets
import sys
from pathlib import Path

from cryptography.hazmat.primitives import serialization as ser
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

ROOT = Path(__file__).resolve().parents[1]
PLACEHOLDER = "change-me"


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode()


def build(example_text: str) -> tuple[str, list[str]]:
    key = Ed25519PrivateKey.generate()
    jwt = {
        "JWT_PRIVATE_KEY": _b64(key.private_bytes(ser.Encoding.Raw, ser.PrivateFormat.Raw, ser.NoEncryption())),
        "JWT_PUBLIC_KEY": _b64(key.public_key().public_bytes(ser.Encoding.Raw, ser.PublicFormat.Raw)),
    }
    out, names = [], []
    for line in example_text.splitlines():
        name, sep, value = line.partition("=")
        if sep and not line.lstrip().startswith("#") and value.startswith(PLACEHOLDER):
            if name in jwt:
                value = jwt[name]
            elif name in ("FIELD_ENC_KEY", "BLIND_INDEX_KEY"):
                value = _b64(secrets.token_bytes(32))
            elif name == "MINIO_ROOT_USER":
                value = "u" + secrets.token_hex(8)
            else:
                value = secrets.token_urlsafe(32)
            names.append(name)
            line = f"{name}={value}"
        out.append(line)
    return "\n".join(out) + "\n", names


def main(argv: list[str]) -> int:
    force = "--force" in argv
    args = [a for a in argv if a != "--force"]
    dest = Path(args[0]) if args else ROOT / ".env"
    if dest.exists() and not force:
        print(f"ci_env: {dest} exists; pass --force to overwrite")
        return 2
    text, names = build((ROOT / ".env.example").read_text(encoding="utf-8"))
    if PLACEHOLDER in text:
        print("ci_env: a placeholder is left in the output; refusing to write it")
        return 1
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(text, encoding="utf-8", newline="\n")
    print(f"ci_env: wrote {dest} ({len(names)} values generated: {', '.join(names)})")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
