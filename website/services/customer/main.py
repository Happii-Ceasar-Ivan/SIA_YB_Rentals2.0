"""Customer service (port 8005): sign-up, login, sessions, MFA, profile, licences.

FR-AUTH-001..006, D-03, D-08, D-17. Reached only through the gateway, which verifies
access JWTs and sets X-User-Id / X-User-Role / X-User-Branch (shared.authz) and
X-Client-IP. Never logs passwords, tokens, TOTP secrets, licence numbers or images.

Sessions: the access JWT is returned in the body; the refresh token travels only in
the `yb_refresh` cookie (httpOnly, Secure, SameSite=Strict, Path=/api/v1/auth).
Refresh rotates the token; presenting an already-used token revokes its whole
family (the session). Refresh and logout also need the CSRF double-submit token:
header X-CSRF-Token must equal the `yb_csrf` cookie.
"""
import asyncio
import hmac
import json
import logging
import os
import secrets
import uuid
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta, timezone
from typing import Literal

import asyncpg
import httpx
import redis.asyncio as aioredis
from fastapi import BackgroundTasks, Depends, FastAPI, Query, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, EmailStr, Field
from redis.exceptions import RedisError

from customer.export_gather import ExportUnavailable, gather_export
from customer import crypto, mailer, mfa, ratelimit, tokens, uploads
from customer.purge import run_purge
from customer.user_rules import admin_change_allowed
from shared.internal_guard import InternalKeyMiddleware
from shared.internal_key import key_from_env
from shared.authz import STAFF, BadIdentity, Identity, identity
from shared.audit_read import AuditQuery, read_audit
from shared.common import create_pool, problem
from shared.desk_lookup import like_escape
from shared import privacy, token_version
from shared.events import EventBus
from shared.logging import TraceLogMiddleware, get_trace_id, outgoing_headers, setup_logging
from shared.outbox import OutboxRelay, enqueue
from shared.purge import PurgeLoop

setup_logging("customer")
log = logging.getLogger("customer")

PRIVACY_NOTICE_VERSION = "2026-12-01"
CONSENT_PURPOSE = "account_and_rental_processing"
RESET_TTL = timedelta(minutes=30)
SETUP_TTL = timedelta(hours=24)      # B6-6 (Q4): a new staff member's link
REFRESH_COOKIE, CSRF_COOKIE = "yb_refresh", "yb_csrf"
REFRESH_PATH = "/api/v1/auth"
SITE_ORIGIN = os.environ["SITE_ORIGIN"].rstrip("/")
MOBILE_RE = r"^(\+639|09)\d{9}$"

state: dict = {}


# ---- models --------------------------------------------------------------------
class SignupIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=12, max_length=128)
    name: str = Field(min_length=1, max_length=100)
    mobile: str = Field(pattern=MOBILE_RE)
    address: str | None = Field(default=None, max_length=300)
    consent: bool


class LoginIn(BaseModel):
    email: str = Field(max_length=254)
    password: str = Field(max_length=128)
    totp: str | None = Field(default=None, max_length=6)


class ResetRequestIn(BaseModel):
    email: str = Field(max_length=254)


class ResetConfirmIn(BaseModel):
    token: str = Field(min_length=20, max_length=100)
    new_password: str = Field(min_length=12, max_length=128)


class TotpIn(BaseModel):
    totp: str = Field(min_length=6, max_length=6, pattern=r"^\d{6}$")


class PresignIn(BaseModel):
    kind: Literal["licence"]
    content_type: str = Field(max_length=100)


class LicenceIn(BaseModel):
    number: str = Field(pattern=r"^[A-Za-z0-9-]{5,20}$")
    expiry: date
    image_key: str = Field(min_length=1, max_length=200)
    branch: Literal["QC", "MKT", "NAIA"] | None = None     # B6-9: pickup branch of the booking in progress


StaffRole = Literal["branch_staff", "fleet_admin", "owner_admin", "it_admin"]
BranchCode = Literal["QC", "MKT", "NAIA"]


class StaffUserIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: EmailStr
    name: str = Field(min_length=1, max_length=100)
    role: StaffRole
    branch: BranchCode | None = None


class StaffUserPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: StaffRole | None = None
    branch: BranchCode | None = None
    disabled: bool | None = None


class DeletionRequestIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    password: str = Field(min_length=1, max_length=256)
    confirm: Literal["DELETE"]


class VerifyIn(BaseModel):
    decision: Literal["VERIFIED", "REJECTED"]
    reason: str | None = Field(default=None, max_length=300)


# ---- app -------------------------------------------------------------------------
@asynccontextmanager
async def lifespan(app: FastAPI):
    state["pool"] = await create_pool()
    state["redis"] = aioredis.from_url(os.environ["REDIS_URL"], socket_timeout=2, socket_connect_timeout=2)
    await uploads.init()
    bus = EventBus()
    await bus.connect()
    state["bus"] = bus
    state["relay"] = OutboxRelay(state["pool"], bus, "customer")      # staff-change alerts (B6)
    state["relay"].start()
    republisher = asyncio.create_task(_republisher())
    sweeper = asyncio.create_task(_object_sweeper())
    state["purge"] = PurgeLoop(lambda: run_purge(state["pool"]))      # B7X-3: dry-run unless RETENTION_PURGE_DRY_RUN=false
    state["purge"].start()
    yield
    await state["purge"].stop()
    republisher.cancel()
    sweeper.cancel()
    await asyncio.gather(republisher, sweeper, return_exceptions=True)
    await state["relay"].stop()
    await bus.close()
    await asyncio.gather(*(c.aclose() for c in state.get("peers", {}).values()))
    await state["redis"].aclose()
    await state["pool"].close()


app = FastAPI(title="YB Customer", lifespan=lifespan)
# B6-1b (D-44): X-Internal-Key on every request except /health; added first so the
# access log (outer) records refusals. key_from_env() runs now: no secret, no start.
app.add_middleware(InternalKeyMiddleware, key=key_from_env())
app.add_middleware(TraceLogMiddleware)


@app.exception_handler(RequestValidationError)
async def validation_problem(request: Request, exc: RequestValidationError):
    # Never echo submitted values (passwords, licence numbers) back: field + message only.
    errors = [{"field": ".".join(str(p) for p in e["loc"][1:]), "msg": e["msg"]} for e in exc.errors()]
    return problem(422, "Invalid request", "One or more fields are invalid", errors=errors)


@app.exception_handler(BadIdentity)
async def bad_identity(request: Request, exc: BadIdentity):
    return problem(401, "Unauthorised")


@app.exception_handler(ratelimit.StoreUnavailable)
async def rate_limit_store_down(request: Request, exc: ratelimit.StoreUnavailable):
    return problem(503, "Service unavailable")      # fail closed: no limit check, no request (B6)


@app.get("/health")
async def health():
    return {"status": "ok"}


@app.get("/internal/v1/audit")
async def internal_audit(request: Request, q: AuditQuery = Depends()):
    """B6-5: this service's audit rows for the audit viewer. Service-internal only: any identity -> 403."""
    if not identity(request).internal:
        return problem(403, "Forbidden")
    return await read_audit(state["pool"], "customer", q)


# ---- helpers -----------------------------------------------------------------------
def _ip(request: Request) -> str:
    return request.headers.get("x-client-ip") or (request.client.host if request.client else "unknown")


def _invalid_login() -> JSONResponse:
    return problem(401, "Invalid email or password")


def _rate_limited(retry_after: int = ratelimit.RETRY_AFTER_S) -> JSONResponse:
    resp = problem(429, "Too many attempts", "Try again later")
    resp.headers["Retry-After"] = str(retry_after)
    return resp


def _need(ident: Identity, *roles: str) -> JSONResponse | None:
    """Deny by default: the caller must be authenticated with one of `roles`."""
    if ident.internal:
        return problem(401, "Unauthorised")
    if ident.role not in roles:
        return problem(403, "Forbidden")
    return None


