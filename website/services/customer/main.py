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
import redis.asyncio as aioredis
from fastapi import BackgroundTasks, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, EmailStr, Field

from customer import crypto, mailer, mfa, ratelimit, tokens, uploads
from shared.authz import STAFF, BadIdentity, Identity, identity
from shared.common import create_pool, problem
from shared.logging import TraceLogMiddleware, get_trace_id, setup_logging

setup_logging("customer")
log = logging.getLogger("customer")

PRIVACY_NOTICE_VERSION = "2026-12-01"
CONSENT_PURPOSE = "account_and_rental_processing"
RESET_TTL = timedelta(minutes=30)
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


class VerifyIn(BaseModel):
    decision: Literal["VERIFIED", "REJECTED"]
    reason: str | None = Field(default=None, max_length=300)


# ---- app -------------------------------------------------------------------------
@asynccontextmanager
async def lifespan(app: FastAPI):
    state["pool"] = await create_pool()
    state["redis"] = aioredis.from_url(os.environ["REDIS_URL"])
    await uploads.init()
    yield
    await state["redis"].aclose()
    await state["pool"].close()


app = FastAPI(title="YB Customer", lifespan=lifespan)
app.add_middleware(TraceLogMiddleware)


@app.exception_handler(RequestValidationError)
async def validation_problem(request: Request, exc: RequestValidationError):
    # Never echo submitted values (passwords, licence numbers) back: field + message only.
    errors = [{"field": ".".join(str(p) for p in e["loc"][1:]), "msg": e["msg"]} for e in exc.errors()]
    return problem(422, "Invalid request", "One or more fields are invalid", errors=errors)


@app.exception_handler(BadIdentity)
async def bad_identity(request: Request, exc: BadIdentity):
    return problem(401, "Unauthorised")


@app.get("/health")
async def health():
    return {"status": "ok"}


# ---- helpers -----------------------------------------------------------------------
def _ip(request: Request) -> str:
    return request.headers.get("x-client-ip") or (request.client.host if request.client else "unknown")


def _invalid_login() -> JSONResponse:
    return problem(401, "Invalid email or password")


def _rate_limited() -> JSONResponse:
    resp = problem(429, "Too many attempts", "Try again later")
    resp.headers["Retry-After"] = str(ratelimit.RETRY_AFTER_S)
    return resp


def _need(ident: Identity, *roles: str) -> JSONResponse | None:
    """Deny by default: the caller must be authenticated with one of `roles`."""
    if ident.internal:
        return problem(401, "Unauthorised")
    if ident.role not in roles:
        return problem(403, "Forbidden")
    return None


async def _audit(conn, actor: str, action: str, entity: str, entity_id: str, details: dict | None = None):
    await conn.execute(
        """INSERT INTO customer.audit_log (actor, action, entity, entity_id, trace_id, details)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb)""",
        actor, action, entity, entity_id, get_trace_id(), json.dumps(details or {}))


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


async def _new_session(conn, user, family_id: uuid.UUID | None = None) -> JSONResponse:
    refresh = tokens.new_refresh_token()
    await conn.execute(
        """INSERT INTO customer.refresh_tokens (family_id, user_id, token_hash, expires_at)
           VALUES ($1, $2, $3, now() + make_interval(secs => $4))""",
        family_id or uuid.uuid4(), user["id"], crypto.sha256(refresh), float(tokens.REFRESH_TTL_S))
    body = {"access_token": tokens.access_token(str(user["id"]), user["role"], user["branch"]),
            "token_type": "Bearer", "expires_in": tokens.ACCESS_TTL_S}
    resp = JSONResponse(body)
    _set_session_cookies(resp, refresh)
    return resp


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
        return _rate_limited()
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
                  mfa_last_step FROM customer.users WHERE email = $1""", email)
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
        return await _new_session(conn, user)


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
                   RETURNING family_id, user_id""", h)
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
                "SELECT id, role, branch FROM customer.users WHERE id = $1 AND status = 'ACTIVE'", row["user_id"])
            if user is None:
                await conn.execute("UPDATE customer.refresh_tokens SET revoked_at = now() "
                                   "WHERE family_id = $1 AND revoked_at IS NULL", row["family_id"])
                resp = problem(401, "Unauthorised")
                _clear_session_cookies(resp)
                return resp
            return await _new_session(conn, user, row["family_id"])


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
        return _rate_limited()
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
            uid = await conn.fetchval(
                """UPDATE customer.password_resets SET used_at = now()
                   WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING user_id""",
                crypto.sha256(body.token))
            if uid is None:
                return problem(400, "Invalid or expired link", "Ask for a new reset link")
            await conn.execute("UPDATE customer.users SET password_hash = $2, updated_at = now() WHERE id = $1",
                               uid, pw_hash)
            # A reset ends every session of the account.
            await conn.execute("UPDATE customer.refresh_tokens SET revoked_at = now() "
                               "WHERE user_id = $1 AND revoked_at IS NULL", uid)
            await _audit(conn, str(uid), "password.reset", "user", str(uid))
    return Response(status_code=204)


# ---- MFA enrolment (FR-AUTH-003) --------------------------------------------------------------
async def _setup_user(request: Request):
    token = _bearer(request)
    uid = tokens.verify_mfa_setup_token(token) if token else None
    if uid is None:
        return None
    return await state["pool"].fetchrow(
        """SELECT id, email, role, branch, mfa_enabled, mfa_secret_enc, mfa_key_id, mfa_last_step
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
        async with conn.transaction():
            done = await conn.fetchval(
                """UPDATE customer.users SET mfa_enabled = true, mfa_last_step = $2, updated_at = now()
                   WHERE id = $1 AND NOT mfa_enabled RETURNING id""", user["id"], step)
            if done is None:
                return problem(409, "MFA already enabled")
            await _audit(conn, str(user["id"]), "mfa.enabled", "user", str(user["id"]))
            return await _new_session(conn, user)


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


# ---- licences (FR-AUTH-004, -005) -----------------------------------------------------------
@app.post("/v1/uploads/presigned-url")
async def presigned_url(body: PresignIn, request: Request):
    ident = identity(request)
    if (denied := _need(ident, "customer")) is not None:
        return denied
    if body.content_type not in uploads.ALLOWED_TYPES:
        return problem(422, "Unsupported file type", "Upload a JPEG, PNG or WebP image",
                       errors=[{"field": "content_type", "msg": "must be image/jpeg, image/png or image/webp"}])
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
                row = await conn.fetchrow(
                    """INSERT INTO customer.licences (user_id, number_enc, number_bidx, key_id, expiry, image_key)
                       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, status""",
                    uuid.UUID(uid), crypto.encrypt(crypto.normalise_licence(body.number), f"licences.number:{uid}"),
                    crypto.blind_index(body.number), crypto.KEY_ID, body.expiry, body.image_key)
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
        """SELECT max(expiry) FROM customer.licences WHERE user_id = $1 AND status = 'VERIFIED'""", user_id)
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
    """B5 (FR-NOTIF-002): email addresses of the active fleet admins. Only that role can be asked for."""
    if not identity(request).internal:
        return problem(403, "Forbidden")
    if role != "fleet_admin":
        return problem(422, "role must be fleet_admin")
    rows = await state["pool"].fetch(
        "SELECT id, email FROM customer.users WHERE role = 'fleet_admin' AND status = 'ACTIVE' "
        "ORDER BY created_at DESC LIMIT 50")      # a safety cap: a runaway list must not turn one event into thousands of mails
    return {"items": [{"user_id": str(r["id"]), "email": r["email"]} for r in rows]}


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
