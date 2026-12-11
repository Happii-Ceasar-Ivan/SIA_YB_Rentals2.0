// Shared API types. Response types are inferred from the zod schemas in
// schemas.ts (one source of truth); request types and enums live here.
// Money is `number` exactly as the server sends it. The browser never adds it up.

export const VEHICLE_CLASSES = [
  "ECONOMY_SEDAN",
  "FAMILY_SUV",
  "PREMIUM_VAN",
] as const; // A-24
export type VehicleClass = (typeof VEHICLE_CLASSES)[number];

/** The branch key everywhere (D-24): availability, quotes, reservations, Me.branch, desk board. */
export const BRANCH_CODES = ["QC", "MKT", "NAIA"] as const;
export type BranchCode = (typeof BRANCH_CODES)[number];

export const ROLES = [
  "customer",
  "branch_staff",
  "fleet_admin",
  "owner_admin",
  "it_admin",
] as const; // A-03
export type Role = (typeof ROLES)[number];

/** Roles an IT admin can see in the staff list (spec enum of StaffUser.role). */
export const STAFF_ROLES = [
  "branch_staff",
  "fleet_admin",
  "owner_admin",
  "it_admin",
] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

/** Services whose audit rows GET /admin/audit merges (spec enum). */
export const AUDIT_SERVICES = [
  "booking",
  "billing",
  "customer",
  "fleet",
  "rental",
  "notification",
  "reporting",
] as const;
export type AuditService = (typeof AUDIT_SERVICES)[number];

// Reservation statuses in the spec. An unpaid hold that runs out becomes CANCELLED
// (cancel_reason HOLD_EXPIRED); "overdue" is a rental status, not a reservation one.
export const RESERVATION_STATUSES = [
  "PENDING_PAYMENT",
  "CONFIRMED",
  "ACTIVE",
  "COMPLETED",
  "CANCELLED",
] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

export const RENTAL_STATUSES = [
  "READY",
  "RELEASED",
  "OVERDUE",
  "RETURNED",
  "CANCELLED",
] as const;
export type RentalStatus = (typeof RENTAL_STATUSES)[number];

export const INVOICE_STATUSES = [
  "PENDING",
  "PAID",
  "VOID",
  "REFUNDED",
] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const LICENCE_STATUSES = ["PENDING", "VERIFIED", "REJECTED"] as const;
export type LicenceStatus = (typeof LICENCE_STATUSES)[number];

export const VEHICLE_STATUSES = [
  "AVAILABLE",
  "RESERVED",
  "RENTED",
  "MAINTENANCE",
  "OVERDUE",
  "RETIRED",
] as const;
export type VehicleStatus = (typeof VEHICLE_STATUSES)[number];

export const PMS_STATUSES = ["OK", "WARNING", "DUE"] as const;
export type PmsStatus = (typeof PMS_STATUSES)[number];

export const FUEL_LEVELS = [
  "EMPTY",
  "QUARTER",
  "HALF",
  "THREE_QUARTER",
  "FULL",
] as const;
export type FuelLevel = (typeof FUEL_LEVELS)[number];

export const PHOTO_ANGLES = [
  "FRONT",
  "REAR",
  "LEFT",
  "RIGHT",
  "DETAIL",
] as const;
export type PhotoAngle = (typeof PHOTO_ANGLES)[number];

/** Dead-letter queues the spec accepts in the path (enum of the DLQ operations). */
export const DLQ_QUEUES = [
  "notification.dlq",
  "rental.booking.q.dlq",
  "booking.rental.q.dlq",
  "fleet.rental.q.dlq",
  "reporting.q.dlq",
  "booking.payment.q.dlq",
  "booking.fleet.q.dlq",
  "billing.booking.q.dlq",
  // Added by backend B7-6c (services/notification/main.py DLQS). The spec's path enum
  // still lists eight; the real stack lists and accepts all twelve (A-49).
  "booking.customer.q.dlq",
  "billing.customer.q.dlq",
  "rental.customer.q.dlq",
  "notification.customer.q.dlq",
] as const;
export type DlqQueue = (typeof DLQ_QUEUES)[number];

export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

/** One entry of Problem.errors: `{field, msg}` for validation, `{code, ...extra}` for
 *  release/return rules (B4). Check `code` first. */
export interface ProblemError {
  field?: string;
  msg?: string;
  code?:
    | "LICENCE_NOT_VERIFIED"
    | "INVOICE_NOT_PAID"
    | "PICKUP_PHOTOS_MISSING"
    | "RETURN_PHOTOS_MISSING"
    | "PHOTO_INVALID"
    | "VEHICLE_NOT_RELEASABLE"
    | "ODOMETER_BELOW_RECORD"
    | "ODOMETER_BELOW_RELEASE";
  [extra: string]: unknown;
}

/** RFC 9457 problem details (A-20). `detail` is not required by the spec. Extra members such
 *  as `vehicle_id`, `lock_used`, `invoice_status`, `mfa_required` stay readable through the
 *  index signature. */
