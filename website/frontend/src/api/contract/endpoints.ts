import type { z } from "zod";
import {
  AcceptedSchema,
  AvailabilityResponseSchema,
  BranchSchema,
  BranchTodaySchema,
  CheckoutResponseSchema,
  InvoiceSchema,
  LicenceCreatedSchema,
  LicenceSchema,
  LicenceVerifiedSchema,
  LoginResponseSchema,
  MaintenanceRecordSchema,
  MeSchema,
  MfaEnrollOutSchema,
  PresignedUrlSchema,
  QuoteSchema,
  RateCardSchema,
  ReleaseResponseSchema,
  ReservationCreatedSchema,
  ReservationSchema,
  ReturnResponseSchema,
  SignupResponseSchema,
  TokenResponseSchema,
  VehicleSchema,
  VoidSchema,
} from "../schemas";

export type EndpointStatus = "LIVE" | "DRAFT";
export type EndpointSource =
  "B0 gateway" | "B1" | "B1 draft" | "B2 draft" | "B3 draft" | "B4 draft";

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
 * TBD endpoints (A-06, A-10, A-12..A-17) are absent: no draft exists yet.
 * LIVE rows must be in openapi.v1.json and DRAFT rows must not be (contract.test.ts).
 */
export const ENDPOINTS: readonly EndpointRow[] = [
  // Auth / account (B1 drafts)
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
  // Fleet / booking (B2 drafts + live)
  row(
    "branches",
    "GET",
    "/branches",
    "DRAFT",
    "B2 draft",
    200,
    BranchSchema.array(),
  ),
  row("rates", "GET", "/rates", "DRAFT", "B2 draft", 200, RateCardSchema),
  row(
    "vehicles",
    "GET",
    "/vehicles",
    "DRAFT",
    "B2 draft",
    200,
    VehicleSchema.array(),
  ),
  row(
    "vehicle",
    "GET",
    "/vehicles/{id}",
    "DRAFT",
    "B2 draft",
    200,
    VehicleSchema,
  ),
  row(
    "createVehicle",
    "POST",
    "/vehicles",
    "DRAFT",
    "B2 draft",
    201,
    VehicleSchema,
  ),
  row(
    "updateVehicle",
    "PATCH",
    "/vehicles/{id}",
    "DRAFT",
    "B2 draft",
    200,
    VehicleSchema,
  ),
  row(
    "availability",
    "GET",
    "/vehicles/availability",
    "LIVE",
    "B0 gateway",
    200,
    AvailabilityResponseSchema,
  ),
  row("quote", "POST", "/quotes", "DRAFT", "B2 draft", 200, QuoteSchema),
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
    "DRAFT",
    "B2 draft",
    200,
    ReservationSchema.array(),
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
    "DRAFT",
    "B2 draft",
    200,
    ReservationSchema,
  ),
  row(
    "extendReservation",
    "POST",
    "/reservations/{id}/extend",
    "DRAFT",
    "B2 draft",
    200,
    ReservationSchema,
  ),
  // Billing (B3 drafts + live)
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
    "DRAFT",
    "B3 draft",
    200,
    CheckoutResponseSchema,
  ),
  row(
    "waive",
    "POST",
    "/invoices/{id}/waivers",
    "DRAFT",
    "B3 draft",
    200,
    InvoiceSchema,
  ),
  // Desk / fleet (B4 drafts)
  row(
    "branchToday",
    "GET",
    "/branches/{id}/today",
    "DRAFT",
    "B4 draft",
    200,
    BranchTodaySchema,
  ),
  row(
    "releaseRental",
    "POST",
    "/rentals/{id}/release",
    "DRAFT",
    "B4 draft",
    200,
    ReleaseResponseSchema,
  ),
  row(
    "returnRental",
    "POST",
    "/rentals/{id}/return",
    "DRAFT",
    "B4 draft",
    200,
    ReturnResponseSchema,
  ),
  row(
    "maintenance",
    "GET",
    "/vehicles/{id}/maintenance",
    "DRAFT",
    "B4 draft",
    200,
    MaintenanceRecordSchema.array(),
  ),
  row(
    "addMaintenance",
    "POST",
    "/vehicles/{id}/maintenance",
    "DRAFT",
    "B4 draft",
    201,
    MaintenanceRecordSchema,
  ),
];

export const endpointKey = (method: string, path: string) =>
  `${method} ${path}`;
export const byId = (id: string): EndpointRow => {
  const r = ENDPOINTS.find((e) => e.id === id);
  if (!r) throw new Error(`Unknown endpoint id: ${id}`);
  return r;
};
