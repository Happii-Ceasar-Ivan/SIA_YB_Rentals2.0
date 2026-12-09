# F0-3 Screen flow

Date: 2026-12-04. Sprint F0. Every route of the YB Rental website, who can open it, and which endpoint feeds it.
Sources: SRS §1.3, §3, §4.1, §7 (UC-01..UC-08); endpoint drafts in `docs/website/sprints/backend-sprints.md`; gateway routes live today from the B0 handoff (2026-12-04).

## Rules this map follows

- All API calls go to `/api/v1/*` on the site origin (D-15). In dev, Next.js rewrites them to the gateway on :8080; with `NEXT_PUBLIC_USE_MOCKS=true` they go to the typed mock (`src/api/mock/`).
- The browser never computes prices or decides availability. Every price, total, penalty and "free/booked" comes from an endpoint below.
- Route guards in the browser are only for comfort (send people to the right page). The server enforces every role and branch scope; a 401 sends to `/login?next=…`, a 403 shows the "not allowed" page.
- Errors are RFC 9457 problem+json, shown in plain words (DESIGN.md "Problem notice").
- **Endpoint status:** `LIVE` = routed by the gateway today (B0). `DRAFT` = in the backend sprint drafts, mocked until it lands. `TBD` = no draft exists yet; the screen is planned, the endpoint shape is an assumption logged in `website/frontend/api-assumptions.md`, and no mock is written until the backend drafts it.

## Roles

| Role         | Who                    | Lands on after login                                             |
| ------------ | ---------------------- | ---------------------------------------------------------------- |
| guest        | Anyone not signed in   | —                                                                |
| customer     | Renter                 | `/account/bookings` (or back to the booking step they came from) |
| branch_staff | Desk agent, one branch | `/desk`                                                          |
| fleet_admin  | Fleet / maintenance    | `/fleet-ops/vehicles`                                            |
| owner_admin  | CEO, GM                | `/exec`                                                          |
| it_admin     | IT                     | `/admin/users`                                                   |

Staff and admin roles sign in with TOTP (FR-AUTH-003). The role list and the staff member's branch come from `GET /api/v1/me` (assumption A-03).

## 1. Public marketing pages (taste-skill builds, F1)

| Route       | Who | Shows                                                                                                                                                                                                | Endpoint(s)                                                     | Status | Req         |
| ----------- | --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------ | ----------- |
| `/`         | all | Pylon hero: three classes with daily rate (or "Rate on request"), late-return strip, search panel (branch, pickup, return, Find a car); road side with branch plates; road strip with the three cars | `GET /branches`, `GET /vehicles?class=` (rates per class, A-05) | DRAFT  | FR-WEB-001  |
| `/fleet`    | all | The 3 classes: car drawing, seats, transmission, daily rate, hourly overdue rate                                                                                                                     | `GET /vehicles` (A-05)                                          | DRAFT  | FR-WEB-002  |
| `/branches` | all | 3 branches: address, OSM map, hours, contact                                                                                                                                                         | `GET /branches`                                                 | DRAFT  | FR-WEB-003  |
| `/rates`    | all | Rates, licence rule (BR4), payment methods, cancellation, overdue hour ladder (BR2), cross-branch fee (BR8)                                                                                          | rate card: TBD (A-06)                                           | TBD    | FR-WEB-004  |
| `/faq`      | all | Questions and answers                                                                                                                                                                                | static                                                          | —      | FR-WEB-005  |
| `/privacy`  | all | Privacy notice (RA 10173)                                                                                                                                                                            | static                                                          | —      | FR-WEB-005  |
| `/offline`  | all | PWA offline fallback                                                                                                                                                                                 | static                                                          | —      | FR-WEB-006  |
| `/terms`    | all | Rental terms the signup consent points to                                                                                                                                                            | static (text from the team)                                     | —      | FR-AUTH-001 |

## 2. Search and booking (impeccable builds, F2) — UC-01

