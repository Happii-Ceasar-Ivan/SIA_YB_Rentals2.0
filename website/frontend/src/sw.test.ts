// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

// F6-2 item 5: public/sw.js caches only /offline and never touches /api or non-navigations.
const SOURCE = readFileSync(join(process.cwd(), "public", "sw.js"), "utf8");
const ORIGIN = "http://localhost";

function load(opts: { fetchFails?: boolean; keys?: string[] } = {}) {
  const handlers: Record<string, (e: unknown) => void> = {};
  const cache = {
    add: vi.fn(async () => {}),
    put: vi.fn(async () => {}),
  };
  const offline = new Response("offline");
  const caches = {
    open: vi.fn(async () => cache),
    keys: vi.fn(async () => opts.keys ?? []),
    delete: vi.fn(async () => true),
    match: vi.fn(async () => offline),
  };
  const skipWaiting = vi.fn(async () => {});
  const claim = vi.fn(async () => {});
  const fetchStub = vi.fn(async () => {
    if (opts.fetchFails) throw new TypeError("offline");
    return new Response("ok");
  });
  const self = {
    addEventListener: (n: string, h: (e: unknown) => void) => {
      handlers[n] = h;
    },
    location: { origin: ORIGIN },
    skipWaiting,
    clients: { claim },
  };
  runInNewContext(SOURCE, {
    self,
    caches,
    fetch: fetchStub,
    // A worker resolves relative URLs against its own origin; Node's Request does not.
    Request: class extends Request {
      constructor(input: string, init?: RequestInit) {
        super(new URL(input, ORIGIN).href, init);
      }
    },
    Response,
    URL,
  });
  return { handlers, cache, caches, skipWaiting, claim, offline };
}

const waitable = () => {
  const waited: Promise<unknown>[] = [];
  return { waited, waitUntil: (p: Promise<unknown>) => waited.push(p) };
};

function fetchEvent(url: string, method = "GET", mode = "navigate") {
  const respondWith = vi.fn();
  return {
    respondWith,
    event: { request: { url, method, mode }, respondWith },
  };
}

describe("service worker", () => {
  it("install adds /offline once and skips waiting", async () => {
    const sw = load();
    const w = waitable();
    sw.handlers.install({ waitUntil: w.waitUntil });
    await Promise.all(w.waited);
    expect(sw.cache.add).toHaveBeenCalledTimes(1);
    const req = (sw.cache.add.mock.calls[0] as unknown as [Request])[0];
    expect(new URL(req.url).pathname).toBe("/offline");
    expect(sw.skipWaiting).toHaveBeenCalledTimes(1);
  });

  it("activate deletes every cache except yb-offline-v1 and claims clients", async () => {
    const sw = load({ keys: ["yb-offline-v0", "yb-offline-v1", "other"] });
    const w = waitable();
    sw.handlers.activate({ waitUntil: w.waitUntil });
    await Promise.all(w.waited);
    expect(sw.caches.delete.mock.calls.map((c) => (c as unknown[])[0])).toEqual(
      ["yb-offline-v0", "other"],
    );
    expect(sw.claim).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["POST navigate", `${ORIGIN}/x`, "POST", "navigate"],
    ["GET /api navigate", `${ORIGIN}/api/v1/me`, "GET", "navigate"],
    ["GET /api non-navigate", `${ORIGIN}/api/v1/me`, "GET", "cors"],
    ["cross-origin GET", "https://example.com/", "GET", "navigate"],
    ["static asset GET", `${ORIGIN}/_next/static/a.js`, "GET", "no-cors"],
  ])("does not intercept: %s", (_n, url, method, mode) => {
    const sw = load();
    const { event, respondWith } = fetchEvent(url, method, mode);
    sw.handlers.fetch(event);
    expect(respondWith).not.toHaveBeenCalled();
  });

  it("answers a same-origin navigation, and falls back to cached /offline when fetch fails", async () => {
    const sw = load({ fetchFails: true });
    const { event, respondWith } = fetchEvent(`${ORIGIN}/fleet`);
    sw.handlers.fetch(event);
    expect(respondWith).toHaveBeenCalledTimes(1);
    const res = await (respondWith.mock.calls[0] as unknown[])[0];
    expect(res).toBe(sw.offline);
    expect(sw.caches.match).toHaveBeenCalledWith("/offline");
  });

  it("never writes to a cache with put", async () => {
    const sw = load({ fetchFails: true, keys: ["old"] });
    const w = waitable();
    sw.handlers.install({ waitUntil: w.waitUntil });
    sw.handlers.activate({ waitUntil: w.waitUntil });
    const { event, respondWith } = fetchEvent(`${ORIGIN}/fleet`);
    sw.handlers.fetch(event);
    await Promise.all([
      ...w.waited,
      (respondWith.mock.calls[0] as unknown[])[0],
    ]);
    expect(sw.cache.put).not.toHaveBeenCalled();
  });
});
