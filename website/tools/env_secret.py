"""Append (or with --rotate replace) a random secret in website/.env. The value is never printed.

    python tools/env_secret.py NAME [--rotate]

Close .env in your editor first (a stale open copy can overwrite the change).
Then recreate the containers that read NAME (docker compose up -d).
"""
import re
import secrets
import sys
from pathlib import Path

ENV = Path(__file__).resolve().parents[1] / ".env"


def main(argv: list[str]) -> int:
    if not argv or not re.fullmatch(r"[A-Z][A-Z0-9_]*", argv[0]):
        print("usage: env_secret.py NAME [--rotate]")
        return 2
    name, rotate = argv[0], "--rotate" in argv[1:]
    lines = ENV.read_text(encoding="utf-8").splitlines()
    idx = next((i for i, l in enumerate(lines) if l.startswith(name + "=")), None)
    if idx is not None and not rotate:
        print(f"{name}: already set, left unchanged")
        return 0
    line = f"{name}={secrets.token_urlsafe(32)}"
    if idx is None:
        lines.append(line)
    else:
        lines[idx] = line
    ENV.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    print(f"{name}: {'rotated' if idx is not None else 'added'} (value not shown)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