async def _audit(conn, actor: str, action: str, entity: str, entity_id: str, details: dict | None = None) -> int:
    """Append one audit row; returns its id."""
    return await conn.fetchval(
        """INSERT INTO customer.audit_log (actor, action, entity, entity_id, trace_id, details)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb) RETURNING id""",
        actor, action, entity, entity_id, get_trace_id(), json.dumps(details or {}))


PH_TZ = timezone(timedelta(hours=8))


async def _alert_staff_changed(conn, audit_id: int, action: str, actor_id: str, target_id) -> None:
    """B6: queue the alert for the owner_admins in the SAME transaction as the change and its audit row.
    Staff data only (target email, name, role, branch; the actor's name): no link, token, hash or customer data.
    The recipients are chosen by the notification service, never by the request."""
    t = await conn.fetchrow(
        "SELECT u.email, u.role, u.branch, p.full_name FROM customer.users u "
        "LEFT JOIN customer.profiles p ON p.user_id = u.id WHERE u.id = $1", target_id)
    actor_name = await conn.fetchval("SELECT full_name FROM customer.profiles WHERE user_id = $1",
                                     uuid.UUID(actor_id))
    event_id = f"staff-changed:{audit_id}"
    await enqueue(conn, "customer", "customer.staff.changed", {
        "event_id": event_id, "action": action, "actor_id": actor_id, "actor_name": actor_name,
        "target_id": str(target_id), "target_email": t["email"], "target_name": t["full_name"],
        "target_role": t["role"], "target_branch": t["branch"],
        "at": datetime.now(PH_TZ).isoformat(timespec="seconds")}, event_id)


def _csrf_ok(request: Request) -> bool:
    cookie, header = request.cookies.get(CSRF_COOKIE), request.headers.get("x-csrf-token")
    return bool(cookie) and bool(header) and hmac.compare_digest(cookie, header)


def _set_session_cookies(resp: Response, refresh: str) -> None:
    resp.set_cookie(REFRESH_COOKIE, refresh, max_age=tokens.REFRESH_TTL_S, path=REFRESH_PATH,
                    httponly=True, secure=True, samesite="strict")
    resp.set_cookie(CSRF_COOKIE, secrets.token_urlsafe(32), max_age=tokens.REFRESH_TTL_S, path="/",
                    httponly=False, secure=True, samesite="strict")


def _clear_session_cookies(resp: Response) -> None:
    resp.delete_cookie(REFRESH_COOKIE, path=REFRESH_PATH, httponly=True, secure=True, samesite="strict")
    resp.delete_cookie(CSRF_COOKIE, path="/", secure=True, samesite="strict")


async def _new_session(conn, user, family_id: uuid.UUID | None = None) -> JSONResponse | None:
    """Start (or rotate) a session. The refresh token is stored with `user["token_version"]` in ONE statement that
    also takes a FOR SHARE lock on the user row and requires it to be ACTIVE with that same version (B6 review M2).
    A reset/disable that bumped the version first makes the INSERT return nothing -> None (caller answers 401);
    one that comes later waits for this transaction and then revokes the new token too. No read-then-write gap."""
    refresh = tokens.new_refresh_token()
    stored = await conn.fetchval(
        """INSERT INTO customer.refresh_tokens (family_id, user_id, token_hash, expires_at, token_version)
           SELECT $1::uuid, u.id, $3::bytea, now() + make_interval(secs => $4::float8), u.token_version
             FROM customer.users u
            WHERE u.id = $2::uuid AND u.status = 'ACTIVE' AND u.token_version = $5::int
              FOR SHARE OF u
           RETURNING 1""",
        family_id or uuid.uuid4(), user["id"], crypto.sha256(refresh), float(tokens.REFRESH_TTL_S),
        user["token_version"])
    if stored is None:
        return None
    body = {"access_token": tokens.access_token(str(user["id"]), user["role"], user["branch"],
                                                user["token_version"]),
            "token_type": "Bearer", "expires_in": tokens.ACCESS_TTL_S}
    resp = JSONResponse(body)
    _set_session_cookies(resp, refresh)
    return resp


class _SessionRefused(Exception):
    pass


async def _end_sessions(conn, uid) -> tuple[int, str]:
    """B6-6: end every session of an account, inside the caller's transaction. Bumps token_version (old access
    tokens), revokes all refresh tokens, voids open reset/setup links. Returns (new version, role); call
    `_publish_tv` AFTER the commit."""
    row = await conn.fetchrow(
        "UPDATE customer.users SET token_version = token_version + 1, updated_at = now() "
        "WHERE id = $1 RETURNING token_version, role", uid)
    await conn.execute("UPDATE customer.refresh_tokens SET revoked_at = now() "
                       "WHERE user_id = $1 AND revoked_at IS NULL", uid)
    await conn.execute("UPDATE customer.password_resets SET used_at = now() "
                       "WHERE user_id = $1 AND used_at IS NULL", uid)
    return row["token_version"], row["role"]


async def _publish_tv(uid: str, tv: int, role: str) -> bool:
    """Tell the gateway the new version of a STAFF account (3 tries, raise-only write). False = not confirmed:
    the caller answers 503 (the DB change is already committed); a repeat of the call, the start-up pass and the
    60 s republisher write it again. Customers are never looked up by the gateway, so there is nothing to do."""
    if role not in STAFF:
        return True
    if await token_version.publish_with_retry(state["redis"], uid, tv, (RedisError, OSError)):
        return True
    log.error("token version not published for user %s", uid)
    return False


def _cutoff_unconfirmed(repeatable: bool = True) -> JSONResponse:
    again = ("Repeat the request to confirm it." if repeatable
             else "It is confirmed automatically within a minute once the session store is back.")
    return problem(503, "Session cut-off not confirmed",
                   "The change is saved, but the old sessions of this account could not be cut off yet "
                   "(session store unavailable); until then an old access token may work for up to 15 minutes. "
                   + again)


REPUBLISH_EVERY_S = 60
REPUBLISH_WINDOW = "30 minutes"


async def _republish_staff_versions(recent_only: bool) -> int:
    """Write `authz:tv:<id>` again for staff and recently deleted customers whose version is above 0 (all staff at
    start-up, else only those changed in the last 30 minutes). Raise-only, so it is always safe. Returns how many
    were written."""
    where = f"AND updated_at > now() - interval '{REPUBLISH_WINDOW}'" if recent_only else ""
    rows = await state["pool"].fetch(
        "SELECT id, token_version FROM customer.users WHERE token_version > 0 AND (role <> 'customer' OR "
        f"(role = 'customer' AND status = 'DELETED' AND updated_at > now() - interval '{REPUBLISH_WINDOW}')) {where}")
    for r in rows:
        await token_version.publish(state["redis"], str(r["id"]), r["token_version"])
    return len(rows)


async def _republisher() -> None:
    first = True
    while True:
        try:
            await _republish_staff_versions(recent_only=not first)
            first = False
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - keep the loop alive; Redis or DB may be briefly down
            log.error("token version republish failed: %s", type(exc).__name__)
        await asyncio.sleep(REPUBLISH_EVERY_S)


def _bearer(request: Request) -> str | None:
    auth = request.headers.get("authorization", "")
    return auth[7:].strip() if auth[:7].lower() == "bearer " else None


# ---- sign-up / login / sessions (FR-AUTH-001, -002) --------------------------------------
@app.post("/v1/auth/signup", status_code=201)
async def signup(body: SignupIn, request: Request):
    if body.consent is not True:
        return problem(422, "Consent required", "You must accept the privacy notice to sign up",
                       errors=[{"field": "consent", "msg": "must be true"}])
    if not await ratelimit.allow_signup(state["redis"], _ip(request)):
        return _rate_limited(await ratelimit.signup_retry_after(state["redis"], _ip(request)))
    email = body.email.lower()
    pw_hash = await crypto.hash_password(body.password)
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            uid = await conn.fetchval(
                """INSERT INTO customer.users (email, password_hash) VALUES ($1, $2)
                   ON CONFLICT (email) DO NOTHING RETURNING id""", email, pw_hash)
            if uid is None:
                return problem(409, "Email already registered", "Log in or reset your password")
            await conn.execute(
                """INSERT INTO customer.profiles (user_id, full_name, mobile_enc, address_enc, key_id)
                   VALUES ($1, $2, $3, $4, $5)""",
                uid, body.name, crypto.encrypt(body.mobile, f"profiles.mobile:{uid}"),
                crypto.encrypt(body.address, f"profiles.address:{uid}") if body.address else None,
                crypto.KEY_ID)
            await conn.execute(
                """INSERT INTO customer.consents (user_id, purpose, notice_version, granted)
                   VALUES ($1, $2, $3, true)""", uid, CONSENT_PURPOSE, PRIVACY_NOTICE_VERSION)
    return {"user_id": str(uid)}


