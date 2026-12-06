import sqlite3

import pytest

from tools.legacy_import import map_branch, map_class, map_status
from tools.make_synthetic_legacy import SCHEMA, build


def test_branch_mapping():
    assert map_branch("Quezon City") == "QC"
    assert map_branch(" makati ") == "MKT"
    assert map_branch("NAIA Terminal 3") == "NAIA"
    assert map_branch("Pasig") == "NAIA"


def test_class_mapping():
    assert map_class("Economy Sedan") == "ECONOMY_SEDAN"
    assert map_class("family suv") == "FAMILY_SUV"
    assert map_class("Premium Van") == "PREMIUM_VAN"


def test_status_mapping():
    assert map_status("Available") == "AVAILABLE"
    assert map_status("maintenance") == "MAINTENANCE"
    assert map_status("Rented") == "RENTED"


@pytest.mark.parametrize("fn,val", [(map_branch, "Cebu"), (map_class, "Truck"), (map_status, "Stolen")])
def test_unknown_raises(fn, val):
    with pytest.raises(ValueError):
        fn(val)


@pytest.mark.skipif(not SCHEMA.exists(), reason="legacy course schema (git-ignored YB_RENTALS/ folder) is not in this checkout, e.g. on GitHub CI")
def test_synthetic_legacy_builds(tmp_path):
    out = tmp_path / "legacy.db"
    build(str(out))
    con = sqlite3.connect(out)
    count = lambda t: con.execute(f"SELECT count(*) FROM {t}").fetchone()[0]
    assert (count("Branches"), count("Vehicle_Categories"), count("Vehicle_Models"), count("Vehicles")) == (3, 3, 3, 15)
    assert count("Customers") == count("Rentals") == count("Payments") == 0
    assert con.execute("SELECT min(LicensePlate), max(LicensePlate) FROM Vehicles").fetchone() == ("LG-0001", "LG-0015")
    for (st,) in con.execute("SELECT Status FROM Vehicles"):
        map_status(st)
    con.close()
