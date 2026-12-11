import { z } from "zod";
import {
  AUDIT_SERVICES,
  BRANCH_CODES,
  FUEL_LEVELS,
  INVOICE_STATUSES,
  LICENCE_STATUSES,
  PHOTO_ANGLES,
  PMS_STATUSES,
  RENTAL_STATUSES,
  RESERVATION_STATUSES,
  ROLES,
  STAFF_ROLES,
  VEHICLE_CLASSES,
  VEHICLE_STATUSES,
} from "./types";

// Zod schemas for every response body, written from website/contract/openapi.v1.json
// (1.0.0-b5). Types are inferred from these. Money fields are plain numbers as sent by
// the server. Where the spec gives a schema no `required` list, its fields are optional
// here too (logged in api-assumptions.md, A-44).

const money = z.number();
const iso = z.string(); // ISO 8601 with offset (A-23)
const branchCode = z.enum(BRANCH_CODES);
const vehicleClass = z.enum(VEHICLE_CLASSES);
const fuel = z.enum(FUEL_LEVELS);
const paintColor = z.enum(["white", "silver", "black", "grey", "red", "blue"]);
const carCondition = z.enum(["like_new", "some_wear", "rough"]);

export const ProblemSchema = z.looseObject({
  type: z.string(),
  title: z.string(),
  status: z.number(),
  detail: z.string().optional(),
  instance: z.string().optional(),
  // `{field, msg}` (validation) or `{code, ...extra}` (release/return rules).
  errors: z
    .array(
      z.looseObject({
        field: z.string().optional(),
        msg: z.string().optional(),
        code: z.string().optional(),
      }),
    )
    .optional(),
  mfa_required: z.boolean().optional(),
});

