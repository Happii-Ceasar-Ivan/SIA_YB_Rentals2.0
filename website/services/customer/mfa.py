"""TOTP (RFC 6238) for staff and admin accounts (FR-AUTH-003, D-03).

30-second steps, 6 digits, ±1 step for clock drift. A code is accepted only for a
step newer than the last accepted one (users.mfa_last_step), so a seen code cannot
be replayed. The secret is stored encrypted (crypto.encrypt) and never logged.
"""
import hmac
import time

import pyotp

ISSUER_NAME = "YB Rental"


def new_secret() -> str:
    return pyotp.random_base32()


def provisioning_uri(secret: str, email: str) -> str:
    return pyotp.TOTP(secret).provisioning_uri(name=email, issuer_name=ISSUER_NAME)


def match_step(secret: str, code: str, last_step: int | None, now: float | None = None) -> int | None:
    """Return the matched time step if `code` is valid and newer than `last_step`, else None."""
    if not (isinstance(code, str) and len(code) == 6 and code.isdigit()):
        return None
    totp = pyotp.TOTP(secret)
    current = int((now if now is not None else time.time()) // 30)
    for step in (current - 1, current, current + 1):
        if hmac.compare_digest(totp.generate_otp(step), code):
            if last_step is not None and step <= last_step:
                return None
            return step
    return None