@app.post("/v1/auth/login")
async def login(body: LoginIn, request: Request):
    ip, email = _ip(request), body.email.strip().lower()
    r = state["redis"]
    if await ratelimit.login_blocked(r, ip, email):
        return _rate_limited()
    pool = state["pool"]
    user = await pool.fetchrow(
        """SELECT id, password_hash, role, branch, status, mfa_enabled, mfa_secret_enc, mfa_key_id,
                  mfa_last_step, token_version FROM customer.users WHERE email = $1""", email)
    ok = await crypto.verify_password(user["password_hash"] if user else None, body.password)
    if not ok or user["status"] != "ACTIVE":
        await ratelimit.record_login_failure(r, ip, email)
        return _invalid_login()

    if user["role"] in STAFF:  # FR-AUTH-003: staff and admin need TOTP
        if not user["mfa_enabled"]:
            return {"mfa_setup_required": True, "setup_token": tokens.mfa_setup_token(str(user["id"])),
                    "expires_in": tokens.MFA_SETUP_TTL_S}
        if not body.totp:
            return problem(401, "MFA code required", "Enter the code from your authenticator app",
                           mfa_required=True)
        secret = crypto.decrypt(user["mfa_secret_enc"], f"users.mfa:{user['id']}", user["mfa_key_id"])
        step = mfa.match_step(secret, body.totp, user["mfa_last_step"])
        if step is None:
            await ratelimit.record_login_failure(r, ip, email)
            return _invalid_login()
        moved = await pool.fetchval(
            """UPDATE customer.users SET mfa_last_step = $2
               WHERE id = $1 AND (mfa_last_step IS NULL OR mfa_last_step < $2) RETURNING id""",
            user["id"], step)
        if moved is None:  # the same code was just used by a concurrent request
            await ratelimit.record_login_failure(r, ip, email)
            return _invalid_login()

    async with pool.acquire() as conn:
        await conn.execute("UPDATE customer.users SET last_login_at = now() WHERE id = $1", user["id"])
        resp = await _new_session(conn, user)
    if resp is None:      # the account was reset or disabled while this login ran: no session
        await ratelimit.record_login_failure(r, ip, email)
        return _invalid_login()
    return resp


@app.post("/v1/auth/refresh")
async def refresh(request: Request):
    if not _csrf_ok(request):
        return problem(403, "CSRF check failed")
    token = request.cookies.get(REFRESH_COOKIE)
    if not token:
        return problem(401, "Unauthorised")
    h = crypto.sha256(token)
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            row = await conn.fetchrow(
                """UPDATE customer.refresh_tokens SET used_at = now()
                   WHERE token_hash = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now()
                   RETURNING family_id, user_id, token_version""", h)
            if row is None:
                old = await conn.fetchrow(
                    "SELECT family_id, user_id, used_at FROM customer.refresh_tokens WHERE token_hash = $1", h)
                if old is not None and old["used_at"] is not None:
                    # Reuse of a rotated token: assume theft, end the whole session.
                    await conn.execute(
                        """UPDATE customer.refresh_tokens SET revoked_at = now()
                           WHERE family_id = $1 AND revoked_at IS NULL""", old["family_id"])
                    await _audit(conn, str(old["user_id"]), "session.refresh_reuse", "session",
                                 str(old["family_id"]))
                resp = problem(401, "Unauthorised")
                _clear_session_cookies(resp)
                return resp
            user = await conn.fetchrow(
                "SELECT id, role, branch, token_version FROM customer.users WHERE id = $1 AND status = 'ACTIVE'",
                row["user_id"])
            # B6 review M2: refused when disabled, or when the token was issued under an older token_version
            # (a reset/role change happened); the family is revoked like a reuse. Generic 401.
            resp = None
            if user is not None and user["token_version"] == row["token_version"]:
                resp = await _new_session(conn, user, row["family_id"])
            if resp is None:
                await conn.execute("UPDATE customer.refresh_tokens SET revoked_at = now() "
                                   "WHERE family_id = $1 AND revoked_at IS NULL", row["family_id"])
                resp = problem(401, "Unauthorised")
                _clear_session_cookies(resp)
            return resp


@app.post("/v1/auth/logout", status_code=204)
async def logout(request: Request):
    if not _csrf_ok(request):
        return problem(403, "CSRF check failed")
    token = request.cookies.get(REFRESH_COOKIE)
    if token:
        await state["pool"].execute(
            """UPDATE customer.refresh_tokens SET revoked_at = now()
               WHERE revoked_at IS NULL AND family_id =
                 (SELECT family_id FROM customer.refresh_tokens WHERE token_hash = $1)""",
            crypto.sha256(token))
    resp = Response(status_code=204)
    _clear_session_cookies(resp)
    return resp


# ---- password reset (FR-AUTH-002) ---------------------------------------------------------
@app.post("/v1/auth/password-reset/request", status_code=202)
async def reset_request(body: ResetRequestIn, request: Request, background: BackgroundTasks):
    if not await ratelimit.allow_reset(state["redis"], _ip(request)):
        return _rate_limited(await ratelimit.reset_retry_after(state["redis"], _ip(request)))
    email = body.email.strip().lower()
    uid = await state["pool"].fetchval(
        "SELECT id FROM customer.users WHERE email = $1 AND status = 'ACTIVE'", email)
    if uid is not None:
        token = secrets.token_urlsafe(32)
        await state["pool"].execute(
            """INSERT INTO customer.password_resets (token_hash, user_id, expires_at)
               VALUES ($1, $2, now() + make_interval(secs => $3))""",
            crypto.sha256(token), uid, RESET_TTL.total_seconds())
        # The token sits in the URL fragment, so it never reaches a server log.
        link = f"{SITE_ORIGIN}/reset-password#token={token}"
        background.add_task(_send_reset, email, link)
    # Same answer whether or not the account exists (no enumeration); mail is sent after.
    return {"accepted": True}


async def _send_reset(email: str, link: str) -> None:
    try:
        await mailer.send(email, "Reset your YB Rental password",
                          f"Use this link within 30 minutes to set a new password:\n\n{link}\n\n"
                          "If you did not ask for this, ignore this email.")
    except Exception as exc:  # noqa: BLE001 - never let mail errors leak to the client
        log.error("reset mail failed: %s", type(exc).__name__)


@app.post("/v1/auth/password-reset/confirm", status_code=204)
async def reset_confirm(body: ResetConfirmIn):
    pw_hash = await crypto.hash_password(body.new_password)
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            # B6-6: a DISABLED account cannot use an old link (status joined in).
            uid = await conn.fetchval(
                """UPDATE customer.password_resets pr SET used_at = now() FROM customer.users u
                   WHERE pr.token_hash = $1 AND pr.used_at IS NULL AND pr.expires_at > now()
                     AND u.id = pr.user_id AND u.status = 'ACTIVE' RETURNING pr.user_id""",
                crypto.sha256(body.token))
            if uid is None:
                return problem(400, "Invalid or expired link", "Ask for a new reset link")
            await conn.execute("UPDATE customer.users SET password_hash = $2, updated_at = now() WHERE id = $1",
                               uid, pw_hash)
            # A reset ends every session of the account (refresh tokens, open links, staff access tokens).
            tv, role = await _end_sessions(conn, uid)
            await _audit(conn, str(uid), "password.reset", "user", str(uid))
    if not await _publish_tv(str(uid), tv, role):
        return _cutoff_unconfirmed(repeatable=False)     # the link is used up: the republisher confirms it
    return Response(status_code=204)


