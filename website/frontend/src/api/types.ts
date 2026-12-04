// Shared API types. Response types are inferred from the zod schemas in
// schemas.ts (one source of truth); request types and enums live here.
// Money is `number` exactly as the server sends it. The browser never adds it up.

export const VEHICLE_CLASSES = [
  "ECONOMY_SEDAN",
  "FAMILY_SUV",
  "PREMIUM_VAN",
] as const; // A-24
export type VehicleClass = (typeof VEHICLE_CLASSES)[number];

export const ROLES = [
  "customer",
  "branch_staff",
  "fleet_admin",
  "owner_admin",
  "it_admin",
] as const; // A-03
export type Role = (typeof ROLES)[number];

// A-08: live statuses plus the B2-B4 draft ones.
export const RESERVATION_STATUSES = [
  "PENDING_PAYMENT",
  "CONFIRMED",
  "CANCELLED",
  "ACTIVE",
  "OVERDUE",
  "COMPLETED",
  "EXPIRED",
] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

export const LICENCE_STATUSES = ["PENDING", "VERIFIED", "REJECTED"] as const;
export type LicenceStatus = (typeof LICENCE_STATUSES)[number];

export const VEHICLE_STATUSES = [
  "AVAILABLE",
  "RENTED",
  "MAINTENANCE",
  "OVERDUE",
] as const;
export type VehicleStatus = (typeof VEHICLE_STATUSES)[number];

export const PMS_STATUSES = ["OK", "WARNING", "DUE"] as const;
export type PmsStatus = (typeof PMS_STATUSES)[number];

export const FUEL_LEVELS = ["E", "1/4", "1/2", "3/4", "F"] as const;
export type FuelLevel = (typeof FUEL_LEVELS)[number];

export const MAINTENANCE_KINDS = ["PMS", "REPAIR", "INSPECTION"] as const;
export type MaintenanceKind = (typeof MAINTENANCE_KINDS)[number];

/** RFC 9457 problem details (A-20). Extra members such as `vehicle_id`, `lock_used`,
 *  `errors`, `missing`, `mfa_required` stay readable through the index signature. */
export interface Problem {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance?: string;
  errors?: { field: string; msg: string }[];
  mfa_required?: boolean;
  [extra: string]: unknown;
}

// ---- Requests ----

export interface SignupRequest {
  email: string;
  password: string;
  name: string;
  mobile: string;
  address?: string | null;
  consent: true;
}
export interface LoginRequest {
  email: string;
  password: string;
  totp?: string;
}
export interface PasswordResetRequest {
  email: string;
}
export interface PasswordResetConfirm {
  token: string;
  new_password: string;
}
export interface TotpRequest {
  totp: string;
}
export interface PresignedUrlRequest {
  kind: "licence" | "rental_photo";
  content_type: string;
}
export interface LicenceCreateRequest {
  number: string;
  expiry: string; // YYYY-MM-DD
  image_key: string;
}
export interface LicenceVerifyRequest {
  decision: "VERIFIED" | "REJECTED";
  reason?: string;
}

export interface VehiclesQuery {
  branch?: string;
  class?: VehicleClass;
}
export interface AvailabilityQuery {
  start: string; // ISO 8601 with offset (A-23)
  end: string;
  branch?: string;
  vehicle_class?: VehicleClass;
}
export interface VehicleCreateRequest {
  plate: string;
  vehicle_class: VehicleClass;
  branch: string;
  daily_rate: number;
  seats: number;
  transmission: "AUTOMATIC" | "MANUAL";
}
export type VehiclePatchRequest = Partial<VehicleCreateRequest> & {
  status?: VehicleStatus;
  odometer_km?: number;
};
export interface QuoteRequest {
  vehicle_id: number;
  start: string;
  end: string;
  return_branch: string;
}
/** A-18: no customer_id; the server takes the customer from the token. */
export type ReserveRequest = Omit<QuoteRequest, "return_branch"> & {
  return_branch?: string;
};
export interface ExtendRequest {
  new_end: string;
}
export interface WaiverRequest {
  amount: number;
  reason: string;
}
export interface ReleaseRequest {
  photos?: string[]; // upload keys of the pre-rental photos
}
export interface ReturnRequest {
  odometer: number;
  fuel: FuelLevel;
  photos: string[];
  damage?: { description: string; photos?: string[] };
}
export interface MaintenanceCreateRequest {
  kind: MaintenanceKind;
  performed_on: string; // YYYY-MM-DD
  odometer_km: number;
  notes?: string;
}

export type {
  // inferred response types
  Branch,
  RateCard,
  Vehicle,
  AvailabilityResponse,
  Quote,
  ReservationCreated,
  Reservation,
  Invoice,
  CheckoutResponse,
  Me,
  TokenResponse,
  Accepted,
  MfaSetupRequired,
  LoginResponse,
  MfaEnrollOut,
  SignupResponse,
  PresignedUrl,
  Licence,
  LicenceCreated,
  LicenceVerified,
  DeskItem,
  BranchToday,
  ReleaseResponse,
  ReturnResponse,
  MaintenanceRecord,
} from "./schemas";
