import { z } from "zod";
import {
  LICENCE_STATUSES,
  MAINTENANCE_KINDS,
  PMS_STATUSES,
  RESERVATION_STATUSES,
  ROLES,
  VEHICLE_CLASSES,
  VEHICLE_STATUSES,
} from "./types";

// Zod schemas for every response body. Types are inferred from these.
// Money fields are plain numbers as sent by the server.

const money = z.number();
const iso = z.string(); // ISO 8601 with offset (A-23)

export const ProblemSchema = z.looseObject({
  type: z.string(),
  title: z.string(),
  status: z.number(),
  detail: z.string(),
  instance: z.string().optional(),
  errors: z.array(z.object({ field: z.string(), msg: z.string() })).optional(),
  mfa_required: z.boolean().optional(),
});

export const BranchSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  address: z.string(),
  district: z.string(),
  hours: z.string(),
  phone: z.string(),
  // Map pin (WGS 84). Public location of the branch, never a person's address.
  lat: z.number(),
  lng: z.number(),
});
export type Branch = z.infer<typeof BranchSchema>;

// A-41 (DRAFT, mock only): the public rate card. Every number is the server's,
// including the ladder's running totals; the browser only formats them.
export const RateCardSchema = z.object({
  effective_from: z.string(), // YYYY-MM-DD
  currency: z.literal("PHP"),
  classes: z.array(
    z.object({
      vehicle_class: z.enum(VEHICLE_CLASSES),
      model: z.string(),
      seats: z.number(),
      transmissions: z.array(z.enum(["AUTOMATIC", "MANUAL"])),
      daily_rate: money,
      overdue_hourly_rate: money,
      overdue_ladder: z.array(z.object({ hours: z.number(), total: money })),
    }),
  ),
  // BR8 fee for returning to another branch; null while the team has not set it.
  dropoff_fee: money.nullable(),
});
export type RateCard = z.infer<typeof RateCardSchema>;

// A-07 (+ optional A-12 fields)
export const VehicleSchema = z.object({
  id: z.number(),
  plate: z.string(),
  vehicle_class: z.enum(VEHICLE_CLASSES),
  branch: z.string(),
  daily_rate: money,
  seats: z.number(),
  transmission: z.enum(["AUTOMATIC", "MANUAL"]),
  status: z.enum(VEHICLE_STATUSES),
  odometer_km: z.number(),
  photos: z.array(z.string()),
  pms_status: z.enum(PMS_STATUSES).optional(),
  km_since_pms: z.number().optional(),
});
export type Vehicle = z.infer<typeof VehicleSchema>;

// LIVE (booking /v1/vehicles/availability)
export const AvailabilityResponseSchema = z.object({
  start: iso,
  end: iso,
  count: z.number(),
  vehicles: z.array(
    z.object({
      id: z.number(),
      plate: z.string(),
      vehicle_class: z.enum(VEHICLE_CLASSES),
      branch: z.string(),
      daily_rate: money,
    }),
  ),
});
export type AvailabilityResponse = z.infer<typeof AvailabilityResponseSchema>;

const LineSchema = z.object({ label: z.string(), amount: money });

// A-19
export const QuoteSchema = z.object({
  amount: money,
  currency: z.literal("PHP"),
  lines: z.array(LineSchema),
});
export type Quote = z.infer<typeof QuoteSchema>;

// LIVE POST /reservations 201
export const ReservationCreatedSchema = z.object({
  reservation_id: z.string(),
  status: z.enum(RESERVATION_STATUSES),
  amount: money,
  vehicle_id: z.number(),
  start: iso,
  end: iso,
  invoice_id: z.string().nullable(),
});
export type ReservationCreated = z.infer<typeof ReservationCreatedSchema>;

// LIVE GET /reservations/{id} (spec ReservationDetail + invoice_id, which the backend
// returns but the spec omits). return_branch and hold_expires_at are A-08/A-09 drafts.
export const ReservationSchema = z.object({
  id: z.string(),
  vehicle_id: z.number(),
  customer_id: z.string(),
  start_at: iso,
  end_at: iso,
  status: z.enum(RESERVATION_STATUSES),
  amount: money,
  created_at: iso,
  branch: z.string(),
  invoice_id: z.string().nullable(),
  return_branch: z.string().optional(),
  hold_expires_at: iso.nullable().optional(),
});
export type Reservation = z.infer<typeof ReservationSchema>;

// LIVE GET /invoices/{id} + lines[]
export const InvoiceSchema = z.object({
  invoice_id: z.string(),
  reservation_id: z.string(),
  amount: money,
  status: z.enum(["PENDING", "PAID"]),
  paid_at: iso.nullable(),
  payments: z.array(
    z.object({
      gateway_ref: z.string(),
      amount: money,
      provider: z.string(),
      received_at: iso,
    }),
  ),
  lines: z.array(LineSchema).optional(), // B2 draft: not in the spec yet
});
export type Invoice = z.infer<typeof InvoiceSchema>;