# ---- MFA enrolment (FR-AUTH-003) --------------------------------------------------------------
async def _setup_user(request: Request):
    token = _bearer(request)
    uid = tokens.verify_mfa_setup_token(token) if token else None
    if uid is None:
        return None
    return await state["pool"].fetchrow(
        """SELECT id, email, role, branch, mfa_enabled, mfa_secret_enc, mfa_key_id, mfa_last_step, token_version
           FROM customer.users WHERE id = $1 AND status = 'ACTIVE'""", uuid.UUID(uid))


@app.post("/v1/auth/mfa/enroll")
async def mfa_enroll(request: Request):
    user = await _setup_user(request)
    if user is None or user["role"] not in STAFF:
        return problem(401, "Unauthorised")
    if user["mfa_enabled"]:
        return problem(409, "MFA already enabled")
    secret = mfa.new_secret()
    await state["pool"].execute(
        "UPDATE customer.users SET mfa_secret_enc = $2, mfa_key_id = $3, updated_at = now() WHERE id = $1",
        user["id"], crypto.encrypt(secret, f"users.mfa:{user['id']}"), crypto.KEY_ID)
    # Shown once so the user can add it to an authenticator app; never logged.
    return {"otpauth_uri": mfa.provisioning_uri(secret, user["email"]), "secret": secret}


@app.post("/v1/auth/mfa/confirm")
async def mfa_confirm(body: TotpIn, request: Request):
    user = await _setup_user(request)
    if user is None or user["role"] not in STAFF:
        return problem(401, "Unauthorised")
    if user["mfa_enabled"]:
        return problem(409, "MFA already enabled")
    if user["mfa_secret_enc"] is None:
        return problem(409, "Start MFA enrolment first")
    secret = crypto.decrypt(user["mfa_secret_enc"], f"users.mfa:{user['id']}", user["mfa_key_id"])
    step = mfa.match_step(secret, body.totp, user["mfa_last_step"])
    if step is None:
        return problem(401, "Invalid code")
    async with state["pool"].acquire() as conn:
        try:
            async with conn.transaction():
                done = await conn.fetchval(
                    """UPDATE customer.users SET mfa_enabled = true, mfa_last_step = $2, updated_at = now()
                       WHERE id = $1 AND NOT mfa_enabled AND token_version = $3 RETURNING id""",
                    user["id"], step, user["token_version"])
                if done is None:
                    return problem(409, "MFA already enabled")
                await conn.execute("UPDATE customer.users SET last_login_at = now() WHERE id = $1", user["id"])
                await _audit(conn, str(user["id"]), "mfa.enabled", "user", str(user["id"]))
                resp = await _new_session(conn, user)
                if resp is None:
                    raise _SessionRefused()     # rolls the enrolment back
                return resp
        except _SessionRefused:
            return problem(401, "Unauthorised")


# ---- profile ------------------------------------------------------------------------------
@app.get("/v1/me")
async def me(request: Request):
    ident = identity(request)
    if ident.internal:
        return problem(401, "Unauthorised")
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            if ident.is_customer:
                await conn.execute("SELECT set_config('app.customer_id', $1, true)", ident.user_id)
            row = await conn.fetchrow(
                """SELECT u.id, u.email, u.role, u.branch, u.mfa_enabled,
                          p.full_name, p.mobile_enc, p.address_enc, p.key_id
                   FROM customer.users u LEFT JOIN customer.profiles p ON p.user_id = u.id
                   WHERE u.id = $1 AND u.status = 'ACTIVE'""", uuid.UUID(ident.user_id))
            if row is None:
                return problem(401, "Unauthorised")
            lic = await conn.fetchrow(
                """SELECT id, status, expiry, reason FROM customer.licences WHERE user_id = $1
                   ORDER BY created_at DESC LIMIT 1""", row["id"])
    uid = str(row["id"])
    return {"user_id": uid, "email": row["email"], "role": row["role"], "branch": row["branch"],
            "name": row["full_name"],
            "mobile": crypto.decrypt(row["mobile_enc"], f"profiles.mobile:{uid}", row["key_id"])
            if row["mobile_enc"] else None,
            "address": crypto.decrypt(row["address_enc"], f"profiles.address:{uid}", row["key_id"])
            if row["address_enc"] else None,
            "mfa_enabled": row["mfa_enabled"],
            "licence": {"id": str(lic["id"]), "status": lic["status"], "expiry": lic["expiry"].isoformat(),
                        "reason": lic["reason"]} if lic else None}


# ---- data export (B7-6a, RA 10173) ----------------------------------------------------------------
EXPORT_PEERS = {"booking": "BOOKING_URL", "billing": "BILLING_URL", "rental": "RENTAL_URL",
                "notification": "NOTIFICATION_URL"}
EXPORT_SECTIONS = ("licences", "consents", "reservations", "rentals", "invoices", "emails")
EXPORT_TIMEOUT_S = 3.0


def _peer(name: str) -> httpx.AsyncClient:
    """Lazy client per peer service (created on first export, closed at shutdown)."""
    peers = state.setdefault("peers", {})
    if name not in peers:
        peers[name] = httpx.AsyncClient(base_url=os.environ[EXPORT_PEERS[name]], timeout=EXPORT_TIMEOUT_S)
    return peers[name]


async def _peer_export(name: str, uid: str) -> dict:
    try:
        r = await _peer(name).get(f"/internal/v1/customers/{uid}/privacy-export", headers=outgoing_headers())
        if r.status_code != 200:
            raise ExportUnavailable(name)
        return r.json()
    except (httpx.HTTPError, ValueError) as exc:
        log.error("data export: %s call failed: %s", name, type(exc).__name__)
        raise ExportUnavailable(name) from None


async def _own_export_data(uid: str) -> dict | None:
    """This service's part of the export, read under RLS for this customer. Secrets stay out of the SELECTs."""
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            await conn.execute("SELECT set_config('app.customer_id', $1, true)", uid)
            row = await conn.fetchrow(
                """SELECT u.id, u.email, u.role, u.created_at, u.last_login_at, u.mfa_enabled,
                          p.full_name, p.mobile_enc, p.address_enc, p.key_id
                   FROM customer.users u LEFT JOIN customer.profiles p ON p.user_id = u.id
                   WHERE u.id = $1 AND u.status = 'ACTIVE'""", uuid.UUID(uid))
            if row is None:
                return None
            lics = await conn.fetch(
                """SELECT id, number_enc, key_id, expiry, status, reason, created_at, verified_at
                   FROM customer.licences WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2""",
                row["id"], privacy.FETCH_LIMIT)
            cons = await conn.fetch(
                """SELECT purpose, notice_version, granted, recorded_at FROM customer.consents
                   WHERE user_id = $1 ORDER BY recorded_at DESC, id DESC LIMIT $2""", row["id"], privacy.FETCH_LIMIT)
    lics, lics_cut = privacy.cap(lics)
    cons, cons_cut = privacy.cap(cons)
    return {
        "account": {"id": uid, "email": row["email"], "role": row["role"], "created_at": row["created_at"],
                    "last_login_at": row["last_login_at"], "mfa_enabled": row["mfa_enabled"]},
        "profile": {"full_name": row["full_name"],
                    "mobile": crypto.decrypt(row["mobile_enc"], f"profiles.mobile:{uid}", row["key_id"])
                    if row["mobile_enc"] else None,
                    "address": crypto.decrypt(row["address_enc"], f"profiles.address:{uid}", row["key_id"])
                    if row["address_enc"] else None},
        "licences": [{"id": str(x["id"]),
                      "number_last4": privacy.mask_licence_number(
                          crypto.decrypt(x["number_enc"], f"licences.number:{uid}", x["key_id"])),
                      "expiry": x["expiry"], "status": x["status"], "reason": x["reason"],
                      "created_at": x["created_at"], "verified_at": x["verified_at"], "image_on_file": True}
                     for x in lics],
        "consents": [dict(x) for x in cons],
        "truncated": {"licences": lics_cut, "consents": cons_cut}}