The four steps in the margin column (DESIGN.md): **Car** (search, results, detail), **You** (sign in or up, licence), **Reserve**, **Pay**.

| Route                                       | Step    | Who              | Shows / does                                                                                                                                                             | Endpoint(s)                                                                                                | Status                               | Req                     |
| ------------------------------------------- | ------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- | ------------------------------------ | ----------------------- |
| `/search?branch&class&start&end`            | Car     | all              | Search form + results board: plate, class, branch, Free/Booked, price for the dates                                                                                      | `GET /vehicles/availability?branch&vehicle_class&start&end`                                                | LIVE (B0, POC contract)              | FR-BOOK-001             |
| `/cars/[vehicleId]?start&end&return_branch` | Car     | all              | Vehicle detail + server quote (lines + total), return-branch choice; the total lights up when the quote arrives                                                          | `GET /vehicles?…` (A-07), `POST /quotes`                                                                   | DRAFT                                | FR-BOOK-003             |
| `/login?next=`                              | You     | guest            | Sign in (TOTP field appears for staff when the server asks, A-04)                                                                                                        | `POST /auth/login`, `POST /auth/refresh`                                                                   | DRAFT                                | FR-AUTH-002/003         |
| `/signup?next=`                             | You     | guest            | Name, email, mobile, password, privacy consent                                                                                                                           | `POST /auth/signup`, then `POST /auth/login`                                                               | DRAFT                                | FR-AUTH-001             |
| `/book/licence`                             | You     | customer         | Licence upload (only if `/me` says no VERIFIED or PENDING licence)                                                                                                       | `POST /uploads/presigned-url`, `PUT {url}` (MinIO), `POST /licences`                                       | DRAFT                                | FR-AUTH-004             |
| `/book/review`                              | Reserve | customer         | Fresh quote, Reserve (Idempotency-Key kept in session storage so a retry reuses it); 409 shows "someone just booked this car" + the next free vehicles; 422 lists fields | `POST /quotes`, `POST /reservations` (Idempotency-Key), `GET /vehicles/availability` (alternatives on 409) | LIVE (reservations) / DRAFT (quotes) | FR-BOOK-002/003, BR1    |
| `/book/pay/[reservationId]`                 | Pay     | customer (owner) | Invoice lines and total, hold-time countdown from the server (A-09), Pay → gateway checkout                                                                              | `GET /reservations/{id}`, `GET /invoices/{id}`, `POST /invoices/{id}/checkout`                             | LIVE / LIVE / DRAFT                  | FR-PAY-001, FR-BOOK-007 |
| `/book/done/[reservationId]`                | Pay     | customer (owner) | Return page from the gateway: polls until CONFIRMED (never trusts the redirect), then "Booked" with pickup details                                                       | `GET /reservations/{id}` (poll)                                                                            | LIVE                                 | FR-PAY-003, BR5         |

Flow: `/` or `/search` → `/cars/[id]` → (not signed in) `/login` or `/signup` → (no licence) `/book/licence` → `/book/review` → `/book/pay/[id]` → gateway → `/book/done/[id]`. Booking state (search params, chosen vehicle, Idempotency-Key) survives a refresh (F2 done-when).

**Step count (NFR-UX-001, under 3 minutes).** A returning customer with a licence on file: search → detail → review → pay = 4 pages + the gateway. A first-time customer: search → detail → sign up → licence upload → review → pay = 6 pages + the gateway, with an image upload. The licence upload is the slowest part. FR-RENT-001 only requires a VERIFIED licence at release (the desk), so the upload could move after payment ("Add your licence before pickup"); UC-01 lists it before reserve. **Open question for the user/team (F2):** keep UC-01's order, or let a first-time renter skip the upload until after payment? Also planned to save time: the quote total is shown on each results row (`/search`), so `/cars/[id]` is optional for someone who already knows the class.

**States every booking page handles** (F2/F3 build them, the mock supports them):