// GET /branches: the code is the key (D-24); there is no id.
export const BranchSchema = z.object({
  code: branchCode,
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

// GET /rates. Every number is the server's, including the ladder's running totals;
// the browser only formats them.
export const RateCardSchema = z.object({
  effective_from: z.string(), // YYYY-MM-DD
  currency: z.literal("PHP"),
  classes: z.array(
    z.object({
      vehicle_class: vehicleClass,
      model: z.string(),
      seats: z.number(),
      transmissions: z.array(z.enum(["AUTOMATIC", "MANUAL"])),
      daily_rate: money,
      overdue_hourly_rate: money,
      overdue_ladder: z.array(z.object({ hours: z.number(), total: money })),
      // B7: one entry per branch, in branch order. The spec requires it; kept optional
      // here until mock/fixtures.ts (makeRateCard) sends it too (see api-assumptions).
      rates: z
        .array(
          z.object({
            branch: branchCode,
            daily_rate: money,
            overdue_hourly_rate: money,
            effective_from: z.string(),
          }),
        )
        .optional(),
    }),
  ),
  // BR8 matrix (D-23): symmetric, one entry per pair, same branch not listed (fee 0).
  // fee null = the team has not set the amount yet.
  dropoff_fees: z.array(
    z.object({ from: branchCode, to: branchCode, fee: money.nullable() }),
  ),
});
export type RateCard = z.infer<typeof RateCardSchema>;

export const VehicleSchema = z.object({
  id: z.number(),
  plate: z.string(),
  vehicle_class: vehicleClass,
  branch: branchCode,
  status: z.enum(VEHICLE_STATUSES),
  odometer_km: z.number(),
  odometer_at_last_pms: z.number().optional(),
  since_pms_km: z.number().optional(),
  pms_status: z.enum(PMS_STATUSES).optional(),
});
export type Vehicle = z.infer<typeof VehicleSchema>;

export const VehicleListSchema = z.object({ items: z.array(VehicleSchema) });
export type VehicleList = z.infer<typeof VehicleListSchema>;

export const AvailabilityResponseSchema = z.object({
  start: iso,
  end: iso,
  count: z.number(),
  vehicles: z.array(
    z.object({
      id: z.number(),
      plate: z.string(),
      vehicle_class: vehicleClass,
      branch: branchCode,
      daily_rate: money,
      // 3D look (spec 1.1.0-3d). Display only; null when the car has no 3D model.
      look_code: z.string().nullable(),
      paint_color: paintColor.nullable(),
      condition: carCondition.nullable(),
    }),
  ),
});
export type AvailabilityResponse = z.infer<typeof AvailabilityResponseSchema>;

// GET /vehicles/showcase (spec 1.1.0-3d, public): the sample cars for the 3D viewer.
// Exactly these five fields per car. It says nothing about what is free to rent.
export const ShowcaseSchema = z.object({
  label: z.string(),
  count: z.number(),
  cars: z.array(
    z.object({
      plate: z.string(),
      vehicle_class: vehicleClass,
      look_code: z.string(),
      paint_color: paintColor,
      condition: carCondition,
    }),
  ),
});
export type Showcase = z.infer<typeof ShowcaseSchema>;
export type ShowcaseCar = Showcase["cars"][number];

// Quote and reservation lines. Build labels from `code` (+ from/to). A DROPOFF line with
// amount null is "to be set": shown, never added (D-27).
export const QuoteLineSchema = z.object({
  code: z.enum(["RENTAL", "DROPOFF"]),
  quantity: z.number().optional(), // RENTAL: days
  unit_amount: money.optional(),
  from: branchCode.optional(),
  to: branchCode.optional(),
  amount: money.nullable(),
});
export type QuoteLine = z.infer<typeof QuoteLineSchema>;

export const QuoteSchema = z.object({
  vehicle_id: z.number(),
  vehicle_class: vehicleClass,
  start: iso,
  end: iso,
  currency: z.string(),
  days: z.number(),
  pickup_branch: branchCode,
  return_branch: branchCode,
  lines: z.array(QuoteLineSchema),
  amount: money,
  dropoff_fee_pending: z.boolean(),
});
export type Quote = z.infer<typeof QuoteSchema>;

// POST /reservations 201 (spec "Reservation")
export const ReservationCreatedSchema = z.object({
  reservation_id: z.string(),
  status: z.enum(RESERVATION_STATUSES),
  amount: money,
  vehicle_id: z.number(),
  start: iso,
  end: iso,
  invoice_id: z.string().nullable(),
  pickup_branch: branchCode,
  return_branch: branchCode,
  lines: z.array(QuoteLineSchema),
  dropoff_fee_pending: z.boolean(),
  hold_expires_at: iso, // unpaid holds expire here (15 min, D-28)
});
export type ReservationCreated = z.infer<typeof ReservationCreatedSchema>;

// GET /reservations/{id} and the items of GET /reservations (spec "ReservationDetail")
export const ReservationSchema = z.object({
  id: z.string(),
  vehicle_id: z.number(),
  customer_id: z.string(),
  start_at: iso,
  end_at: iso,
  status: z.enum(RESERVATION_STATUSES),
  amount: money,
  created_at: iso,
  branch: branchCode, // pickup branch
  invoice_id: z.string().nullable(),
  vehicle_class: vehicleClass,
  return_branch: branchCode,
  dropoff_fee_pending: z.boolean(),
  cancel_reason: z.enum(["CUSTOMER", "HOLD_EXPIRED"]).nullable(),
  cancelled_at: iso.nullable(),
  hold_expires_at: iso.nullable(), // set only while PENDING_PAYMENT
  // B5: the second invoice (penalty / drop-off extra) once the car is back. Not in the
  // spec's `required` list, so absent is allowed; null = nothing to pay.
  return_invoice_id: z.string().nullable().optional(),
});
export type Reservation = z.infer<typeof ReservationSchema>;

export const ReservationListSchema = z.object({
  items: z.array(ReservationSchema),
});
export type ReservationList = z.infer<typeof ReservationListSchema>;

export const CancelResultSchema = z.object({
  reservation_id: z.string(),
  status: z.literal("CANCELLED"),
  cancel_reason: z.literal("CUSTOMER"),
  previous_status: z.string(),
  cancellation_fee: money, // always 0 for now (D-28)
  cancellation_fee_status: z.literal("OPEN"),
});
export type CancelResult = z.infer<typeof CancelResultSchema>;

export const ExtendResultSchema = z.object({
  reservation_id: z.string(),
  status: z.string(),
  end: iso,
  extension_charge: money, // always 0 for now (D-28)
  extension_charge_status: z.literal("OPEN"),
});
export type ExtendResult = z.infer<typeof ExtendResultSchema>;

// Server-computed invoice line. Lines are append-only; a waiver is a negative WAIVER line.
export const InvoiceLineSchema = z.object({
  id: z.number(),
  code: z.enum(["RENTAL", "DROPOFF", "PENALTY", "WAIVER"]),
  quantity: z.number(), // RENTAL: days; PENALTY: hours late, rounded up
  unit_amount: money.nullable(),
  amount: money.nullable(), // null = not set yet (BR8 drop-off): not charged
  from: branchCode.optional(),
  to: branchCode.optional(),
  hours_late: z.number().optional(),
  waives_line_id: z.number().optional(),
  reason: z.string().optional(), // WAIVER only, staff view only
});
export type InvoiceLine = z.infer<typeof InvoiceLineSchema>;

export const RefundSchema = z.object({
  id: z.string(),
  amount: money,
  reason: z.enum([
    "CANCELLED",
    "HOLD_EXPIRED",
    "INVOICE_VOID",
    "DUPLICATE_PAYMENT",
    "AMOUNT_MISMATCH",
  ]),
  status: z.enum(["PENDING", "REFUNDED"]),
  requested_at: iso,
  completed_at: iso.nullable(),
});
export type Refund = z.infer<typeof RefundSchema>;

export const InvoiceSchema = z.object({
  invoice_id: z.string(),
  reservation_id: z.string(),
  amount: money, // sum of the charged lines, computed by billing
  status: z.enum(INVOICE_STATUSES),
  paid_at: iso.nullable(),
  payments: z.array(
    z.object({
      gateway_ref: z.string(),
      amount: money,
      provider: z.string(),
      received_at: iso,
    }),
  ),
  currency: z.literal("PHP"),
  voided_at: iso.nullable(),
  void_reason: z.enum(["CANCELLED", "HOLD_EXPIRED"]).nullable(),
  lines: z.array(InvoiceLineSchema),
  refunds: z.array(RefundSchema),
  // RETURN = the second invoice for a penalty or drop-off extra found at return (D-33).
  kind: z.enum(["RESERVATION", "RETURN"]).optional(),
});
export type Invoice = z.infer<typeof InvoiceSchema>;

export const CheckoutResponseSchema = z.object({
  checkout_url: z.string(),
  expires_at: iso,
  invoice_id: z.string(),
  amount: money,
  currency: z.literal("PHP"),
});
export type CheckoutResponse = z.infer<typeof CheckoutResponseSchema>;

// A-03. The spec gives MeLicence no `required` list, so its fields are optional here too.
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
      id: z.string().optional(),
      status: z.string().optional(),
      expiry: z.string().optional(),
      reason: z.string().nullable().optional(),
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

// A-22. Used for licence uploads and rental photos: POST `fields` + `file` (last) to `url`.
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

export const LicenceQueueItemSchema = z.object({
  id: z.string(),
  customer_name: z.string().nullable(),
  submitted_at: iso,
  expiry: z.string(),
  status: z.enum(LICENCE_STATUSES),
  branch: branchCode.nullable(),
  number_masked: z.string(),
});
export const LicenceQueuePageSchema = z.object({
  items: z.array(LicenceQueueItemSchema),
  total: z.number(),
  limit: z.number(),
  offset: z.number(),
});
export type LicenceQueuePage = z.infer<typeof LicenceQueuePageSchema>;
export type LicenceQueueItem = z.infer<typeof LicenceQueueItemSchema>;

// ---- Rentals, desk board, maintenance (B4) ----
// The spec gives these schemas no `required` list: every field is optional (A-44).

export const RentalSummarySchema = z.object({
  rental_id: z.string().optional(),
  reservation_id: z.string().optional(),
  status: z.enum(RENTAL_STATUSES).optional(),
  vehicle_id: z.number().optional(),
  plate: z.string().optional(),
  vehicle_class: z.string().optional(),
  pickup_branch: z.string().optional(),
  return_branch: z.string().optional(), // planned return branch
  start: iso.optional(),
  end: iso.optional(),
  invoice_id: z.string().nullable().optional(),
  hours_late_so_far: z.number().optional(), // only in the board's overdue list
});
export type RentalSummary = z.infer<typeof RentalSummarySchema>;

export const RentalListSchema = z.object({
  items: z.array(RentalSummarySchema).optional(),
});
export type RentalList = z.infer<typeof RentalListSchema>;

export const RentalSchema = RentalSummarySchema.extend({
  customer_id: z.string().optional(),
  released_at: iso.nullable().optional(),
  release_odometer_km: z.number().nullable().optional(),
  release_fuel: z.string().nullable().optional(),
  overdue_at: iso.nullable().optional(),
  returned_at: iso.nullable().optional(),
  actual_return_branch: z.string().nullable().optional(),
  return_odometer_km: z.number().nullable().optional(),
  return_fuel: z.string().nullable().optional(),
  hours_late: z.number().nullable().optional(),
  dropoff_pending: z.boolean().optional(),
  return_invoice_id: z.string().nullable().optional(),
  photos: z
    .array(
      z.object({
        phase: z.enum(["PICKUP", "RETURN", "DAMAGE"]).optional(),
        angle: z.enum(PHOTO_ANGLES).optional(),
        url: z.string().optional(), // short-lived (5 min) presigned link
      }),
    )
    .optional(),
  damage_report: z.record(z.string(), z.unknown()).nullable().optional(),
});
export type Rental = z.infer<typeof RentalSchema>;

export const TodayBoardSchema = z.object({
  branch: z.string().optional(),
  date: z.string().optional(),
  timezone: z.string().optional(),
  pickups: z.array(RentalSummarySchema).optional(),
  returns: z.array(RentalSummarySchema).optional(),
  overdue: z.array(RentalSummarySchema).optional(),
  counts: z
    .object({
      pickups: z.number().optional(),
      returns: z.number().optional(),
      overdue: z.number().optional(),
    })
    .optional(),
});
export type TodayBoard = z.infer<typeof TodayBoardSchema>;

export const ReleaseResultSchema = z.object({
  rental_id: z.string().optional(),
  status: z.literal("RELEASED").optional(),
  released_at: iso.optional(),
  vehicle_id: z.number().optional(),
  odometer_km: z.number().optional(),
  fuel: fuel.optional(),
  photos: z.number().optional(), // how many photos were stored
});
export type ReleaseResult = z.infer<typeof ReleaseResultSchema>;

export const ReturnResultSchema = z.object({
  rental_id: z.string().optional(),
  status: z.literal("RETURNED").optional(),
  returned_at: iso.optional(),
  return_branch: z.string().optional(),
  odometer_km: z.number().optional(),
  fuel: fuel.optional(),
  hours_late: z.number().optional(), // whole hours, rounded up (BR2)
  dropoff_pending: z.boolean().optional(), // true: cross-branch fee not set, nothing charged
  damage_report_id: z.string().nullable().optional(),
  // A second invoice (kind RETURN) when a penalty or drop-off extra is due; else null.
  return_invoice: z
    .object({
      invoice_id: z.string().optional(),
      amount: money.optional(),
      status: z.string().optional(),
      lines: z.array(InvoiceLineSchema).optional(),
    })
    .nullable()
    .optional(),
});
export type ReturnResult = z.infer<typeof ReturnResultSchema>;

export const MaintenanceRecordSchema = z.object({
  id: z.number().optional(),
  kind: z.string().optional(),
  odometer_km: z.number().optional(),
  notes: z.string().nullable().optional(),
  recorded_by: z.string().optional(),
  performed_at: iso.optional(),
});
export type MaintenanceRecord = z.infer<typeof MaintenanceRecordSchema>;

export const MaintenanceSchema = z.object({
  vehicle_id: z.number().optional(),
  odometer_km: z.number().optional(),
  odometer_at_last_pms: z.number().optional(),
  since_pms_km: z.number().optional(),
  pms_status: z.enum(PMS_STATUSES).optional(),
  next_pms_due_at_km: z.number().optional(),
  records: z.array(MaintenanceRecordSchema).optional(),
});
export type Maintenance = z.infer<typeof MaintenanceSchema>;

export const VoidSchema = z.undefined();

// ---- B5: dead-letter queues (it_admin) and reports (owner_admin, fleet_admin) ----

// GET /admin/dlq. The spec gives these objects no `required` list: optional (A-44).
export const DlqQueueListSchema = z.object({
  items: z
    .array(
      z.object({
        // Any string: the real stack lists more queues than the spec's path enum (A-51).
        queue: z.string().optional(),
        depth: z.number().int().optional(),
      }),
    )
    .optional(),
});
export type DlqQueueList = z.infer<typeof DlqQueueListSchema>;

// GET /admin/dlq/{queue}/messages. `body` is any JSON, personal keys already "[removed]".
export const DlqMessagesSchema = z.object({
  queue: z.string().optional(),
  items: z
    .array(
      z.object({
        message_id: z.string().optional(),
        queue: z.string().optional(),
        error: z.string().nullable().optional(),
        original_routing_key: z.string().nullable().optional(),
        retries: z.number().int().optional(),
        body: z.unknown().optional(),
      }),
    )
    .optional(),
  next_offset: z.number().int().nullable().optional(),
});
export type DlqMessages = z.infer<typeof DlqMessagesSchema>;

// POST /admin/dlq/{queue}/replay
export const DlqReplaySchema = z.object({
  replayed: z.boolean().optional(),
  message_id: z.string().optional(),
  queue: z.string().optional(), // the queue it was sent back to, not the DLQ
});
export type DlqReplay = z.infer<typeof DlqReplaySchema>;

// ---- F5: audit log and staff accounts (it_admin; audit also owner_admin) ----

// GET /admin/audit. `detail` is free-form but already masked by the server.
export const AuditItemSchema = z.object({
  service: z.enum(AUDIT_SERVICES),
  id: z.number().int(),
  at: iso,
  actor_id: z.string().nullable(),
  actor_role: z.string().nullable(),
  action: z.string(),
  entity: z.string(),
  entity_id: z.string().nullable(),
  detail: z.record(z.string(), z.unknown()),
});
export type AuditItem = z.infer<typeof AuditItemSchema>;
export const AuditPageSchema = z.object({
  items: z.array(AuditItemSchema),
  total: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
});
export type AuditPage = z.infer<typeof AuditPageSchema>;

const staffRole = z.enum(STAFF_ROLES);

export const StaffUserSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  role: staffRole,
  branch: branchCode.nullable(),
  disabled: z.boolean(),
  mfa_enabled: z.boolean(),
  created_at: iso,
  last_login_at: iso.nullable(),
});
export type StaffUser = z.infer<typeof StaffUserSchema>;
export const StaffUserPageSchema = z.object({
  items: z.array(StaffUserSchema),
  total: z.number().int(),
});
export type StaffUserPage = z.infer<typeof StaffUserPageSchema>;

