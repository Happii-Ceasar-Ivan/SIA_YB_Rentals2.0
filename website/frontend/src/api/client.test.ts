import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiContractError,
  ApiNetworkError,
  ApiProblem,
  createApiClient,
  newIdempotencyKey,
} from "./client";
import {
  REQUEST_TIMEOUT_MS,
  httpTransport,
  type Transport,
  type TransportRequest,
} from "./transport";

const reserved = {
  reservation_id: "r-1",
  status: "PENDING_PAYMENT",
  amount: 3000,
  vehicle_id: 1,
  start: "2026-12-10T10:00:00+08:00",
  end: "2026-12-12T10:00:00+08:00",
  invoice_id: "i-1",
  pickup_branch: "QC",
  return_branch: "QC",
  lines: [{ code: "RENTAL", quantity: 2, unit_amount: 1500, amount: 3000 }],
  dropoff_fee_pending: false,
  hold_expires_at: "2026-12-04T09:15:00+08:00",
};
const body = {
  vehicle_id: 1,
  start: reserved.start,
  end: reserved.end,
  return_branch: "QC" as const,
};

function spy(
  res: { status: number; body?: unknown } = { status: 201, body: reserved },
) {
  const seen: TransportRequest[] = [];
  const transport: Transport = async (req) => {
    seen.push(req);
    return { status: res.status, headers: {}, body: res.body };
  };
  return { seen, transport };
}

afterEach(() => vi.unstubAllGlobals());

describe("errors", () => {
  it("turns problem+json into ApiProblem and keeps the extra fields", async () => {
    const { transport } = spy({
      status: 409,
      body: {
        type: "about:blank",
        title: "Vehicle already booked",
        status: 409,
        detail: "overlap",
        vehicle_id: 7,
        lock_used: false,
      },
    });
    const api = createApiClient({ transport });
    const err = await api.reserve(body, "k").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiProblem);
    const p = (err as ApiProblem).problem;
    expect(p.status).toBe(409);
    expect(p.title).toBe("Vehicle already booked");
    expect(p.vehicle_id).toBe(7);
    expect(p.lock_used).toBe(false);
  });

  it("builds a problem when an error response has no problem body", async () => {
    const { transport } = spy({ status: 502, body: "Bad gateway" });
    const err = await createApiClient({ transport })
      .branches()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiProblem);
    expect((err as ApiProblem).problem.status).toBe(502);
  });

  it("turns a failed request into ApiNetworkError", async () => {
    const transport: Transport = async () => {
      throw new TypeError("Failed to fetch");
    };
    const err = await createApiClient({ transport })
      .branches()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiNetworkError);
    expect((err as ApiNetworkError).cause).toBeInstanceOf(TypeError);
  });

  it("rejects a 2xx body that does not match the contract", async () => {
    const { transport } = spy({ status: 200, body: [{ code: "Makati" }] });
    const err = await createApiClient({ transport })
      .branches()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiContractError);
  });
});

