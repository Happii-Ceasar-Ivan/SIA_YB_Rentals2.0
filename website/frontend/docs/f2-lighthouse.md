# F2 Lighthouse (booking screens)

Date: 2026-12-06. Lighthouse 13.7.0 (Node API, not added to package.json), prod build (`npm run build` + `next start -p 3100`), mocks on, Playwright Chromium 1255 (headless). Target: accessibility >= 95. Every audited page ended on its own screen (checked by the final URL and the page h1, never the sign-in page).

## How it was run

- Script (git-ignored): `.cache/f2/lh.mjs`. It drives the Chromium page with puppeteer-core, sets the mock session in that tab through `window.__ybMock` (sessionStorage: `signInAs("u-cust-2")`, `createHold`, and `payInvoice` + `confirmNow` for the paid booking), then hands the same page to Lighthouse with `disableStorageReset: true`. Lighthouse reloads the URL in that tab, so the session bootstrap signs the customer in again, like a real refresh.
- Customer `u-cust-2` has no licence, so `/book/licence` shows the Upload now / Later choice and `/book/review` shows the licence reminder.
- Mobile = Lighthouse default (mobile emulation, simulated 4x CPU and slow 4G). Desktop = Lighthouse desktop preset.
- Raw reports: `.cache/f2/out2/*.json`.

## Mobile

| Page                    | A11y | Best pr. | Perf | LCP   | TBT    | CLS   |
| ----------------------- | ---- | -------- | ---- | ----- | ------ | ----- |
| /search                 | 100  | 100      | 100  | 0.7 s | 0 ms   | 0     |
| /cars/[id]              | 100  | 100      | 81   | 0.8 s | 800 ms | 0     |
| /login                  | 100  | 100      | 89   | 0.8 s | 450 ms | 0     |
| /signup                 | 100  | 100      | 84   | 0.6 s | 640 ms | 0     |
| /book/licence           | 100  | 100      | 95   | 1.2 s | 260 ms | 0.007 |
| /book/review            | 100  | 100      | 84   | 1.6 s | 520 ms | 0.098 |
| /book/pay/[id]          | 100  | 100      | 92   | 0.9 s | 340 ms | 0     |
| /book/done/[id]         | 100  | 100      | 80   | 0.6 s | 430 ms | 0.192 |
| /booking/payment-return | 100  | 100      | 94   | 0.6 s | 300 ms | 0.004 |

## Desktop

| Page                    | A11y | Best pr. | Perf | LCP   | TBT   | CLS   |
| ----------------------- | ---- | -------- | ---- | ----- | ----- | ----- |
| /search                 | 100  | 100      | 100  | 0.2 s | 10 ms | 0.026 |
| /cars/[id]              | 100  | 100      | 100  | 0.2 s | 10 ms | 0.001 |
| /login                  | 100  | 100      | 100  | 0.2 s | 20 ms | 0     |
| /signup                 | 100  | 100      | 100  | 0.2 s | 20 ms | 0     |
| /book/licence           | 100  | 100      | 100  | 0.2 s | 10 ms | 0     |
| /book/review            | 100  | 100      | 100  | 0.4 s | 50 ms | 0.011 |
| /book/pay/[id]          | 100  | 100      | 100  | 0.2 s | 50 ms | 0.049 |
| /book/done/[id]         | 100  | 100      | 100  | 0.2 s | 20 ms | 0.03  |
| /booking/payment-return | 100  | 100      | 100  | 0.2 s | 40 ms | 0.001 |

## Extra accessibility snapshots (mobile, accessibility only)

Lighthouse snapshot mode on states a plain page load does not reach (no performance numbers):

| State                                                                                                                                                         | A11y                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| /signup after an empty submit (field errors)                                                                                                                  | 100                           |
| /login after a wrong password (problem notice)                                                                                                                | 100                           |
| /book/licence, Upload now form after an empty submit (field errors)                                                                                           | 100                           |
| /book/review after 409 "Someone just booked this car" (with the free-cars list)                                                                               | 100 (96 before the fix below) |
| /book/pay hold ended; /booking/payment-return failed, checking and bad link; /book/done unpaid; /book/pay not found; /cars missing dates; /search empty state | 100 each                      |

Some of these were reached by URL plus a short wait. The payment-return "hold expired" attempt showed the "checking" screen, not the refund text, so the refund text itself was not audited.

## Fixed

- **color-contrast on the 409 notice** (/book/review, "PHP 1,500 a day" beside each free car): `.vd-fine` used the on-dark grey (#b9bfc6) on the light problem notice. Now `.problem .vd-fine` uses `--problem-ink` (`src/components/booking/vehicle.css`). Only the snapshot of that state found it; the page-load audits were already 100.

## Not fixed / open

- Performance was not the target and is noisy on this machine. Between two full runs mobile perf moved (/cars/[id] 96 then 81, /book/done 82 then 80). Mobile CLS above 0.1 appeared on /book/done (0.19 in the last run, 0 in the first), /book/pay (0.25 in the first run, 0 in the last) and /book/review (0.065 then 0.098). Cause not investigated here (no redesign in this package).
- Lighthouse covers the axe rules only. Not covered: a screen-reader walk-through, a keyboard pass of the date picker on a real device, 200% zoom.
