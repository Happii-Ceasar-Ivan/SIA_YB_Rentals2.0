"""B2-3: server-side quote (FR-BOOK-003) and BR8 drop-off matrix (D-23, D-27)."""
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from itertools import product

import pytest

from rules.pricing import BRANCHES, build_quote, dropoff_fee, overdue_ladder, rental_days

PH = timezone(timedelta(hours=8))
START = datetime(2030, 3, 1, 8, tzinfo=PH)
NULL_FEES = {frozenset(p): None for p in (("QC", "MKT"), ("QC", "NAIA"), ("MKT", "NAIA"))}
SET_FEES = {frozenset(("QC", "MKT")): Decimal(400), frozenset(("QC", "NAIA")): Decimal(600),
            frozenset(("MKT", "NAIA")): Decimal(500)}


@pytest.mark.parametrize("pickup,ret", list(product(BRANCHES, BRANCHES)))
def test_every_branch_pair_with_null_fees(pickup, ret):
    total, q = build_quote(daily_rate=Decimal(1500), pickup=pickup, return_branch=ret,
                           start=START, end=START + timedelta(days=3), fees=NULL_FEES)
    assert total == Decimal(4500) and q["amount"] == 4500.0          # null fee never added
    assert q["lines"][0] == {"code": "RENTAL", "quantity": 3, "unit_amount": 1500.0, "amount": 4500.0}
    if pickup == ret:
        assert len(q["lines"]) == 1 and q["dropoff_fee_pending"] is False
    else:
        assert q["lines"][1] == {"code": "DROPOFF", "from": pickup, "to": ret, "amount": None}
        assert q["dropoff_fee_pending"] is True


@pytest.mark.parametrize("pickup,ret", list(product(BRANCHES, BRANCHES)))
def test_every_branch_pair_with_set_fees_is_symmetric(pickup, ret):
    fee = dropoff_fee(SET_FEES, pickup, ret)
    assert fee == dropoff_fee(SET_FEES, ret, pickup)
    assert (fee == 0) == (pickup == ret)
    total, q = build_quote(daily_rate=Decimal(2500), pickup=pickup, return_branch=ret,
                           start=START, end=START + timedelta(days=1), fees=SET_FEES)
    assert total == Decimal(2500) + fee and q["dropoff_fee_pending"] is False


def test_partial_day_rounds_up_and_minimum_one_day():
    assert rental_days(START, START + timedelta(hours=1)) == 1
    assert rental_days(START, START + timedelta(days=2, minutes=1)) == 3
    assert rental_days(START, START + timedelta(days=2)) == 2


@pytest.mark.parametrize("bad", ["Quezon City", "", "qc", "PASIG"])
def test_unknown_branch_refused(bad):
    with pytest.raises(ValueError):
        dropoff_fee(NULL_FEES, "QC", bad)
    with pytest.raises(ValueError):
        build_quote(daily_rate=Decimal(1500), pickup=bad, return_branch="QC",
                    start=START, end=START + timedelta(days=1), fees=NULL_FEES)


def test_missing_matrix_row_is_an_error_not_free():
    with pytest.raises(ValueError):
        dropoff_fee({}, "QC", "MKT")


def test_non_positive_rate_refused():
    with pytest.raises(ValueError):
        build_quote(daily_rate=Decimal(0), pickup="QC", return_branch="QC",
                    start=START, end=START + timedelta(days=1), fees=NULL_FEES)


@pytest.mark.parametrize("rate", [150, 300, 450])
def test_overdue_ladder_br2(rate):
    assert overdue_ladder(Decimal(rate)) == [{"hours": h, "total": float(h * rate)} for h in range(1, 7)]
