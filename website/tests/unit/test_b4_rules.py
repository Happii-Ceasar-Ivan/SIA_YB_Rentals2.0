"""B4 pure rules: lateness, penalty from the rate card (TC-12 parity) and return charges (D-33)."""
from datetime import datetime, timedelta, timezone
from decimal import Decimal as D

import pytest

from rules.overdue import RATES_PHP_PER_HOUR, hours_late_between, overdue_penalty, penalty_amount
from rules.pricing import return_charges

T = datetime(2030, 1, 1, 12, tzinfo=timezone.utc)


@pytest.mark.parametrize("delta,hours", [(timedelta(0), 0), (timedelta(minutes=-5), 0), (timedelta(seconds=1), 1),
                                         (timedelta(hours=1), 1), (timedelta(hours=1, seconds=1), 2),
                                         (timedelta(hours=2, minutes=59), 3)])
def test_hours_late_rounds_up(delta, hours):
    assert hours_late_between(T, T + delta) == hours


def test_hours_late_needs_timezones():
    with pytest.raises(ValueError):
        hours_late_between(T.replace(tzinfo=None), T)


@pytest.mark.parametrize("cls", list(RATES_PHP_PER_HOUR))
@pytest.mark.parametrize("hours", [0, 1, 2.5, 7])
def test_rate_card_penalty_matches_tc12_rule(cls, hours):
    """Reading the rate from the card gives the same money as the POC's table (150/300/450)."""
    assert penalty_amount(hours, D(RATES_PHP_PER_HOUR[cls])) == D(overdue_penalty(hours, cls))


def test_penalty_follows_a_changed_rate():
    assert penalty_amount(3, D("200")) == D("600")
    with pytest.raises(ValueError):
        penalty_amount(1, D("0"))


FEES = {frozenset(("QC", "MKT")): None, frozenset(("QC", "NAIA")): D("500"), frozenset(("MKT", "NAIA")): D("300")}


def charges(**kw):
    base = dict(pickup="QC", planned_return="QC", actual_return="QC", fees=FEES,
                dropoff_already_charged=D(0), hours_late=0, hourly_rate=D(150))
    return return_charges(**(base | kw))


def test_nothing_due():
    r = charges()
    assert r == {"lines": [], "total": D(0), "dropoff_pending": False}


def test_penalty_only():
    r = charges(hours_late=3)
    assert r["total"] == D(450) and [ln["code"] for ln in r["lines"]] == ["PENALTY"] and not r["dropoff_pending"]


def test_unset_dropoff_amount_charges_nothing_and_flags_pending():
    r = charges(actual_return="MKT", planned_return="MKT")
    assert r["lines"] == [] and r["dropoff_pending"] is True


def test_dropoff_already_paid_is_not_charged_twice():
    r = charges(actual_return="NAIA", planned_return="NAIA", dropoff_already_charged=D(500))
    assert r["lines"] == [] and not r["dropoff_pending"]


def test_unplanned_branch_pays_the_difference_only():
    r = charges(planned_return="QC", actual_return="NAIA")
    assert r["total"] == D(500) and r["lines"][0]["code"] == "DROPOFF"
    r = charges(planned_return="NAIA", actual_return="MKT", pickup="NAIA", dropoff_already_charged=D(300), hours_late=2)
    assert [ln["code"] for ln in r["lines"]] == ["PENALTY"] and r["total"] == D(300)   # 2 h x 150; the 300 fee was paid


def test_returned_somewhere_cheaper_gets_no_credit():
    r = charges(planned_return="NAIA", actual_return="QC", dropoff_already_charged=D(500))
    assert r["lines"] == [] and r["total"] == D(0)


def test_unknown_branch_is_refused():
    with pytest.raises(ValueError):
        charges(actual_return="PASIG")