// POST /admin/users. No password or link is returned: the setup link goes to the email.
export const StaffUserCreatedSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  role: staffRole,
  branch: branchCode.nullable(),
  disabled: z.boolean(),
  mfa_enabled: z.boolean(),
  setup_link_sent: z.boolean(),
});
export type StaffUserCreated = z.infer<typeof StaffUserCreatedSchema>;

// POST /admin/users/{id}/reset-password and /reset-totp (202)
export const SetupLinkSentSchema = z.object({ setup_link_sent: z.boolean() });
export type SetupLinkSent = z.infer<typeof SetupLinkSentSchema>;

const UTILISATION_BANDS = [
  "BELOW_TARGET",
  "ON_TARGET",
  "ABOVE_TARGET",
  "NO_DATA",
] as const;

// GET /reports/dashboard. The spec only says `type: object` and shows an example; the
// shape here follows that example and the B5 note (A-14). Every figure is computed by the
// server; the browser only formats them.
export const DashboardSchema = z.object({
  period: z.object({ from: z.string(), to: z.string(), timezone: z.string() }),
  branch: branchCode.nullable(),
  bookings: z.object({
    created: z.number().int(),
    confirmed: z.number().int(),
    cancelled: z.number().int(),
    expired: z.number().int(),
  }),
  revenue: z.object({
    paid: money,
    refunded: money,
    net: money,
    reservation: money,
    return: money,
    currency: z.string(),
  }),
  utilisation: z.array(
    z.object({
      branch: branchCode,
      vehicle_class: vehicleClass,
      vehicles: z.number().int(),
      rented_hours: z.number(),
      available_hours: z.number(),
      utilisation_pct: z.number().nullable(), // NO_DATA has no available hours
      band: z.enum(UTILISATION_BANDS),
    }),
  ),
  overdue: z.object({ count: z.number().int() }),
  fleet_status: z.array(
    z.object({
      branch: branchCode,
      status: z.enum(VEHICLE_STATUSES),
      count: z.number().int(),
    }),
  ),
  outstanding_return_charges: z.object({
    count: z.number().int(),
    amount: money,
  }),
  target_band_pct: z.tuple([z.number(), z.number()]),
});
export type Dashboard = z.infer<typeof DashboardSchema>;

