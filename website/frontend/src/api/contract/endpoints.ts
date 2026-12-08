import type { z } from "zod";
import {
  AcceptedSchema,
  AvailabilityResponseSchema,
  BranchSchema,
  CancelResultSchema,
  CheckoutResponseSchema,
  CsvSchema,
  DashboardSchema,
  DlqMessagesSchema,
  DlqQueueListSchema,
  DlqReplaySchema,
  ExtendResultSchema,
  FleetStatusSchema,
  InvoiceSchema,
  LicenceCreatedSchema,
  LicenceQueuePageSchema,
  LicenceSchema,
  LicenceVerifiedSchema,
  LoginResponseSchema,
  MaintenanceSchema,
  MeSchema,
  MfaEnrollOutSchema,
  PresignedUrlSchema,
  QuoteSchema,
  RateCardSchema,
  ReleaseResultSchema,
  RentalListSchema,
  RentalSchema,
  ReservationCreatedSchema,
  ReservationListSchema,
  ReservationSchema,
  ReturnResultSchema,
  SignupResponseSchema,
  TodayBoardSchema,
  TokenResponseSchema,
  VehicleListSchema,
  VehicleSchema,
  VoidSchema,
} from "../schemas";

export type EndpointStatus = "LIVE" | "DRAFT";
export type EndpointSource =
  "B0 gateway" | "B1" | "B2" | "B3" | "B4" | "B5" | "B6";

export interface EndpointRow {
  /** Name of the client function that calls this endpoint. */
  id: string;
  method: "GET" | "POST" | "PATCH";
  /** Path below /api/v1, OpenAPI style: {id} for parameters. */
  path: string;
  status: EndpointStatus;
  source: EndpointSource;
  /** Status code of the happy-path response. */
  success: number;
  responseSchema: z.ZodType;
}

const row = (
  id: string,
  method: EndpointRow["method"],
  path: string,
  status: EndpointStatus,
  source: EndpointSource,
  success: number,
  responseSchema: z.ZodType,
): EndpointRow => ({
  id,
  method,
  path,
  status,
  source,
  success,
  responseSchema,
});

/**
 * Single source of truth for which endpoints the browser calls.
 * POST /webhooks/payments is deliberately absent: server-to-server only.
 * Endpoints that are not in openapi.v1.json yet (A-10, A-13, A-15, A-16) are absent.
 * LIVE rows must be in openapi.v1.json and DRAFT rows must not be (contract.test.ts).
 */
