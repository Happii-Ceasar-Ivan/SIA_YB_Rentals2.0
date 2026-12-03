import io
import json
import logging

from shared.logging import mask, setup_logging

EMAIL = "juan.cruz@example.com"
MOBILE = "09171234567"
SECRET = "hunter" + "2"


def _capture():
    setup_logging("t")
    handler = logging.getLogger().handlers[0]
    handler.stream = io.StringIO()
    return handler


def _lines(handler):
    return [json.loads(x) for x in handler.stream.getvalue().splitlines()]


def test_exception_traceback_is_masked():
    h = _capture()
    log = logging.getLogger("t.exc")
    try:
        msg = f"bad user {EMAIL} mobile {MOBILE} " + "password=" + SECRET
        raise ValueError(msg)
    except ValueError:
        log.exception("failed")
    raw = h.stream.getvalue()
    assert EMAIL not in raw and MOBILE not in raw and SECRET not in raw
    exc = _lines(h)[0]["exc"]
    assert "j***@example.com" in exc and "*******4567" in exc and "password=***" in exc


def test_exc_text_is_masked_for_other_formatters():
    h = _capture()
    rec = logging.LogRecord("t", logging.ERROR, __file__, 1, "x", (), None)
    try:
        raise RuntimeError(f"{EMAIL} {MOBILE}")
    except RuntimeError:
        import sys
        rec.exc_info = sys.exc_info()
    h.filters[0].filter(rec)
    assert EMAIL not in rec.exc_text and MOBILE not in rec.exc_text
    assert "j***@example.com" in rec.exc_text


def test_stack_info_is_masked():
    h = _capture()

    def leaky_function(contact=EMAIL):
        logging.getLogger("t.stack").warning("stack", stack_info=True)

    leaky_function()
    rec = _lines(h)[0]
    assert "stack" in rec
    # stack text is masked even if it contained PII
    assert EMAIL not in h.stream.getvalue()
    assert mask(f"File x {EMAIL} {MOBILE}") == "File x j***@example.com *******4567"


def test_exception_in_extra_is_masked():
    h = _capture()
    logging.getLogger("t.extra").error("oops", extra={"err": ValueError(f"{EMAIL} {MOBILE}")})
    raw = h.stream.getvalue()
    assert EMAIL not in raw and MOBILE not in raw and "j***@example.com" in raw


def test_bearer_and_jwt_are_masked():
    from shared.logging import mask
    jwt_like = "eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl"
    out = mask(f"Authorization: Bearer {jwt_like} and loose {jwt_like}")
    assert "eyJ" not in out and "c2lnbmF0dXJl" not in out