// GET /reports/fleet-status
export const FleetStatusSchema = z.object({
  items: z.array(
    z.object({
      branch: branchCode,
      vehicle_class: vehicleClass,
      status: z.enum(VEHICLE_STATUSES),
      count: z.number().int(),
    }),
  ),
});
export type FleetStatus = z.infer<typeof FleetStatusSchema>;

// GET /reports/export.csv answers text/csv: the client hands back the text as is.
export const CsvSchema = z.string();

// ---- B7: desk booking search, damage reports, rate scheduling, privacy (RA 10173) ----

// GET /branches/{id}/bookings. No customer id, email, mobile, licence or address.
export const DeskBookingSchema = z.object({
  id: z.string(),
  reference: z.string(), // first 8 characters of id
  plate: z.string(),
  vehicle_class: vehicleClass,
  pickup_branch: branchCode,
  return_branch: branchCode,
  start_at: iso,
  end_at: iso,
  status: z.enum(RESERVATION_STATUSES),
  amount: money,
  customer_name: z.string().nullable(),
});
export type DeskBooking = z.infer<typeof DeskBookingSchema>;
export const DeskBookingPageSchema = z.object({
  items: z.array(DeskBookingSchema),
  total: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
});
export type DeskBookingPage = z.infer<typeof DeskBookingPageSchema>;

