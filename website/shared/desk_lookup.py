"""B7-4 desk booking lookup: pure helpers (stdlib only, so the host unit tests can import them).

`check_q` validates the search text, `parse_q` turns it into the match kinds the booking service ORs together,
`like_escape` makes a text safe to use inside a LIKE pattern (the customer service name search).
"""
import re
from dataclasses import dataclass, field

Q_MIN, Q_MAX = 3, 64
REF_RE = re.compile(r"^[0-9a-fA-F-]{8,36}$")
EXTRA_OK = " -.'"           # besides letters and digits (Unicode); never % _ \ ; quotes or control characters


@dataclass(frozen=True)
class ParsedQ:
    ref_prefix: str | None = None
    plate_norm: str | None = None
    name_q: str | None = None
    kinds: list[str] = field(default_factory=list)


def check_q(q: str | None) -> tuple[str | None, str | None]:
    """(trimmed q, None) when valid, else (None, reason). The reason never contains the text itself."""
    text = (q or "").strip()
    if not Q_MIN <= len(text) <= Q_MAX:
        return None, f"q must be {Q_MIN} to {Q_MAX} characters"
    if not all(c.isalnum() or c in EXTRA_OK for c in text):
        return None, "q has characters that are not allowed"
    return text, None


def parse_q(q: str) -> ParsedQ:
    text = q.strip()
    ref = text.lower() if REF_RE.match(text) else None
    plate = re.sub(r"[^A-Z0-9]", "", text.upper())
    plate = plate if len(plate) >= 2 else None
    name = text if sum(1 for c in text if c.isalpha()) >= 3 else None
    kinds = [k for k, v in (("ref", ref), ("plate", plate), ("name", name)) if v]
    return ParsedQ(ref, plate, name, kinds)


def like_escape(s: str) -> str:
    """Escape for `LIKE ... ESCAPE '\\'`: backslash, percent and underscore lose their special meaning."""
    return s.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