| State                                      | Where                          | What the renter sees                                                                                                                                                                  |
| ------------------------------------------ | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No results                                 | `/search`                      | "No free cars for these dates at {branch}." Try other dates or another branch; the search stays filled in.                                                                            |
| Car taken (409)                            | `/book/review`                 | "Someone just booked this car." + the next free cars of the same class                                                                                                                |
| Validation (422)                           | any form                       | Field messages from `errors[]` under each field                                                                                                                                       |
| Hold expired                               | `/book/pay/[id]`               | "Your hold ended at {time}. The car may still be free." + search again with the same dates (A-09)                                                                                     |
| Payment cancelled or failed at the gateway | `/book/done/[id]`              | Status stays PENDING_PAYMENT: "Payment did not go through. Nothing was charged." + Pay again (until the hold ends)                                                                    |
| Confirmation slow                          | `/book/done/[id]`              | Polls for up to 60 s, then "We are still waiting for the payment provider. We'll email you when it's confirmed." + link to My bookings. Never shows CONFIRMED before the server does. |
| Session expired mid-booking                | any "You"/"Reserve"/"Pay" step | Sign-in prompt; after sign-in, back to the same step with the same state and Idempotency-Key                                                                                          |
| Offline / network loss                     | reserve, pay                   | "You're offline. Your booking was not sent twice." Retry reuses the same Idempotency-Key                                                                                              |

## 3. Customer account (impeccable builds, F3) — UC-01, UC-06

| Route                           | Who                                    | Shows / does                                                                                            | Endpoint(s)                                                                                                        | Status                      | Req                    |
| ------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------- | ---------------------- |
| `/reset-password`               | guest                                  | Ask for a reset link                                                                                    | `POST /auth/password-reset/request`                                                                                | DRAFT                       | FR-AUTH-002            |
| `/reset-password/confirm?token` | guest                                  | Set a new password                                                                                      | `POST /auth/password-reset/confirm`                                                                                | DRAFT                       | FR-AUTH-002            |
| `/account`                      | customer                               | Profile + licence status                                                                                | `GET /me`                                                                                                          | DRAFT                       | FR-AUTH-001/004        |
| `/account/licence`              | customer                               | Upload or replace licence; status VERIFIED / REJECTED with reason                                       | `POST /uploads/presigned-url`, `POST /licences`, `GET /me`                                                         | DRAFT                       | FR-AUTH-004            |
| `/account/bookings`             | customer                               | Upcoming / active / past with status; overdue bookings flagged with the running penalty from the server | `GET /reservations?mine=true`                                                                                      | DRAFT                       | FR-BOOK-004, UC-04     |
| `/account/bookings/[id]`        | customer (owner only; server enforces) | Detail, invoice, Cancel (409 if ACTIVE/COMPLETED), Extend (new end; availability + extra payment)       | `GET /reservations/{id}`, `GET /invoices/{id}`, `POST /reservations/{id}/cancel`, `POST /reservations/{id}/extend` | LIVE / LIVE / DRAFT / DRAFT | FR-BOOK-005/006, UC-06 |
| (action) Log out                | any signed-in                          | Clears in-memory token and state                                                                        | `POST /auth/logout`                                                                                                | DRAFT                       | FR-AUTH-002            |

## 4. Branch desk (impeccable builds, F4) — UC-02, UC-03, UC-04

