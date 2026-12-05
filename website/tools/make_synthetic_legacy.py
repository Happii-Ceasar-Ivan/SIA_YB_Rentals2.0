"""Build a SYNTHETIC SQLite file in the legacy (Tkinter app) schema. No real data.
Usage: python -m tools.make_synthetic_legacy <out.db>"""
import sqlite3
import sys
from pathlib import Path

SCHEMA = (Path(__file__).resolve().parents[2] / "YB_RENTALS" / "YB RENTALS"
          / "YAGBALLS-Vehicle-Rental-Tracking-System" / "YB Rental Database FIle" / "yb_rental_create.sql")

BRANCHES = ["Quezon City", "Makati", "NAIA Terminal 3"]
CATEGORIES = [(1, "Economy Sedan", 1500, 150), (2, "Family SUV", 2500, 300), (3, "Premium Van", 3500, 450)]
MODELS = [(1, "Toyota", "Vios", "Gasoline", "Automatic", 1),
          (2, "Toyota", "Innova", "Diesel", "Automatic", 2),
          (3, "Nissan", "Urvan NV350", "Diesel", "Manual", 3)]
STATUSES = ["Available", "Available", "Rented", "Available", "Maintenance"]


def build(out: str) -> None:
    p = Path(out)
    if p.exists():
        p.unlink()
    con = sqlite3.connect(out)
    try:
        con.executescript(SCHEMA.read_text(encoding="utf-8"))  # schema only
        for i, name in enumerate(BRANCHES, 1):
            con.execute("INSERT INTO Branches (BranchName, StreetAddress, Barangay, City, Province, Phone) "
                        "VALUES (?, 'Sample St', 'Sample Brgy', 'Sample City', 'Metro Manila', '000-0000')", (name,))
        con.executemany("INSERT INTO Vehicle_Categories VALUES (?, ?, ?, ?)", CATEGORIES)
        con.executemany("INSERT INTO Vehicle_Models (ModelID, Brand, ModelName, FuelType, Transmission, CategoryID) "
                        "VALUES (?, ?, ?, ?, ?, ?)", MODELS)
        for n in range(15):
            con.execute("INSERT INTO Vehicles (ModelID, LicensePlate, CurrentMileage, Status, CurrentBranchID) "
                        "VALUES (?, ?, ?, ?, ?)",
                        (n % 3 + 1, f"LG-{n + 1:04d}", 1000 + n * 750, STATUSES[n % 5], (n // 3) % 3 + 1))
        con.commit()
    finally:
        con.close()


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: python -m tools.make_synthetic_legacy <out.db>")
    build(sys.argv[1])
    print(f"wrote {sys.argv[1]}")
