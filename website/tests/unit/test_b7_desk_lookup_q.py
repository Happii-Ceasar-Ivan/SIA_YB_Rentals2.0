"""B7-4: the pure search-text helpers (shared/desk_lookup.py)."""
import pytest

from shared.desk_lookup import check_q, like_escape, parse_q


def test_reference_with_spaces_is_trimmed():
    q, err = check_q("  ab12cd34 ")
    assert err is None and q == "ab12cd34"
    p = parse_q(q)
    assert p.ref_prefix == "ab12cd34" and "ref" in p.kinds


def test_full_uuid_is_a_reference():
    p = parse_q("0D9C8B7A-6F5E-4D3C-B2A1-908172635443")
    assert p.ref_prefix == "0d9c8b7a-6f5e-4d3c-b2a1-908172635443"


def test_seven_chars_is_not_a_reference():
    assert parse_q("ab12cd3").ref_prefix is None


def test_plate_text_is_normalised():
    p = parse_q("abc-1234")
    assert p.plate_norm == "ABC1234" and "plate" in p.kinds
    assert parse_q("ab 12").plate_norm == "AB12"


def test_name_only():
    p = parse_q("Juan")
    assert p.name_q == "Juan" and p.ref_prefix is None and "name" in p.kinds


def test_digits_only_has_no_name_kind():
    p = parse_q("12345")
    assert p.name_q is None and p.plate_norm == "12345"


@pytest.mark.parametrize("bad", ["%%%", "a_b", "abc;", 'abc"', "abc\\", "ab\nc", "ab\x00c", "a%b c"])
def test_forbidden_characters_rejected(bad):
    assert check_q(bad)[0] is None


def test_wildcards_never_reach_sql_as_a_kind():
    p = parse_q("%%%")
    assert p.kinds == [] and p.ref_prefix is None and p.plate_norm is None and p.name_q is None


@pytest.mark.parametrize("q,ok", [("ab", False), ("abc", True), ("a" * 64, True), ("a" * 65, False), ("", False),
                                  (None, False), ("   ", False), ("  ab ", False)])
def test_length_limits(q, ok):
    assert (check_q(q)[0] is not None) is ok


def test_allowed_characters():
    for good in ("Ma. Santos", "O'Brien", "Dela-Cruz", "Peña José", "XYZ 123"):
        assert check_q(good)[0] == good


def test_reason_never_contains_the_text():
    assert "Secret" not in check_q("Secret;")[1]


def test_like_escape():
    assert like_escape("100%_x\\y") == "100\\%\\_x\\\\y"
    assert like_escape("plain") == "plain"
