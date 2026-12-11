import { z } from "zod";
import type { TransportRequest } from "../transport";
import {
  AUDIT_SERVICES,
  BRANCH_CODES,
  DLQ_QUEUES,
  FUEL_LEVELS,
  IMAGE_TYPES,
  PHOTO_ANGLES,
  STAFF_ROLES,
  VEHICLE_CLASSES,
  VEHICLE_STATUSES,
  type BranchCode,
  type Invoice,
  type InvoiceLine,
  type Maintenance,
  type Me,
  type ProblemError,
  type Quote,
  type QuoteLine,
  type Rental,
  type RentalSummary,
  type Reservation,
  type Role,
  type StaffRole,
  type StaffUser,
  type Vehicle,
} from "../types";
import { dashboard, exportCsv, fleetStatus } from "./reports";
import {
  BRANCHES,
  DAILY_RATE,
  MOCK_RESET_TOKEN,
  MOCK_TOTP,
  PENALTY_PER_HOUR,
  PMS_INTERVAL_KM,
  PMS_WARNING_KM,
  makeRateCard,
  mockLookOf,
  type MockUser,
} from "./fixtures";
import {
  HOLD_MINUTES,
  PICKUP_ANGLES,
  makeInvoice,
  manilaDate,
  endUserTokens,
  newLineId,
  rentalStatus,
  setCsrfCookie,
  toIso,
  type AuditRec,
  type MockState,
  type RentalRec,
  type ReservationRec,
} from "./state";

const HOUR = 3_600_000;

export interface MockContext {
  req: TransportRequest;
  /** Header names lower-case. */
  headers: Record<string, string>;
  params: Record<string, string>;
  query: Record<string, string | undefined>;
  body: unknown;
  state: MockState;
  user: MockUser | null;
  /** The user a mock MFA setup token belongs to (only for the two MFA calls). */
  setupUser: MockUser | null;
}
export interface MockResult {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}
export type Handler = (ctx: MockContext) => MockResult;

/** Thrown inside a handler to answer with a problem+json. */
export class Fail extends Error {
  constructor(
    readonly status: number,
    readonly title: string,
    readonly detail = "",
    readonly extra: Record<string, unknown> = {},
  ) {
    super(title);
  }
}

const ok = (
  body: unknown,
  status = 200,
  headers?: Record<string, string>,
): MockResult => ({
  status,
  body,
  headers,
});
const noContent = (status = 204): MockResult => ({ status });

// ---- helpers ----

const TZ = /(Z|[+-]\d{2}:\d{2})$/i;
const tzDate = z
  .string()
  .refine(
    (s) => TZ.test(s) && !Number.isNaN(Date.parse(s)),
    "must be an ISO 8601 date-time with a timezone offset",
  );
const calendarDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "must be YYYY-MM-DD");

const fieldError = (detail: string, field: string, message: string) =>
  new Fail(422, "Check the highlighted fields", detail, {
    errors: [{ field, msg: message }],
  });

function parse<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const r = schema.safeParse(value ?? {});
  if (r.success) return r.data;
  throw new Fail(
    422,
    "Check the highlighted fields",
    "Some fields are missing or not valid.",
    {
      errors: r.error.issues.map((i) => ({
        field: i.path.join(".") || "body",
        msg: i.message,
      })),
    },
  );
}

function requireUser(ctx: MockContext, ...roles: Role[]): MockUser {
  if (!ctx.user)
    throw new Fail(401, "Sign in required", "Sign in to continue.");
  // D-64: the gateway checks the token version for every role. A hand-made `mock.<id>`
  // token has no generation and never expires.
  const gen = /^Bearer mock\.[^.]+\.(\d+)$/.exec(
    ctx.headers.authorization ?? "",
  );
  if (
    gen &&
    Number(gen[1]) <
      ctx.state.accessGen + (ctx.state.tokenVersions[ctx.user.user_id] ?? 0)
  )
    throw new Fail(401, "Session expired", "Sign in again.");
  if (roles.length && !ctx.user.roles.some((r) => roles.includes(r))) {
    throw new Fail(403, "Not allowed", "Your account cannot do this.");
  }
  return ctx.user;
}

const isCustomer = (u: MockUser) => u.roles.every((r) => r === "customer");

function requireSetup(ctx: MockContext): MockUser {
  if (!ctx.setupUser)
    throw new Fail(401, "Setup token required", "Sign in again to set up MFA.");
  if (ctx.setupUser.mfa_enabled)
    throw new Fail(409, "Already set up", "MFA is already enabled.");
  return ctx.setupUser;
}

/** Starts or rotates the mock session: a new access token (current generation) and a new yb_csrf cookie. */
function issueTokens(s: MockState, userId: string) {
  s.refreshUserId = userId;
  setCsrfCookie(s, crypto.randomUUID());
  return {
    access_token: `mock.${userId}.${s.accessGen + (s.tokenVersions[userId] ?? 0)}`,
    token_type: "Bearer" as const,
    expires_in: 900,
  };
}

/** Refresh and logout: header X-CSRF-Token must equal the yb_csrf cookie, else 403. */
function requireCsrf(ctx: MockContext) {
  const sent = ctx.headers["x-csrf-token"];
  if (!sent || !ctx.state.csrf || sent !== ctx.state.csrf)
    throw new Fail(403, "CSRF check failed");
}

function requireKey(ctx: MockContext): string {
  const key = ctx.headers["idempotency-key"];
  if (!key)
    throw new Fail(
      400,
      "Missing Idempotency-Key",
      "Send an Idempotency-Key header",
    );
  return key;
}

const canon = (v: unknown): string =>
  JSON.stringify(v, (_k, val) =>
    val && typeof val === "object" && !Array.isArray(val)
      ? Object.fromEntries(
          Object.entries(val as object).sort(([a], [b]) => a.localeCompare(b)),
        )
      : val,
  );

const idemId = (ctx: MockContext, user: MockUser, key: string) =>
  `${user.user_id}|${ctx.req.method} ${ctx.req.path}|${key}`;

/** Replays a stored response for the same key + body; 422 for the same key + another body. */
function replayFor(
  ctx: MockContext,
  user: MockUser,
  key: string,
  body: unknown,
): MockResult | null {
  const hit = ctx.state.idempotency.get(idemId(ctx, user, key));
  if (!hit) return null;
  if (hit.hash !== canon(body)) {
    throw new Fail(
      422,
      "Idempotency-Key reused",
      "This key was used with a different request body",
    );
  }
  return ok(hit.body, hit.status, { "idempotent-replay": "true" });
}
function remember(
  ctx: MockContext,
  user: MockUser,
  key: string,
  body: unknown,
  res: MockResult,
) {
  ctx.state.idempotency.set(idemId(ctx, user, key), {
    hash: canon(body),
    status: res.status,
    body: res.body,
  });
  return res;
}

const findVehicle = (s: MockState, id: number | string): Vehicle => {
  const v = s.vehicles.find((x) => x.id === Number(id));
  if (!v)
    throw new Fail(404, "Vehicle not found", `vehicle_id ${id} does not exist`);
  return v;
};

const isBranch = (code: string): code is BranchCode =>
  (BRANCH_CODES as readonly string[]).includes(code);

/** Cannot be booked at all (quote and reserve answer 409). */
const blocked = (v: Vehicle) =>
  v.status === "MAINTENANCE" ||
  v.status === "OVERDUE" ||
  v.status === "RETIRED";

/** Not offered in availability: blocked, or PMS due. */
const unavailable = (v: Vehicle) => blocked(v) || v.pms_status === "DUE";

/** Half-open ranges [start, end): back-to-back bookings do not clash. */
function overlaps(
  s: MockState,
  vehicleId: number,
  startMs: number,
  endMs: number,
  ignoreId?: string,
): boolean {
  for (const r of s.reservations.values()) {
    if (r.vehicle_id !== vehicleId || r.id === ignoreId) continue;
    if (r.status === "CANCELLED" || r.status === "COMPLETED") continue;
    if (Date.parse(r.start) < endMs && startMs < Date.parse(r.end)) return true;
  }
  return false;
}

/** The mock stands in for the server here: days = ceil(hours / 24), at least 1. */
function computeQuote(
  v: Vehicle,
  startMs: number,
  endMs: number,
  returnBranch: BranchCode,
): Quote {
  const days = Math.max(1, Math.ceil((endMs - startMs) / HOUR / 24));
  const rate = DAILY_RATE[v.vehicle_class];
  const lines: QuoteLine[] = [
    {
      code: "RENTAL",
      quantity: days,
      unit_amount: rate,
      amount: rate * days,
    },
  ];
  const cross = returnBranch !== v.branch;
  // BR8 amounts are not set yet (D-27): the line is shown with amount null, nothing is added.
  if (cross) {
    lines.push({
      code: "DROPOFF",
      quantity: 1,
      from: v.branch,
      to: returnBranch,
      amount: null,
    });
  }
  return {
    vehicle_id: v.id,
    vehicle_class: v.vehicle_class,
    start: toIso(startMs),
    end: toIso(endMs),
    currency: "PHP",
    days,
    pickup_branch: v.branch,
    return_branch: returnBranch,
    lines,
    amount: lines.reduce((sum, l) => sum + (l.amount ?? 0), 0),
    dropoff_fee_pending: cross,
  };
}

/** The spec's Me: one role (the first), the branch code. */
export function toMe(u: MockUser): Me {
  return {
    user_id: u.user_id,
    email: u.email,
    role: u.roles[0],
    branch: u.branch,
    name: u.name,
    mobile: u.mobile,
    address: u.address,
    mfa_enabled: u.mfa_enabled,
    licence: u.licence,
  };
}

function view(s: MockState, r: ReservationRec): Reservation {
  const v = findVehicle(s, r.vehicle_id);
  return {
    id: r.id,
    vehicle_id: r.vehicle_id,
    customer_id: r.customer_id,
    start_at: r.start,
    end_at: r.end,
    status: r.status,
    amount: r.amount,
    created_at: r.created_at,
    branch: r.pickup_branch,
    invoice_id: r.invoice_id,
    vehicle_class: v.vehicle_class,
    return_branch: r.return_branch,
    dropoff_fee_pending: r.dropoff_fee_pending,
    cancel_reason: r.cancel_reason,
    cancelled_at: r.cancelled_at,
    hold_expires_at: r.status === "PENDING_PAYMENT" ? r.hold_expires_at : null,
    // B5: the RETURN invoice, once the desk has returned the car and charges were found.
    return_invoice_id:
      [...s.invoices.values()].find(
        (i) => i.reservation_id === r.id && i.kind === "RETURN",
      )?.invoice_id ?? null,
  };
}

