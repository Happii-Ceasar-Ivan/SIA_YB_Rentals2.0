import { z } from "zod";
import type { TransportRequest } from "../transport";
import {
  FUEL_LEVELS,
  MAINTENANCE_KINDS,
  VEHICLE_CLASSES,
  VEHICLE_STATUSES,
  type Invoice,
  type MaintenanceRecord,
  type Me,
  type Quote,
  type Reservation,
  type Role,
  type Vehicle,
} from "../types";
import {
  BRANCHES,
  CLASS_LABEL,
  DROPOFF_FEE,
  MOCK_RESET_TOKEN,
  MOCK_TOTP,
  PENALTY_PER_HOUR,
  makeRateCard,
  type MockUser,
} from "./fixtures";
import {
  HOLD_MINUTES,
  effectiveStatus,
  manilaDate,
  toIso,
  type MockState,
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

const tokenFor = (userId: string) => ({
  access_token: `mock.${userId}`,
  token_type: "Bearer" as const,
  expires_in: 900,
});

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

const branchByName = (name: string) => BRANCHES.find((b) => b.name === name);

function unavailable(v: Vehicle): boolean {
  return (
    v.status === "MAINTENANCE" ||
    v.status === "OVERDUE" ||
    v.pms_status === "DUE"
  );
}

/** Half-open ranges [start, end): back-to-back bookings do not clash. */
function overlaps(
  s: MockState,
  vehicleId: number,
  startMs: number,
  endMs: number,
  ignoreId?: string,
): boolean {
  const now = s.now();
  for (const r of s.reservations.values()) {
    if (r.vehicle_id !== vehicleId || r.id === ignoreId) continue;
    const st = effectiveStatus(r, now);
    if (st === "CANCELLED" || st === "EXPIRED") continue;
    if (Date.parse(r.start) < endMs && startMs < Date.parse(r.end)) return true;
  }
  return false;
}

const money = (n: number) => n.toLocaleString("en-US");

/** The mock stands in for the server here: days = ceil(hours / 24), at least 1. */
function computeQuote(
  v: Vehicle,
  startMs: number,
  endMs: number,
  returnBranch: string,
): Quote {
  const days = Math.max(1, Math.ceil((endMs - startMs) / HOUR / 24));
  const lines = [
    {
      label: `${CLASS_LABEL[v.vehicle_class]}, ${days} ${days === 1 ? "day" : "days"} at ${money(v.daily_rate)} a day`,
      amount: v.daily_rate * days,
    },
  ];
  if (returnBranch !== v.branch) {
    lines.push({
      label: "Drop-off at a different branch",
      amount: DROPOFF_FEE,
    });
  }
  return {
    amount: lines.reduce((sum, l) => sum + l.amount, 0),
    currency: "PHP",
    lines,
  };
}

/** The spec's Me: one role (the first), the branch name instead of an id. */
export function toMe(u: MockUser): Me {
  return {
    user_id: u.user_id,
    email: u.email,
    role: u.roles[0],
    branch: BRANCHES.find((b) => b.id === u.branch_id)?.name ?? null,
    name: u.name,
    mobile: u.mobile,
    address: u.address,
    mfa_enabled: u.mfa_enabled,
    licence: u.licence,
  };
}

function view(s: MockState, r: ReservationRec): Reservation {
  return {
    id: r.id,
    vehicle_id: r.vehicle_id,
    customer_id: r.customer_id,
    start_at: r.start,
    end_at: r.end,
    status: effectiveStatus(r, s.now()),
    amount: r.amount,
    created_at: r.created_at,
    branch: findVehicle(s, r.vehicle_id).branch,
    invoice_id: r.invoice_id,
    return_branch: r.return_branch,
    hold_expires_at: r.hold_expires_at,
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

function checkBranchScope(user: MockUser, vehicle: Vehicle) {
  if (user.roles.includes("branch_staff")) {
    const b = BRANCHES.find((x) => x.id === user.branch_id);
    if (!b || b.name !== vehicle.branch) {
      throw new Fail(403, "Not allowed", "This car belongs to another branch.");
    }
  }
}

const genericLogin = () =>
  new Fail(401, "Sign-in failed", "Check your email and password.");

// ---- request bodies ----

const rangeSchema = z.object({
  vehicle_id: z.number().int().positive(),
  start: tzDate,
  end: tzDate,
  return_branch: z.string().min(1),
});

// A reservation may leave the return branch out (the server ignores it today).
const reserveSchema = rangeSchema.extend({
  return_branch: z.string().min(1).optional(),
});

function checkRange(body: {
  start: string;
  end: string;
  return_branch?: string;
}) {
  if (Date.parse(body.end) <= Date.parse(body.start)) {
    throw fieldError("End must be after start.", "end", "must be after start");
  }
  if (body.return_branch && !branchByName(body.return_branch)) {
    throw fieldError(
      "Unknown return branch.",
      "return_branch",
      "unknown branch",
    );
  }
}

const vehicleFields = {
  plate: z.string().min(3),
  vehicle_class: z.enum(VEHICLE_CLASSES),
  branch: z.string().refine((b) => !!branchByName(b), "unknown branch"),
  daily_rate: z.number().positive(),
  seats: z.number().int().positive(),
  transmission: z.enum(["AUTOMATIC", "MANUAL"]),
};

// ---- handlers, keyed "METHOD /path" exactly as in contract/endpoints.ts ----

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
      branch_id: null,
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
    s.refreshUserId = u.user_id;
    return ok(tokenFor(u.user_id));
  },

  "POST /auth/refresh": (ctx) => {
    const id = ctx.state.refreshUserId;
    if (!id) throw new Fail(401, "Session ended", "Sign in again.");
    return ok(tokenFor(id));
  },

  "POST /auth/logout": (ctx) => {
    ctx.state.refreshUserId = null;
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
    if (u) u.password = b.new_password;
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
    ctx.state.refreshUserId = u.user_id;
    return ok(tokenFor(u.user_id));
  },

  "GET /me": (ctx) => ok(toMe(requireUser(ctx))),

  "POST /uploads/presigned-url": (ctx) => {
    requireUser(ctx);
    const b = parse(
      z.object({
        kind: z.enum(["licence", "rental_photo"]),
        content_type: z.enum(["image/jpeg", "image/png", "image/webp"]),
      }),
      ctx.body,
    );
    const key = `${b.kind}/${crypto.randomUUID()}`;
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
    };
    return ok({ id, status: "PENDING" }, 201);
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

  "GET /rates": () => ok(makeRateCard()),

  "GET /vehicles": (ctx) => {
    const cls = ctx.query.class;
    if (cls && !(VEHICLE_CLASSES as readonly string[]).includes(cls)) {
      throw fieldError("Unknown class.", "class", "unknown class");
    }
    return ok(
      ctx.state.vehicles.filter(
        (v) =>
          (!ctx.query.branch || v.branch === ctx.query.branch) &&
          (!cls || v.vehicle_class === cls),
      ),
    );
  },

  "GET /vehicles/{id}": (ctx) => ok(findVehicle(ctx.state, ctx.params.id)),

  "POST /vehicles": (ctx) => {
    requireUser(ctx, "fleet_admin", "owner_admin");
    const b = parse(z.object(vehicleFields), ctx.body);
    const s = ctx.state;
    if (s.vehicles.some((v) => v.plate === b.plate)) {
      throw new Fail(
        409,
        "Plate already exists",
        `${b.plate} is already in the fleet.`,
      );
    }
    const v: Vehicle = {
      ...b,
      id: Math.max(0, ...s.vehicles.map((x) => x.id)) + 1,
      status: "AVAILABLE",
      odometer_km: 0,
      photos: [],
      pms_status: "OK",
      km_since_pms: 0,
    };
    s.vehicles.push(v);
    return ok(v, 201);
  },

  "PATCH /vehicles/{id}": (ctx) => {
    requireUser(ctx, "fleet_admin", "owner_admin");
    const v = findVehicle(ctx.state, ctx.params.id);
    const b = parse(
      z
        .object({
          ...vehicleFields,
          status: z.enum(VEHICLE_STATUSES),
          odometer_km: z.number().nonnegative(),
        })
        .partial(),
      ctx.body,
    );
    Object.assign(v, b);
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
        daily_rate: v.daily_rate,
      }));
    return ok({ start, end, count: vehicles.length, vehicles });
  },

  "POST /quotes": (ctx) => {
    const b = parse(rangeSchema, ctx.body);
    checkRange(b);
    return ok(
      computeQuote(
        findVehicle(ctx.state, b.vehicle_id),
        Date.parse(b.start),
        Date.parse(b.end),
        b.return_branch,
      ),
    );
  },

  "POST /reservations": (ctx) => {
    const user = requireUser(ctx, "customer");
    const key = requireKey(ctx);
    const b = parse(reserveSchema, ctx.body);
    const replay = replayFor(ctx, user, key, b);
    if (replay) return replay;
    checkRange(b);
    const s = ctx.state;
    const v = findVehicle(s, b.vehicle_id);
    const startMs = Date.parse(b.start);
    const endMs = Date.parse(b.end);
    if (unavailable(v) || overlaps(s, v.id, startMs, endMs)) {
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
    const returnBranch = b.return_branch ?? v.branch;
    const q = computeQuote(v, startMs, endMs, returnBranch);
    const id = crypto.randomUUID();
    const invoiceId = crypto.randomUUID();
    s.reservations.set(id, {
      id,
      customer_id: user.user_id,
      vehicle_id: v.id,
      start: b.start,
      end: b.end,
      status: "PENDING_PAYMENT",
      amount: q.amount,
      created_at: toIso(s.now()),
      return_branch: returnBranch,
      hold_expires_at: toIso(s.now() + HOLD_MINUTES * 60_000),
      invoice_id: invoiceId,
    });
    s.invoices.set(invoiceId, {
      invoice_id: invoiceId,
      reservation_id: id,
      amount: q.amount,
      status: "PENDING",
      paid_at: null,
      payments: [],
      lines: q.lines,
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
    return ok(
      [...ctx.state.reservations.values()]
        .filter((r) => r.customer_id === user.user_id)
        .sort((a, b) => Date.parse(b.start) - Date.parse(a.start))
        .map((r) => view(ctx.state, r)),
    );
  },

  "GET /reservations/{id}": (ctx) =>
    ok(view(ctx.state, loadReservation(ctx, requireUser(ctx), ctx.params.id))),

  "POST /reservations/{id}/cancel": (ctx) => {
    const r = loadReservation(ctx, requireUser(ctx), ctx.params.id);
    const st = effectiveStatus(r, ctx.state.now());
    if (
      st === "ACTIVE" ||
      st === "OVERDUE" ||
      st === "COMPLETED" ||
      st === "EXPIRED"
    ) {
      throw new Fail(
        409,
        "Cannot cancel",
        `A ${st.toLowerCase()} reservation cannot be cancelled.`,
      );
    }
    r.status = "CANCELLED";
    return ok(view(ctx.state, r));
  },

  "POST /reservations/{id}/extend": (ctx) => {
    const user = requireUser(ctx);
    const b = parse(z.object({ new_end: tzDate }), ctx.body);
    const r = loadReservation(ctx, user, ctx.params.id);
    const s = ctx.state;
    const st = effectiveStatus(r, s.now());
    if (st !== "CONFIRMED" && st !== "ACTIVE") {
      throw new Fail(
        409,
        "Cannot extend",
        `A ${st.toLowerCase()} reservation cannot be extended.`,
      );
    }
    const newEnd = Date.parse(b.new_end);
    if (newEnd <= Date.parse(r.end)) {
      throw fieldError(
        "The new end must be after the current end.",
        "new_end",
        "must be after the current end",
      );
    }
    if (overlaps(s, r.vehicle_id, Date.parse(r.end), newEnd, r.id)) {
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
    const q = computeQuote(
      findVehicle(s, r.vehicle_id),
      Date.parse(r.start),
      newEnd,
      r.return_branch,
    );
    const extra = q.amount - r.amount;
    const inv = s.invoices.get(r.invoice_id)!;
    if (extra > 0) {
      (inv.lines ??= []).push({ label: "Extra days", amount: extra });
      inv.amount += extra;
      if (inv.status === "PAID") {
        inv.status = "PENDING"; // balance due for the extension
        inv.paid_at = null;
      }
    }
    r.end = b.new_end;
    r.amount = q.amount;
    return ok(view(s, r));
  },

  "GET /invoices/{id}": (ctx) =>
    ok(loadInvoice(ctx, requireUser(ctx), ctx.params.id)),

  "POST /invoices/{id}/checkout": (ctx) => {
    const inv = loadInvoice(ctx, requireUser(ctx, "customer"), ctx.params.id);
    if (inv.status === "PAID")
      throw new Fail(409, "Already paid", "This invoice has been paid.");
    return ok({
      checkout_url: `https://pay.example.test/checkout/${inv.invoice_id}`,
    });
  },

  "POST /invoices/{id}/waivers": (ctx) => {
    const user = requireUser(ctx, "owner_admin");
    const inv = loadInvoice(ctx, user, ctx.params.id);
    const b = parse(
      z.object({ amount: z.number().positive(), reason: z.string().min(3) }),
      ctx.body,
    );
    if (inv.status === "PAID")
      throw new Fail(409, "Already paid", "A paid invoice cannot be waived.");
    if (b.amount > inv.amount) {
      throw fieldError(
        "The waiver is larger than the invoice.",
        "amount",
        "larger than the invoice",
      );
    }
    (inv.lines ??= []).push({
      label: `Waived: ${b.reason}`,
      amount: -b.amount,
    });
    inv.amount -= b.amount;
    return ok(inv);
  },

  "GET /branches/{id}/today": (ctx) => {
    const user = requireUser(ctx, "branch_staff", "owner_admin", "fleet_admin");
    const branch = BRANCHES.find((b) => b.id === ctx.params.id);
    if (!branch) throw new Fail(404, "Branch not found");
    if (user.roles.includes("branch_staff") && user.branch_id !== branch.id) {
      throw new Fail(403, "Not allowed", "This is another branch.");
    }
    const s = ctx.state;
    const now = s.now();
    const today = manilaDate(now);
    const item = (r: ReservationRec) => {
      const v = findVehicle(s, r.vehicle_id);
      return {
        reservation_id: r.id,
        status: effectiveStatus(r, now),
        customer_name:
          s.users.find((u) => u.user_id === r.customer_id)?.name ?? "Customer",
        vehicle_id: v.id,
        plate: v.plate,
        vehicle_class: v.vehicle_class,
        start: r.start,
        end: r.end,
        return_branch: r.return_branch,
      };
    };
    const all = [...s.reservations.values()];
    const status = (r: ReservationRec) => effectiveStatus(r, now);
    return ok({
      pickups: all
        .filter(
          (r) =>
            status(r) === "CONFIRMED" &&
            findVehicle(s, r.vehicle_id).branch === branch.name &&
            manilaDate(Date.parse(r.start)) === today,
        )
        .map(item),
      returns: all
        .filter(
          (r) =>
            status(r) === "ACTIVE" &&
            r.return_branch === branch.name &&
            manilaDate(Date.parse(r.end)) === today,
        )
        .map(item),
      overdue: all
        .filter(
          (r) => status(r) === "OVERDUE" && r.return_branch === branch.name,
        )
        .map(item),
    });
  },

  "POST /rentals/{id}/release": (ctx) => {
    const user = requireUser(ctx, "branch_staff");
    const key = requireKey(ctx);
    const b = parse(
      z.object({ photos: z.array(z.string()).optional() }),
      ctx.body,
    );
    const replay = replayFor(ctx, user, key, b);
    if (replay) return replay;
    const s = ctx.state;
    const r = loadReservation(ctx, user, ctx.params.id);
    const v = findVehicle(s, r.vehicle_id);
    checkBranchScope(user, v);
    const st = effectiveStatus(r, s.now());
    if (st !== "CONFIRMED") {
      throw new Fail(
        409,
        "Cannot release",
        `A ${st.toLowerCase()} reservation cannot be released.`,
      );
    }
    const customer = s.users.find((u) => u.user_id === r.customer_id);
    const missing: string[] = [];
    if (customer?.licence?.status !== "VERIFIED") missing.push("licence");
    if (s.invoices.get(r.invoice_id)?.status !== "PAID")
      missing.push("payment");
    if (!b.photos?.length) missing.push("photos");
    if (missing.length)
      throw new Fail(422, "Cannot release yet", "Some checks are not done.", {
        missing,
      });
    r.status = "ACTIVE";
    v.status = "RENTED";
    return remember(
      ctx,
      user,
      key,
      b,
      ok({
        reservation_id: r.id,
        status: "ACTIVE",
        released_at: toIso(s.now()),
      }),
    );
  },

  "POST /rentals/{id}/return": (ctx) => {
    const user = requireUser(ctx, "branch_staff");
    const key = requireKey(ctx);
    const b = parse(
      z.object({
        odometer: z.number().nonnegative(),
        fuel: z.enum(FUEL_LEVELS),
        photos: z.array(z.string()),
        damage: z
          .object({
            description: z.string().min(1),
            photos: z.array(z.string()).optional(),
          })
          .optional(),
      }),
      ctx.body,
    );
    const replay = replayFor(ctx, user, key, b);
    if (replay) return replay;
    const s = ctx.state;
    const r = loadReservation(ctx, user, ctx.params.id);
    const v = findVehicle(s, r.vehicle_id);
    checkBranchScope(user, v);
    const now = s.now();
    const st = effectiveStatus(r, now);
    if (st !== "ACTIVE" && st !== "OVERDUE") {
      throw new Fail(
        409,
        "Cannot take the return",
        `A ${st.toLowerCase()} reservation is not out on rental.`,
      );
    }
    if (b.odometer < v.odometer_km) {
      throw fieldError(
        "The odometer is lower than before the rental.",
        "odometer",
        "lower than the last reading",
      );
    }
    // BR2: every started hour late is charged at the class rate. The mock stands in for the server.
    const endMs = Date.parse(r.end);
    const hoursLate = now > endMs ? Math.ceil((now - endMs) / HOUR) : 0;
    const rate = PENALTY_PER_HOUR[v.vehicle_class];
    const penalty = hoursLate * rate;
    const inv = s.invoices.get(r.invoice_id)!;
    if (penalty > 0) {
      (inv.lines ??= []).push({
        label: `Late return, ${hoursLate} ${hoursLate === 1 ? "hour" : "hours"} at ${money(rate)} an hour`,
        amount: penalty,
      });
      inv.amount += penalty;
      inv.status = "PENDING"; // balance due
      inv.paid_at = null;
    }
    r.status = "COMPLETED";
    v.status = "AVAILABLE";
    v.odometer_km = b.odometer;
    return remember(
      ctx,
      user,
      key,
      b,
      ok({
        reservation_id: r.id,
        status: "COMPLETED",
        returned_at: toIso(now),
        penalty,
        invoice_id: r.invoice_id,
        damage_reported: !!b.damage,
      }),
    );
  },

  "GET /vehicles/{id}/maintenance": (ctx) => {
    requireUser(ctx, "fleet_admin", "owner_admin", "branch_staff");
    const v = findVehicle(ctx.state, ctx.params.id);
    return ok(
      ctx.state.maintenance
        .filter((m) => m.vehicle_id === v.id)
        .sort((a, b) => b.performed_on.localeCompare(a.performed_on)),
    );
  },

  "POST /vehicles/{id}/maintenance": (ctx) => {
    requireUser(ctx, "fleet_admin");
    const v = findVehicle(ctx.state, ctx.params.id);
    const b = parse(
      z.object({
        kind: z.enum(MAINTENANCE_KINDS),
        performed_on: calendarDate,
        odometer_km: z.number().nonnegative(),
        notes: z.string().optional(),
      }),
      ctx.body,
    );
    const rec: MaintenanceRecord = {
      id: `mt-${crypto.randomUUID()}`,
      vehicle_id: v.id,
      kind: b.kind,
      performed_on: b.performed_on,
      odometer_km: b.odometer_km,
      notes: b.notes ?? "",
    };
    ctx.state.maintenance.push(rec);
    if (b.kind === "PMS") {
      v.pms_status = "OK";
      v.km_since_pms = 0;
    }
    return ok(rec, 201);
  },
};
