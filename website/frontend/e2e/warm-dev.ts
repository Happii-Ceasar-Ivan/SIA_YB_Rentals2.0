// Playwright global setup: `next dev` compiles each route on its first request. Cold, that
// can take longer than a test's 5 s expect (or 30 s goto) when several workers hit new
// routes at once, which made booking-flow, pay and the 390px vehicle test flaky. Open every
// route once, one after the other, before the tests start. Only matters for the dev server;
// a failure here is ignored (the tests then run as before).
const DEV = "http://localhost:3000";
const ID = "99999999-9999-4999-8999-999999999999";
const WHEN = "start=2027-01-15T09:00&end=2027-01-18T09:00";
const ROUTES = [
  "/",
  "/fleet",
  "/branches",
  "/rates",
  "/faq",
  "/privacy",
  "/terms",
  `/search?branch=QC&${WHEN}`,
  `/cars/1?branch=QC&${WHEN}`,
  "/login",
  "/signup",
  "/book/licence",
  `/book/review?vehicle=1&branch=QC&${WHEN}`,
  `/book/pay/${ID}`,
  `/book/done/${ID}`,
  "/booking/payment-return",
  `/mock-gateway/${ID}`,
];

export default async function warmDev() {
  for (const path of ROUTES) {
    try {
      await fetch(DEV + path, { signal: AbortSignal.timeout(120_000) });
    } catch {
      return; // dev server not running (prod project only) or too slow: skip
    }
  }
}