/** A customer sees only their own reservations (others get 404); staff see all. */
function loadReservation(
  ctx: MockContext,
  user: MockUser,
  id: string,
): ReservationRec {
  const r = ctx.state.reservations.get(id);
  if (!r || (isCustomer(user) && r.customer_id !== user.user_id)) {
    throw new Fail(404, "Reservation not found");
  }
  return r;
}

function loadInvoice(ctx: MockContext, user: MockUser, id: string): Invoice {
  const inv = ctx.state.invoices.get(id);
  const res = inv && ctx.state.reservations.get(inv.reservation_id);
  if (!inv || !res || (isCustomer(user) && res.customer_id !== user.user_id)) {
    throw new Fail(404, "Invoice not found");
  }
  return inv;
}

/** Waiver reasons are staff-only: customers get the invoice without them. */
function invoiceFor(user: MockUser, inv: Invoice): Invoice {
  if (!isCustomer(user)) return inv;
  return {
    ...inv,
    lines: inv.lines.map((l) => {
      const line = { ...l };
      delete line.reason;
      return line;
    }),
  };
}

const DESK = ["branch_staff", "owner_admin"] as const;

/** A queue name from the path; anything outside the eight dead-letter queues is 404. */
function dlqQueue(name: string): (typeof DLQ_QUEUES)[number] {
  const q = DLQ_QUEUES.find((x) => x === name);
  if (!q) throw new Fail(404, "Not found", "Not a known dead-letter queue.");
  return q;
}

// ---- F5: staff accounts and audit log ----

const OWNER_MANAGED = "owner_admin accounts are managed outside the API";
const SEED_CREATED_AT = "2026-11-01T09:00:00+08:00";

const isStaff = (u: MockUser) => !isCustomer(u);
const staffRoleOf = (u: MockUser): StaffRole =>
  STAFF_ROLES.find((r) => u.roles.includes(r)) ?? "branch_staff";

function toStaffUser(u: MockUser): StaffUser {
  return {
    id: u.user_id,
    email: u.email,
    name: u.name,
    role: staffRoleOf(u),
    branch: u.branch,
    disabled: u.disabled ?? false,
    mfa_enabled: u.mfa_enabled,
    created_at: u.created_at ?? SEED_CREATED_AT,
    last_login_at: null,
  };
}

/** The staff account in the path. A customer or unknown id is the same 404. */
function staffTarget(s: MockState, id: string): MockUser {
  const u = s.users.find((x) => x.user_id === id && isStaff(x));
  if (!u) throw new Fail(404, "User not found");
  return u;
}

function audit(
  s: MockState,
  actor: MockUser,
  action: string,
  target: MockUser,
  detail: Record<string, unknown> = {},
): void {
  const rec: AuditRec = {
    service: "customer",
    id: s.nextAuditId++,
    at: toIso(s.now()),
    actor_id: actor.user_id,
    actor_role: staffRoleOf(actor),
    action,
    entity: "user",
    entity_id: target.user_id,
    detail,
  };
  s.audit.push(rec);
}

/** branch_staff needs a branch; every other role must not have one (422). */
function checkBranchRule(role: StaffRole, branch: BranchCode | null) {
  if (role === "branch_staff" && !branch)
    throw fieldError("Pick a branch.", "branch", "required for branch_staff");
  if (role !== "branch_staff" && branch)
    throw fieldError(
      "Only branch staff have a branch.",
      "branch",
      "not allowed for this role",
    );
}

/** The 60-calls-per-hour limit is a server rule; the mock does not count calls. */
const staffRole = z.enum(STAFF_ROLES);

/** Reset-password and reset-totp: the same checks, a setup link is queued, nothing secret is returned. */
function resetStaff(
  ctx: MockContext,
  action: "user.reset_password" | "user.reset_totp",
): MockResult {
  const admin = requireUser(ctx, "it_admin");
  const target = staffTarget(ctx.state, ctx.params.id);
  if (staffRoleOf(target) === "owner_admin")
    throw new Fail(403, "Not allowed", OWNER_MANAGED);
  if (target.user_id === admin.user_id)
    throw new Fail(409, "You cannot reset your own account");
  if (target.disabled) throw new Fail(409, "Enable the account first");
  if (action === "user.reset_totp") target.mfa_enabled = false;
  endUserTokens(ctx.state, target.user_id);
  if (ctx.state.refreshUserId === target.user_id)
    ctx.state.refreshUserId = null;
  audit(ctx.state, admin, action, target);
  return ok({ setup_link_sent: true }, 202);
}

/** `to` not before `from`, at most 366 days (422 "Invalid period"). */
function checkPeriod(from: string, to: string) {
  const days =
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
      86_400_000 +
    1;
  if (days < 1) throw new Fail(422, "Invalid period", "to is before from");
  if (days > 366)
    throw new Fail(422, "Invalid period", "the range is limited to 366 days");
}

/** A READY rental is visible only to the pickup branch's desk; a car that is out, to any desk. */
function loadRental(ctx: MockContext, user: MockUser, id: string) {
  const s = ctx.state;
  const rental = s.rentals.get(id);
  const res = rental && s.reservations.get(rental.reservation_id);
  if (!rental || !res) throw new Fail(404, "Rental not found");
  if (
    rental.status === "READY" &&
    user.roles.includes("branch_staff") &&
    user.branch !== res.pickup_branch
  ) {
    throw new Fail(404, "Rental not found");
  }
  return { rental, res, vehicle: findVehicle(s, res.vehicle_id) };
}

function summary(s: MockState, rental: RentalRec): RentalSummary {
  const res = s.reservations.get(rental.reservation_id)!;
  const v = findVehicle(s, res.vehicle_id);
  return {
    rental_id: rental.rental_id,
    reservation_id: res.id,
    status: rentalStatus(rental, res, s.now()),
    vehicle_id: v.id,
    plate: v.plate,
    vehicle_class: v.vehicle_class,
    pickup_branch: res.pickup_branch,
    return_branch: res.return_branch,
    start: res.start,
    end: res.end,
    invoice_id: res.invoice_id,
  };
}

const rentalPhotoKey = /^rentals\/([^/]+)\//;

const genericLogin = () =>
  new Fail(401, "Sign-in failed", "Check your email and password.");

// ---- request bodies ----

const branchEnum = z.enum(BRANCH_CODES);

const quoteSchema = z.object({
  vehicle_id: z.number().int().positive(),
  start: tzDate,
  end: tzDate,
  return_branch: branchEnum.optional(),
});

function checkRange(body: { start: string; end: string }) {
  if (Date.parse(body.end) <= Date.parse(body.start)) {
    throw fieldError("End must be after start.", "end", "must be after start");
  }
}

const photoRef = z.object({
  angle: z.enum(PHOTO_ANGLES),
  key: z.string().min(1),
});

/** 422 with every unmet rule listed in errors[] as {code, ...extra} (B4). */
const rules = (title: string, errors: ProblemError[]) =>
  new Fail(422, title, "Some requirements are not met.", { errors });

function photoErrors(
  rentalId: string,
  photos: { angle: string; key: string }[],
  need: readonly string[],
  missingCode: ProblemError["code"],
): ProblemError[] {
  const errors: ProblemError[] = [];
  const bad = photos.filter(
    (p) => rentalPhotoKey.exec(p.key)?.[1] !== rentalId,
  );
  if (bad.length)
    errors.push({ code: "PHOTO_INVALID", keys: bad.map((p) => p.key) });
  const have = new Set(photos.map((p) => p.angle));
  const missing = need.filter((a) => !have.has(a));
  if (missing.length)
    errors.push({ code: missingCode, missing_angles: missing });
  return errors;
}