@app.post("/v1/me/data-export")
async def data_export(request: Request):
    """The customer's own personal data as one JSON download. Customers only; 3 per 24 h; any failing peer service
    gives 503 and no data. Excluded: password hash, MFA secret, token hashes, staff ids, audit logs. The licence
    number is masked (last 4) and no image link or key is included. The audit row holds section counts only."""
    ident = identity(request)
    if (denied := _need(ident, "customer")) is not None:
        return denied
    uid = ident.user_id
    if not await ratelimit.allow_export(state["redis"], uid):
        return _rate_limited(await ratelimit.export_retry_after(state["redis"], uid))
    try:
        own, peer_parts = await gather_export(state["redis"], uid, _own_export_data, _peer_export, EXPORT_PEERS)
    except ExportUnavailable:
        return problem(503, "Service unavailable", "Your data could not be gathered right now; try again shortly")
    if own is None:
        return problem(401, "Unauthorised")
    bk, bl, rn, nt = peer_parts
    parts = {"reservations": bk["reservations"], "invoices": bl["invoices"], "rentals": rn["rentals"],
             "emails": nt["emails"]}
    truncated = own["truncated"] | bk["truncated"] | bl["truncated"] | rn["truncated"] | nt["truncated"]
    now = datetime.now(timezone.utc)
    out = {"format_version": privacy.EXPORT_FORMAT_VERSION, "generated_at": now,
           "account": own["account"], "profile": own["profile"], "licences": own["licences"],
           "consents": own["consents"], **parts}
    out["truncated"] = {k: bool(truncated.get(k, False)) for k in EXPORT_SECTIONS}
    counts = {k: len(out[k]) for k in EXPORT_SECTIONS}
    async with state["pool"].acquire() as conn:
        await _audit(conn, uid, "privacy.export", "user", uid, counts)      # counts only: no email, name or mobile
    return JSONResponse(jsonable_encoder(out), headers={
        "Content-Disposition": f'attachment; filename="{privacy.export_filename(now)}"',
        "Cache-Control": "no-store"})


# ---- deletion request (B7-6b, RA 10173) -----------------------------------------------------------
SWEEP_EVERY_S = 3600


async def _peer_open(name: str, uid: str) -> int:
    """How many things of this customer are still open in one peer service (its privacy-summary)."""
    try:
        r = await _peer(name).get(f"/internal/v1/customers/{uid}/privacy-summary", headers=outgoing_headers())
        if r.status_code != 200:
            raise ExportUnavailable(name)
        return int(r.json()["open"])
    except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
        log.error("deletion pre-check: %s call failed: %s", name, type(exc).__name__)
        raise ExportUnavailable(name) from None


async def _remove_objects(uid: str) -> None:
    """Erase the licence images of a deleted customer, then mark the request done. A failure is logged and left
    for the hourly sweep (objects_removed_at stays NULL)."""
    try:
        await uploads.delete_user_objects(uid)
        await state["pool"].execute(
            "UPDATE customer.deletion_requests SET objects_removed_at = now() WHERE user_id = $1", uuid.UUID(uid))
    except Exception as exc:  # noqa: BLE001 - MinIO or DB briefly down: the sweep retries
        log.error("licence image removal failed for a deleted account: %s", type(exc).__name__)


async def _sweep_deleted_objects() -> int:
    rows = await state["pool"].fetch(
        "SELECT user_id FROM customer.deletion_requests WHERE objects_removed_at IS NULL LIMIT 100")
    for r in rows:
        await _remove_objects(str(r["user_id"]))
    return len(rows)


async def _object_sweeper() -> None:
    while True:
        try:
            await _sweep_deleted_objects()
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - keep the loop alive
            log.error("deleted-account image sweep failed: %s", type(exc).__name__)
        await asyncio.sleep(SWEEP_EVERY_S)


@app.post("/v1/me/deletion-request", status_code=202)
async def deletion_request(body: DeletionRequestIn, request: Request):
    """The customer asks to delete their account, now. Wrong password -> 403 PASSWORD_CONFIRM_FAILED (never 401: the
    browser would treat that as a dead session). Open reservations, unpaid invoices, pending refunds or an open
    rental -> 409 and nothing changes. Otherwise ONE transaction: sessions ended, login and MFA wiped, profile,
    licences, tokens and reset links deleted, request + audit row + outbox event written. Then the licence images
    are removed from MinIO. Consents and the audit log are kept (append-only)."""
    ident = identity(request)
    if (denied := _need(ident, "customer")) is not None:
        return denied
    uid, r = ident.user_id, state["redis"]
    if await ratelimit.delete_blocked(r, uid):
        return _rate_limited(await ratelimit.delete_retry_after(r, uid))
    pw_hash = await state["pool"].fetchval(
        "SELECT password_hash FROM customer.users WHERE id = $1 AND status = 'ACTIVE' AND role = 'customer'",
        uuid.UUID(uid))
    if pw_hash is None:
        return problem(401, "Unauthorised")
    if not await crypto.verify_password(pw_hash, body.password):
        await ratelimit.record_delete_failure(r, uid)
        return problem(403, "Password incorrect", "The password you entered is not correct.",
                       code="PASSWORD_CONFIRM_FAILED")
    try:
        open_n = dict(zip(EXPORT_PEERS, await asyncio.gather(*(_peer_open(n, uid) for n in EXPORT_PEERS))))
    except ExportUnavailable:
        return problem(503, "Service unavailable", "Your request could not be checked right now; try again shortly")
    reasons = privacy.refusal_reasons(open_n["booking"], open_n["billing"], open_n["rental"])
    if reasons:
        return problem(409, "Cannot delete yet", "Finish or cancel these first.", reasons=reasons)

    message_id = f"customer-deletion:{uid}"
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            row = await conn.fetchrow("SELECT status, role FROM customer.users WHERE id = $1 FOR UPDATE",
                                      uuid.UUID(uid))
            if row is None or row["role"] != "customer":
                return problem(401, "Unauthorised")
            if row["status"] != "ACTIVE":
                return problem(409, "Already deleted", "This account is already deleted.", code="ALREADY_DELETED")
            await conn.execute("SELECT set_config('app.customer_id', $1, true)", uid)
            tv, role = await _end_sessions(conn, uuid.UUID(uid))
            await conn.execute(
                """UPDATE customer.users SET status = 'DELETED', email = $2, password_hash = '!deleted',
                          mfa_secret_enc = NULL, mfa_key_id = NULL, mfa_enabled = false, mfa_last_step = NULL,
                          updated_at = now() WHERE id = $1""",
                uuid.UUID(uid), privacy.DELETED_EMAIL_FMT.format(id=uid))
            for table in ("profiles", "licences", "refresh_tokens", "password_resets"):
                await conn.execute(f"DELETE FROM customer.{table} WHERE user_id = $1", uuid.UUID(uid))
            requested_at = await conn.fetchval(
                "INSERT INTO customer.deletion_requests (user_id, event_message_id) VALUES ($1, $2) "
                "RETURNING requested_at", uuid.UUID(uid), message_id)
            await _audit(conn, uid, "privacy.deletion", "user", uid,
                         {"deleted": privacy.AUDIT_DELETED, "kept": privacy.AUDIT_KEPT})
            await enqueue(conn, "customer", privacy.ROUTING_KEY,
                          {"event_id": message_id, "customer_id": uid, "placeholder": privacy.DELETED_CUSTOMER_ID,
                           "requested_at": requested_at.isoformat()}, message_id)
    ok = await token_version.publish_with_retry(state["redis"], uid, tv, (RedisError, OSError))
    if not ok:      # the account is already deleted; the republisher writes the version again within a minute
        log.error("token version not published after account deletion")
    state["relay"].kick()
    await _remove_objects(uid)
    resp = JSONResponse(privacy.deletion_result(requested_at.isoformat()), status_code=202)
    _clear_session_cookies(resp)
    return resp