// GET /damage-reports (fleet_admin only). `notes` is free text, never shown to other roles.
export const DamageReportSchema = z.object({
  id: z.string(),
  rental_id: z.string(),
  vehicle_id: z.number().int(),
  plate: z.string(),
  vehicle_class: z.string(),
  severity: z.enum(["MINOR", "MODERATE", "SEVERE"]),
  notes: z.string(),
  return_branch: branchCode,
  photo_count: z.number().int(),
  created_at: iso,
});
export type DamageReport = z.infer<typeof DamageReportSchema>;
export const DamageReportPageSchema = z.object({
  items: z.array(DamageReportSchema),
  total: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
});
export type DamageReportPage = z.infer<typeof DamageReportPageSchema>;

// PUT /rates. The spec's 200 schema has no `required` lists, so every field is optional (A-44).
const scheduledRate = z.object({
  branch: z.string().optional(),
  vehicle_class: z.string().optional(),
  daily_rate: money.optional(),
  overdue_hourly_rate: money.optional(),
  previous: z
    .object({
      effective_from: z.string().optional(),
      daily_rate: money.optional(),
      overdue_hourly_rate: money.optional(),
    })
    .nullable()
    .optional(),
});
export const RatesScheduledSchema = z.object({
  effective_from: z.string().optional(),
  currency: z.string().optional(),
  scheduled: z.array(scheduledRate).optional(),
  unchanged: z.array(scheduledRate).optional(),
});
export type RatesScheduled = z.infer<typeof RatesScheduledSchema>;