describe("request headers", () => {
  it("always sends Accept and sends Authorization only when a token is given", async () => {
    const none = spy({ status: 200, body: [] });
    await createApiClient({ transport: none.transport }).branches();
    expect(none.seen[0].headers.Accept).toBe("application/json");
    expect(none.seen[0].headers.Authorization).toBeUndefined();

    const empty = spy({ status: 200, body: [] });
    await createApiClient({
      transport: empty.transport,
      getAccessToken: () => null,
    }).branches();
    expect(empty.seen[0].headers.Authorization).toBeUndefined();

    const withToken = spy({ status: 200, body: [] });
    await createApiClient({
      transport: withToken.transport,
      getAccessToken: () => "abc",
    }).branches();
    expect(withToken.seen[0].headers.Authorization).toBe("Bearer abc");
  });

  it("sends the Idempotency-Key on reserve and not on other calls", async () => {
    const { seen, transport } = spy();
    const api = createApiClient({ transport });
    await api.reserve(body, "key-123");
    expect(seen[0].headers["Idempotency-Key"]).toBe("key-123");
    expect(seen[0].method).toBe("POST");
    expect(seen[0].path).toBe("/reservations");
    expect(seen[0].body).toEqual(body);

    const q = spy({
      status: 200,
      body: {
        vehicle_id: 1,
        vehicle_class: "ECONOMY_SEDAN",
        start: reserved.start,
        end: reserved.end,
        currency: "PHP",
        days: 2,
        pickup_branch: "QC",
        return_branch: "QC",
        lines: [],
        amount: 1,
        dropoff_fee_pending: false,
      },
    });
    await createApiClient({ transport: q.transport }).quote(body);
    expect(q.seen[0].headers["Idempotency-Key"]).toBeUndefined();
  });

  it("puts path params in the path (encoded) and filters in the query", async () => {
    const { seen, transport } = spy({
      status: 200,
      body: { start: "s", end: "e", count: 0, vehicles: [] },
    });
    const api = createApiClient({ transport });
    await api.availability({
      start: "2026-12-10T10:00:00+08:00",
      end: "2026-12-11T10:00:00+08:00",
      branch: "MKT",
    });
    expect(seen[0].path).toBe("/vehicles/availability");
    expect(seen[0].query).toEqual({
      start: "2026-12-10T10:00:00+08:00",
      end: "2026-12-11T10:00:00+08:00",
      branch: "MKT",
      vehicle_class: undefined,
    });
    await api.availability({ start: "a", end: "b" }).catch(() => undefined);

    const r = spy({
      status: 404,
      body: {
        type: "about:blank",
        title: "Not found",
        status: 404,
        detail: "",
      },
    });
    await createApiClient({ transport: r.transport })
      .reservation("a/b")
      .catch(() => undefined);
    expect(r.seen[0].path).toBe("/reservations/a%2Fb");
  });
});

describe("httpTransport and keys", () => {
  it("calls fetch under /api/v1 with same-origin credentials and a JSON body", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify(reserved), {
          status: 201,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const res = await httpTransport({
      method: "POST",
      path: "/reservations",
      query: { a: "1", b: undefined },
      headers: { Accept: "application/json" },
      body,
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("/api/v1/reservations?a=1");
    expect(init.credentials).toBe("same-origin");
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe(
      "application/json",
    );
    expect(init.body).toBe(JSON.stringify(body));
    expect(res.status).toBe(201);
    expect(res.body).toEqual(reserved);
  });

  it("returns an undefined body for 204", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 204 })),
    );
    const res = await httpTransport({
      method: "POST",
      path: "/auth/logout",
      headers: {},
    });
    expect(res.body).toBeUndefined();
  });

  describe("timeout", () => {
    afterEach(() => vi.useRealTimers());

    // A fetch that only ends when its signal aborts, like a hung connection.
    const hangingFetch = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );

    it("aborts a hung request after REQUEST_TIMEOUT_MS and the client throws ApiNetworkError", async () => {
      vi.useFakeTimers();
      vi.stubGlobal("fetch", hangingFetch);
      const client = createApiClient({ transport: httpTransport });
      const call = client.reserve(body, "k-timeout");
      const settled = call.then(
        () => "resolved",
        (e: unknown) => e,
      );
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);
      expect(hangingFetch).toHaveBeenCalledTimes(1);
      let done = false;
      void settled.then(() => (done = true));
      await Promise.resolve();
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const err = await settled;
      expect(err).toBeInstanceOf(ApiNetworkError);
    });

    it("also times out while the body is still arriving", async () => {
      vi.useFakeTimers();
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, init: RequestInit) => {
          const res = new Response("{}", { status: 200 });
          // text() hangs until the abort, like a stalled body stream.
          res.text = () =>
            new Promise<string>((_resolve, reject) =>
              init.signal?.addEventListener("abort", () =>
                reject(new DOMException("aborted", "AbortError")),
              ),
            );
          return res;
        }),
      );
      const p = httpTransport({ method: "GET", path: "/me", headers: {} });
      const caught = p.catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
      expect(await caught).toBeInstanceOf(DOMException);
    });

    it("clears the timer when the answer arrives in time", async () => {
      vi.useFakeTimers();
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(null, { status: 204 })),
      );
      await httpTransport({ method: "GET", path: "/me", headers: {} });
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it("creates a new Idempotency-Key each time", () => {
    expect(newIdempotencyKey()).not.toBe(newIdempotencyKey());
  });
});
