"""B7-6c: the pure part of the cross-service anonymisation: reading the deletion event."""
import uuid

import pytest

from shared import privacy


def test_valid_event_returns_the_customer_id_text():
    uid = str(uuid.uuid4())
    assert privacy.deletion_event_customer({"customer_id": uid, "placeholder": "x"}) == uid


def test_uppercase_id_is_normalised():
    uid = uuid.uuid4()
    assert privacy.deletion_event_customer({"customer_id": str(uid).upper()}) == str(uid)


@pytest.mark.parametrize("payload", [
    {}, {"customer_id": None}, {"customer_id": ""}, {"customer_id": "not-a-uuid"}, {"customer_id": 5},
    {"customer_id": privacy.DELETED_CUSTOMER_ID},          # the placeholder itself is never anonymised
])
def test_bad_event_raises_so_it_retries_then_dead_letters(payload):
    with pytest.raises(ValueError):
        privacy.deletion_event_customer(payload)


def test_placeholder_comes_from_code_not_from_the_event():
    # a handler must use DELETED_CUSTOMER_ID, never payload["placeholder"]
    assert privacy.deletion_event_customer({"customer_id": str(uuid.uuid4()), "placeholder": "evil"})
    assert privacy.DELETED_CUSTOMER_ID == "00000000-0000-0000-0000-000000000000"