export const CheckoutResponseSchema = z.object({ checkout_url: z.string() });
export type CheckoutResponse = z.infer<typeof CheckoutResponseSchema>;

// A-03
export const MeSchema = z.object({
  user_id: z.string(),
  email: z.string(),
  role: z.enum(ROLES),
  branch: z.string().nullable(),
  name: z.string().nullable(),
  mobile: z.string().nullable(),
  address: z.string().nullable(),
  mfa_enabled: z.boolean(),
  licence: z
    .object({
      id: z.string(),
      status: z.enum(LICENCE_STATUSES),
      expiry: z.string(),
      reason: z.string().nullable(),
    })
    .nullable(),
});
export type Me = z.infer<typeof MeSchema>;

export const TokenResponseSchema = z.object({
  access_token: z.string(),
  token_type: z.literal("Bearer"),
  expires_in: z.number(),
});
export type TokenResponse = z.infer<typeof TokenResponseSchema>;

export const MfaSetupRequiredSchema = z.object({
  mfa_setup_required: z.literal(true),
  setup_token: z.string(),
  expires_in: z.number(),
});
export type MfaSetupRequired = z.infer<typeof MfaSetupRequiredSchema>;

export const LoginResponseSchema = z.union([
  TokenResponseSchema,
  MfaSetupRequiredSchema,
]);
export type LoginResponse = z.infer<typeof LoginResponseSchema>;

export const MfaEnrollOutSchema = z.object({
  otpauth_uri: z.string(),
  secret: z.string(),
});
export type MfaEnrollOut = z.infer<typeof MfaEnrollOutSchema>;

// POST /auth/password-reset/request 202
export const AcceptedSchema = z.object({ accepted: z.boolean() });
export type Accepted = z.infer<typeof AcceptedSchema>;

export const SignupResponseSchema = z.object({ user_id: z.string() });
export type SignupResponse = z.infer<typeof SignupResponseSchema>;

// A-22
export const PresignedUrlSchema = z.object({
  url: z.string(),
  fields: z.record(z.string(), z.string()),
  key: z.string(),
  expires_in: z.number(),
});
export type PresignedUrl = z.infer<typeof PresignedUrlSchema>;

export const LicenceCreatedSchema = z.object({
  id: z.string(),
  status: z.enum(LICENCE_STATUSES), // PENDING in practice on create
});
export type LicenceCreated = z.infer<typeof LicenceCreatedSchema>;

export const LicenceVerifiedSchema = LicenceCreatedSchema;
export type LicenceVerified = LicenceCreated;

// GET /licences/{id}. `number` and `image_url` come only in the staff view.
export const LicenceSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  status: z.enum(LICENCE_STATUSES),
  expiry: z.string(),
  reason: z.string().nullable(),
  created_at: iso,
  verified_at: iso.nullable(),
  number_last4: z.string(),
  number: z.string().optional(),
  image_url: z.string().optional(),
});
export type Licence = z.infer<typeof LicenceSchema>;

// B4 draft: desk board. Shape invented by F0-4 (logged as an assumption).
export const DeskItemSchema = z.object({
  reservation_id: z.string(),
  status: z.enum(RESERVATION_STATUSES),
  customer_name: z.string(),
  vehicle_id: z.number(),
  plate: z.string(),
  vehicle_class: z.enum(VEHICLE_CLASSES),
  start: iso,
  end: iso,
  return_branch: z.string(),
});
export type DeskItem = z.infer<typeof DeskItemSchema>;

export const BranchTodaySchema = z.object({
  pickups: z.array(DeskItemSchema),
  returns: z.array(DeskItemSchema),
  overdue: z.array(DeskItemSchema),
});
export type BranchToday = z.infer<typeof BranchTodaySchema>;

// Invented by F0-4. rental id == reservation id (one rental per reservation).
export const ReleaseResponseSchema = z.object({
  reservation_id: z.string(),
  status: z.literal("ACTIVE"),
  released_at: iso,
});
export type ReleaseResponse = z.infer<typeof ReleaseResponseSchema>;

export const ReturnResponseSchema = z.object({
  reservation_id: z.string(),
  status: z.literal("COMPLETED"),
  returned_at: iso,
  penalty: money, // computed by the server (BR2), 0 when on time
  invoice_id: z.string().nullable(),
  damage_reported: z.boolean(),
});
export type ReturnResponse = z.infer<typeof ReturnResponseSchema>;

export const MaintenanceRecordSchema = z.object({
  id: z.string(),
  vehicle_id: z.number(),
  kind: z.enum(MAINTENANCE_KINDS),
  performed_on: z.string(),
  odometer_km: z.number(),
  notes: z.string(),
});
export type MaintenanceRecord = z.infer<typeof MaintenanceRecordSchema>;

export const VoidSchema = z.undefined();
