import { describe, expect, it, vi } from "vitest";
import {
  ApiNetworkError,
  ApiProblem,
  SessionExpiredError,
  type CheckoutResponse,
} from "@/api";
import {
  isCheckoutUrl,
  paymentFailureText,
  startPayment,
  type PaymentFailure,
} from "./payment";

const INV = "7a1d9e22-4c5b-4f8a-8e31-0b9c7d6e5f40";

const checkoutOk = (checkout_url: string): CheckoutResponse => ({
  checkout_url,
  expires_at: "2026-12-06T10:15:00+08:00",
  invoice_id: INV,
  amount: 4500,
  currency: "PHP",
});

const problem = (
  status: number,
  extra: Record<string, unknown> = {},
  retry?: number,
) =>
  new ApiProblem(
    { type: "about:blank", title: "Nope", status, detail: "", ...extra },
    retry,
  );

function run(result: CheckoutResponse | Error) {
  const checkout = vi.fn(async () => {
    if (result instanceof Error) throw result;
    return result;
  });
  const navigate = vi.fn();
  return {
    checkout,
    navigate,
    go: () => startPayment(INV, { client: { checkout }, navigate }),
  };
}

describe("startPayment", () => {
  it("calls checkout for the invoice and navigates the whole page to checkout_url", async () => {
    const t = run(checkoutOk("http://localhost:8003/checkout/eyJ.abc"));
    expect(await t.go()).toEqual({ kind: "redirecting" });
    expect(t.checkout).toHaveBeenCalledWith(INV);
    expect(t.navigate).toHaveBeenCalledWith(
      "http://localhost:8003/checkout/eyJ.abc",
    );
  });

  it.each([
    "javascript:alert(1)",
    "data:text/html,hi",
    "/checkout/relative",
    "ftp://pay.example.test/x",
    "not a url",
  ])(
    "never follows a checkout_url that is not absolute http(s): %s",
    async (url) => {
      const t = run(checkoutOk(url));
      expect(await t.go()).toEqual({ kind: "badCheckoutUrl" });
      expect(t.navigate).not.toHaveBeenCalled();
    },
  );

  it.each<[string, Error, PaymentFailure]>([
    [
      "409 PAID",
      problem(409, { invoice_status: "PAID" }),
      { kind: "invoicePaid" },
    ],
    [
      "409 VOID",
      problem(409, { invoice_status: "VOID" }),
      { kind: "invoiceVoid" },
    ],
    [
      "409 REFUNDED",
      problem(409, { invoice_status: "REFUNDED" }),
      { kind: "invoiceRefunded" },
    ],
    ["403", problem(403), { kind: "forbidden" }],
    ["404", problem(404), { kind: "notFound" }],
    ["502", problem(502), { kind: "providerDown" }],
    ["504", problem(504), { kind: "providerDown" }],
    [
      "429",
      problem(429, {}, 30),
      { kind: "rateLimited", retryAfterSeconds: 30 },
    ],
    ["401", problem(401), { kind: "signIn" }],
    ["session expired", new SessionExpiredError(), { kind: "signIn" }],
    [
      "offline",
      new ApiNetworkError(new TypeError("fetch failed")),
      { kind: "offline" },
    ],
    [
      "409 without invoice_status",
      problem(409),
      { kind: "failed", title: "Nope", detail: undefined },
    ],
  ])(
    "maps %s to a typed failure and does not navigate",
    async (_name, err, want) => {
      const t = run(err);
      expect(await t.go()).toEqual(want);
      expect(t.navigate).not.toHaveBeenCalled();
    },
  );

  it("uses the mock checkout_url (in-app TEST gateway page) like any other URL", async () => {
    const t = run(checkoutOk("http://localhost:3000/mock-gateway/" + INV));
    expect(await t.go()).toEqual({ kind: "redirecting" });
    expect(t.navigate).toHaveBeenCalledWith(
      "http://localhost:3000/mock-gateway/" + INV,
    );
  });
});

describe("isCheckoutUrl", () => {
  it("accepts http and https only", () => {
    expect(isCheckoutUrl("https://pay.example.test/c/1")).toBe(true);
    expect(isCheckoutUrl("http://localhost:8003/checkout/t")).toBe(true);
    expect(isCheckoutUrl("javascript:void(0)")).toBe(false);
  });
});

describe("paymentFailureText", () => {
  it("says nothing was charged and what to do, in plain words", () => {
    expect(paymentFailureText({ kind: "providerDown" })).toEqual({
      title: "The payment provider is not answering.",
      detail: "Nothing was charged. Try again in a minute.",
    });
    expect(
      paymentFailureText({ kind: "rateLimited", retryAfterSeconds: 12 }).detail,
    ).toBe("Nothing was charged. Wait 12 seconds, then try again.");
    expect(paymentFailureText({ kind: "failed", title: "Odd" }).title).toBe(
      "Odd.",
    );
  });
});
