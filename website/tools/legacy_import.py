"""One-time import of branches and vehicles from a legacy SQLite DB (D-19). Idempotent.
Usage: python -m tools.legacy_import <legacy.db> --dsn <postgres dsn>   (or env LEGACY_IMPORT_DSN)
Customers, rentals and payments are NOT imported (personal data needs the B1 encryption/consent flow)."""
import argparse
import asyncio
import os
import sqlite3
import sys


BRANCH_CODES = {"quezon city": "QC", "makati": "MKT", "naia terminal 3": "NAIA", "pasig": "NAIA"}
CLASS_CODES = {"economy sedan": "ECONOMY_SEDAN", "family suv": "FAMILY_SUV", "premium van": "PREMIUM_VAN"}
STATUS_CODES = {"available": "AVAILABLE", "reserved": "RESERVED", "rented": "RENTED",
                "maintenance": "MAINTENANCE", "overdue": "OVERDUE", "retired": "RETIRED"}
SKIPPED_TABLES = ["Customers", "Rentals", "Payments"]


def _lookup(table: dict, value, what: str) -> str:
    key = str(value).strip().lower()
    if key not in table:
        raise ValueError(f"unknown legacy {what}: {value!r}")
    return table[key]


def map_branch(name) -> str:
    return _lookup(BRANCH_CODES, name, "branch")


def map_class(category) -> str:
    return _lookup(CLASS_CODES, category, "vehicle category")


def map_status(status) -> str:
    return _lookup(STATUS_CODES, status, "vehicle status")


def read_legacy(path: str):
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        branches = con.execute("SELECT BranchID, BranchName FROM Branches ORDER BY BranchID").fetchall()
        vehicles = con.execute(
            "SELECT v.VehicleID, v.LicensePlate, c.CategoryName, v.CurrentBranchID, v.CurrentMileage, v.Status "
            "FROM Vehicles v JOIN Vehicle_Models m ON m.ModelID = v.ModelID "
            "JOIN Vehicle_Categories c ON c.CategoryID = m.CategoryID ORDER BY v.VehicleID").fetchall()
        skipped = {t: con.execute(f"SELECT count(*) FROM {t}").fetchone()[0] for t in SKIPPED_TABLES}
    finally:
        con.close()
    return branches, vehicles, skipped


async def run(legacy_path: str, dsn: str) -> dict:
    import asyncpg  # imported here so the pure mappings work without it
    branches, vehicles, skipped = read_legacy(legacy_path)
    # Map everything first so an unknown value stops the run before any write.
    b_map = {bid: map_branch(name) for bid, name in branches}
    v_rows = []
    for vid, plate, cat, bid, km, status in vehicles:
        if bid not in b_map:
            raise ValueError(f"vehicle {vid} refers to unknown legacy branch id {bid}")
        v_rows.append((vid, plate, map_class(cat), b_map[bid], km, map_status(status)))

    summary = {"branch": {"imported": 0, "present": 0}, "vehicle": {"imported": 0, "present": 0}, "skipped": skipped}
    conn = await asyncpg.connect(dsn)
    try:
        async with conn.transaction():
            await conn.execute("CREATE SCHEMA IF NOT EXISTS legacy_import")
            await conn.execute(
                "CREATE TABLE IF NOT EXISTS legacy_import.crosswalk ("
                "entity text, legacy_id integer, new_key text NOT NULL, "
                "imported_at timestamptz DEFAULT now(), PRIMARY KEY (entity, legacy_id))")
            for bid, code in b_map.items():
                tag = await conn.execute(
                    "INSERT INTO legacy_import.crosswalk (entity, legacy_id, new_key) VALUES ('branch', $1, $2) "
                    "ON CONFLICT DO NOTHING", bid, code)
                summary["branch"]["imported" if tag.endswith("1") else "present"] += 1
            for vid, plate, cls, branch, km, status in v_rows:
                if await conn.fetchval("SELECT 1 FROM legacy_import.crosswalk WHERE entity='vehicle' AND legacy_id=$1", vid):
                    summary["vehicle"]["present"] += 1
                    continue
                if await conn.fetchval("SELECT 1 FROM fleet.vehicles WHERE plate=$1", plate):
                    raise ValueError(f"plate {plate} already exists in fleet.vehicles without a crosswalk row")
                # D-26: fleet.vehicles is the master; booking.vehicles is its read copy (same id).
                new_id = await conn.fetchval(
                    "INSERT INTO fleet.vehicles (plate, vehicle_class, branch, odometer_km, status) "
                    "VALUES ($1,$2,$3,$4,$5) RETURNING id", plate, cls, branch, km, status)
                await conn.execute(
                    "INSERT INTO booking.vehicles (id, plate, vehicle_class, branch, odometer_km, status, version) "
                    "VALUES ($1,$2,$3,$4,$5,$6,1)", new_id, plate, cls, branch, km, status)
                await conn.execute(
                    "INSERT INTO legacy_import.crosswalk (entity, legacy_id, new_key) VALUES ('vehicle', $1, $2)",
                    vid, str(new_id))
                summary["vehicle"]["imported"] += 1
    finally:
        await conn.close()
    return summary


def print_summary(s: dict) -> None:
    for e in ("branch", "vehicle"):
        print(f"{e}: {s[e]['imported']} imported, {s[e]['present']} already present")
    for t, n in s["skipped"].items():
        print(f"{t}: {n} rows skipped (not imported this sprint)")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("legacy_db")
    ap.add_argument("--dsn", default=os.environ.get("LEGACY_IMPORT_DSN"))
    args = ap.parse_args(argv)
    if not args.dsn:
        print("error: give --dsn or set LEGACY_IMPORT_DSN", file=sys.stderr)
        return 2
    try:
        print_summary(asyncio.run(run(args.legacy_db, args.dsn)))
    except ValueError as e:
        print(f"error: {e}; nothing imported", file=sys.stderr)
        return 1
    except Exception as e:  # never echo the DSN
        print(f"error: {type(e).__name__}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
