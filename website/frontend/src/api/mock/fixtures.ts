// Synthetic data for the in-process mock. Nothing here is real: names, plates and
// contacts are made up, emails use the reserved example.test domain.
import type {
  Branch,
  BranchCode,
  Me,
  RateCard,
  Role,
  Vehicle,
  VehicleClass,
} from "../types";

/** MOCK ONLY. Every mock user signs in with this password. Never a real credential. */
export const MOCK_PASSWORD = "mock-only-Passw0rd!";
/** MOCK ONLY. The TOTP code the mock accepts for staff and admin accounts. */
export const MOCK_TOTP = "000000";
/** MOCK ONLY. The password-reset token the mock accepts. */
export const MOCK_RESET_TOKEN = "mock-reset-token";

// A-02: the seed branches. `code` is the branch key everywhere (D-24); there is no id.
export const BRANCHES: Branch[] = [
  {
    code: "QC",
    name: "Quezon City",
    // Real campus location (user, 2026-12-05): PUP Quezon City, inside the SIKHAY
    // Compound / National Government Center area. Pin from OpenStreetMap relation
    // 12367247 (https://www.openstreetmap.org/relation/12367247).
    address: "Don Fabian Street, Barangay Commonwealth, 1121",
    district: "Quezon City",
    hours: "Daily 7:00 to 21:00",
    phone: "+63 2 5555 0101",
    lat: 14.6998,
    lng: 121.082,
  },
  {
    code: "MKT",
    name: "Makati",
    address: "G/F Example Tower, Ayala Avenue",
    district: "Makati City",
    hours: "Daily 7:00 to 21:00",
    phone: "+63 2 5555 0102",
    lat: 14.5566,
    lng: 121.0237,
  },
  {
    code: "NAIA",
    name: "NAIA Terminal 3",
    address: "Arrivals Level, Terminal 3, NAIA Road",
    district: "Pasay City",
    hours: "Daily 5:00 to 23:00",
    phone: "+63 2 5555 0103",
    lat: 14.5201,
    lng: 121.0171,
  },
];

export const CLASS_LABEL: Record<VehicleClass, string> = {
  ECONOMY_SEDAN: "Economy Sedan",
  FAMILY_SUV: "Family SUV",
  PREMIUM_VAN: "Premium Van",
};

// Daily rates as in the backend seed.
export const DAILY_RATE: Record<VehicleClass, number> = {
  ECONOMY_SEDAN: 1500,
  FAMILY_SUV: 2500,
  PREMIUM_VAN: 3500,
};

/** BR2 overdue rate per started hour. The mock stands in for the server here. */
export const PENALTY_PER_HOUR: Record<VehicleClass, number> = {
  ECONOMY_SEDAN: 150,
  FAMILY_SUV: 300,
  PREMIUM_VAN: 450,
};

/** GET /rates as the server publishes it (mock). Ladder totals are server data. */
export function makeRateCard(): RateCard {
  const cls = (
    vehicle_class: VehicleClass,
    model: string,
    seats: number,
    transmissions: ("AUTOMATIC" | "MANUAL")[],
  ) => ({
    vehicle_class,
    model,
    seats,
    transmissions,
    daily_rate: DAILY_RATE[vehicle_class],
    overdue_hourly_rate: PENALTY_PER_HOUR[vehicle_class],
    overdue_ladder: [1, 2, 3, 4, 5, 6].map((hours) => ({
      hours,
      total: hours * PENALTY_PER_HOUR[vehicle_class], // mock stands in for the server
    })),
  });
  return {
    effective_from: "2026-12-01",
    currency: "PHP",
    classes: [
      cls("ECONOMY_SEDAN", "Toyota Vios or similar", 5, [
        "AUTOMATIC",
        "MANUAL",
      ]),
      cls("FAMILY_SUV", "Toyota Innova or similar", 7, ["AUTOMATIC"]),
      cls("PREMIUM_VAN", "Nissan Urvan NV350 or similar", 15, ["AUTOMATIC"]),
    ],
    // BR8 matrix (D-23): one entry per pair, amounts not set by the team yet (FR-ADM-003).
    dropoff_fees: [
      { from: "QC", to: "MKT", fee: null },
      { from: "QC", to: "NAIA", fee: null },
      { from: "MKT", to: "NAIA", fee: null },
    ],
  };
}

/** PMS limit used by the mock (kilometres between services). Server data in real life. */
export const PMS_INTERVAL_KM = 30000;
/** Kilometres since the last PMS at which the mock reports WARNING (spec: 28,000). */
export const PMS_WARNING_KM = 28000;

const CLASS_BY_ID: VehicleClass[] = [
  ...Array<VehicleClass>(5).fill("ECONOMY_SEDAN"),
  ...Array<VehicleClass>(4).fill("FAMILY_SUV"),
  ...Array<VehicleClass>(3).fill("PREMIUM_VAN"),
];