# ---- licences (FR-AUTH-004, -005) -----------------------------------------------------------
@app.post("/v1/uploads/presigned-url")
async def presigned_url(body: PresignIn, request: Request):
    ident = identity(request)
    if (denied := _need(ident, "customer")) is not None:
        return denied
    if body.content_type not in uploads.ALLOWED_TYPES:
        return problem(422, "Unsupported file type", "Upload a JPEG, PNG or WebP image",
                       errors=[{"field": "content_type", "msg": "must be image/jpeg, image/png or image/webp"}])
    if not await state["pool"].fetchval("SELECT 1 FROM customer.users WHERE id = $1 AND status = 'ACTIVE'",
                                        uuid.UUID(ident.user_id)):
        return problem(401, "Unauthorised")      # a deleted account's old access token still verifies
    return await uploads.presign_upload(ident.user_id, body.content_type)


@app.post("/v1/licences", status_code=201)
async def add_licence(body: LicenceIn, request: Request):
    ident = identity(request)
    if (denied := _need(ident, "customer")) is not None:
        return denied
    if body.expiry <= datetime.now(timezone(timedelta(hours=8))).date():
        return problem(422, "Licence expired", errors=[{"field": "expiry", "msg": "must be in the future"}])
    if not await uploads.check_object(body.image_key, ident.user_id):
        return problem(422, "Invalid licence image", "Upload a JPEG, PNG or WebP image up to 5 MB",
                       errors=[{"field": "image_key", "msg": "invalid or missing upload"}])
    uid = ident.user_id
    async with state["pool"].acquire() as conn:
        try:
            async with conn.transaction():
                await conn.execute("SELECT set_config('app.customer_id', $1, true)", uid)
                if not await conn.fetchval("SELECT 1 FROM customer.users WHERE id = $1 AND status = 'ACTIVE'",
                                           uuid.UUID(uid)):
                    return problem(401, "Unauthorised")      # deleted account, old access token
                row = await conn.fetchrow(
                    """INSERT INTO customer.licences (user_id, number_enc, number_bidx, key_id, expiry, image_key, branch)
                       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, status""",
                    uuid.UUID(uid), crypto.encrypt(crypto.normalise_licence(body.number), f"licences.number:{uid}"),
                    crypto.blind_index(body.number), crypto.KEY_ID, body.expiry, body.image_key, body.branch)
        except asyncpg.exceptions.UniqueViolationError:
            return problem(409, "Licence already on file", "This licence number is already pending or verified")
    return {"id": str(row["id"]), "status": row["status"]}


@app.get("/internal/v1/users/{user_id}/licence-status")
async def licence_status(user_id: uuid.UUID, request: Request):
    """B4 release check (BR4): does this customer hold a VERIFIED licence, and until when?
    Service-internal only (not routed by the gateway; any identity headers -> 403). Returns no
    licence number, image or personal data."""
    if not identity(request).internal:
        return problem(403, "Forbidden")
    expiry = await state["pool"].fetchval(
        """SELECT max(l.expiry) FROM customer.licences l JOIN customer.users u ON u.id = l.user_id
           WHERE l.user_id = $1 AND l.status = 'VERIFIED' AND u.status = 'ACTIVE'""", user_id)
    return {"verified": expiry is not None, "expiry": expiry.isoformat() if expiry else None}


@app.get("/internal/v1/users/{user_id}/contact")
async def user_contact(user_id: uuid.UUID, request: Request):
    """B5 notifications: where to send a customer's email. Service-internal only (not routed by the
    gateway; any identity headers -> 403). Returns the address and first name, nothing else."""
    if not identity(request).internal:
        return problem(403, "Forbidden")
    row = await state["pool"].fetchrow(
        """SELECT u.email, p.full_name FROM customer.users u LEFT JOIN customer.profiles p ON p.user_id = u.id
           WHERE u.id = $1 AND u.status = 'ACTIVE'""", user_id)
    if row is None:
        return problem(404, "Not found")
    return {"email": row["email"], "name": row["full_name"]}


@app.get("/internal/v1/staff-contacts")
async def staff_contacts(request: Request, role: str = "fleet_admin"):
    """B5 (FR-NOTIF-002): email addresses of the active fleet admins; B6 adds owner_admin (staff change alerts).
    Only those two roles can be asked for."""
    if not identity(request).internal:
        return problem(403, "Forbidden")
    if role not in ("fleet_admin", "owner_admin"):
        return problem(422, "role must be fleet_admin or owner_admin")
    rows = await state["pool"].fetch(
        "SELECT id, email FROM customer.users WHERE role = $1 AND status = 'ACTIVE' "
        "ORDER BY created_at DESC LIMIT 50", role)      # a safety cap: a runaway list must not turn one event into thousands of mails
    return {"items": [{"user_id": str(r["id"]), "email": r["email"]} for r in rows]}


class RolesIn(BaseModel):
    ids: list[uuid.UUID] = Field(max_length=200)


@app.post("/internal/v1/users/roles")
async def user_roles(body: RolesIn, request: Request):
    """B6-5 audit viewer: the CURRENT role of each user id (nothing else). Service-internal only
    (any identity headers -> 403). Unknown ids are left out."""
    if not identity(request).internal:
        return problem(403, "Forbidden")
    rows = await state["pool"].fetch("SELECT id, role FROM customer.users WHERE id = ANY($1::uuid[])", body.ids)
    return {"roles": {str(r["id"]): r["role"] for r in rows}}


class NamesIn(BaseModel):
    ids: list[uuid.UUID] = Field(max_length=500)
    q: str | None = Field(None, min_length=3, max_length=64)


@app.post("/internal/v1/users/names")
async def user_names(body: NamesIn, request: Request):
    """B7-4 desk booking lookup: full names of the given user ids, nothing else. With `q`, only the ids whose name
    contains q (case-insensitive; q is a bound parameter with % _ \\ escaped). Service-internal only (any identity
    headers -> 403, not routed by the gateway). Names are never logged."""
    if not identity(request).internal:
        return problem(403, "Forbidden")
    if body.q is None:
        rows = await state["pool"].fetch(
            "SELECT user_id, full_name FROM customer.profiles WHERE user_id = ANY($1::uuid[])", body.ids)
    else:
        rows = await state["pool"].fetch(
            "SELECT user_id, full_name FROM customer.profiles WHERE user_id = ANY($1::uuid[]) "
            "AND full_name ILIKE '%' || $2 || '%' ESCAPE '\\'", body.ids, like_escape(body.q))
    return {"names": {str(r["user_id"]): r["full_name"] for r in rows}}


@app.get("/v1/licences")
async def licence_queue(request: Request, status: Literal["PENDING", "VERIFIED", "REJECTED"] = "PENDING",
                        branch: BranchCode | None = None, limit: int = Query(50, ge=1, le=100),
                        offset: int = Query(0, ge=0, le=10000)):
    """B6-9 verification queue, oldest first. A WORKLOAD filter, not an authorisation boundary: any desk can still
    open and verify any licence by id (B1 decision), because the desk at the pickup branch verifies whoever arrives.
    branch_staff see their own branch plus the shared queue (branch NULL) and may not ask for another branch;
    fleet_admin / owner_admin see everything or one branch. Never returns the full number, image or user id."""
    ident = identity(request)
    if (denied := _need(ident, "branch_staff", "fleet_admin", "owner_admin")) is not None:
        return denied
    args: list = [status]
    if ident.role == "branch_staff":
        if branch is not None and branch != ident.branch:
            return problem(403, "Forbidden")
        args.append(ident.branch)                 # from the identity, never from the parameter
        scope = "AND (l.branch = $2 OR l.branch IS NULL)"
    elif branch is not None:
        args.append(branch)
        scope = "AND l.branch = $2"
    else:
        scope = ""
    async with state["pool"].acquire() as conn:
        rows = await conn.fetch(
            f"""SELECT l.id, l.user_id, l.number_enc, l.key_id, l.expiry, l.status, l.branch, l.created_at, p.full_name
                FROM customer.licences l LEFT JOIN customer.profiles p ON p.user_id = l.user_id
                WHERE l.status = $1 {scope} ORDER BY l.created_at ASC, l.id ASC
                LIMIT ${len(args) + 1} OFFSET ${len(args) + 2}""", *args, limit, offset)
        total = await conn.fetchval(f"SELECT count(*) FROM customer.licences l WHERE l.status = $1 {scope}", *args)
    items = []
    for r in rows:
        number = crypto.decrypt(r["number_enc"], f"licences.number:{r['user_id']}", r["key_id"])
        items.append({"id": str(r["id"]), "customer_name": r["full_name"], "submitted_at": r["created_at"].isoformat(),
                      "expiry": r["expiry"].isoformat(), "status": r["status"], "branch": r["branch"],
                      "number_masked": "****" + number[-4:]})
    return {"items": items, "total": int(total), "limit": limit, "offset": offset}


