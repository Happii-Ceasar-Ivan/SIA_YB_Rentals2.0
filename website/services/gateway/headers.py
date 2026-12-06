"""Response header rules of the gateway that need no framework (unit-testable)."""


def security_headers(base: dict, origin: str) -> dict:
    """The fixed security headers; HSTS only when the site is served over https (not on the plain-HTTP local demo).
    TLS itself is terminated by whatever fronts the gateway on a shared deployment (D-10)."""
    h = dict(base)
    if origin.startswith("https://"):
        h["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    return h