/** 12 vehicles YB-0001..YB-0012. Branch cycles QC, MKT, NAIA by id. */
export function makeVehicles(): Vehicle[] {
  return CLASS_BY_ID.map((vehicle_class, i) => {
    const id = i + 1;
    let odometer_km = 8000 + id * 1750;
    let since_pms_km = 1500 + id * 120;
    if (id === 9) since_pms_km = PMS_WARNING_KM; // WARNING
    // 11 and 12 are DUE (blocked). The last PMS was at 12,000 km, so it is never negative.
    if (id === 11 || id === 12) since_pms_km = PMS_INTERVAL_KM;
    if (id === 9 || id === 11 || id === 12) odometer_km = 12000 + since_pms_km;
    const v: Vehicle = {
      id,
      plate: `YB-${String(id).padStart(4, "0")}`,
      vehicle_class,
      branch: BRANCHES[i % 3].code,
      status: id === 12 ? "MAINTENANCE" : "AVAILABLE", // 12 is excluded from availability
      odometer_km,
      odometer_at_last_pms: odometer_km - since_pms_km,
      since_pms_km,
      pms_status: id === 9 ? "WARNING" : id === 11 || id === 12 ? "DUE" : "OK",
    };
    return v;
  });
}

/**
 * 3D look per mock vehicle id (real codes from spec 1.1.0-3d). Car 7 has none, like a car
 * staff add later: no 3D model, no View in 3D button, not in the showcase.
 */
const MOCK_LOOK_BY_ID: Record<number, string> = {
  1: "sedan-white-like_new",
  2: "sedan-silver-some_wear",
  3: "sedan-red-some_wear",
  4: "sedan-blue-rough",
  5: "sedan-black-like_new",
  6: "suv-white-like_new",
  8: "suv-grey-like_new",
  9: "suv-white-rough",
  10: "van-white-like_new",
  11: "van-grey-some_wear",
  12: "van-white-rough",
};

type Paint = "white" | "silver" | "black" | "grey" | "red" | "blue";
type Condition = "like_new" | "some_wear" | "rough";

/** Look fields for a vehicle id; all null when the car has no look. Code is `class-paint-condition`. */
export function mockLookOf(id: number): {
  look_code: string | null;
  paint_color: Paint | null;
  condition: Condition | null;
} {
  const code = MOCK_LOOK_BY_ID[id];
  if (!code) return { look_code: null, paint_color: null, condition: null };
  const [, paint, ...rest] = code.split("-");
  return {
    look_code: code,
    paint_color: paint as Paint,
    condition: rest.join("-") as Condition,
  };
}

export interface MockUser {
  user_id: string;
  email: string;
  name: string;
  mobile: string;
  address: string | null;
  roles: Role[];
  /** Branch code for staff; null for everyone else. */
  branch: BranchCode | null;
  mfa_enabled: boolean;
  /** Staff only: a disabled account is listed but managed read-only (F5). */
  disabled?: boolean;
  /** Staff only; seed accounts use the default in the staff-list handler. */
  created_at?: string;
  password: string;
  licence: Me["licence"];
  /** Behind GET /licences/{id}; the same licence as `licence`. */
  licenceInfo: {
    number: string;
    created_at: string;
    verified_at: string | null;
    branch?: BranchCode | null;
  } | null;
}

const user = (
  user_id: string,
  email: string,
  name: string,
  roles: Role[],
  extra: Partial<MockUser> = {},
): MockUser => ({
  user_id,
  email,
  name,
  mobile: "+63 917 555 0100",
  address: null,
  roles,
  branch: null,
  mfa_enabled: !roles.includes("customer"),
  password: MOCK_PASSWORD,
  licence: null,
  licenceInfo: null,
  ...extra,
});

/** One user per role. Staff and admins need the mock TOTP code. */
export function makeUsers(): MockUser[] {
  return [
    user("u-cust-1", "ana.reyes@example.test", "Ana Reyes", ["customer"], {
      licence: {
        id: "lic-1",
        status: "VERIFIED",
        expiry: "2030-06-30",
        reason: null,
      },
      licenceInfo: {
        number: "D01-23-000001",
        created_at: "2026-11-20T10:00:00+08:00",
        verified_at: "2026-11-21T09:30:00+08:00",
      },
    }),
    user("u-cust-2", "ben.cruz@example.test", "Ben Cruz", ["customer"]),
    user(
      "u-staff-1",
      "carla.santos@example.test",
      "Carla Santos",
      ["branch_staff"],
      { branch: "MKT" },
    ),
    // Staff whose authenticator is not set up yet: login answers MfaSetupRequired.
    user(
      "u-staff-2",
      "gina.lopez@example.test",
      "Gina Lopez",
      ["branch_staff"],
      { branch: "QC", mfa_enabled: false },
    ),
    user("u-fleet-1", "dante.lim@example.test", "Dante Lim", ["fleet_admin"]),
    user("u-owner-1", "elena.tan@example.test", "Elena Tan", ["owner_admin"]),
    user("u-it-1", "felix.ong@example.test", "Felix Ong", ["it_admin"]),
  ];
}
