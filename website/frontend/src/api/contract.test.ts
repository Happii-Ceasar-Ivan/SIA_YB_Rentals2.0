import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { createApiClient } from "./client";
import { ENDPOINTS, endpointKey, type EndpointRow } from "./contract/endpoints";
import {
  BranchSchema,
  InvoiceSchema,
  MeSchema,
  ProblemSchema,
  ReservationSchema,
  VehicleSchema,
} from "./schemas";
import { handlers, toMe } from "./mock/handlers";
import {
  MOCK_PASSWORD,
  MOCK_TOTP,
  SEED,
  createMockTransport,
  resetMockState,
} from "./mock";
import { BRANCHES, makeUsers, makeVehicles } from "./mock/fixtures";
import { getState } from "./mock/state";
import type { TransportRequest, TransportResponse } from "./transport";

const NOW = Date.parse("2026-12-04T09:00:00+08:00");

// ---- helpers ----

const patternOf = (path: string) =>
  new RegExp(`^${path.replace(/\{[^}]+\}/g, "[^/]+")}$`);
const paramCount = (path: string) => (path.match(/\{/g) ?? []).length;

/** The most specific table row for a request (so /vehicles/availability beats /vehicles/{id}). */
function rowFor(method: string, path: string): EndpointRow | undefined {
  return ENDPOINTS.filter(
    (e) => e.method === method && patternOf(e.path).test(path),
  ).sort((a, b) => paramCount(a.path) - paramCount(b.path))[0];
}

// ---- tiny JSON-schema checker for the OpenAPI comparison ----

type Json = Record<string, unknown>;

function checkAgainstSpec(
  spec: Json,
  schema: Json,
  value: unknown,
  at = "$",
): string[] {
  if (typeof schema.$ref === "string") {
    const target = schema.$ref
      .replace(/^#\//, "")
      .split("/")
      .reduce<unknown>((o, k) => (o as Json | undefined)?.[k], spec) as
      Json | undefined;
    return target
      ? checkAgainstSpec(spec, target, value, at)
      : [`${at}: unresolved ${schema.$ref}`];
  }
  if (Array.isArray(schema.allOf)) {
    return (schema.allOf as Json[]).flatMap((part) =>
      checkAgainstSpec(spec, part, value, at),
    );
  }
  const options = (schema.anyOf ?? schema.oneOf) as Json[] | undefined;
  if (options) {
    const tries = options.map((o) => checkAgainstSpec(spec, o, value, at));
    return tries.some((t) => t.length === 0)
      ? []
      : [`${at}: matches none of the allowed shapes`];
  }
  const types = Array.isArray(schema.type)
    ? (schema.type as string[])
    : schema.type
      ? [schema.type as string]
      : [];
  if (value === null) {
    return schema.nullable === true || types.includes("null")
      ? []
      : [`${at}: unexpected null`];
  }
  const actual = Array.isArray(value) ? "array" : typeof value;
  if (
    types.length &&
    !types.some(
      (t) =>
        t === actual ||
        (t === "integer" && Number.isInteger(value)) ||
        (t === "number" && actual === "number"),
    )
  ) {
    return [`${at}: expected ${types.join("|")}, got ${actual}`];
  }
  const errors: string[] = [];
  if (actual === "object") {
    const obj = value as Json;
    for (const k of (schema.required as string[] | undefined) ?? []) {
      if (!(k in obj)) errors.push(`${at}.${k}: missing`);
    }
    for (const [k, sub] of Object.entries(
      (schema.properties as Json | undefined) ?? {},
    )) {
      if (k in obj)
        errors.push(
          ...checkAgainstSpec(spec, sub as Json, obj[k], `${at}.${k}`),
        );
    }
  }
  if (actual === "array" && schema.items) {
    (value as unknown[]).forEach((v, i) =>
      errors.push(
        ...checkAgainstSpec(spec, schema.items as Json, v, `${at}[${i}]`),
      ),
    );
  }
  return errors;
}

// ---- happy-path run of every endpoint through the client + mock ----

interface Seen {
  req: TransportRequest;
  res: TransportResponse;
}
const seen: Seen[] = [];
const bodies: Record<string, unknown> = {};
const ran: string[] = [];
let token: string | null = null;
const as = (id: string | null) => (token = id ? `mock.${id}` : null);

const mock = createMockTransport();
const api = createApiClient({
  getAccessToken: () => token,
  transport: async (req) => {
    const res = await mock(req);
    seen.push({ req, res });
    return res;
  },
});

/** Runs one client call, checks it made exactly one request to the table row of the same name. */
async function step(name: string, call: () => Promise<unknown>) {
  const before = seen.length;
  await call(); // the client parses the response with the row's zod schema, so this throws on a mismatch
  expect(seen.length - before, `${name}: one request`).toBe(1);
  const { req, res } = seen[before];
  const row = rowFor(req.method, req.path);
  expect(row?.id, `${name}: row for ${req.method} ${req.path}`).toBe(name);
  expect(res.status, `${name}: status`).toBe(row!.success);
  bodies[name] = res.body;
  ran.push(name);
}

const trip = {
  vehicle_id: 1,
  start: "2026-12-10T10:00:00+08:00",
  end: "2026-12-12T10:00:00+08:00",
  return_branch: "Quezon City",
};

beforeAll(async () => {
  resetMockState({ now: NOW });

  as(null);
  await step("signup", () =>
    api.signup({
      email: "new.person@example.test",
      password: "a-long-mock-password",
      name: "New Person",
      mobile: "+63 917 555 0199",
      consent: true,
    }),
  );
  await step("login", () =>
    api.login({ email: "ana.reyes@example.test", password: MOCK_PASSWORD }),
  );
  await step("refresh", () => api.refresh());
  await step("requestPasswordReset", () =>
    api.requestPasswordReset({ email: "ana.reyes@example.test" }),
  );
  await step("confirmPasswordReset", () =>
    api.confirmPasswordReset({
      token: "mock-reset-token",
      new_password: "another-mock-password",
    }),
  );
  await step("logout", () => api.logout());

  // Staff who have not set up an authenticator: login answers with a setup token.
  const setup = await api.login({
    email: "gina.lopez@example.test",
    password: MOCK_PASSWORD,
  });
  if (!("setup_token" in setup)) throw new Error("expected MfaSetupRequired");
  await step("enrollMfa", () => api.enrollMfa(setup.setup_token));
  await step("confirmMfa", () =>
    api.confirmMfa({ totp: MOCK_TOTP }, setup.setup_token),
  );

  as("u-cust-1");
  await step("me", () => api.me());
  await step("presignUpload", () =>
    api.presignUpload({ kind: "licence", content_type: "image/jpeg" }),
  );
  as("u-cust-2");
  let licenceId = "";
  await step("submitLicence", async () => {
    licenceId = (
      await api.submitLicence({
        number: "N01-23-456789",
        expiry: "2030-01-31",
        image_key: "licence/x",
      })
    ).id;
  });
  as("u-staff-1");
  await step("getLicence", () => api.getLicence(licenceId));
  await step("verifyLicence", () =>
    api.verifyLicence(licenceId, { decision: "VERIFIED" }),
  );

  as(null);
  await step("branches", () => api.branches());
  await step("rates", () => api.rates());
  await step("vehicles", () => api.vehicles({ branch: "Makati" }));
  await step("vehicle", () => api.vehicle(1));
  await step("availability", () =>
    api.availability({
      start: trip.start,
      end: trip.end,
      branch: "Quezon City",
    }),
  );
  await step("quote", () => api.quote(trip));

  as("u-fleet-1");
  await step("createVehicle", () =>
    api.createVehicle({
      plate: "YB-0099",
      vehicle_class: "FAMILY_SUV",
      branch: "NAIA Terminal 3",
      daily_rate: 2500,
      seats: 7,
      transmission: "AUTOMATIC",
    }),
  );
  await step("updateVehicle", () =>
    api.updateVehicle(1, { status: "AVAILABLE" }),
  );

  as("u-cust-1");
  let reservationId = "";
  let invoiceId = "";
  await step("reserve", async () => {
    const r = await api.reserve(trip, "contract-key");
    reservationId = r.reservation_id;
    invoiceId = r.invoice_id!;
  });
  await step("myReservations", () => api.myReservations());
  await step("reservation", () => api.reservation(reservationId));
  await step("invoice", () => api.invoice(invoiceId));
  await step("checkout", () => api.checkout(invoiceId));
  as("u-owner-1");
  await step("waive", () =>
    api.waive(invoiceId, { amount: 100, reason: "Goodwill" }),
  );
  as("u-cust-1");
  await step("cancelReservation", () => api.cancelReservation(reservationId));

  as("u-staff-1");
  await step("branchToday", () => api.branchToday("br-mkt"));
  await step("releaseRental", () =>
    api.releaseRental(
      SEED.pickupReady,
      { photos: ["rental_photo/a"] },
      "rel-key",
    ),
  );
  await step("returnRental", () =>
    api.returnRental(
      SEED.activeToday,
      { odometer: 30000, fuel: "3/4", photos: ["rental_photo/b"] },
      "ret-key",
    ),
  );
  as("u-cust-1");
  await step("extendReservation", () =>
    api.extendReservation(SEED.pickupReady, {
      new_end: "2026-12-08T10:00:00+08:00",
    }),
  );

  as("u-fleet-1");
  await step("maintenance", () => api.maintenance(11));
  await step("addMaintenance", () =>
    api.addMaintenance(11, {
      kind: "PMS",
      performed_on: "2026-12-01",
      odometer_km: 28000,
      notes: "Done",
    }),
  );
});

// ---- tests ----

describe("endpoint table", () => {
  it("has no duplicate ids or method+path pairs and never lists the webhook", () => {
    const ids = ENDPOINTS.map((e) => e.id);
    const keys = ENDPOINTS.map((e) => endpointKey(e.method, e.path));
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.some((k) => k.includes("webhooks"))).toBe(false);
  });

  it("has a mock handler for every endpoint and an endpoint for every mock handler", () => {
    const table = ENDPOINTS.map((e) => endpointKey(e.method, e.path)).sort();
    expect(Object.keys(handlers).sort()).toEqual(table);
  });

  it("maps every client function to exactly one row (same name, method and path)", () => {
    expect(Object.keys(api).sort()).toEqual(ENDPOINTS.map((e) => e.id).sort());
    // every function was exercised, and each one hit the row with its own name (checked in step())
    expect([...ran].sort()).toEqual(ENDPOINTS.map((e) => e.id).sort());
  });
});

describe("fixtures and mock responses parse with their zod schemas", () => {
  it("parses the static fixtures", () => {
    for (const b of BRANCHES) expect(BranchSchema.parse(b)).toEqual(b);
    for (const v of makeVehicles()) expect(VehicleSchema.parse(v)).toEqual(v);
    for (const u of makeUsers()) {
      expect(() => MeSchema.parse(toMe(u))).not.toThrow();
    }
  });

  it("parses the seeded reservations and invoices", () => {
    resetMockState({ now: NOW });
    const s = getState();
    expect(s.invoices.size).toBeGreaterThan(0);
    for (const inv of s.invoices.values())
      expect(() => InvoiceSchema.parse(inv)).not.toThrow();
    expect(s.reservations.has(SEED.overdue)).toBe(true);
    expect(() => ReservationSchema.parse(bodies.reservation)).not.toThrow();
    resetMockState({ now: NOW });
  });

  it("parses every happy-path response with the table's schema", () => {
    for (const e of ENDPOINTS) {
      expect(e.id in bodies, `${e.id} ran`).toBe(true);
      expect(() => e.responseSchema.parse(bodies[e.id]), e.id).not.toThrow();
    }
  });

  it("answers errors as problem+json", async () => {
    as(null);
    const res = await mock({ method: "GET", path: "/me", headers: {} });
    expect(res.status).toBe(401);
    expect(res.headers["content-type"]).toBe("application/problem+json");
    expect(() => ProblemSchema.parse(res.body)).not.toThrow();
  });
});

describe("openapi checker", () => {
  const spec = {
    components: {
      schemas: {
        Pay: {
          type: "object",
          required: ["id", "paid_at"],
          properties: {
            id: { type: "string" },
            paid_at: { anyOf: [{ type: "string" }, { type: "null" }] },
          },
        },
      },
    },
  };
  it("accepts a matching body and reports a missing or mistyped field", () => {
    const schema = { $ref: "#/components/schemas/Pay" };
    expect(checkAgainstSpec(spec, schema, { id: "a", paid_at: null })).toEqual(
      [],
    );
    expect(checkAgainstSpec(spec, schema, { id: "a" })).toEqual([
      "$.paid_at: missing",
    ]);
    expect(checkAgainstSpec(spec, schema, { id: 5, paid_at: null })).toEqual([
      "$.id: expected string, got number",
    ]);
  });

  it("treats a type array containing null as nullable (OpenAPI 3.1)", () => {
    const schema = { type: ["string", "null"] };
    expect(checkAgainstSpec(spec, schema, null)).toEqual([]);
    expect(checkAgainstSpec(spec, schema, "x")).toEqual([]);
    expect(checkAgainstSpec(spec, { type: ["string"] }, null)).toEqual([
      "$: unexpected null",
    ]);
  });

  it("requires a value to pass every part of allOf", () => {
    const schema = {
      allOf: [
        {
          type: "object",
          required: ["a"],
          properties: { a: { type: "string" } },
        },
        {
          type: "object",
          required: ["b"],
          properties: { b: { type: "number" } },
        },
      ],
    };
    expect(checkAgainstSpec(spec, schema, { a: "x", b: 1 })).toEqual([]);
    expect(checkAgainstSpec(spec, schema, { a: "x" })).toEqual([
      "$.b: missing",
    ]);
  });
});

// ---- comparison with the backend's published contract (B1) ----

// website/contract/openapi.v1.json; vitest runs from website/frontend.
const specPath = resolve(process.cwd(), "../contract/openapi.v1.json");
const specExists = existsSync(specPath);

describe("openapi.v1.json", () => {
  (specExists ? it : it.skip)(
    specExists
      ? "matches the endpoint table"
      : "openapi.v1.json not merged yet (B1)",
    () => {
      const spec = JSON.parse(readFileSync(specPath, "utf8")) as Json;
      const paths = (spec.paths ?? {}) as Record<string, Record<string, Json>>;
      const norm = (p: string) =>
        p.replace(/^\/api\/v1/, "").replace(/\{[^}]+\}/g, "{}");
      const byPath = new Map(
        Object.entries(paths).map(([p, v]) => [norm(p), v]),
      );
      const problems: string[] = [];

      for (const e of ENDPOINTS) {
        const op = byPath.get(norm(e.path))?.[e.method.toLowerCase()] as
          Json | undefined;
        if (e.status === "DRAFT") {
          if (op)
            problems.push(
              `${e.method} ${e.path}: in openapi.v1.json, mark it LIVE`,
            );
          continue;
        }
        if (!op) {
          problems.push(`${e.method} ${e.path}: not in openapi.v1.json`);
          continue;
        }
        const response = (op.responses as Json | undefined)?.[
          String(e.success)
        ] as Json | undefined;
        const content = response?.content as Json | undefined;
        const schema = (content?.["application/json"] as Json | undefined)
          ?.schema as Json | undefined;
        if (!schema) {
          // A bodiless success (204) is fine when the spec lists that status and the mock sent no body.
          if (!(response && bodies[e.id] === undefined))
            problems.push(
              `${e.method} ${e.path}: no ${e.success} JSON response in openapi.v1.json`,
            );
          continue;
        }
        for (const err of checkAgainstSpec(spec, schema, bodies[e.id]))
          problems.push(`${e.method} ${e.path}: ${err}`);
      }

      // Every browser-facing spec operation needs a table row (the webhook is server-to-server).
      const tableKeys = new Set(
        ENDPOINTS.map((e) => `${e.method} ${norm(e.path)}`),
      );
      for (const [p, ops] of Object.entries(paths)) {
        for (const method of Object.keys(ops)) {
          const m = method.toUpperCase();
          if (!["GET", "POST", "PATCH", "PUT", "DELETE"].includes(m)) continue;
          if (m === "POST" && p === "/api/v1/webhooks/payments") continue;
          if (!tableKeys.has(`${m} ${norm(p)}`))
            problems.push(
              `${m} ${p}: in openapi.v1.json but not in the endpoint table`,
            );
        }
      }
      expect(problems).toEqual([]);
    },
  );
});