| Route                      | Who                       | Shows / does                                                                                                           | Endpoint(s)                                                                                        | Status      | Req                                        |
| -------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------ |
| `/desk`                    | branch_staff (own branch) | Today: pickups (with the three checks), returns, overdue list                                                          | `GET /branches/{id}/today`                                                                         | DRAFT       | FR-RENT-004, UC-04                         |
| `/desk/release/[rentalId]` | branch_staff              | Release checklist: licence verified, paid, pickup photos; Release disabled until all three; server 422 list shown      | `POST /uploads/presigned-url` (photos), `POST /rentals/{id}/release` (Idempotency-Key)             | DRAFT       | FR-RENT-001, UC-02                         |
| `/desk/return/[rentalId]`  | branch_staff              | Odometer, fuel, photos, optional damage (photos, notes, severity); server penalty and final invoice shown after submit | `POST /uploads/presigned-url`, `POST /rentals/{id}/return` (Idempotency-Key), `GET /invoices/{id}` | DRAFT       | FR-RENT-002, FR-DMG-001, FR-PAY-004, UC-03 |
| `/desk/licences`           | branch_staff              | Licence verification queue: image, number, expiry; Verify / Reject with reason                                         | list: TBD (A-10); `POST /licences/{id}/verify`                                                     | TBD / DRAFT | FR-AUTH-005                                |
| `/desk/find`               | branch_staff              | Find a booking by reference, customer name or plate (own branch)                                                       | TBD (A-37)                                                                                         | TBD         | FR-RENT-004                                |

Desk cases still to decide with the team (not in the SRS yet, so no route): walk-in booking at the desk, a no-show (customer never picks up), and a return at another branch (BR8 fee shown on `/desk/return` from the server). Listed in the F0 handoff.

## 5. Fleet operations (impeccable builds, F5) — UC-05

Status values: BUILT (mock) = screen built and tested against the mock only; the real stack was not run. All fleet routes are `fleet_admin` only (the shell sends other staff to `/staff`). `/fleet-ops` has no page of its own; the fleet_admin nav starts at `/fleet-ops/vehicles`.

| Route                                  | Who         | Shows / does                                                                               | Endpoint(s)                                         | Status        | Req                      |
| -------------------------------------- | ----------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------- | ------------- | ------------------------ |
| `/fleet-ops/vehicles`                  | fleet_admin | Vehicles list (all branches): plate, class, branch, status, odometer; filters              | `GET /vehicles`                                     | BUILT (mock)  | FR-FLEET-001             |
| `/fleet-ops/vehicles/new`              | fleet_admin | Create vehicle (a repeated plate shows the server 409)                                     | `POST /vehicles` (A-11)                             | BUILT (mock)  | FR-FLEET-002             |
| `/fleet-ops/vehicles/[id]`             | fleet_admin | Edit odometer, move branch (confirm), retire (confirm; server 409/422 shown; no un-retire) | `GET /vehicles` (row, A-48), `PATCH /vehicles/{id}` | BUILT (mock)  | FR-FLEET-002             |
| `/fleet-ops/pms`                       | fleet_admin | PMS board: OK / WARNING (28,000 km) / DUE (30,000 km, blocked)                             | per vehicle `GET /vehicles/{id}/maintenance`        | BUILT (mock)  | FR-MAINT-001, UC-05      |
| `/fleet-ops/vehicles/[id]/maintenance` | fleet_admin | History + record a completed PMS (vehicle back to AVAILABLE)                               | `GET` / `POST /vehicles/{id}/maintenance`           | BUILT (mock)  | FR-MAINT-002, UC-05      |
| `/fleet-ops/damage`                    | fleet_admin | "Not available yet" page, no API call. List waits for B7 `GET /damage-reports` (A-47)      | none                                                | DEFERRED (B7) | FR-DMG-001, FR-NOTIF-002 |

## 6. Executive (impeccable + dataviz, F5) — UC-07

Owner screens beyond the dashboard were not built in F5: the owner has no fleet screen, rates are read-only for it_admin at `/admin/rates`, and the spec also lets owner_admin read the audit log but no owner audit screen exists (the audit route is `/admin/audit`, it_admin).