export interface Problem {
  type: string;
  title: string;
  status: number;
  detail?: string;
  instance?: string;
  errors?: ProblemError[];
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
  totp?: string | null;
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
/** Licence upload only; rental photos have their own presign call. */
export interface PresignedUrlRequest {
  kind: "licence";
  content_type: ImageType;
}
export interface LicenceCreateRequest {
  number: string;
  expiry: string; // YYYY-MM-DD
  image_key: string;
  branch?: BranchCode;
}
export interface LicenceVerifyRequest {
  decision: "VERIFIED" | "REJECTED";
  reason?: string | null;
}
export interface LicenceQueueQuery {
  status?: LicenceStatus;
  branch?: BranchCode;
  limit?: number;
  offset?: number;
}

export interface VehiclesQuery {
  branch?: BranchCode;
  vehicle_class?: VehicleClass;
  status?: VehicleStatus;
}
export interface AvailabilityQuery {
  start: string; // ISO 8601 with offset (A-23)
  end: string;
  branch?: BranchCode;
  vehicle_class?: VehicleClass;
}
export interface VehicleCreateRequest {
  plate: string;
  vehicle_class: VehicleClass;
  branch: BranchCode;
  odometer_km?: number;
  status?: VehicleStatus;
}
/** At least one field. Retire = status RETIRED; move = branch. */
export interface VehiclePatchRequest {
  branch?: BranchCode;
  status?: VehicleStatus;
  odometer_km?: number;
}
export interface QuoteRequest {
  vehicle_id: number;
  start: string;
  end: string;
  return_branch?: BranchCode; // default = the vehicle's branch
}
/** A-18: no customer_id; the server takes the customer from the token. */
export type ReserveRequest = QuoteRequest;
export interface ExtendRequest {
  new_end: string;
}
/** Waives one whole fee line; no amount is sent (the server uses the line's own amount). */
export interface WaiverRequest {
  line_id: number;
  reason: string; // 5..500 characters
}
export interface PhotoRef {
  angle: PhotoAngle;
  key: string; // from POST /rentals/{id}/photos/presigned-url
}
export interface PresignRentalPhotoRequest {
  content_type: ImageType;
}
export interface ReleaseRequest {
  odometer_km: number;
  fuel: FuelLevel;
  photos: PhotoRef[]; // FRONT, REAR, LEFT and RIGHT are all required
}
export interface DamageRequest {
  severity: "MINOR" | "MODERATE" | "SEVERE";
  notes: string;
  photos?: PhotoRef[];
}
export interface ReturnRequest {
  odometer_km: number;
  fuel: FuelLevel;
  return_branch: BranchCode;
  photos: PhotoRef[];
  damage?: DamageRequest | null;
}
export interface MaintenanceCreateRequest {
  odometer_km?: number | null; // omit = current odometer
  notes?: string | null;
}
export interface DlqMessagesQuery {
  limit?: number; // 1..100, default 20
  offset?: number; // offset + limit at most 500
}
export interface DlqReplayRequest {
  message_id: string;
}
export interface AuditQuery {
  service?: AuditService;
  actor?: string;
  action?: string; // prefix match, e.g. "dlq."
  entity?: string;
  entity_id?: string;
  from?: string; // YYYY-MM-DD, Asia/Manila
  to?: string; // inclusive
  limit?: number; // 1..100, default 50
  offset?: number; // offset + limit at most 1000
}
export interface StaffUsersQuery {
  q?: string; // email or name, case-insensitive
  role?: StaffRole;
  branch?: BranchCode;
  disabled?: boolean;
  limit?: number; // 1..100, default 50
  offset?: number; // 0..10000
}
export interface StaffUserCreateRequest {
  email: string;
  name: string; // 1..100
  role: StaffRole;
  branch?: BranchCode; // required for branch_staff, refused for the other roles
}
export interface StaffUserPatchRequest {
  role?: StaffRole;
  branch?: BranchCode;
  disabled?: boolean; // at least one field
}
export interface ReportPeriodQuery {
  from: string; // YYYY-MM-DD, Asia/Manila
  to: string; // inclusive, at most 366 days after `from`
}
export interface DashboardQuery extends ReportPeriodQuery {
  branch?: BranchCode;
}
export interface ExportCsvQuery extends ReportPeriodQuery {
  type: "bookings" | "payments";
}
export interface BranchBookingsQuery {
  q: string; // 3..64 characters: letters, digits, space, - . '
  limit?: number; // 1..50, default 20
  offset?: number; // 0..1000
}
export type DamageSeverity = "MINOR" | "MODERATE" | "SEVERE";
export interface DamageReportsQuery {
  severity?: DamageSeverity;
  branch?: BranchCode; // where the car really came back
  limit?: number; // 1..100, default 50
  offset?: number; // 0..10000
}
export interface RateScheduleItem {
  branch: BranchCode;
  vehicle_class: VehicleClass;
  daily_rate: number; // > 0, at most 100000, two decimals
  overdue_hourly_rate: number; // > 0, at most 10000, two decimals
}
export interface RateScheduleRequest {
  effective_from: string; // YYYY-MM-DD, after today in Asia/Manila
  rates: RateScheduleItem[]; // 1..9, one per (branch, class)
}
export interface AccountDeletionRequest {
  password: string; // 1..256, the current password
  confirm: "DELETE";
}
export interface TodayQuery {
  day?: string; // YYYY-MM-DD, default today in Asia/Manila
}

export type {
  // inferred response types
  Branch,
  RateCard,
  Vehicle,
  VehicleList,
  AvailabilityResponse,
  QuoteLine,
  Quote,
  ReservationCreated,
  Reservation,
  ReservationList,
  DlqQueueList,
  DlqMessages,
  DlqReplay,
  Dashboard,
  FleetStatus,
  CancelResult,
  ExtendResult,
  Invoice,
  InvoiceLine,
  Refund,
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
  LicenceQueuePage,
  LicenceQueueItem,
  LicenceCreated,
  LicenceVerified,
  RentalSummary,
  Rental,
  RentalList,
  TodayBoard,
  ReleaseResult,
  ReturnResult,
  Maintenance,
  MaintenanceRecord,
  AuditItem,
  AuditPage,
  StaffUser,
  StaffUserPage,
  StaffUserCreated,
  SetupLinkSent,
  DeskBooking,
  DeskBookingPage,
  DamageReport,
  DamageReportPage,
  RatesScheduled,
  DataExport,
  DeletionResult,
} from "./schemas";