@app.get("/v1/licences/{licence_id}")
async def get_licence(licence_id: uuid.UUID, request: Request):
    """Licences are not tied to a branch: any branch_staff (desk agent) may review one."""
    ident = identity(request)
    if (denied := _need(ident, "customer", "branch_staff", "fleet_admin", "owner_admin")) is not None:
        return denied
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            if ident.is_customer:
                await conn.execute("SELECT set_config('app.customer_id', $1, true)", ident.user_id)
            row = await conn.fetchrow(
                """SELECT id, user_id, number_enc, key_id, expiry, image_key, status, reason,
                          created_at, verified_at FROM customer.licences WHERE id = $1""", licence_id)
    if row is None:
        return problem(404, "Licence not found")
    uid = str(row["user_id"])
    number = crypto.decrypt(row["number_enc"], f"licences.number:{uid}", row["key_id"])
    out = {"id": str(row["id"]), "user_id": uid, "status": row["status"], "expiry": row["expiry"].isoformat(),
           "reason": row["reason"], "created_at": row["created_at"].isoformat(),
           "verified_at": row["verified_at"].isoformat() if row["verified_at"] else None,
           "number_last4": number[-4:]}
    # NFR-PRIV-002 (proposed): the full number and the image only for the desk agent
    # verifying it (branch_staff, PENDING). Everyone else sees the last 4 characters.
    if ident.role == "branch_staff" and row["status"] == "PENDING":
        out["number"] = number
        out["image_url"] = await uploads.presign_view(row["image_key"])
    return out


@app.post("/v1/licences/{licence_id}/verify")
async def verify_licence(licence_id: uuid.UUID, body: VerifyIn, request: Request):
    ident = identity(request)
    if (denied := _need(ident, "branch_staff")) is not None:
        return denied
    reason = (body.reason or "").strip() or None
    if body.decision == "REJECTED" and (reason is None or len(reason) < 3):
        return problem(422, "Reason required", errors=[{"field": "reason", "msg": "required when rejecting"}])
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            row = await conn.fetchrow(
                """UPDATE customer.licences SET status = $2, reason = $3, verified_by = $4, verified_at = now()
                   WHERE id = $1 AND status = 'PENDING' RETURNING id, status""",
                licence_id, body.decision, reason, uuid.UUID(ident.user_id))
            if row is None:
                exists = await conn.fetchval("SELECT 1 FROM customer.licences WHERE id = $1", licence_id)
                return problem(409, "Licence already decided") if exists else problem(404, "Licence not found")
            await _audit(conn, ident.user_id, f"licence.{body.decision.lower()}", "licence", str(licence_id),
                         {"decision": body.decision, "reason": reason, "branch": ident.branch})
    return {"id": str(row["id"]), "status": row["status"]}


# ---- staff user management (B6-6, FR-ADM-001): it_admin only, staff accounts only ---------------------
# Every target query has `role <> 'customer'`: a customer id answers 404 like an unknown id. Updates are built
# from fixed columns; the request models forbid unknown fields (no email/status/mfa/token_version mass assignment).
USER_COLS = """u.id, u.email, u.role, u.branch, u.status, u.mfa_enabled, u.created_at, u.last_login_at,
               p.full_name"""
USER_FROM = "FROM customer.users u LEFT JOIN customer.profiles p ON p.user_id = u.id"


def _user_item(r) -> dict:
    return {"id": str(r["id"]), "email": r["email"], "name": r["full_name"], "role": r["role"],
            "branch": r["branch"], "disabled": r["status"] == "DISABLED", "mfa_enabled": r["mfa_enabled"],
            "created_at": r["created_at"].isoformat(),
            "last_login_at": r["last_login_at"].isoformat() if r["last_login_at"] else None}


def _not_found() -> JSONResponse:
    return problem(404, "User not found")


async def _admin_gate(request: Request, limited: bool = True):
    """(identity, None) for an it_admin within the hourly limit; (None, problem) otherwise."""
    ident = identity(request)
    if (denied := _need(ident, "it_admin")) is not None:
        return None, denied
    if limited and not await ratelimit.allow_admin(state["redis"], ident.user_id):
        return None, _rate_limited(await ratelimit.admin_retry_after(state["redis"], ident.user_id))
    return ident, None


async def _random_password_hash() -> str:
    """A hash of a random, discarded password: the account cannot log in until the setup link is used, and
    verification takes the same time as for a real account (never a sentinel value)."""
    return await crypto.hash_password(secrets.token_urlsafe(32))


async def _issue_setup_link(conn, uid) -> str:
    """Void the open links of the account and make a new one (24 h, single use, stored as SHA-256 only).
    The token sits in the URL fragment so it never reaches a server log."""
    await conn.execute("UPDATE customer.password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL", uid)
    token = secrets.token_urlsafe(32)
    await conn.execute(
        """INSERT INTO customer.password_resets (token_hash, user_id, expires_at)
           VALUES ($1, $2, now() + make_interval(secs => $3))""",
        crypto.sha256(token), uid, SETUP_TTL.total_seconds())
    return f"{SITE_ORIGIN}/reset-password#token={token}"


async def _send_setup(email: str, link: str) -> None:
    try:
        await mailer.send(email, "Set up your YB Rental staff account",
                          f"Use this link within 24 hours to choose your password:\n\n{link}\n\n"
                          "The link works once. After that you will be asked to set up your authenticator app.")
    except Exception as exc:  # noqa: BLE001 - never let mail errors leak to the client
        log.error("setup mail failed: %s", type(exc).__name__)


def _owner_admin_forbidden() -> JSONResponse:
    """User decision (B6 review M1): the API never creates, promotes to, or changes an owner_admin account;
    those are managed only with `python -m customer.admin`. Plain text, no hint about which rule fired."""
    return problem(403, "Forbidden", "owner_admin accounts are managed outside the API")


@app.get("/v1/admin/users")
async def admin_users_list(request: Request, q: str | None = Query(None, max_length=100),
                           role: StaffRole | None = None, branch: BranchCode | None = None,
                           disabled: bool | None = None, limit: int = Query(50, ge=1, le=100),
                           offset: int = Query(0, ge=0, le=10000)):
    ident, denied = await _admin_gate(request, limited=False)
    if denied is not None:
        return denied
    where, args = ["u.role <> 'customer'"], []

    def add(fragment: str, value) -> None:
        args.append(value)
        where.append(fragment.format(n=len(args)))

    if q:
        esc = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        add("(u.email ILIKE ${n} OR p.full_name ILIKE ${n})", f"%{esc}%")
    if role:
        add("u.role = ${n}", role)
    if branch:
        add("u.branch = ${n}", branch)
    if disabled is not None:
        add("u.status = ${n}", "DISABLED" if disabled else "ACTIVE")
    clause = " AND ".join(where)
    async with state["pool"].acquire() as conn:
        rows = await conn.fetch(
            f"SELECT {USER_COLS} {USER_FROM} WHERE {clause} ORDER BY u.created_at DESC, u.id "
            f"LIMIT ${len(args) + 1} OFFSET ${len(args) + 2}", *args, limit, offset)
        total = await conn.fetchval(f"SELECT count(*) {USER_FROM} WHERE {clause}", *args)
    return {"items": [_user_item(r) for r in rows], "total": int(total)}