export const ENDPOINTS: readonly EndpointRow[] = [
  // Auth / account
  row(
    "signup",
    "POST",
    "/auth/signup",
    "LIVE",
    "B1",
    201,
    SignupResponseSchema,
  ),
  row("login", "POST", "/auth/login", "LIVE", "B1", 200, LoginResponseSchema),
  row(
    "refresh",
    "POST",
    "/auth/refresh",
    "LIVE",
    "B1",
    200,
    TokenResponseSchema,
  ),
  row("logout", "POST", "/auth/logout", "LIVE", "B1", 204, VoidSchema),
  row(
    "requestPasswordReset",
    "POST",
    "/auth/password-reset/request",
    "LIVE",
    "B1",
    202,
    AcceptedSchema,
  ),
  row(
    "confirmPasswordReset",
    "POST",
    "/auth/password-reset/confirm",
    "LIVE",
    "B1",
    204,
    VoidSchema,
  ),
  row(
    "enrollMfa",
    "POST",
    "/auth/mfa/enroll",
    "LIVE",
    "B1",
    200,
    MfaEnrollOutSchema,
  ),
  row(
    "confirmMfa",
    "POST",
    "/auth/mfa/confirm",
    "LIVE",
    "B1",
    200,
    TokenResponseSchema,
  ),
  row("me", "GET", "/me", "LIVE", "B1", 200, MeSchema),
  row(
    "presignUpload",
    "POST",
    "/uploads/presigned-url",
    "LIVE",
    "B1",
    200,
    PresignedUrlSchema,
  ),
  row(
    "submitLicence",
    "POST",
    "/licences",
    "LIVE",
    "B1",
    201,
    LicenceCreatedSchema,
  ),
  row(
    "licences",
    "GET",
    "/licences",
    "LIVE",
    "B6",
    200,
    LicenceQueuePageSchema,
  ),
  row("getLicence", "GET", "/licences/{id}", "LIVE", "B1", 200, LicenceSchema),
  row(
    "verifyLicence",
    "POST",
    "/licences/{id}/verify",
    "LIVE",
    "B1",
    200,
    LicenceVerifiedSchema,
  ),
  // Public catalogue and booking
  row("rates", "GET", "/rates", "LIVE", "B2", 200, RateCardSchema),
  row("branches", "GET", "/branches", "LIVE", "B2", 200, BranchSchema.array()),
  row("quote", "POST", "/quotes", "LIVE", "B2", 200, QuoteSchema),
  row(
    "availability",
    "GET",
    "/vehicles/availability",
    "LIVE",
    "B0 gateway",
    200,
    AvailabilityResponseSchema,
  ),
  row(
    "reserve",
    "POST",
    "/reservations",
    "LIVE",
    "B0 gateway",
    201,
    ReservationCreatedSchema,
  ),
  row(
    "myReservations",
    "GET",
    "/reservations",
    "LIVE",
    "B2",
    200,
    ReservationListSchema,
  ),
  row(
    "reservation",
    "GET",
    "/reservations/{id}",
    "LIVE",
    "B0 gateway",
    200,
    ReservationSchema,
  ),
  row(
    "cancelReservation",
    "POST",
    "/reservations/{id}/cancel",
    "LIVE",
    "B2",
    200,
    CancelResultSchema,
  ),
  row(
    "extendReservation",
    "POST",
    "/reservations/{id}/extend",
    "LIVE",
    "B2",
    200,
    ExtendResultSchema,
  ),
  row("vehicles", "GET", "/vehicles", "LIVE", "B2", 200, VehicleListSchema),
  row("createVehicle", "POST", "/vehicles", "LIVE", "B2", 201, VehicleSchema),
  row(
    "updateVehicle",
    "PATCH",
    "/vehicles/{id}",
    "LIVE",
    "B2",
    200,
    VehicleSchema,
  ),
  // Billing
  row(
    "invoice",
    "GET",
    "/invoices/{id}",
    "LIVE",
    "B0 gateway",
    200,
    InvoiceSchema,
  ),
  row(
    "checkout",
    "POST",
    "/invoices/{id}/checkout",
    "LIVE",
    "B3",
    200,
    CheckoutResponseSchema,
  ),
  row(
    "waive",
    "POST",
    "/invoices/{id}/waivers",
    "LIVE",
    "B3",
    200,
    InvoiceSchema,
  ),
  // Fleet maintenance and desk rentals
  row(
    "maintenance",
    "GET",
    "/vehicles/{id}/maintenance",
    "LIVE",
    "B4",
    200,
    MaintenanceSchema,
  ),
  row(
    "addMaintenance",
    "POST",
    "/vehicles/{id}/maintenance",
    "LIVE",
    "B4",
    201,
    MaintenanceSchema,
  ),
  row("findRental", "GET", "/rentals", "LIVE", "B4", 200, RentalListSchema),
  row("rental", "GET", "/rentals/{id}", "LIVE", "B4", 200, RentalSchema),
  row(
    "presignRentalPhoto",
    "POST",
    "/rentals/{id}/photos/presigned-url",
    "LIVE",
    "B4",
    200,
    PresignedUrlSchema,
  ),
  row(
    "releaseRental",
    "POST",
    "/rentals/{id}/release",
    "LIVE",
    "B4",
    200,
    ReleaseResultSchema,
  ),
  row(
    "returnRental",
    "POST",
    "/rentals/{id}/return",
    "LIVE",
    "B4",
    200,
    ReturnResultSchema,
  ),
  row(
    "branchToday",
    "GET",
    "/branches/{id}/today",
    "LIVE",
    "B4",
    200,
    TodayBoardSchema,
  ),
  // Dead-letter queues (it_admin) and reports
  row("dlqQueues", "GET", "/admin/dlq", "LIVE", "B5", 200, DlqQueueListSchema),
  row(
    "dlqMessages",
    "GET",
    "/admin/dlq/{queue}/messages",
    "LIVE",
    "B5",
    200,
    DlqMessagesSchema,
  ),
  row(
    "replayDeadLetter",
    "POST",
    "/admin/dlq/{queue}/replay",
    "LIVE",
    "B5",
    200,
    DlqReplaySchema,
  ),
  row(
    "reportDashboard",
    "GET",
    "/reports/dashboard",
    "LIVE",
    "B5",
    200,
    DashboardSchema,
  ),
  row(
    "reportFleetStatus",
    "GET",
    "/reports/fleet-status",
    "LIVE",
    "B5",
    200,
    FleetStatusSchema,
  ),
  row(
    "reportExportCsv",
    "GET",
    "/reports/export.csv",
    "LIVE",
    "B5",
    200,
    CsvSchema,
  ),
];

export const endpointKey = (method: string, path: string) =>
  `${method} ${path}`;
export const byId = (id: string): EndpointRow => {
  const r = ENDPOINTS.find((e) => e.id === id);
  if (!r) throw new Error(`Unknown endpoint id: ${id}`);
  return r;
};
