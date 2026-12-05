// Synthetic data for the in-process mock. Nothing here is real: names, plates and
// contacts are made up, emails use the reserved example.test domain.
import type {
  Branch,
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

// A-02: the seed branches. `name` is the branch key the API uses.
export const BRANCHES: Branch[] = [
  {
    id: "br-qc",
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
    id: "br-mkt",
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
    id: "br-naia",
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

/** A-41 rate card as the server would publish it (mock). Ladder totals are server data. */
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
    dropoff_fee: null, // BR8 amount not set by the team yet (SRS FR-ADM-003)
  };
}

/** Fixed fee when the car is returned to a different branch. */
export const DROPOFF_FEE = 500;

const CLASS_BY_ID: VehicleClass[] = [
  ...Array<VehicleClass>(5).fill("ECONOMY_SEDAN"),
  ...Array<VehicleClass>(4).fill("FAMILY_SUV"),
  ...Array<VehicleClass>(3).fill("PREMIUM_VAN"),
];

/** 12 vehicles YB-0001..YB-0012. Branch cycles Quezon City, Makati, NAIA Terminal 3 by id. */
export function makeVehicles(): Vehicle[] {
  return CLASS_BY_ID.map((vehicle_class, i) => {
    const id = i + 1;
    const v: Vehicle = {
      id,
      plate: `YB-${String(id).padStart(4, "0")}`,
      vehicle_class,
      branch: BRANCHES[i % 3].name,
      daily_rate: DAILY_RATE[vehicle_class],
      seats:
        vehicle_class === "PREMIUM_VAN"
          ? 15
          : vehicle_class === "FAMILY_SUV"
            ? 7
            : 5,
      transmission:
        vehicle_class === "ECONOMY_SEDAN" && id % 2 === 0
          ? "MANUAL"
          : "AUTOMATIC",
      status: "AVAILABLE",
      odometer_km: 8000 + id * 1750,
      photos: [],
      pms_status: "OK",
      km_since_pms: 1500 + id * 120,
    };
    if (id === 9) {
      v.pms_status = "WARNING";
      v.km_since_pms = 4600;
    }
    if (id === 11) {
      v.pms_status = "DUE"; // excluded from availability
      v.km_since_pms = 5200;
    }
    if (id === 12) v.status = "MAINTENANCE"; // excluded from availability
    return v;
  });
}

export interface MockUser {
  user_id: string;
  email: string;
  name: string;
  mobile: string;
  address: string | null;
  roles: Role[];
  branch_id: string | null;
  mfa_enabled: boolean;
  password: string;
  licence: Me["licence"];
  /** Behind GET /licences/{id}; the same licence as `licence`. */
  licenceInfo: {
    number: string;
    created_at: string;
    verified_at: string | null;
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
  branch_id: null,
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
      {
        branch_id: "br-mkt",
      },
    ),
    // Staff whose authenticator is not set up yet: login answers MfaSetupRequired.
    user(
      "u-staff-2",
      "gina.lopez@example.test",
      "Gina Lopez",
      ["branch_staff"],
      { branch_id: "br-qc", mfa_enabled: false },
    ),
    user("u-fleet-1", "dante.lim@example.test", "Dante Lim", ["fleet_admin"]),
    user("u-owner-1", "elena.tan@example.test", "Elena Tan", ["owner_admin"]),
    user("u-it-1", "felix.ong@example.test", "Felix Ong", ["it_admin"]),
  ];
}