| Route                 | Who         | Shows / does                                                                                                                        | Endpoint(s)                                                                      | Status       | Req                   |
| --------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------ | --------------------- |
| `/exec`               | owner_admin | Dashboard: utilisation vs the server's target band, revenue, bookings, overdue count, fleet status; CSV export (bookings, payments) | `GET /reports/dashboard`, `GET /reports/fleet-status`, `GET /reports/export.csv` | BUILT (mock) | FR-RPT-001/002, UC-07 |
| `/exec/rates`         | owner_admin | Not built. Rates are read-only at `/admin/rates` (it_admin); owner rate edit (`PUT /rates`) not built                               | `PUT /rates` (B7)                                                                | NOT BUILT    | FR-ADM-003            |
| `/exec/bookings/[id]` | owner_admin | Not built (fee waiver)                                                                                                              | `POST /invoices/{id}/waivers`                                                    | NOT BUILT    | FR-PAY-005            |
| `/exec/audit`         | owner_admin | Not built; the audit log is at `/admin/audit` (it_admin)                                                                            | `GET /admin/audit`                                                               | NOT BUILT    | FR-ADM-002            |

## 7. IT admin (impeccable builds, F5) — UC-08

All routes are `it_admin` only. `/admin` redirects to `/admin/users`.

| Route          | Who      | Shows / does                                                                                               | Endpoint(s)                                                                                                | Status       | Req               |
| -------------- | -------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------ | ----------------- |
| `/admin/users` | it_admin | Staff list, create, role/branch change, disable, send password/TOTP reset link (side panel, confirm steps) | `GET/POST /admin/users`, `PATCH /admin/users/{id}`, `POST /admin/users/{id}/reset-password`, `/reset-totp` | BUILT (mock) | FR-ADM-001, UC-08 |
| `/admin/audit` | it_admin | Audit log with filters (service, actor, action prefix, entity, dates) and paging                           | `GET /admin/audit`                                                                                         | BUILT (mock) | FR-ADM-002        |
| `/admin/dlq`   | it_admin | Dead-letter queues, messages, replay (confirm; shows the server answer)                                    | `GET /admin/dlq`, `GET /admin/dlq/{queue}/messages`, `POST /admin/dlq/{queue}/replay`                      | BUILT (mock) | FR-NOTIF-003      |
| `/admin/rates` | it_admin | Rate cards and drop-off matrix, read only                                                                  | `GET /rates`                                                                                               | BUILT (mock) | FR-ADM-003 (read) |

## 8. Shared

| Route               | Who                   | Shows                                                                               |
| ------------------- | --------------------- | ----------------------------------------------------------------------------------- |
| `/not-allowed`      | any                   | 403: "This page is for another role." + link to your home                           |
| `not-found`         | any                   | 404 with a link to search                                                           |
| `error`             | any                   | Unexpected error with the request id from the problem+json (`instance` or trace id) |
| `/account/security` | staff and admin roles | TOTP set-up (QR) and recovery codes (endpoint TBD, A-38)                            |
| `/account/privacy`  | customer              | RA 10173 requests: download my data, delete my account (endpoint TBD, A-39)         |

## Use case coverage

| UC                           | Routes                                                                                                                        |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| UC-01 Book and pay online    | `/`, `/search`, `/cars/[id]`, `/login`, `/signup`, `/book/licence`, `/book/review`, `/book/pay/[id]`, `/book/done/[id]`       |
| UC-02 Release at the desk    | `/desk`, `/desk/release/[rentalId]`, `/desk/licences`                                                                         |
| UC-03 Return                 | `/desk`, `/desk/return/[rentalId]`                                                                                            |
| UC-04 Overdue (system)       | Shown on `/desk` (overdue list), `/account/bookings` and `/account/bookings/[id]` (status + server penalty); email is backend |
| UC-05 Maintenance due        | `/fleet-ops/pms`, `/fleet-ops/vehicles/[id]/maintenance` (BUILT, mock); DUE vehicles disappear from `/search` (server)        |
| UC-06 Cancel / extend        | `/account/bookings/[id]`                                                                                                      |
| UC-07 Executive dashboard    | `/exec` (BUILT, mock; `/exec/rates`, `/exec/audit` not built)                                                                 |
| UC-08 Manage users and roles | `/admin/users` (BUILT, mock; edits happen in a side panel, no `[id]` page)                                                    |

## Assumptions referenced above

Recorded in full in `website/frontend/api-assumptions.md` (A-01..A-17).