@app.post("/v1/admin/users", status_code=201)
async def admin_users_create(body: StaffUserIn, request: Request, background: BackgroundTasks):
    ident, denied = await _admin_gate(request)
    if denied is not None:
        return denied
    if body.role == "owner_admin":
        return _owner_admin_forbidden()
    if (body.role == "branch_staff") != (body.branch is not None):
        msg = "required for branch_staff" if body.role == "branch_staff" else "only for branch_staff"
        return problem(422, "Invalid request", "One or more fields are invalid",
                       errors=[{"field": "branch", "msg": msg}])
    email = body.email.strip().lower()
    pw_hash = await _random_password_hash()
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            uid = await conn.fetchval(
                """INSERT INTO customer.users (email, password_hash, role, branch, created_by)
                   VALUES ($1, $2, $3, $4, $5) ON CONFLICT (email) DO NOTHING RETURNING id""",
                email, pw_hash, body.role, body.branch, uuid.UUID(ident.user_id))
            if uid is None:
                return problem(409, "Email already registered")      # says nothing about the other account
            await conn.execute(
                "INSERT INTO customer.profiles (user_id, full_name, mobile_enc, key_id) VALUES ($1, $2, NULL, $3)",
                uid, body.name, crypto.KEY_ID)
            aid = await _audit(conn, ident.user_id, "user.create", "user", str(uid),
                               {"role": body.role, "branch": body.branch})
            await _alert_staff_changed(conn, aid, "user.create", ident.user_id, uid)
            link = await _issue_setup_link(conn, uid)
    state["relay"].kick()
    background.add_task(_send_setup, email, link)
    return JSONResponse({"id": str(uid), "email": email, "name": body.name, "role": body.role,
                         "branch": body.branch, "disabled": False, "mfa_enabled": False,
                         "setup_link_sent": True}, status_code=201)


@app.patch("/v1/admin/users/{user_id}")
async def admin_users_update(user_id: uuid.UUID, body: StaffUserPatch, request: Request):
    ident, denied = await _admin_gate(request)
    if denied is not None:
        return denied
    if body.role == "owner_admin":
        return _owner_admin_forbidden()
    if body.role is None and body.branch is None and body.disabled is None:
        return problem(422, "Invalid request", "One or more fields are invalid",
                       errors=[{"field": "body", "msg": "give at least one of role, branch, disabled"}])

    def bad_branch(msg: str) -> JSONResponse:
        return problem(422, "Invalid request", "One or more fields are invalid",
                       errors=[{"field": "branch", "msg": msg}])

    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            # Lock every active it_admin first (serialises two admins disabling each other), then the target.
            admins = await conn.fetch(
                "SELECT id FROM customer.users WHERE role = 'it_admin' AND status = 'ACTIVE' ORDER BY id FOR UPDATE")
            t = await conn.fetchrow(
                "SELECT id, role, branch, status, token_version FROM customer.users "
                "WHERE id = $1 AND role <> 'customer' FOR UPDATE",
                user_id)
            if t is None:
                return _not_found()
            if t["role"] == "owner_admin":
                return _owner_admin_forbidden()
            new_role = body.role or t["role"]
            new_status = t["status"] if body.disabled is None else ("DISABLED" if body.disabled else "ACTIVE")
            if new_role == "branch_staff":
                new_branch = body.branch if body.branch is not None else (
                    t["branch"] if t["role"] == "branch_staff" else None)
                if new_branch is None:
                    return bad_branch("required for branch_staff")
            else:
                if body.branch is not None:
                    return bad_branch("only for branch_staff")
                new_branch = None
            before = {"role": t["role"], "branch": t["branch"], "disabled": t["status"] == "DISABLED"}
            after = {"role": new_role, "branch": new_branch, "disabled": new_status == "DISABLED"}
            if before != after:
                others = sum(1 for a in admins if a["id"] != t["id"])
                refused = admin_change_allowed(ident.user_id, {"id": str(t["id"]), "role": t["role"],
                                                               "status": t["status"]}, new_role, new_status, others)
                if refused is not None:
                    return problem(409, refused)
                try:
                    await conn.execute(
                        "UPDATE customer.users SET role = $2, branch = $3, status = $4, updated_at = now() WHERE id = $1",
                        t["id"], new_role, new_branch, new_status)
                except asyncpg.exceptions.CheckViolationError:
                    return problem(422, "Invalid request", "One or more fields are invalid")
                action = ("user.disable" if after["disabled"] and not before["disabled"]
                          else "user.enable" if before["disabled"] and not after["disabled"] else "user.update")
                aid = await _audit(conn, ident.user_id, action, "user", str(t["id"]),
                                   {"before": before, "after": after})
                await _alert_staff_changed(conn, aid, action, ident.user_id, t["id"])
                ends = (after["role"] != before["role"] or after["branch"] != before["branch"]
                        or (after["disabled"] and not before["disabled"]))
                if ends:
                    tv, role = await _end_sessions(conn, t["id"])
            row = await conn.fetchrow(f"SELECT {USER_COLS} {USER_FROM} WHERE u.id = $1", t["id"])
    state["relay"].kick()
    confirmed = True
    if before != after:
        if ends:
            confirmed = await _publish_tv(str(t["id"]), tv, role)
    elif t["token_version"] > 0:
        # no-op repeat: write the current version again, so a call answered 503 can simply be repeated
        confirmed = await _publish_tv(str(t["id"]), t["token_version"], t["role"])
    if not confirmed:
        return _cutoff_unconfirmed()
    return _user_item(row)


async def _reset_user(user_id: uuid.UUID, request: Request, background: BackgroundTasks, action: str,
                      clear_totp: bool):
    ident, denied = await _admin_gate(request)
    if denied is not None:
        return denied
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            t = await conn.fetchrow(
                "SELECT id, email, status, role FROM customer.users WHERE id = $1 AND role <> 'customer' FOR UPDATE",
                user_id)
            if t is None:
                return _not_found()
            if t["role"] == "owner_admin":
                return _owner_admin_forbidden()
            if str(t["id"]) == ident.user_id:
                return problem(409, "You cannot reset your own account here", "Use the normal password reset")
            if t["status"] != "ACTIVE":
                return problem(409, "Enable the account first")
            # The password is replaced by a random one in both cases (a TOTP reset must not let a stolen
            # password enrol a new authenticator); the setup link sets the real one.
            await conn.execute("UPDATE customer.users SET password_hash = $2, updated_at = now() WHERE id = $1",
                               t["id"], await _random_password_hash())
            if clear_totp:
                await conn.execute(
                    "UPDATE customer.users SET mfa_enabled = false, mfa_secret_enc = NULL, mfa_key_id = NULL "
                    "WHERE id = $1", t["id"])
            tv, role = await _end_sessions(conn, t["id"])
            link = await _issue_setup_link(conn, t["id"])
            aid = await _audit(conn, ident.user_id, action, "user", str(t["id"]))
            await _alert_staff_changed(conn, aid, action, ident.user_id, t["id"])
    state["relay"].kick()
    background.add_task(_send_setup, t["email"], link)      # the mail goes out even when the cut-off is unconfirmed
    if not await _publish_tv(str(t["id"]), tv, role):
        return _cutoff_unconfirmed()
    return JSONResponse({"setup_link_sent": True}, status_code=202)


@app.post("/v1/admin/users/{user_id}/reset-password")
async def admin_users_reset_password(user_id: uuid.UUID, request: Request, background: BackgroundTasks):
    return await _reset_user(user_id, request, background, "user.reset_password", clear_totp=False)


@app.post("/v1/admin/users/{user_id}/reset-totp")
async def admin_users_reset_totp(user_id: uuid.UUID, request: Request, background: BackgroundTasks):
    return await _reset_user(user_id, request, background, "user.reset_totp", clear_totp=True)
