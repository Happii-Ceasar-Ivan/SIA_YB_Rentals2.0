# F2 session and booking-key API (for screen builders)

Code: `src/api/session/*`, `src/api/reservation-key.ts`, wired in `src/api/index.ts`.
Every call on `api` from `@/api` already sends `Authorization: Bearer <token>` and handles
401 -> refresh once -> retry once. Screens never touch tokens.

## useSession (client components)

```ts
import { useSession } from "@/api/session/useSession";

const { status, user, signIn, signUp, signOut, completeMfaSetup } =
  useSession();
// status: "unknown" (page load, bootstrap running) | "anonymous" | "authenticated"
// user: Me | null
```

- `signIn(body: LoginRequest): Promise<SignInResult>`
  - `{kind: "signedIn", user: Me}`: done.
  - `{kind: "mfaSetupRequired", setupToken, expiresIn}`: staff without an authenticator. No session yet.
    Call `api.enrollMfa(setupToken)` for the QR, then `completeMfaSetup(totp, setupToken)`.
  - Throws `ApiProblem`. 401 with `err.problem.mfa_required === true` means "show the 6-digit field
    and call `signIn({email, password, totp})` again". Any other 401 is the generic "check your email
    and password". 429 has `err.retryAfterSeconds`.
- `signUp(body: SignupRequest): Promise<SignInResult>`: POST /auth/signup, then signs in with the
  same email and password (the signup endpoint itself does not sign in). Errors: 409 email taken,
  422 `problem.errors[]`, 429 `retryAfterSeconds`.
  If the account was created but the follow-up sign-in failed (429, offline), `signUp` throws;
  calling `signUp` again then gets 409, so offer `signIn` instead.
- `completeMfaSetup(totp: string, setupToken: string): Promise<Me>`: starts the session.
- `signOut(): Promise<void>`: POST /auth/logout with X-CSRF-Token, then forgets the token and any
  kept booking key. Memory is cleared even if logout fails (the error is still thrown).

Bootstrap runs once per page load (first `useSession` mount): one POST /auth/refresh if the
`yb_csrf` cookie exists, then GET /me. Wait for `status !== "unknown"` before redirecting a guest.

## Errors from any `api.*` call

- `SessionExpiredError`: the refresh failed, or the retried call got 401 again. The session is
  already cleared (`status` is `"anonymous"`). Send the user to sign in and come back.
- `ApiProblem`: `err.status`, `err.problem` (title, detail, `errors[]` and other extra fields),
  `err.retryAfterSeconds` (from Retry-After, whole seconds; undefined when absent).
  A 401 on a call made while signed out stays an `ApiProblem` (no refresh is tried).
- `ApiNetworkError`: no answer (offline, timeout). `ApiContractError`: the response broke the contract.

## Booking: Idempotency-Key for POST /reservations

```ts
import { api, reserveWithKey } from "@/api";

const created = await reserveWithKey(api, {
  vehicle_id,
  start,
  end,
  return_branch,
});
```

- One key per trip (vehicle, start, end, return branch), stored in sessionStorage. A page refresh
  or a "Try again" after a network error, timeout, 5xx, 429 or `SessionExpiredError` sends the same
  key, so the server replays the first answer and never books twice.
- A changed trip gets a new key. The key is cleared on success, and after 409 or 422 or another
  4xx: that attempt is over, and a key that got 422 "key reused" would fail on every retry.
- Every call times out after 15 s (`REQUEST_TIMEOUT_MS` in `src/api/transport.ts`, body included)
  and then throws `ApiNetworkError`, so a hung POST /reservations keeps its key and "Try again" replays.
- Lower level: `reservationKeyFor(body): string` and `clearReservationKey(): void`.

## Mock and e2e hooks (mock builds only)

- From `src/api/mock`: `mockExpireAccessTokens()` makes every issued access token answer 401 while
  the refresh cookie still works. `mockEndRefreshSession()` makes the next refresh answer 401.
- In the browser, after the first API call: `window.__ybMock.expireAccessTokens()` and
  `window.__ybMock.endRefreshSession()`, for example via Playwright `page.evaluate`.
- The mock checks `X-CSRF-Token` against its simulated `yb_csrf` cookie (403 if they differ), rotates
  both on refresh, and replays POST /reservations per key (422 for the same key with another body).
- Mock state survives full page loads in the same tab (sessionStorage, browser mock builds only, not
  in unit tests): a reload keeps the bookings and the simulated refresh cookie, so the session
  bootstrap signs the user in again, like the real stack. A new tab or Playwright context starts fresh.
  When you add a field to `MockState`, bump the storage key `yb.mock.state.v1` (`src/api/mock/state.ts`),
  or an open dev tab restores the old JSON without the field.
- Payment hooks (same object): `signInAs(userId)`, `createHold(userId, {vehicle_id, start, end})`,
  `expireHold(reservationId)`, `setConfirmDelay(ms | null)` (null = the payment never confirms),
  `confirmNow()`, `payInvoice(invoiceId)` (the webhook; follows billing B3), `completeRefunds()`.
- `loseNextReservation(when = "after")`: the next POST /reservations throws like a lost connection
  (`ApiNetworkError`). `"after"`: the server stores the booking first and only the answer is lost;
  `"before"`: the request never arrives. Not persisted. Used by `e2e/review.spec.ts`.

## Payment (step "Pay")

```ts
import { startPayment, paymentFailureText } from "@/components/booking/payment";

const res = await startPayment(invoiceId); // POST /invoices/{id}/checkout, then window.location.assign(checkout_url)
if (res.kind !== "redirecting") show(paymentFailureText(res)); // {title, detail}, plain words
```

- `startPayment(invoiceId, deps?: {client?, navigate?}): Promise<StartPaymentResult>` never throws for
  API errors. `{kind: "redirecting"}` = the page is leaving (keep the Pay button busy). Failures:
  `invoicePaid | invoiceVoid | invoiceRefunded` (409 `invoice_status`), `forbidden` (403), `notFound`
  (404), `providerDown` (502/503/504), `rateLimited` (+`retryAfterSeconds`), `signIn` (401 or
  `SessionExpiredError`), `offline`, `badCheckoutUrl` (not an absolute http(s) URL: not followed),
  `failed` (+ server `title`/`detail`).
- No iframe: the gateway sends `X-Frame-Options: DENY`. Under mocks `checkout_url` is the in-app TEST
  page `/mock-gateway/<invoiceId>` (route exists only in mock builds), which redirects to
  `/booking/payment-return` like the real gateway.
- `/booking/payment-return?invoice&reservation&status` polls the server and links to `/book/done/[id]`
  once CONFIRMED; `/book/pay/[id]` should call `startPayment` and nothing else for the hand-off.