export const handlers: Record<string, Handler> = {
  "POST /auth/signup": (ctx) => {
    const b = parse(
      z.object({
        email: z.email(),
        password: z.string().min(8),
        name: z.string().min(1),
        mobile: z.string().min(7),
        address: z.string().nullish(),
        consent: z.literal(true, { error: "consent is required" }),
      }),
      ctx.body,
    );
    const s = ctx.state;
    if (s.users.some((u) => u.email.toLowerCase() === b.email.toLowerCase())) {
      throw new Fail(
        409,
        "Email already registered",
        "Try signing in instead.",
      );
    }
    const user_id = `u-${crypto.randomUUID()}`;
    s.users.push({
      user_id,
      email: b.email,
      name: b.name,
      mobile: b.mobile,
      address: b.address ?? null,
      roles: ["customer"],
      branch: null,
      mfa_enabled: false,
      password: b.password,
      licence: null,
      licenceInfo: null,
    });
    return ok({ user_id }, 201);
  },

  "POST /auth/login": (ctx) => {
    const b = parse(
      z.object({
        email: z.string().min(1),
        password: z.string().min(1),
        totp: z.string().optional(),
      }),
      ctx.body,
    );
    const s = ctx.state;
    const u = s.users.find(
      (x) => x.email.toLowerCase() === b.email.toLowerCase(),
    );
    if (!u || u.password !== b.password) throw genericLogin();
    if (!isCustomer(u) && !u.mfa_enabled) {
      return ok({
        mfa_setup_required: true,
        setup_token: `mock-setup.${u.user_id}`,
        expires_in: 300,
      });
    }
    if (u.mfa_enabled) {
      if (!b.totp) {
        throw new Fail(
          401,
          "Code required",
          "Enter the 6-digit code from your authenticator app.",
          {
            mfa_required: true,
          },
        );
      }
      if (b.totp !== MOCK_TOTP) throw genericLogin();
    }
    return ok(issueTokens(s, u.user_id));
  },

  "POST /auth/refresh": (ctx) => {
    requireCsrf(ctx);
    const id = ctx.state.refreshUserId;
    if (!id) {
      setCsrfCookie(ctx.state, null);
      throw new Fail(401, "Session ended", "Sign in again.");
    }
    return ok(issueTokens(ctx.state, id));
  },

  "POST /auth/logout": (ctx) => {
    requireCsrf(ctx);
    ctx.state.refreshUserId = null;
    setCsrfCookie(ctx.state, null);
    return noContent();
  },

  "POST /auth/password-reset/request": (ctx) => {
    const b = parse(z.object({ email: z.string().min(1) }), ctx.body);
    ctx.state.resetEmail = b.email.toLowerCase(); // always 202: never reveals if the email exists
    return ok({ accepted: true }, 202);
  },

  "POST /auth/password-reset/confirm": (ctx) => {
    const b = parse(
      z.object({ token: z.string().min(1), new_password: z.string().min(8) }),
      ctx.body,
    );
    const s = ctx.state;
    if (b.token !== MOCK_RESET_TOKEN) {
      throw new Fail(
        400,
        "Reset link not valid",
        "The link is invalid or has expired.",
      );
    }
    const u = s.users.find((x) => x.email.toLowerCase() === s.resetEmail);
    if (u) {
      u.password = b.new_password;
      endUserTokens(s, u.user_id);
    }
    return noContent();
  },

  "POST /auth/mfa/enroll": (ctx) => {
    const u = requireSetup(ctx);
    return ok({
      otpauth_uri: `otpauth://totp/YB%20Rentals:${encodeURIComponent(u.email)}?secret=MOCKSECRETBASE32&issuer=YB%20Rentals`,
      secret: "MOCKSECRETBASE32",
    });
  },

  "POST /auth/mfa/confirm": (ctx) => {
    const u = requireSetup(ctx);
    const b = parse(z.object({ totp: z.string().regex(/^\d{6}$/) }), ctx.body);
    if (b.totp !== MOCK_TOTP)
      throw new Fail(401, "Code not valid", "Check the code and try again.");
    u.mfa_enabled = true;
    return ok(issueTokens(ctx.state, u.user_id));
  },

  "GET /me": (ctx) => ok(toMe(requireUser(ctx))),

  "POST /uploads/presigned-url": (ctx) => {
    requireUser(ctx);
    parse(
      z.object({
        kind: z.literal("licence"),
        content_type: z.enum(["image/jpeg", "image/png", "image/webp"]),
      }),
      ctx.body,
    );
    const key = `licence/${crypto.randomUUID()}`;
    return ok({
      url: "https://uploads.example.test/",
      fields: { key, policy: "mock", signature: "mock" },
      key,
      expires_in: 300,
    });
  },

  "POST /licences": (ctx) => {
    const u = requireUser(ctx, "customer");
    const b = parse(
      z.object({
        number: z.string().min(5),
        expiry: calendarDate,
        image_key: z.string().min(1),
        branch: z.enum(BRANCH_CODES).optional(),
      }),
      ctx.body,
    );
    if (b.expiry <= manilaDate(ctx.state.now())) {
      throw fieldError(
        "The licence has expired.",
        "expiry",
        "licence is expired",
      );
    }
    const id = `lic-${crypto.randomUUID()}`;
    u.licence = { id, status: "PENDING", expiry: b.expiry, reason: null };
    u.licenceInfo = {
      number: b.number,
      created_at: toIso(ctx.state.now()),
      verified_at: null,
      branch: b.branch ?? null,
    };
    return ok({ id, status: "PENDING" }, 201);
  },

  "GET /licences": (ctx) => {
    const viewer = requireUser(
      ctx,
      "branch_staff",
      "fleet_admin",
      "owner_admin",
    );
    const query = parse(
      z.object({
        status: z.enum(["PENDING", "VERIFIED", "REJECTED"]).default("PENDING"),
        branch: z.enum(BRANCH_CODES).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
        offset: z.coerce.number().int().min(0).max(10000).default(0),
      }),
      ctx.query,
    );
    if (
      viewer.roles.includes("branch_staff") &&
      query.branch &&
      query.branch !== viewer.branch
    ) {
      throw new Fail(403, "Forbidden");
    }
    const rows = ctx.state.users
      .filter((candidate) => candidate.licence && candidate.licenceInfo)
      .filter((candidate) => candidate.licence?.status === query.status)
      .filter((candidate) => {
        if (!viewer.roles.includes("branch_staff")) return true;
        const licenceBranch = candidate.licenceInfo?.branch ?? null;
        return licenceBranch === null || licenceBranch === viewer.branch;
      })
      .filter((candidate) => {
        if (!query.branch) return true;
        const licenceBranch = candidate.licenceInfo?.branch ?? null;
        return licenceBranch === null || licenceBranch === query.branch;
      })
      .sort((a, b) =>
        (a.licenceInfo?.created_at ?? "").localeCompare(
          b.licenceInfo?.created_at ?? "",
        ),
      );
    return ok({
      items: rows
        .slice(query.offset, query.offset + query.limit)
        .map((candidate) => ({
          id: candidate.licence!.id,
          customer_name: candidate.name || null,
          submitted_at: candidate.licenceInfo!.created_at,
          expiry: candidate.licence!.expiry,
          status: candidate.licence!.status,
          branch: candidate.licenceInfo!.branch ?? null,
          number_masked: `****${candidate.licenceInfo!.number.slice(-4)}`,
        })),
      total: rows.length,
      limit: query.limit,
      offset: query.offset,
    });
  },

  "GET /licences/{id}": (ctx) => {
    const viewer = requireUser(ctx);
    const owner = ctx.state.users.find((x) => x.licence?.id === ctx.params.id);
    const isStaff = viewer.roles.includes("branch_staff");
    if (!owner?.licence || !owner.licenceInfo) {
      throw new Fail(404, "Licence not found");
    }
    if (owner.user_id !== viewer.user_id && !isStaff) {
      throw new Fail(404, "Licence not found");
    }
    const { number, created_at, verified_at } = owner.licenceInfo;
    return ok({
      id: owner.licence.id,
      user_id: owner.user_id,
      status: owner.licence.status,
      expiry: owner.licence.expiry,
      reason: owner.licence.reason,
      created_at,
      verified_at,
      number_last4: number.slice(-4),
      ...(isStaff
        ? {
            number,
            image_url: `https://uploads.example.test/licence/${owner.licence.id}?signature=mock`,
          }
        : {}),
    });
  },

  "POST /licences/{id}/verify": (ctx) => {
    requireUser(ctx, "branch_staff");
    const b = parse(
      z.object({
        decision: z.enum(["VERIFIED", "REJECTED"]),
        reason: z.string().min(3).optional(),
      }),
      ctx.body,
    );
    const owner = ctx.state.users.find((x) => x.licence?.id === ctx.params.id);
    if (!owner?.licence) throw new Fail(404, "Licence not found");
    if (owner.licence.status !== "PENDING") {
      throw new Fail(409, "Licence already decided");
    }
    if (b.decision === "REJECTED" && !b.reason) {
      throw fieldError(
        "Give a reason when rejecting.",
        "reason",
        "required when rejecting",
      );
    }
    const reason = b.decision === "REJECTED" ? (b.reason ?? null) : null;
    owner.licence = { ...owner.licence, status: b.decision, reason };
    if (owner.licenceInfo)
      owner.licenceInfo.verified_at = toIso(ctx.state.now());
    return ok({ id: owner.licence.id, status: b.decision });
  },

  "GET /branches": () => ok(BRANCHES),

  "GET /rates": (ctx) => {
    // B7: each class also lists its rate per branch, as in force today (Asia/Manila).
    const card = makeRateCard();
    const day = manilaDate(ctx.state.now());
    return ok({
      ...card,
      classes: card.classes.map((c) => ({
        ...c,
        rates: BRANCH_CODES.map((branch) => ({
          branch,
          ...rateInForce(ctx.state, branch, c.vehicle_class, day),
        })),
      })),
    });
  },

  "GET /vehicles": (ctx) => {
    requireUser(ctx, "branch_staff", "fleet_admin", "owner_admin");
    const { branch, vehicle_class, status } = ctx.query;
    const checks: [string, string | undefined, readonly string[]][] = [
      ["branch", branch, BRANCH_CODES],
      ["vehicle_class", vehicle_class, VEHICLE_CLASSES],
      ["status", status, VEHICLE_STATUSES],
    ];
    for (const [field, value, allowed] of checks) {
      if (value && !allowed.includes(value)) {
        throw fieldError(`Unknown ${field}.`, field, `unknown ${field}`);
      }
    }
    return ok({
      items: ctx.state.vehicles.filter(
        (v) =>
          (!branch || v.branch === branch) &&
          (!vehicle_class || v.vehicle_class === vehicle_class) &&
          (!status || v.status === status),
      ),
    });
  },

  "POST /vehicles": (ctx) => {
    requireUser(ctx, "fleet_admin");
    const b = parse(
      z.object({
        plate: z.string().regex(/^[A-Z0-9-]{2,12}$/),
        vehicle_class: z.enum(VEHICLE_CLASSES),
        branch: branchEnum,
        odometer_km: z.number().int().nonnegative().optional(),
        status: z.enum(VEHICLE_STATUSES).optional(),
      }),
      ctx.body,
    );
    const s = ctx.state;
    if (s.vehicles.some((v) => v.plate === b.plate)) {
      throw new Fail(
        409,
        "Plate already exists",
        `${b.plate} is already in the fleet.`,
      );
    }
    const odometer = b.odometer_km ?? 0;
    const v: Vehicle = {
      id: Math.max(0, ...s.vehicles.map((x) => x.id)) + 1,
      plate: b.plate,
      vehicle_class: b.vehicle_class,
      branch: b.branch,
      status: b.status ?? "AVAILABLE",
      odometer_km: odometer,
      odometer_at_last_pms: odometer,
      since_pms_km: 0,
      pms_status: "OK",
    };
    s.vehicles.push(v);
    return ok(v, 201);
  },

  "PATCH /vehicles/{id}": (ctx) => {
    requireUser(ctx, "fleet_admin");
    const v = findVehicle(ctx.state, ctx.params.id);
    const b = parse(
      z
        .object({
          branch: branchEnum,
          status: z.enum(VEHICLE_STATUSES),
          odometer_km: z.number().int().nonnegative(),
        })
        .partial(),
      ctx.body,
    );
    if (Object.keys(b).length === 0) {
      throw fieldError(
        "Send at least one field.",
        "body",
        "at least one field",
      );
    }
    if (
      (b.status === "AVAILABLE" || b.status === "RESERVED") &&
      v.pms_status === "DUE"
    ) {
      throw new Fail(409, "PMS due", "Record the service before releasing it.");
    }
    if (b.odometer_km !== undefined && b.odometer_km < v.odometer_km) {
      throw fieldError(
        "The odometer cannot go backwards.",
        "odometer_km",
        "lower than the current odometer",
      );
    }
    Object.assign(v, b);
    if (b.odometer_km !== undefined) {
      v.since_pms_km = b.odometer_km - (v.odometer_at_last_pms ?? 0);
      if (v.since_pms_km >= PMS_INTERVAL_KM) {
        v.pms_status = "DUE";
        v.status = "MAINTENANCE"; // blocks the vehicle by itself
      } else if (v.since_pms_km >= PMS_WARNING_KM) {
        v.pms_status = "WARNING";
      } else {
        v.pms_status = "OK";
      }
    }
    return ok(v);
  },

  "GET /vehicles/availability": (ctx) => {
    const { start, end, branch, vehicle_class } = ctx.query;
    if (!start || !end) {
      throw new Fail(
        422,
        "Check the highlighted fields",
        "start and end are required.",
        {
          errors: ["start", "end"]
            .filter((f) => !ctx.query[f])
            .map((field) => ({ field, msg: "required" })),
        },
      );
    }
    const s = Date.parse(start);
    const e = Date.parse(end);
    if (
      !TZ.test(start) ||
      !TZ.test(end) ||
      Number.isNaN(s) ||
      Number.isNaN(e) ||
      e <= s
    ) {
      throw new Fail(
        400,
        "Invalid range",
        "start/end need timezone and end > start",
      ); // A-23
    }
    if (branch && !isBranch(branch)) {
      throw fieldError("Unknown branch.", "branch", "unknown branch");
    }
    if (
      vehicle_class &&
      !(VEHICLE_CLASSES as readonly string[]).includes(vehicle_class)
    ) {
      throw fieldError("Unknown class.", "vehicle_class", "unknown class");
    }
    const vehicles = ctx.state.vehicles
      .filter(
        (v) =>
          (!branch || v.branch === branch) &&
          (!vehicle_class || v.vehicle_class === vehicle_class),
      )
      .filter((v) => !unavailable(v) && !overlaps(ctx.state, v.id, s, e))
      .map((v) => ({
        id: v.id,
        plate: v.plate,
        vehicle_class: v.vehicle_class,
        branch: v.branch,
        daily_rate: DAILY_RATE[v.vehicle_class],
        ...mockLookOf(v.id),
      }));
    return ok({ start, end, count: vehicles.length, vehicles });
  },

  // Public list of sample cars for the 3D viewer (spec 1.1.0-3d): five fields, cars with a look only.
  "GET /vehicles/showcase": (ctx) => {
    const cars = ctx.state.vehicles
      .filter((v) => v.status !== "RETIRED")
      .flatMap((v) => {
        const { look_code, paint_color, condition } = mockLookOf(v.id);
        if (!look_code || !paint_color || !condition) return [];
        return [
          {
            plate: v.plate,
            vehicle_class: v.vehicle_class,
            look_code,
            paint_color,
            condition,
          },
        ];
      });
    return ok({ label: "sample cars", count: cars.length, cars });
  },

  "POST /quotes": (ctx) => {
    const b = parse(quoteSchema, ctx.body);
    checkRange(b);
    const v = findVehicle(ctx.state, b.vehicle_id);
    if (blocked(v)) {
      throw new Fail(
        409,
        "Vehicle not available",
        `The vehicle is ${v.status}.`,
      );
    }
    return ok(
      computeQuote(
        v,
        Date.parse(b.start),
        Date.parse(b.end),
        b.return_branch ?? v.branch,
      ),
    );
  },

  "POST /reservations": (ctx) => {
    const user = requireUser(ctx, "customer");
    const key = requireKey(ctx);
    // customer_id is ignored: the owner is the signed-in customer (A-18).
    const b = parse(quoteSchema, ctx.body);
    const replay = replayFor(ctx, user, key, b);
    if (replay) return replay;
    checkRange(b);
    const s = ctx.state;
    const v = findVehicle(s, b.vehicle_id);
    const startMs = Date.parse(b.start);
    const endMs = Date.parse(b.end);
    if (blocked(v) || overlaps(s, v.id, startMs, endMs)) {
      throw new Fail(
        409,
        "Vehicle already booked",
        "The vehicle has an overlapping reservation for these dates",
        {
          vehicle_id: v.id,
          lock_used: false,
        },
      );
    }
    const q = computeQuote(v, startMs, endMs, b.return_branch ?? v.branch);
    const id = crypto.randomUUID();
    const invoiceId = crypto.randomUUID();
    const holdExpires = toIso(s.now() + HOLD_MINUTES * 60_000);
    s.reservations.set(id, {
      id,
      customer_id: user.user_id,
      vehicle_id: v.id,
      start: b.start,
      end: b.end,
      status: "PENDING_PAYMENT",
      amount: q.amount,
      created_at: toIso(s.now()),
      pickup_branch: q.pickup_branch,
      return_branch: q.return_branch,
      dropoff_fee_pending: q.dropoff_fee_pending,
      cancel_reason: null,
      cancelled_at: null,
      hold_expires_at: holdExpires,
      invoice_id: invoiceId,
    });
    makeInvoice(s, {
      invoice_id: invoiceId,
      reservation_id: id,
      lines: q.lines.map((l): InvoiceLine => ({
        id: newLineId(s),
        code: l.code,
        quantity: l.quantity ?? 1,
        unit_amount: l.unit_amount ?? null,
        amount: l.amount,
        ...(l.from ? { from: l.from } : {}),
        ...(l.to ? { to: l.to } : {}),
      })),
    });
    return remember(
      ctx,
      user,
      key,
      b,
      ok(
        {
          reservation_id: id,
          status: "PENDING_PAYMENT",
          amount: q.amount,
          vehicle_id: v.id,
          start: b.start,
          end: b.end,
          invoice_id: invoiceId,
          pickup_branch: q.pickup_branch,
          return_branch: q.return_branch,
          lines: q.lines,
          dropoff_fee_pending: q.dropoff_fee_pending,
          hold_expires_at: holdExpires,
        },
        201,
      ),
    );
  },

  "GET /reservations": (ctx) => {
    const user = requireUser(ctx);
    if (ctx.query.mine !== "true") {
      throw new Fail(400, "Unsupported filter", "Only mine=true is supported.");
    }
    return ok({
      items: [...ctx.state.reservations.values()]
        .filter((r) => r.customer_id === user.user_id)
        .sort((a, b) => Date.parse(b.start) - Date.parse(a.start))
        .map((r) => view(ctx.state, r)),
    });
  },

  "GET /reservations/{id}": (ctx) =>
    ok(view(ctx.state, loadReservation(ctx, requireUser(ctx), ctx.params.id))),

  "POST /reservations/{id}/cancel": (ctx) => {
    const r = loadReservation(ctx, requireUser(ctx), ctx.params.id);
    const s = ctx.state;
    if (r.status !== "PENDING_PAYMENT" && r.status !== "CONFIRMED") {
      throw new Fail(
        409,
        "Cannot cancel",
        `A ${r.status.toLowerCase()} reservation cannot be cancelled.`,
      );
    }
    const previous = r.status;
    const at = toIso(s.now());
    r.status = "CANCELLED";
    r.cancel_reason = "CUSTOMER";
    r.cancelled_at = at;
    r.hold_expires_at = null;
    const inv = s.invoices.get(r.invoice_id);
    if (inv?.status === "PENDING") {
      inv.status = "VOID";
      inv.voided_at = at;
      inv.void_reason = "CANCELLED";
    } else if (inv?.status === "PAID") {
      // D-31: the whole payment comes back (the cancellation fee is still OPEN).
      inv.refunds.push({
        id: crypto.randomUUID(),
        amount: inv.amount,
        reason: "CANCELLED",
        status: "REFUNDED",
        requested_at: at,
        completed_at: at,
      });
      inv.status = "REFUNDED";
    }
    for (const rental of s.rentals.values()) {
      if (rental.reservation_id === r.id) rental.status = "CANCELLED";
    }
    return ok({
      reservation_id: r.id,
      status: "CANCELLED",
      cancel_reason: "CUSTOMER",
      previous_status: previous,
      cancellation_fee: 0,
      cancellation_fee_status: "OPEN",
    });
  },

  "POST /reservations/{id}/extend": (ctx) => {
    const user = requireUser(ctx);
    const b = parse(z.object({ new_end: tzDate }), ctx.body);
    const r = loadReservation(ctx, user, ctx.params.id);
    const s = ctx.state;
    if (r.status !== "CONFIRMED" && r.status !== "ACTIVE") {
      throw new Fail(
        409,
        "Cannot extend",
        `A ${r.status.toLowerCase()} reservation cannot be extended.`,
      );
    }
    if (Date.parse(b.new_end) <= Date.parse(r.end)) {
      throw fieldError(
        "The new end must be after the current end.",
        "new_end",
        "must be after the current end",
      );
    }
    if (
      overlaps(s, r.vehicle_id, Date.parse(r.end), Date.parse(b.new_end), r.id)
    ) {
      throw new Fail(
        409,
        "Vehicle already booked",
        "The vehicle has an overlapping reservation for these dates",
        {
          vehicle_id: r.vehicle_id,
          lock_used: false,
        },
      );
    }
    // The extension charge is still OPEN (D-28): the end moves, the invoice does not.
    r.end = b.new_end;
    return ok({
      reservation_id: r.id,
      status: r.status,
      end: r.end,
      extension_charge: 0,
      extension_charge_status: "OPEN",
    });
  },

  "GET /invoices/{id}": (ctx) => {
    const user = requireUser(ctx);
    return ok(invoiceFor(user, loadInvoice(ctx, user, ctx.params.id)));
  },

  "POST /invoices/{id}/checkout": (ctx) => {
    const inv = loadInvoice(ctx, requireUser(ctx, "customer"), ctx.params.id);
    if (inv.status !== "PENDING") {
      throw new Fail(409, "Invoice cannot be paid", "", {
        invoice_status: inv.status,
      });
    }
    // The in-app TEST gateway page (/mock-gateway/[token], mock builds only). It redirects
    // to /booking/payment-return like services/mock_gateway does.
    const origin =
      typeof window === "undefined"
        ? "http://localhost:3000"
        : window.location.origin;
    return ok({
      checkout_url: `${origin}/mock-gateway/${inv.invoice_id}`,
      expires_at: toIso(ctx.state.now() + HOLD_MINUTES * 60_000),
      invoice_id: inv.invoice_id,
      amount: inv.amount,
      currency: "PHP",
    });
  },

  "POST /invoices/{id}/waivers": (ctx) => {
    const user = requireUser(ctx, "owner_admin");
    const inv = loadInvoice(ctx, user, ctx.params.id);
    // No amount is sent: the waived amount is the line's own amount.
    const b = parse(
      z.object({
        line_id: z.number().int().min(1),
        reason: z.string().min(5).max(500),
      }),
      ctx.body,
    );
    if (inv.status !== "PENDING") {
      throw new Fail(
        409,
        "Invoice is not open",
        "Only unpaid invoices can be waived.",
        {
          invoice_status: inv.status,
        },
      );
    }
    const line = inv.lines.find((l) => l.id === b.line_id);
    if (!line) throw new Fail(404, "Line not found");
    if (inv.lines.some((l) => l.waives_line_id === line.id)) {
      throw new Fail(409, "Already waived", "", { line_id: line.id });
    }
    if (
      (line.code !== "PENALTY" && line.code !== "DROPOFF") ||
      line.amount === null
    ) {
      throw fieldError(
        "Only a fee line with an amount can be waived.",
        "line_id",
        "not a waivable fee line",
      );
    }
    inv.lines.push({
      id: newLineId(ctx.state),
      code: "WAIVER",
      quantity: 1,
      unit_amount: null,
      amount: -line.amount,
      waives_line_id: line.id,
      reason: b.reason,
    });
    inv.amount -= line.amount;
    return ok(inv);
  },

  "GET /branches/{id}/today": (ctx) => {
    const user = requireUser(ctx, ...DESK);
    const code = ctx.params.id;
    if (!isBranch(code)) throw new Fail(404, "Branch not found");
    if (user.roles.includes("branch_staff") && user.branch !== code) {
      throw new Fail(403, "Not allowed", "This is another branch.");
    }
    const s = ctx.state;
    const now = s.now();
    const day = ctx.query.day ?? manilaDate(now);
    if (!calendarDate.safeParse(day).success) {
      throw fieldError("day must be YYYY-MM-DD.", "day", "must be YYYY-MM-DD");
    }
    const rows = [...s.rentals.values()].map((rental) => {
      const res = s.reservations.get(rental.reservation_id)!;
      return { rental, res, status: rentalStatus(rental, res, now) };
    });
    const pickups = rows
      .filter(
        (x) =>
          x.status === "READY" &&
          x.res.pickup_branch === code &&
          manilaDate(Date.parse(x.res.start)) === day,
      )
      .map((x) => summary(s, x.rental));
    const returns = rows
      .filter(
        (x) =>
          x.status === "RELEASED" &&
          x.res.return_branch === code &&
          manilaDate(Date.parse(x.res.end)) === day,
      )
      .map((x) => summary(s, x.rental));
    const overdue = rows
      .filter((x) => x.status === "OVERDUE" && x.res.return_branch === code)
      .map((x) => ({
        ...summary(s, x.rental),
        hours_late_so_far: Math.ceil((now - Date.parse(x.res.end)) / HOUR),
      }));
    return ok({
      branch: code,
      date: day,
      timezone: "Asia/Manila",
      pickups,
      returns,
      overdue,
      counts: {
        pickups: pickups.length,
        returns: returns.length,
        overdue: overdue.length,
      },
    });
  },

  "GET /rentals": (ctx) => {
    const user = requireUser(ctx, ...DESK);
    const reservationId = ctx.query.reservation_id;
    if (!reservationId) {
      throw fieldError(
        "reservation_id is required.",
        "reservation_id",
        "required",
      );
    }
    const items = [...ctx.state.rentals.values()]
      .filter((r) => r.reservation_id === reservationId)
      .filter((r) => {
        try {
          loadRental(ctx, user, r.rental_id);
          return true;
        } catch {
          return false; // not yours: the list is simply empty
        }
      })
      .map((r) => summary(ctx.state, r));
    return ok({ items });
  },

  "GET /rentals/{id}": (ctx) => {
    const user = requireUser(ctx, ...DESK);
    const { rental, res } = loadRental(ctx, user, ctx.params.id);
    const detail: Rental = {
      ...summary(ctx.state, rental),
      customer_id: res.customer_id,
      released_at: rental.released_at,
      release_odometer_km: rental.release_odometer_km,
      release_fuel: rental.release_fuel,
      overdue_at:
        rentalStatus(rental, res, ctx.state.now()) === "OVERDUE"
          ? res.end
          : null,
      returned_at: rental.returned_at,
      actual_return_branch: rental.actual_return_branch,
      return_odometer_km: rental.return_odometer_km,
      return_fuel: rental.return_fuel,
      hours_late: rental.hours_late,
      dropoff_pending: rental.dropoff_pending,
      return_invoice_id: rental.return_invoice_id,
      photos: rental.photos.map((p) => ({
        phase: p.phase,
        angle: p.angle,
        url: `https://uploads.example.test/${p.key}?signature=mock`,
      })),
      damage_report: rental.damage_report,
    };
    return ok(detail);
  },

  "POST /rentals/{id}/photos/presigned-url": (ctx) => {
    const user = requireUser(ctx, ...DESK);
    const { rental } = loadRental(ctx, user, ctx.params.id);
    const b = parse(z.object({ content_type: z.enum(IMAGE_TYPES) }), ctx.body);
    const ext = b.content_type.split("/")[1].replace("jpeg", "jpg");
    const key = `rentals/${rental.rental_id}/${crypto.randomUUID()}.${ext}`;
    return ok({
      url: "https://uploads.example.test/",
      fields: { key, policy: "mock", signature: "mock" },
      key,
      expires_in: 300,
    });
  },

  "POST /rentals/{id}/release": (ctx) => {
    const user = requireUser(ctx, ...DESK);
    const key = requireKey(ctx);
    const b = parse(
      z.object({
        odometer_km: z.number().int().nonnegative(),
        fuel: z.enum(FUEL_LEVELS),
        photos: z.array(photoRef).max(12),
      }),
      ctx.body,
    );
    const replay = replayFor(ctx, user, key, b);
    if (replay) return replay;
    const s = ctx.state;
    const { rental, res, vehicle } = loadRental(ctx, user, ctx.params.id);
    if (rental.status !== "READY" || res.status !== "CONFIRMED") {
      throw new Fail(409, "Rental is not ready", "", {
        rental_status: rentalStatus(rental, res, s.now()),
      });
    }
    const errors: ProblemError[] = [];
    const customer = s.users.find((u) => u.user_id === res.customer_id);
    if (customer?.licence?.status !== "VERIFIED") {
      errors.push({ code: "LICENCE_NOT_VERIFIED" });
    }
    const inv = s.invoices.get(res.invoice_id);
    if (inv?.status !== "PAID") {
      errors.push({ code: "INVOICE_NOT_PAID", invoice_status: inv?.status });
    }
    errors.push(
      ...photoErrors(
        rental.rental_id,
        b.photos,
        PICKUP_ANGLES,
        "PICKUP_PHOTOS_MISSING",
      ),
    );
    if (
      (vehicle.status !== "AVAILABLE" && vehicle.status !== "RESERVED") ||
      vehicle.pms_status === "DUE"
    ) {
      errors.push({
        code: "VEHICLE_NOT_RELEASABLE",
        vehicle_status: vehicle.status,
        pms_status: vehicle.pms_status,
      });
    }
    if (b.odometer_km < vehicle.odometer_km) {
      errors.push({
        code: "ODOMETER_BELOW_RECORD",
        recorded_odometer_km: vehicle.odometer_km,
      });
    }
    if (errors.length) throw rules("Release requirements not met", errors);
    const at = toIso(s.now());
    rental.status = "RELEASED";
    rental.released_at = at;
    rental.release_odometer_km = b.odometer_km;
    rental.release_fuel = b.fuel;
    rental.photos.push(
      ...b.photos.map((p) => ({ phase: "PICKUP" as const, ...p })),
    );
    res.status = "ACTIVE";
    vehicle.status = "RENTED";
    vehicle.odometer_km = b.odometer_km;
    return remember(
      ctx,
      user,
      key,
      b,
      ok({
        rental_id: rental.rental_id,
        status: "RELEASED",
        released_at: at,
        vehicle_id: vehicle.id,
        odometer_km: b.odometer_km,
        fuel: b.fuel,
        photos: b.photos.length,
      }),
    );
  },

  "POST /rentals/{id}/return": (ctx) => {
    const user = requireUser(ctx, ...DESK);
    const key = requireKey(ctx);
    const b = parse(
      z.object({
        odometer_km: z.number().int().nonnegative(),
        fuel: z.enum(FUEL_LEVELS),
        return_branch: branchEnum,
        photos: z.array(photoRef).max(12),
        damage: z
          .object({
            severity: z.enum(["MINOR", "MODERATE", "SEVERE"]),
            notes: z.string().min(3).max(2000),
            photos: z.array(photoRef).max(6).optional(),
          })
          .nullish(),
      }),
      ctx.body,
    );
    const replay = replayFor(ctx, user, key, b);
    if (replay) return replay;
    const s = ctx.state;
    const { rental, res, vehicle } = loadRental(ctx, user, ctx.params.id);
    // A desk agent can only return a car to their own branch.
    if (
      user.roles.includes("branch_staff") &&
      b.return_branch !== user.branch
    ) {
      throw new Fail(
        403,
        "Not allowed",
        "Use your own branch as return_branch.",
      );
    }
    const now = s.now();
    if (rental.status !== "RELEASED") {
      throw new Fail(409, "Rental is not out", "", {
        rental_status: rentalStatus(rental, res, now),
      });
    }
    const errors: ProblemError[] = [];
    if (b.odometer_km < (rental.release_odometer_km ?? 0)) {
      errors.push({
        code: "ODOMETER_BELOW_RELEASE",
        release_odometer_km: rental.release_odometer_km,
      });
    }
    errors.push(
      ...photoErrors(
        rental.rental_id,
        b.photos,
        PICKUP_ANGLES,
        "RETURN_PHOTOS_MISSING",
      ),
    );
    if (errors.length) throw rules("Return requirements not met", errors);

    // BR2: every started hour late is charged at the class rate. The mock stands in for the server.
    const endMs = Date.parse(res.end);
    const hoursLate = now > endMs ? Math.ceil((now - endMs) / HOUR) : 0;
    const rate = PENALTY_PER_HOUR[vehicle.vehicle_class];
    let returnInvoice: Invoice | null = null;
    if (hoursLate > 0) {
      // A second invoice (kind RETURN); the booking invoice never changes (D-33).
      returnInvoice = makeInvoice(s, {
        invoice_id: crypto.randomUUID(),
        reservation_id: res.id,
        kind: "RETURN",
        lines: [
          {
            id: newLineId(s),
            code: "PENALTY",
            quantity: hoursLate,
            unit_amount: rate,
            amount: hoursLate * rate,
            hours_late: hoursLate,
          },
        ],
      });
    }
    const dropoffPending = b.return_branch !== res.pickup_branch;
    const damageId = b.damage ? crypto.randomUUID() : null;
    rental.status = "RETURNED";
    rental.returned_at = toIso(now);
    rental.actual_return_branch = b.return_branch;
    rental.return_odometer_km = b.odometer_km;
    rental.return_fuel = b.fuel;
    rental.hours_late = hoursLate;
    rental.dropoff_pending = dropoffPending;
    rental.return_invoice_id = returnInvoice?.invoice_id ?? null;
    rental.photos.push(
      ...b.photos.map((p) => ({ phase: "RETURN" as const, ...p })),
    );
    if (b.damage && damageId) {
      rental.damage_report = {
        id: damageId,
        severity: b.damage.severity,
        notes: b.damage.notes,
      };
      rental.photos.push(
        ...(b.damage.photos ?? []).map((p) => ({
          phase: "DAMAGE" as const,
          ...p,
        })),
      );
    }
    res.status = "COMPLETED";
    vehicle.status = "AVAILABLE";
    vehicle.odometer_km = b.odometer_km;
    vehicle.branch = b.return_branch;
    return remember(
      ctx,
      user,
      key,
      b,
      ok({
        rental_id: rental.rental_id,
        status: "RETURNED",
        returned_at: toIso(now),
        return_branch: b.return_branch,
        odometer_km: b.odometer_km,
        fuel: b.fuel,
        hours_late: hoursLate,
        dropoff_pending: dropoffPending,
        damage_report_id: damageId,
        return_invoice: returnInvoice && {
          invoice_id: returnInvoice.invoice_id,
          amount: returnInvoice.amount,
          status: returnInvoice.status,
          lines: returnInvoice.lines,
        },
      }),
    );
  },

  "GET /admin/dlq": (ctx) => {
    requireUser(ctx, "it_admin");
    return ok({
      items: DLQ_QUEUES.map((queue) => ({
        queue,
        depth: ctx.state.dlq.filter((m) => m.queue === queue).length,
      })),
    });
  },

  "GET /admin/dlq/{queue}/messages": (ctx) => {
    requireUser(ctx, "it_admin");
    const queue = dlqQueue(ctx.params.queue);
    const q = parse(
      z.object({
        limit: z.coerce.number().int().min(1).max(100).default(20),
        offset: z.coerce.number().int().min(0).default(0),
      }),
      Object.fromEntries(
        Object.entries(ctx.query).filter(
          ([k]) => k === "limit" || k === "offset",
        ),
      ),
    );
    if (q.offset + q.limit > 500)
      throw new Fail(422, "offset + limit must be at most 500");
    const all = ctx.state.dlq.filter((m) => m.queue === queue);
    const next = q.offset + q.limit;
    return ok({
      queue,
      items: all.slice(q.offset, next),
      next_offset: next < all.length ? next : null,
    });
  },

  "POST /admin/dlq/{queue}/replay": (ctx) => {
    requireUser(ctx, "it_admin");
    const queue = dlqQueue(ctx.params.queue);
    const b = parse(z.object({ message_id: z.string().min(1) }), ctx.body);
    const i = ctx.state.dlq.findIndex(
      (m) => m.queue === queue && m.message_id === b.message_id,
    );
    if (i < 0) throw new Fail(404, "Message not found in this queue");
    ctx.state.dlq.splice(i, 1); // the consumer works through it; a real one may fail again
    return ok({
      replayed: true,
      message_id: b.message_id,
      queue: queue.replace(/\.dlq$/, ""),
    });
  },

  "GET /admin/audit": (ctx) => {
    requireUser(ctx, "it_admin", "owner_admin");
    const q = parse(
      z.object({
        service: z.enum(AUDIT_SERVICES).optional(),
        actor: z.string().max(64).optional(),
        action: z
          .string()
          .max(64)
          .regex(/^[a-z_.]+$/)
          .optional(),
        entity: z
          .string()
          .max(32)
          .regex(/^[a-z_]+$/)
          .optional(),
        entity_id: z.string().max(64).optional(),
        from: calendarDate.optional(),
        to: calendarDate.optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
        offset: z.coerce.number().int().min(0).default(0),
      }),
      ctx.query,
    );
    if (q.offset + q.limit > 1000)
      throw fieldError(
        "offset + limit must be at most 1000.",
        "offset",
        "offset + limit must be at most 1000",
      );
    if (q.from && q.to) checkPeriod(q.from, q.to);
    const rows = ctx.state.audit
      .filter(
        (r) =>
          (!q.service || r.service === q.service) &&
          (!q.actor || r.actor_id === q.actor) &&
          (!q.action || r.action.startsWith(q.action)) &&
          (!q.entity || r.entity === q.entity) &&
          (!q.entity_id || r.entity_id === q.entity_id) &&
          (!q.from || r.at.slice(0, 10) >= q.from) &&
          (!q.to || r.at.slice(0, 10) <= q.to),
      )
      // newest first, then service, then id descending
      .sort(
        (a, b) =>
          b.at.localeCompare(a.at) ||
          a.service.localeCompare(b.service) ||
          b.id - a.id,
      );
    return ok({
      items: rows.slice(q.offset, q.offset + q.limit),
      total: rows.length,
      limit: q.limit,
      offset: q.offset,
    });
  },

  "GET /admin/users": (ctx) => {
    requireUser(ctx, "it_admin");
    const q = parse(
      z.object({
        q: z.string().max(100).optional(),
        role: staffRole.optional(),
        branch: branchEnum.optional(),
        disabled: z.enum(["true", "false"]).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
        offset: z.coerce.number().int().min(0).max(10000).default(0),
      }),
      ctx.query,
    );
    const needle = q.q?.toLowerCase();
    const rows = ctx.state.users
      .filter(isStaff)
      .map(toStaffUser)
      .filter(
        (u) =>
          (!needle ||
            u.email.toLowerCase().includes(needle) ||
            (u.name ?? "").toLowerCase().includes(needle)) &&
          (!q.role || u.role === q.role) &&
          (!q.branch || u.branch === q.branch) &&
          (q.disabled === undefined || u.disabled === (q.disabled === "true")),
      );
    return ok({
      items: rows.slice(q.offset, q.offset + q.limit),
      total: rows.length,
    });
  },

  "POST /admin/users": (ctx) => {
    const admin = requireUser(ctx, "it_admin");
    const b = parse(
      z.strictObject({
        email: z.string().email(),
        name: z.string().min(1).max(100),
        role: staffRole,
        branch: branchEnum.optional(),
      }),
      ctx.body,
    );
    if (b.role === "owner_admin")
      throw new Fail(403, "Not allowed", OWNER_MANAGED);
    checkBranchRule(b.role, b.branch ?? null);
    const s = ctx.state;
    const email = b.email.toLowerCase();
    // Any account counts, customer or staff, and the answer never says which.
    if (s.users.some((u) => u.email.toLowerCase() === email))
      throw new Fail(409, "Email already registered");
    const u: MockUser = {
      user_id: crypto.randomUUID(),
      email,
      name: b.name,
      mobile: "",
      address: null,
      roles: [b.role],
      branch: b.branch ?? null,
      mfa_enabled: false,
      disabled: false,
      created_at: toIso(s.now()),
      password: crypto.randomUUID(), // random and discarded: the account is set up from the emailed link
      licence: null,
      licenceInfo: null,
    };
    s.users.push(u);
    audit(s, admin, "user.create", u, {
      role: b.role,
      branch: b.branch ?? null,
    });
    return ok(
      {
        id: u.user_id,
        email: u.email,
        name: b.name,
        role: b.role,
        branch: u.branch,
        disabled: false,
        mfa_enabled: false,
        setup_link_sent: true,
      },
      201,
    );
  },

  "PATCH /admin/users/{id}": (ctx) => {
    const admin = requireUser(ctx, "it_admin");
    const target = staffTarget(ctx.state, ctx.params.id);
    const b = parse(
      z.strictObject({
        role: staffRole.optional(),
        branch: branchEnum.optional(),
        disabled: z.boolean().optional(),
      }),
      ctx.body,
    );
    if (Object.keys(b).length === 0)
      throw fieldError(
        "Send at least one field.",
        "body",
        "at least one field",
      );
    if (staffRoleOf(target) === "owner_admin" || b.role === "owner_admin")
      throw new Fail(403, "Not allowed", OWNER_MANAGED);

    const before = toStaffUser(target);
    const role = b.role ?? before.role;
    // A role change drops the old branch unless a new one comes with it.
    const branch =
      b.branch ?? (b.role && b.role !== before.role ? null : before.branch);
    checkBranchRule(role, branch);
    const disabled = b.disabled ?? before.disabled;
    const self = target.user_id === admin.user_id;
    const accessChanged =
      role !== before.role ||
      branch !== before.branch ||
      disabled !== before.disabled;
    if (self && ((disabled && !before.disabled) || role !== before.role))
      throw new Fail(409, "You cannot disable or demote yourself");
    if (
      before.role === "it_admin" &&
      !before.disabled &&
      (role !== "it_admin" || disabled) &&
      !ctx.state.users.some(
        (u) =>
          u !== target &&
          isStaff(u) &&
          staffRoleOf(u) === "it_admin" &&
          !u.disabled,
      )
    )
      throw new Fail(409, "At least one active IT admin must remain");

    if (!accessChanged) return ok(before); // nothing changed: 200, no audit
    const s = ctx.state;
    const changes: Record<string, unknown> = {};
    if (role !== before.role)
      changes.role = { before: before.role, after: role };
    if (branch !== before.branch)
      changes.branch = { before: before.branch, after: branch };
    target.roles = [role];
    target.branch = branch;
    target.disabled = disabled;
    if (Object.keys(changes).length)
      audit(s, admin, "user.update", target, changes);
    if (disabled !== before.disabled)
      audit(s, admin, disabled ? "user.disable" : "user.enable", target, {
        disabled: { before: before.disabled, after: disabled },
      });
    // Role, branch change or disabling ends the sessions of that account (enabling does not).
    if (
      (role !== before.role || branch !== before.branch || disabled) &&
      s.refreshUserId === target.user_id
    ) {
      s.refreshUserId = null;
    }
    if (role !== before.role || branch !== before.branch || disabled)
      endUserTokens(s, target.user_id);
    return ok(toStaffUser(target));
  },

  "POST /admin/users/{id}/reset-password": (ctx) =>
    resetStaff(ctx, "user.reset_password"),
  "POST /admin/users/{id}/reset-totp": (ctx) =>
    resetStaff(ctx, "user.reset_totp"),

  "GET /reports/dashboard": (ctx) => {
    requireUser(ctx, "owner_admin");
    const q = parse(
      z.object({
        from: calendarDate,
        to: calendarDate,
        branch: branchEnum.optional(),
      }),
      ctx.query,
    );
    checkPeriod(q.from, q.to);
    return ok(dashboard(ctx.state, q.from, q.to, q.branch ?? null));
  },

  "GET /reports/fleet-status": (ctx) => {
    requireUser(ctx, "owner_admin", "fleet_admin");
    return ok({ items: fleetStatus(ctx.state.vehicles) });
  },

  "GET /reports/export.csv": (ctx) => {
    requireUser(ctx, "owner_admin");
    const q = parse(
      z.object({
        type: z.enum(["bookings", "payments"]),
        from: calendarDate,
        to: calendarDate,
      }),
      ctx.query,
    );
    checkPeriod(q.from, q.to);
    return ok(exportCsv(ctx.state, q.type, q.from, q.to), 200, {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="yb-${q.type}-${q.from}_${q.to}.csv"`,
    });
  },

  "GET /vehicles/{id}/maintenance": (ctx) => {
    requireUser(ctx, "branch_staff", "fleet_admin", "owner_admin");
    return ok(
      maintenanceView(ctx.state, findVehicle(ctx.state, ctx.params.id)),
    );
  },

  "POST /vehicles/{id}/maintenance": (ctx) => {
    const user = requireUser(ctx, "fleet_admin");
    const v = findVehicle(ctx.state, ctx.params.id);
    const b = parse(
      z.object({
        odometer_km: z.number().int().nonnegative().nullish(),
        notes: z.string().max(1000).nullish(),
      }),
      ctx.body,
    );
    // Omit the odometer to use the current one; below it is 422.
    const odometer = b.odometer_km ?? v.odometer_km;
    if (odometer < v.odometer_km) {
      throw fieldError(
        "The odometer is lower than the current reading.",
        "odometer_km",
        "lower than the current odometer",
      );
    }
    const s = ctx.state;
    s.maintenance.push({
      id: Math.max(0, ...s.maintenance.map((m) => m.id)) + 1,
      vehicle_id: v.id,
      kind: "PMS",
      odometer_km: odometer,
      notes: b.notes ?? null,
      recorded_by: user.user_id,
      performed_at: toIso(s.now()),
    });
    v.odometer_km = odometer;
    v.odometer_at_last_pms = odometer;
    v.since_pms_km = 0;
    v.pms_status = "OK";
    // A PMS returns a MAINTENANCE vehicle to AVAILABLE; RENTED and RESERVED keep their status.
    if (v.status === "MAINTENANCE") v.status = "AVAILABLE";
    return ok(maintenanceView(s, v), 201);
  },

  // ---- B7 ----

  "GET /branches/{id}/bookings": (ctx) => {
    const user = requireUser(ctx, "branch_staff", "fleet_admin", "owner_admin");
    const code = ctx.params.id;
    if (!isBranch(code)) throw new Fail(404, "Branch not found");
    if (user.roles.includes("branch_staff") && user.branch !== code)
      throw new Fail(403, "Not allowed", "This is another branch.");
    // Messages are written by hand: the search text is never echoed.
    const q = parse(
      z.object({
        q: z
          .string({ error: "q is required" })
          .min(3, "q must be 3 to 64 characters")
          .max(64, "q must be 3 to 64 characters")
          .regex(
            /^[\p{L}\p{N} .'-]+$/u,
            "q has a character that is not allowed",
          ),
        limit: z.coerce
          .number()
          .int()
          .min(1, "limit must be 1 to 50")
          .max(50, "limit must be 1 to 50")
          .default(20),
        offset: z.coerce
          .number()
          .int()
          .min(0, "offset must be 0 to 1000")
          .max(1000, "offset must be 0 to 1000")
          .default(0),
      }),
      ctx.query,
    );
    const s = ctx.state;
    const needle = q.q.trim().toLowerCase();
    const plateNeedle = needle.replace(/[\s-]/g, "");
    const rows = [...s.reservations.values()]
      .filter((r) => r.pickup_branch === code || r.return_branch === code)
      .map((r) => ({
        r,
        v: s.vehicles.find((x) => x.id === r.vehicle_id),
        name: s.users.find((u) => u.user_id === r.customer_id)?.name ?? null,
      }))
      .filter(({ r, v, name }) => {
        const byRef = /^[0-9a-f-]{8,}$/.test(needle) && r.id.startsWith(needle);
        const byPlate =
          plateNeedle !== "" &&
          (v?.plate ?? "")
            .toLowerCase()
            .replace(/[\s-]/g, "")
            .includes(plateNeedle);
        const byName = (name ?? "").toLowerCase().includes(needle);
        return byRef || byPlate || byName;
      })
      .sort((a, b) => b.r.start.localeCompare(a.r.start));
    return ok({
      items: rows.slice(q.offset, q.offset + q.limit).map(({ r, v, name }) => ({
        id: r.id,
        reference: r.id.slice(0, 8),
        plate: v?.plate ?? "",
        vehicle_class: v?.vehicle_class ?? "ECONOMY_SEDAN",
        pickup_branch: r.pickup_branch,
        return_branch: r.return_branch,
        start_at: r.start,
        end_at: r.end,
        status: r.status,
        amount: r.amount,
        customer_name: name,
      })),
      total: rows.length,
      limit: q.limit,
      offset: q.offset,
    });
  },

  "GET /damage-reports": (ctx) => {
    requireUser(ctx, "fleet_admin"); // notes may hold personal details: fleet_admin only
    const q = parse(
      z.object({
        severity: z.enum(["MINOR", "MODERATE", "SEVERE"]).optional(),
        branch: branchEnum.optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
        offset: z.coerce.number().int().min(0).max(10000).default(0),
      }),
      ctx.query,
    );
    const s = ctx.state;
    const rows = [...s.rentals.values()]
      .filter((rental) => rental.damage_report)
      .map((rental) => {
        const res = s.reservations.get(rental.reservation_id)!;
        const v = s.vehicles.find((x) => x.id === res.vehicle_id)!;
        const d = rental.damage_report!;
        return {
          id: d.id,
          rental_id: rental.rental_id,
          vehicle_id: v.id,
          plate: v.plate,
          vehicle_class: v.vehicle_class,
          severity: d.severity,
          notes: d.notes,
          return_branch: rental.actual_return_branch ?? res.return_branch,
          photo_count: rental.photos.filter((p) => p.phase === "DAMAGE").length,
          created_at: rental.returned_at ?? res.end,
        };
      })
      .filter(
        (x) =>
          (!q.severity || x.severity === q.severity) &&
          (!q.branch || x.return_branch === q.branch),
      )
      .sort(
        (a, b) =>
          b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id),
      );
    return ok({
      items: rows.slice(q.offset, q.offset + q.limit),
      total: rows.length,
      limit: q.limit,
      offset: q.offset,
    });
  },

  "PUT /rates": (ctx) => {
    requireUser(ctx, "owner_admin");
    const cents = (label: string, max: number) =>
      z
        .number()
        .gt(0, `${label} must be above 0`)
        .max(max, `${label} is too high`)
        .refine(
          (n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6,
          `${label} has at most two decimals`,
        );
    const b = parse(
      z.strictObject({
        effective_from: calendarDate,
        rates: z
          .array(
            z.strictObject({
              branch: branchEnum,
              vehicle_class: z.enum(VEHICLE_CLASSES),
              daily_rate: cents("daily_rate", 100000),
              overdue_hourly_rate: cents("overdue_hourly_rate", 10000),
            }),
          )
          .min(1)
          .max(9),
      }),
      ctx.body,
    );
    const s = ctx.state;
    if (
      Number.isNaN(Date.parse(`${b.effective_from}T00:00:00Z`)) ||
      b.effective_from <= manilaDate(s.now())
    )
      throw fieldError(
        "effective_from must be after today (Asia/Manila).",
        "effective_from",
        "must be after today",
      );
    const pairs = new Set(b.rates.map((r) => `${r.branch}/${r.vehicle_class}`));
    if (pairs.size !== b.rates.length)
      throw fieldError(
        "Each branch and class may appear once.",
        "rates",
        "a branch and class repeats",
      );
    // Check every row first: a 409 saves nothing.
    const withPrevious = b.rates.map((r) => {
      const same = s.rateSchedule.find(
        (x) =>
          x.effective_from === b.effective_from &&
          x.branch === r.branch &&
          x.vehicle_class === r.vehicle_class,
      );
      const before = rateInForce(
        s,
        r.branch,
        r.vehicle_class,
        b.effective_from,
        true,
      );
      return { r, same, previous: before };
    });
    if (
      withPrevious.some(
        ({ r, same }) =>
          same &&
          (same.daily_rate !== r.daily_rate ||
            same.overdue_hourly_rate !== r.overdue_hourly_rate),
      )
    )
      throw new Fail(
        409,
        "A different rate is already scheduled for that date",
      );
    const scheduled: unknown[] = [];
    const unchanged: unknown[] = [];
    for (const { r, same, previous } of withPrevious) {
      const out = { ...r, previous };
      if (same) {
        unchanged.push(out);
      } else {
        s.rateSchedule.push({ ...r, effective_from: b.effective_from });
        scheduled.push(out);
      }
    }
    return ok({
      effective_from: b.effective_from,
      currency: "PHP",
      scheduled,
      unchanged,
    });
  },

  "POST /me/data-export": (ctx) => {
    const user = requireUser(ctx, "customer");
    const s = ctx.state;
    const key = `export:${user.user_id}`;
    if ((s.limits[key] ?? 0) >= 3)
      throw new Fail(429, "Too many attempts", "Try again later");
    s.limits[key] = (s.limits[key] ?? 0) + 1;
    return ok(dataExport(s, user), 200, {
      "cache-control": "no-store",
      "content-disposition": `attachment; filename="yb-data-export-${manilaDate(s.now()).replaceAll("-", "")}.json"`,
    });
  },

  "POST /me/deletion-request": (ctx) => {
    const user = requireUser(ctx, "customer");
    const b = parse(
      z.strictObject({
        password: z.string().min(1).max(256),
        confirm: z.literal("DELETE"),
      }),
      ctx.body,
    );
    const s = ctx.state;
    const key = `delete:${user.user_id}`;
    // 5 wrong passwords, then 429 even for the right one.
    if ((s.limits[key] ?? 0) >= 5)
      throw new Fail(429, "Too many attempts", "Try again later");
    // The password is checked before anything about the account is revealed.
    if (b.password !== user.password) {
      s.limits[key] = (s.limits[key] ?? 0) + 1;
      throw new Fail(
        403,
        "Password incorrect",
        "The password you entered is not correct.",
        { code: "PASSWORD_CONFIRM_FAILED" },
      );
    }
    const reasons = deletionBlockers(s, user.user_id);
    if (reasons.length)
      throw new Fail(
        409,
        "Cannot delete yet",
        "Finish or cancel these first.",
        {
          reasons,
        },
      );
    s.users = s.users.filter((u) => u.user_id !== user.user_id);
    delete s.limits[key];
    if (s.refreshUserId === user.user_id) s.refreshUserId = null;
    setCsrfCookie(s, null); // the real response clears yb_refresh and yb_csrf
    return ok(
      {
        status: "ACCEPTED",
        requested_at: toIso(s.now()),
        deleted: [
          "account login (email, password, two-step secret)",
          "profile (name, mobile, address)",
          "driver's licence number (image removed now, or retried within the hour)",
          "active sessions and reset links",
        ],
        anonymised: [
          "your id on reservations, rentals, invoices and email log will be replaced by a placeholder shortly",
        ],
        kept: [
          {
            item: "invoices, payments, refunds (amounts only, unlinked)",
            reason: "accounting and tax",
            until: "3 years after issue",
          },
          {
            item: "consent records",
            reason: "proof of consent (RA 10173)",
            until: "3 years",
          },
          {
            item: "security audit log (ids only, no contact data)",
            reason: "security and fraud",
            until: "2 years (proposed)",
          },
          {
            item: "rental and damage records for the car",
            reason: "vehicle history",
            until: "2 years after return (proposed)",
          },
          {
            item: "backups",
            reason: "disaster recovery",
            until: "overwritten within 7 days",
          },
        ],
      },
      202,
    );
  },
};

/**
 * The rate for a branch and class on a day: the latest scheduled row that has started, else
 * the base card (2026-12-01). `before` = strictly before that day (the "previous" of PUT /rates).
 * The mock's quotes still use the base card: a scheduled rate never reaches a quote.
 */
function rateInForce(
  s: MockState,
  branch: BranchCode,
  vehicle_class: (typeof VEHICLE_CLASSES)[number],
  day: string,
  before = false,
) {
  const hit = s.rateSchedule
    .filter(
      (x) =>
        x.branch === branch &&
        x.vehicle_class === vehicle_class &&
        (before ? x.effective_from < day : x.effective_from <= day),
    )
    .sort((a, b) => b.effective_from.localeCompare(a.effective_from))[0];
  return {
    daily_rate: hit?.daily_rate ?? DAILY_RATE[vehicle_class],
    overdue_hourly_rate:
      hit?.overdue_hourly_rate ?? PENALTY_PER_HOUR[vehicle_class],
    effective_from: hit?.effective_from ?? "2026-12-01",
  };
}

/** What stops a customer from deleting the account (the spec's three reasons). */
function deletionBlockers(s: MockState, customerId: string): string[] {
  const mine = [...s.reservations.values()].filter(
    (r) => r.customer_id === customerId,
  );
  const ids = new Set(mine.map((r) => r.id));
  const reasons: string[] = [];
  if (
    mine.some((r) =>
      ["PENDING_PAYMENT", "CONFIRMED", "ACTIVE"].includes(r.status),
    )
  )
    reasons.push("UPCOMING_RESERVATION");
  if (
    [...s.invoices.values()].some(
      (i) =>
        ids.has(i.reservation_id) &&
        (i.status === "PENDING" ||
          i.refunds.some((f) => f.status === "PENDING")),
    )
  )
    reasons.push("UNPAID_INVOICE_OR_REFUND");
  if (
    [...s.rentals.values()].some(
      (r) =>
        ids.has(r.reservation_id) &&
        (r.status === "RELEASED" ||
          (r.status === "RETURNED" && r.dropoff_pending)),
    )
  )
    reasons.push("OPEN_RENTAL");
  return reasons;
}

/** The customer's own data (RA 10173). Fields are mapped one by one: nothing internal leaks. */
function dataExport(s: MockState, u: MockUser) {
  const created = u.created_at ?? SEED_CREATED_AT;
  const mine = [...s.reservations.values()].filter(
    (r) => r.customer_id === u.user_id,
  );
  const ids = new Set(mine.map((r) => r.id));
  const rentals = [...s.rentals.values()].filter((r) =>
    ids.has(r.reservation_id),
  );
  return {
    format_version: 1,
    generated_at: toIso(s.now()),
    account: {
      id: u.user_id,
      email: u.email,
      role: "customer",
      created_at: created,
      last_login_at: null,
      mfa_enabled: u.mfa_enabled,
    },
    profile: { full_name: u.name, mobile: u.mobile, address: u.address },
    licences:
      u.licence && u.licenceInfo
        ? [
            {
              id: u.licence.id,
              number_last4: u.licenceInfo.number.slice(-4),
              expiry: u.licence.expiry,
              status: u.licence.status,
              reason: u.licence.reason ?? null,
              created_at: u.licenceInfo.created_at,
              verified_at: u.licenceInfo.verified_at,
              image_on_file: true,
            },
          ]
        : [],
    consents: [
      {
        purpose: "account_and_rental_processing",
        notice_version: "2026-12-01",
        granted: true,
        recorded_at: created,
      },
    ],
    reservations: mine.map((r) => ({
      id: r.id,
      reference: r.id.slice(0, 8),
      vehicle_class:
        s.vehicles.find((v) => v.id === r.vehicle_id)?.vehicle_class ??
        "ECONOMY_SEDAN",
      pickup_branch: r.pickup_branch,
      return_branch: r.return_branch,
      start_at: r.start,
      end_at: r.end,
      status: r.status,
      amount: r.amount,
      created_at: r.created_at,
    })),
    rentals: rentals.map((r) => ({
      id: r.rental_id,
      reservation_id: r.reservation_id,
      status: rentalStatus(r, s.reservations.get(r.reservation_id)!, s.now()),
      released_at: r.released_at,
      returned_at: r.returned_at,
      return_branch: r.actual_return_branch,
      hours_late: r.hours_late,
      damage: r.damage_report
        ? { severity: r.damage_report.severity, notes: r.damage_report.notes }
        : null,
    })),
    invoices: [...s.invoices.values()]
      .filter((i) => ids.has(i.reservation_id))
      .map((i) => ({
        id: i.invoice_id,
        reservation_id: i.reservation_id,
        kind: i.kind ?? "RESERVATION",
        amount: i.amount,
        status: i.status,
        // The mock does not time-stamp invoices: the booking's own time stands in.
        created_at: s.reservations.get(i.reservation_id)?.created_at ?? created,
        paid_at: i.paid_at,
        lines: i.lines.map((l) => ({ code: l.code, amount: l.amount ?? null })),
        payments: i.payments.map((p) => ({
          amount: p.amount,
          received_at: p.received_at,
        })),
        refunds: i.refunds.map((f) => ({
          amount: f.amount,
          status: f.status,
          requested_at: f.requested_at,
          completed_at: f.completed_at,
        })),
      })),
    emails: [],
    truncated: {
      licences: false,
      consents: false,
      reservations: false,
      rentals: false,
      invoices: false,
      emails: false,
    },
  };
}

function maintenanceView(s: MockState, v: Vehicle): Maintenance {
  const atPms = v.odometer_at_last_pms ?? 0;
  return {
    vehicle_id: v.id,
    odometer_km: v.odometer_km,
    odometer_at_last_pms: atPms,
    since_pms_km: v.since_pms_km ?? 0,
    pms_status: v.pms_status ?? "OK",
    next_pms_due_at_km: atPms + PMS_INTERVAL_KM,
    records: s.maintenance
      .filter((m) => m.vehicle_id === v.id)
      .sort((a, b) => b.performed_at.localeCompare(a.performed_at))
      .map((m) => ({
        id: m.id,
        kind: m.kind,
        odometer_km: m.odometer_km,
        notes: m.notes,
        recorded_by: m.recorded_by,
        performed_at: m.performed_at,
      })),
  };
}
