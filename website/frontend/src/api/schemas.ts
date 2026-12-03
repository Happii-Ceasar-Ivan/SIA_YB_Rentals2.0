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
});

export const BranchSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  address: z.string(),
  district: z.string(),
  hours: z.string(),
  phone: z.string(),
});
export type Branch = z.infer<typeof BranchSchema>;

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

// A-08 / A-09
export const ReservationSchema = ReservationCreatedSchema.extend({
  return_branch: z.string(),
  hold_expires_at: iso.nullable(),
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
  lines: z.array(LineSchema),
});
export type Invoice = z.infer<typeof InvoiceSchema>;

export const CheckoutResponseSchema = z.object({ checkout_url: z.string() });
export type CheckoutResponse = z.infer<typeof CheckoutResponseSchema>;

// A-03
export const MeSchema = z.object({
  user_id: z.string(),
  email: z.string(),
  name: z.string(),
  mobile: z.string(),
  roles: z.array(z.enum(ROLES)),
  branch_id: z.string().nullable(),
  mfa_enabled: z.boolean(),
  licence: z
    .object({
      id: z.string(),
      status: z.enum(LICENCE_STATUSES),
      reason: z.string().optional(),
      expiry: z.string(),
    })
    .nullable(),
});
export type Me = z.infer<typeof MeSchema>;

export const TokenResponseSchema = z.object({
  access_token: z.string(),
  expires_in: z.number(),
});
export type TokenResponse = z.infer<typeof TokenResponseSchema>;

export const SignupResponseSchema = z.object({ user_id: z.string() });
export type SignupResponse = z.infer<typeof SignupResponseSchema>;

// A-22
export const PresignedUrlSchema = z.object({
  url: z.string(),
  key: z.string(),
  expires_in: z.number(),
});
export type PresignedUrl = z.infer<typeof PresignedUrlSchema>;

export const LicenceCreatedSchema = z.object({
  id: z.string(),
  status: z.literal("PENDING"),
});
export type LicenceCreated = z.infer<typeof LicenceCreatedSchema>;

export const LicenceVerifiedSchema = z.object({
  id: z.string(),
  status: z.enum(LICENCE_STATUSES),
  reason: z.string().optional(),
});
export type LicenceVerified = z.infer<typeof LicenceVerifiedSchema>;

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
