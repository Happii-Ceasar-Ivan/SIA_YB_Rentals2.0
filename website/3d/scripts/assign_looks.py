"""Look list + seeded plate->look assignment for YB-0001..YB-0090. Stdlib only.
Class = index g % 3 (same as booking seed 002): 0 ECONOMY_SEDAN/sedan, 1 FAMILY_SUV/suv, 2 PREMIUM_VAN/van.
Writes ../fleet-manifest.json (3d/fleet-manifest.json) and ../seed-values.sql. Same SEED = byte-identical output.
Each car also gets a branch and an odometer reading (see branch_for / odometer_for); neither uses randomness, so the
look draw below is exactly the approved one (3d/fleet-manifest.approved.json)."""
import json, os, random, sys
from collections import Counter

SEED = 12  # first seed (searched 1..) where every look is used, >=3 shared by >=5 cars, >=3 used once
N_CARS = 90
HERE = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.normpath(os.path.join(HERE, ".."))     # 3d/
BRANCHES = ("QC", "MKT", "NAIA")                          # booking/004 CHECK vehicles_branch_code

PAINT = {  # linear RGB
    "white": (0.62, 0.62, 0.60), "silver": (0.45, 0.46, 0.48), "black": (0.012, 0.013, 0.015),
    "grey": (0.18, 0.19, 0.20), "red": (0.36, 0.010, 0.018), "blue": (0.02, 0.07, 0.30),
}
CLASSES = [("sedan", "ECONOMY_SEDAN"), ("suv", "FAMILY_SUV"), ("van", "PREMIUM_VAN")]
# (color, condition, weight, some_wear extra mark: rust | dent)
SPEC = {
    "sedan": [("white", "like_new", 5, None), ("white", "some_wear", 3, "rust"), ("silver", "like_new", 4, None),
              ("silver", "some_wear", 2, "dent"), ("black", "like_new", 3, None), ("red", "some_wear", 2, "rust"),
              ("blue", "rough", 1, None)],
    "suv": [("white", "like_new", 5, None), ("silver", "some_wear", 4, "dent"), ("grey", "like_new", 3, None),
            ("black", "some_wear", 3, "rust"), ("blue", "like_new", 2, None), ("white", "rough", 1, None),
            ("red", "some_wear", 1, "dent")],
    "van": [("white", "like_new", 6, None), ("white", "some_wear", 4, "rust"), ("silver", "like_new", 2, None),
            ("grey", "some_wear", 2, "dent"), ("white", "rough", 2, None), ("black", "like_new", 1, None),
            ("blue", "some_wear", 1, "rust")],
}


def wear_colors(color):
    """Wear mark colours per paint. faded = chalky lighter than the paint (same rule as the SUV/van scripts).
    scratch = dark grey; on grey paint (0.18) that is invisible, so grey gets a light scratch instead."""
    p = PAINT[color]
    faded = [round(c + (0.78 - c) * 0.55, 4) for c in p]
    scratch = [0.62, 0.60, 0.58] if color == "grey" else [0.20, 0.19, 0.18]
    return {"faded_rgb": faded, "scratch_rgb": scratch}


def wear(cond, extra):
    if cond == "like_new":
        return dict(dent=False, scratch=False, rust=False, faded=False)
    if cond == "rough":
        return dict(dent=True, scratch=True, rust=True, faded=True)
    return dict(dent=extra == "dent", scratch=True, rust=extra == "rust", faded=True)


def branch_for(g):
    """g 1-60 as booking seed 002 (20 per branch); g 61-90 in blocks of 10: QC, MKT, NAIA. Not cyclic."""
    return BRANCHES[(g - 1) // 20] if g <= 60 else BRANCHES[(g - 61) // 10]


def odometer_for(g):
    """The plate pattern of booking seed 002."""
    return (g * 517) % 32000


def build():
    looks = {}
    for slug, cls in CLASSES:
        for color, cond, w, extra in SPEC[slug]:
            code = "%s-%s-%s" % (slug, color, cond)
            looks[code] = {"slug": slug, "vehicle_class": cls, "paint_color": color,
                           "paint_rgb": list(PAINT[color]), "condition": cond, "weight": w,
                           "wear": wear(cond, extra), "wear_colors": wear_colors(color)}
    rng = random.Random(SEED)
    cars = {}
    for g in range(1, N_CARS + 1):
        slug, cls = CLASSES[g % 3]
        codes = [c for c, l in looks.items() if l["slug"] == slug]
        weights = [looks[c]["weight"] for c in codes]
        cars["YB-%04d" % g] = {"look_code": rng.choices(codes, weights)[0], "vehicle_class": cls,
                               "branch": branch_for(g), "odometer_km": odometer_for(g)}
    return looks, cars


def seed_values(looks, cars):
    """SQL VALUES text pasted into db/migrations/booking/010_3d_looks.sql (migrations are static)."""
    plates = sorted(cars)
    rows = ["  ('%s','%s','%s','%s')" % (p, cars[p]["look_code"], looks[cars[p]["look_code"]]["paint_color"],
                                       looks[cars[p]["look_code"]]["condition"]) for p in plates]
    new = [p for p in plates if int(p[3:]) > 60]
    rows2 = ["  (%d,'%s','%s','%s',%d)" % (int(p[3:]), p, cars[p]["vehicle_class"], cars[p]["branch"],
                                           cars[p]["odometer_km"]) for p in new]
    return ("-- look rows (plate, look_code, paint_color, condition): 90 cars\n" + ",\n".join(rows) + "\n"
            "-- new cars (id, plate, vehicle_class, branch, odometer_km): 30 cars\n" + ",\n".join(rows2) + "\n")


def main():
    looks, cars = build()
    use = Counter(c["look_code"] for c in cars.values())
    for code in looks:
        assert use[code] >= 1, "look never used: " + code
    many = [c for c in looks if use[c] >= 5]
    once = [c for c in looks if use[c] == 1]
    assert len(many) >= 3, "need >=3 looks shared by >=5 cars"
    assert len(once) >= 3, "need >=3 looks used by exactly one car"
    for b in BRANCHES:
        mine = [c for c in cars.values() if c["branch"] == b]
        assert len(mine) == 30, "branch %s has %d cars, want 30" % (b, len(mine))
        assert {c["vehicle_class"] for c in mine} == {cls for _, cls in CLASSES}, "branch %s misses a class" % b
    for l in looks.values():
        l["cars"] = 0
    for code, n in use.items():
        looks[code]["cars"] = n
    out = {"seed": SEED, "cars_total": N_CARS, "class_rule": "index g % 3: 0 sedan, 1 suv, 2 van",
           "looks": looks, "cars": cars}
    path = os.path.join(OUT_DIR, "fleet-manifest.json")
    with open(path, "w", newline="\n") as f:
        json.dump(out, f, indent=2, sort_keys=True)
        f.write("\n")
    with open(os.path.join(OUT_DIR, "seed-values.sql"), "w", newline="\n") as f:
        f.write(seed_values(looks, cars))
    dup = sum(n for n in use.values() if n > 1)
    print("looks:", len(looks), " cars:", len(cars))
    for code in looks:
        print("  %-24s weight %d  cars %d" % (code, looks[code]["weight"], use[code]))
    print("cars that are exact duplicates of another car:", dup)
    print("cars with a unique look:", sum(1 for n in use.values() if n == 1))
    print("shared by >=5:", many, " used once:", once)


if __name__ == "__main__":
    sys.exit(main())