// POST /me/data-export: one JSON file with the customer's own data.
export const DataExportSchema = z.looseObject({
  format_version: z.literal(1),
  generated_at: iso,
  account: z.object({
    id: z.string(),
    email: z.string(),
    role: z.string(),
    created_at: iso,
    last_login_at: iso.nullable(),
    mfa_enabled: z.boolean(),
  }),
  profile: z.object({
    full_name: z.string().nullable(),
    mobile: z.string().nullable(),
    address: z.string().nullable(),
  }),
  licences: z.array(
    z.object({
      id: z.string(),
      number_last4: z.string(),
      expiry: z.string(),
      status: z.enum(LICENCE_STATUSES),
      reason: z.string().nullable(),
      created_at: iso,
      verified_at: iso.nullable(),
      image_on_file: z.boolean(),
    }),
  ),
  consents: z.array(
    z.object({
      purpose: z.string(),
      notice_version: z.string(),
      granted: z.boolean(),
      recorded_at: iso,
    }),
  ),
  reservations: z.array(
    z.object({
      id: z.string(),
      reference: z.string(),
      vehicle_class: z.string(),
      pickup_branch: z.string(),
      return_branch: z.string(),
      start_at: iso,
      end_at: iso,
      status: z.string(),
      amount: money,
      created_at: iso,
    }),
  ),
  rentals: z.array(
    z.object({
      id: z.string(),
      reservation_id: z.string(),
      status: z.string(),
      released_at: iso.nullable(),
      returned_at: iso.nullable(),
      return_branch: z.string().nullable(),
      hours_late: z.number().int().nullable(),
      damage: z.object({ severity: z.string(), notes: z.string() }).nullable(),
    }),
  ),
  invoices: z.array(
    z.object({
      id: z.string(),
      reservation_id: z.string(),
      kind: z.enum(["RESERVATION", "RETURN"]),
      amount: money,
      status: z.string(),
      created_at: iso,
      paid_at: iso.nullable(),
      lines: z.array(z.object({ code: z.string(), amount: money.nullable() })),
      payments: z.array(z.object({ amount: money, received_at: iso })),
      refunds: z.array(
        z.object({
          amount: money,
          status: z.string(),
          requested_at: iso,
          completed_at: iso.nullable(),
        }),
      ),
    }),
  ),
  emails: z.array(
    z.object({
      template: z.string(),
      status: z.string(),
      created_at: iso,
      sent_at: iso.nullable(),
    }),
  ),
  truncated: z.object({
    licences: z.boolean(),
    consents: z.boolean(),
    reservations: z.boolean(),
    rentals: z.boolean(),
    invoices: z.boolean(),
    emails: z.boolean(),
  }),
});
export type DataExport = z.infer<typeof DataExportSchema>;

// POST /me/deletion-request. 202: the account is already deleted (no grace period).
export const DeletionResultSchema = z.object({
  status: z.literal("ACCEPTED"),
  requested_at: iso,
  deleted: z.array(z.string()),
  anonymised: z.array(z.string()),
  kept: z.array(
    z.object({ item: z.string(), reason: z.string(), until: z.string() }),
  ),
});
export type DeletionResult = z.infer<typeof DeletionResultSchema>;
