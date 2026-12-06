import {
  api,
  ApiNetworkError,
  ApiProblem,
  SessionExpiredError,
  type ApiClient,
} from "@/api";

// Step "Pay": hand the browser to the payment gateway (F2, high risk).
// POST /invoices/{id}/checkout asks billing for a checkout session; the amount comes from
// billing's database and nothing is sent in the body. The whole page then navigates to
// checkout_url: the gateway sends X-Frame-Options DENY, so never an iframe. After paying
// or cancelling, the gateway redirects to /booking/payment-return (see
// usePaymentConfirmation). Under mocks, checkout_url is the in-app TEST page
// /mock-gateway/[token], so this file has no mock branch.

/** Why the hand-off to the gateway did not happen. Nothing was charged in any of these. */
export type PaymentFailure =
  /** 409 invoice_status PAID: already paid. */
  | { kind: "invoicePaid" }
  /** 409 invoice_status VOID: the hold ended or the booking was cancelled. */
  | { kind: "invoiceVoid" }
  /** 409 invoice_status REFUNDED. */
  | { kind: "invoiceRefunded" }
  /** 403: signed in, but not as a customer (staff cannot pay). */
  | { kind: "forbidden" }
  /** 404: no such invoice, or not this customer's. */
  | { kind: "notFound" }
  /** 502 / 503 / 504: the payment provider or billing is not answering. */
  | { kind: "providerDown" }
  /** 429: wait `retryAfterSeconds` (from Retry-After; may be undefined). */
  | { kind: "rateLimited"; retryAfterSeconds?: number }
  /** 401 or SessionExpiredError: send the user to sign in, then back. */
  | { kind: "signIn" }
  /** No answer (offline, timeout). */
  | { kind: "offline" }
  /** The server's checkout_url is not an absolute http(s) URL: not followed. */
  | { kind: "badCheckoutUrl" }
  /** Anything else; `title`/`detail` are the server's problem+json when there was one. */
  | { kind: "failed"; title?: string; detail?: string };

export type StartPaymentResult = { kind: "redirecting" } | PaymentFailure;

export interface PaymentDeps {
  client?: Pick<ApiClient, "checkout">;
  /** Full-page navigation. Default: window.location.assign. */
  navigate?: (url: string) => void;
}

/** Only an absolute http(s) URL is followed (never javascript:, data: or a relative path). */
export function isCheckoutUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

function failureOf(err: unknown): PaymentFailure {
  if (err instanceof SessionExpiredError) return { kind: "signIn" };
  if (err instanceof ApiNetworkError) return { kind: "offline" };
  if (err instanceof ApiProblem) {
    const p = err.problem;
    switch (err.status) {
      case 401:
        return { kind: "signIn" };
      case 403:
        return { kind: "forbidden" };
      case 404:
        return { kind: "notFound" };
      case 409:
        if (p.invoice_status === "PAID") return { kind: "invoicePaid" };
        if (p.invoice_status === "VOID") return { kind: "invoiceVoid" };
        if (p.invoice_status === "REFUNDED") return { kind: "invoiceRefunded" };
        break;
      case 429:
        return {
          kind: "rateLimited",
          retryAfterSeconds: err.retryAfterSeconds,
        };
      case 502:
      case 503:
      case 504:
        return { kind: "providerDown" };
    }
    return { kind: "failed", title: p.title, detail: p.detail || undefined };
  }
  return { kind: "failed" };
}

/**
 * Starts paying `invoiceId`: POST /invoices/{id}/checkout, then a full-page navigation
 * to checkout_url. Resolves `{kind: "redirecting"}` once the navigation has started
 * (keep the Pay button busy: the page is about to unload), or a PaymentFailure. Never
 * throws for API errors. Show a failure with `paymentFailureText`.
 */
export async function startPayment(
  invoiceId: string,
  {
    client = api,
    navigate = (url) => window.location.assign(url),
  }: PaymentDeps = {},
): Promise<StartPaymentResult> {
  let url: string;
  try {
    url = (await client.checkout(invoiceId)).checkout_url;
  } catch (err) {
    return failureOf(err);
  }
  if (!isCheckoutUrl(url)) return { kind: "badCheckoutUrl" };
  navigate(url);
  return { kind: "redirecting" };
}

/** Plain-words copy for a failure (Problem notice: what happened, then what to do). */
export function paymentFailureText(f: PaymentFailure): {
  title: string;
  detail: string;
} {
  switch (f.kind) {
    case "invoicePaid":
      return {
        title: "This booking is already paid.",
        detail:
          "Nothing more to pay. Check your bookings for the confirmation.",
      };
    case "invoiceVoid":
      return {
        title: "This hold has ended, so it can't be paid.",
        detail:
          "Nothing was charged. The car may still be free: search again with the same dates.",
      };
    case "invoiceRefunded":
      return {
        title: "This booking's payment was refunded.",
        detail: "It can't be paid again. Check your bookings for details.",
      };
    case "forbidden":
      return {
        title: "This account can't pay for bookings.",
        detail: "Sign in with the customer account that made the booking.",
      };
    case "notFound":
      return {
        title: "We couldn't find this invoice.",
        detail: "Check your bookings, or search for a car again.",
      };
    case "providerDown":
      return {
        title: "The payment provider is not answering.",
        detail: "Nothing was charged. Try again in a minute.",
      };
    case "rateLimited":
      return {
        title: "Too many tries in a short time.",
        detail:
          f.retryAfterSeconds !== undefined
            ? `Nothing was charged. Wait ${f.retryAfterSeconds} seconds, then try again.`
            : "Nothing was charged. Wait a minute, then try again.",
      };
    case "signIn":
      return {
        title: "Your session has ended.",
        detail:
          "Sign in again to pay. Your booking is kept until its hold ends.",
      };
    case "offline":
      return {
        title: "You're offline, or we can't reach the server.",
        detail: "Nothing was charged. Check your connection, then try again.",
      };
    case "badCheckoutUrl":
      return {
        title: "The payment page address looks wrong, so we did not open it.",
        detail:
          "Nothing was charged. Try again; if it keeps happening, call the branch.",
      };
    case "failed":
      return {
        title: f.title
          ? `${f.title}.`.replace(/\.\.$/, ".")
          : "Payment could not start.",
        detail: f.detail ?? "Nothing was charged. Try again in a moment.",
      };
  }
}
