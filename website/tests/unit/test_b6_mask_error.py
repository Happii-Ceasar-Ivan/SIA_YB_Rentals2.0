"""B6-7a: error texts are masked before they are stored (DLQ x-error header, notification.failures)."""
from shared.logging import mask_error


def test_address_and_numbers_are_removed_whole():
    s = mask_error("SMTPRecipientsRefused: {'jane.doe@example.com': (550, 'no such user 09171234567')}")
    assert "jane.doe" not in s and "example.com" not in s and "09171234567" not in s and "4567" not in s
    assert "[email]" in s and "[number]" in s and "SMTPRecipientsRefused" in s and "550" in s


def test_phone_with_separators_and_plus63():
    for phone in ("+63 917 123 4567", "0917-123-4567", "(02) 8123 4567", "+639171234567"):
        out = mask_error(f"customer phone {phone} refused")
        assert "4567" not in out, (phone, out)


def test_tokens_and_secrets():
    jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJlLXZhbHVl"
    s = mask_error(f"401 Bearer abc.def-ghi then {jwt} password=hunter2 api_key: k3y "
                   "amqp://yb:s3cr3tpass@rabbitmq:5672/ key 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08 "
                   "b64 QWxhZGRpbjpvcGVuIHNlc2FtZTEyMzQ1Njc4OTA")
    for secret in ("abc.def-ghi", jwt, "hunter2", "k3y", "s3cr3tpass", "9f86d081884c", "QWxhZGRpbjpv"):
        assert secret not in s, (secret, s)


def test_ids_and_short_numbers_stay_readable():
    rid = "3f2a9c1e-4b7d-4e2a-9c3b-1a2b3c4d5e6f"
    s = mask_error(f"KeyError: 'reservation_id' for booking.confirmed:{rid} at 127.0.0.1:5432 attempt 3")
    assert rid in s and "127.0.0.1:5432" in s and "attempt 3" in s


def test_masked_first_then_capped():
    s = mask_error("x" * 495 + " jane@example.com")
    assert len(s) == 500 and "jane" not in s
    assert len(mask_error("y" * 2000)) == 500
    assert mask_error(ValueError("bad")) == "bad"


def test_base64url_secrets_with_dash_and_underscore_are_masked():
    # B6 review L3: secrets.token_urlsafe values contain "-" and "_"
    for secret in ("aBcD1234eFgH5678iJkL-mNoP9012qRsT3456uVwX_yZ", "Zx9-Qw8_Er7-Ty6_Ui5-Op4_As3-Df2_Gh1-Jk0"):
        out = mask_error(f"bad key {secret} refused; also key={secret}x")
        assert secret[:12] not in out and "[secret]" in out, out
    rid = "3f2a9c1e-4b7d-4e2a-9c3b-1a2b3c4d5e6f"                      # a UUID stays readable
    assert rid in mask_error(f"booking {rid} not found")
