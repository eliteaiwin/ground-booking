import re
import time
from fastapi import APIRouter, Depends, HTTPException, Request, status, UploadFile, File, Form
from fastapi.responses import FileResponse
from pydantic import BaseModel
from typing import Optional, List
import aiosqlite
import random
import os
import uuid
from datetime import datetime, timedelta, timezone
import jwt
from jwt import PyJWKClient
from pathlib import Path

from ..database import get_db
from ..auth import hash_password, verify_password, create_access_token, get_current_user_id
from ..otp_service import send_otp, check_otp, is_email, normalize_identifier
from ..phone_utils import split_phone, e164, validate_phone, check_sms_country, sms_allowed_countries

# Profile pictures upload directory
UPLOAD_DIR = Path(os.environ.get("UPLOAD_DIR", "/data/uploads" if os.path.exists("/data") else "./uploads"))
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)


async def generate_user_code(db: aiosqlite.Connection) -> str:
    """Generate next user code like U001, U002, etc."""
    cursor = await db.execute(
        "SELECT user_code FROM users WHERE user_code != '' ORDER BY user_code DESC LIMIT 1"
    )
    row = await cursor.fetchone()
    if row and row["user_code"]:
        code = row["user_code"]
        num_part = ''.join(c for c in code if c.isdigit())
        next_num = int(num_part) + 1 if num_part else 1
    else:
        next_num = 1
    return f"U{next_num:03d}"

router = APIRouter(prefix="/api/auth", tags=["auth"])


class RegisterRequest(BaseModel):
    first_name: str
    last_name: str
    phone: str
    email: Optional[str] = None
    password: str
    notification_preference: str = "whatsapp"
    sports: List[str] = []
    locations: List[str] = []
    sport_positions: Optional[dict] = None  # {"soccer": ["Striker"], "cricket": ["Batsman", "Bowler"]}


class LoginRequest(BaseModel):
    identifier: str  # phone number or email address
    password: str


class OTPRequestModel(BaseModel):
    phone: str
    country_code: Optional[str] = None


class OTPVerifyRequest(BaseModel):
    phone: str
    otp: str
    country_code: Optional[str] = None


class GoogleAuthRequest(BaseModel):
    id_token: str  # Google ID token from Google Identity Services


class AppleAuthRequest(BaseModel):
    identity_token: str  # JWT from Sign in with Apple
    given_name: Optional[str] = None  # Apple only sends the name on first sign-in
    family_name: Optional[str] = None


GOOGLE_CLIENT_ID = os.environ.get("GOOGLE_CLIENT_ID", "")
# ID tokens from the phone apps' native Google sign-in may carry the iOS client ID as audience.
GOOGLE_AUDIENCES = [a for a in [GOOGLE_CLIENT_ID, *os.environ.get("GOOGLE_IOS_CLIENT_ID", "").split(",")] if a.strip()]
# Audiences accepted for Sign in with Apple: the iOS bundle id (native) and optional web Services ID.
APPLE_CLIENT_IDS = [c for c in os.environ.get("APPLE_CLIENT_IDS", "com.elitedev.turfbooking").split(",") if c]
_apple_jwks = PyJWKClient("https://appleid.apple.com/auth/keys", cache_keys=True)

# Phones whose registration OTP has been verified (phone -> expires_at)
_verified_registration_phones: dict[str, datetime] = {}


class DeleteAccountRequest(BaseModel):
    phone: str
    password: str
    reason: Optional[str] = None


class ChangePasswordRequest(BaseModel):
    current_password: Optional[str] = None
    new_password: str


class ForgotPasswordRequest(BaseModel):
    email: str


class ResetPasswordTokenRequest(BaseModel):
    token: str
    new_password: str


class UpdateProfileRequest(BaseModel):
    first_name: Optional[str] = None
    last_name: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    notification_preference: Optional[str] = None
    sports: Optional[List[str]] = None
    locations: Optional[List[str]] = None
    sport_positions: Optional[dict] = None
    currency: Optional[str] = None
    upi_id: Optional[str] = None
    display_name: Optional[str] = None
    date_of_birth: Optional[str] = None
    gender: Optional[str] = None
    country_code: Optional[str] = None


def age_from_dob(dob: str) -> Optional[int]:
    try:
        born = datetime.strptime(dob, "%Y-%m-%d").date()
    except (TypeError, ValueError):
        return None
    today = datetime.now(timezone.utc).date()
    return today.year - born.year - ((today.month, today.day) < (born.month, born.day))


def mask_phone(phone: str) -> str:
    phone = phone or ""
    if len(phone) <= 3:
        return phone
    local = phone[-10:] if len(phone) >= 10 else phone
    return phone[:len(phone) - len(local)] + local[0] + "x" * (len(local) - 3) + local[-2:]


async def _assign_roles(db: aiosqlite.Connection, user_id: int):
    """Assign roles: first user gets all roles, others get 'user'.
    
    Checks user_roles table for existing admins (not user count) to reduce
    race window. Uses INSERT OR IGNORE for idempotency.
    """
    cursor = await db.execute("SELECT COUNT(*) as cnt FROM user_roles WHERE role = 'admin'")
    admin_count = await cursor.fetchone()
    if admin_count["cnt"] == 0:
        await db.execute("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'admin')", (user_id,))
        await db.execute("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'moderator')", (user_id,))
    await db.execute("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'user')", (user_id,))


@router.post("/register")
async def register(req: RegisterRequest, db: aiosqlite.Connection = Depends(get_db)):
    try:
        validate_phone(req.phone)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    # Check if phone already exists
    cursor = await db.execute("SELECT id FROM users WHERE phone = ?", (req.phone,))
    existing = await cursor.fetchone()
    if existing:
        raise HTTPException(status_code=400, detail="Phone number already registered")

    if req.email:
        cursor = await db.execute("SELECT id FROM users WHERE email = ?", (req.email,))
        existing = await cursor.fetchone()
        if existing:
            raise HTTPException(status_code=400, detail="Email already registered")

    import json as json_lib
    full_name = f"{req.first_name} {req.last_name}".strip()
    password_hash = hash_password(req.password)
    sports_str = ",".join(req.sports)
    locations_str = ",".join(req.locations)
    positions_str = json_lib.dumps(req.sport_positions) if req.sport_positions else ""

    user_code = await generate_user_code(db)

    cursor = await db.execute(
        """INSERT INTO users (user_code, first_name, last_name, name, phone, email, password_hash,
           notification_preference, sports, locations, sport_positions) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (user_code, req.first_name, req.last_name, full_name, req.phone, req.email,
         password_hash, req.notification_preference, sports_str, locations_str, positions_str)
    )
    user_id = cursor.lastrowid

    await _assign_roles(db, user_id)
    await db.commit()

    token = create_access_token(user_id)
    return {"token": token, "user_id": user_id, "message": "Registration successful"}


LOGIN_FAILED_DETAIL = "Incorrect mobile/email or password. If you signed up with OTP or Google, sign in that way."
LOGIN_WINDOW_SECONDS = 15 * 60
_login_failures: dict[str, list[float]] = {}


def _login_limits(identifier: str, request: Request) -> list[tuple[str, int]]:
    ip = request.headers.get("fly-client-ip") or (request.client.host if request.client else "")
    return [(f"id:{identifier.lower()}", 5), (f"ip:{ip}", 30)]


def _check_login_allowed(limits: list[tuple[str, int]]):
    now = time.time()
    for key, limit in limits:
        recent = [t for t in _login_failures.get(key, []) if now - t < LOGIN_WINDOW_SECONDS]
        _login_failures[key] = recent
        if len(recent) >= limit:
            minutes = int((LOGIN_WINDOW_SECONDS - (now - recent[0])) // 60) + 1
            raise HTTPException(status_code=429,
                                detail=f"Too many wrong attempts. Try again in {minutes} minutes, or sign in with OTP.")


def _record_login_failure(limits: list[tuple[str, int]]):
    for key, _ in limits:
        _login_failures.setdefault(key, []).append(time.time())


@router.post("/login")
async def login(req: LoginRequest, request: Request, db: aiosqlite.Connection = Depends(get_db)):
    identifier = req.identifier.strip()
    limits = _login_limits(identifier, request)
    _check_login_allowed(limits)
    national = identifier
    if "@" not in identifier:
        try:
            national = split_phone(identifier)[1]
        except Exception:
            pass
    cursor = await db.execute(
        "SELECT id, password_hash FROM users WHERE phone = ? OR phone = ? OR LOWER(email) = LOWER(?) "
        "ORDER BY deleted_at IS NOT NULL, id LIMIT 1",
        (identifier, national, identifier),
    )
    user = await cursor.fetchone()
    if not user or not user["password_hash"] or not verify_password(req.password, user["password_hash"]):
        _record_login_failure(limits)
        raise HTTPException(status_code=401, detail=LOGIN_FAILED_DETAIL)
    _login_failures.pop(limits[0][0], None)

    # Check if user is disabled
    try:
        dis_cursor = await db.execute("SELECT is_disabled, disabled_reason, deleted_at FROM users WHERE id = ?", (user["id"],))
        dis_row = await dis_cursor.fetchone()
        if dis_row and dis_row["is_disabled"]:
            reason = dis_row["disabled_reason"] or ""
            detail = "Your account has been disabled by an administrator."
            if reason:
                detail += f" Reason: {reason}"
            raise HTTPException(status_code=403, detail=detail)
        # Re-activate soft-deleted account within 90 days
        if dis_row and dis_row["deleted_at"]:
            deleted_at = datetime.fromisoformat(dis_row["deleted_at"])
            if datetime.now(timezone.utc) - deleted_at > timedelta(days=90):
                raise HTTPException(status_code=403, detail="This account was permanently deleted.")
            await db.execute(
                "UPDATE users SET deleted_at = NULL, deletion_reason = '' WHERE id = ?",
                (user["id"],)
            )
            await db.commit()
    except HTTPException:
        raise
    except Exception:
        pass

    # Check force_password_change flag
    force_change = False
    try:
        fc_cursor = await db.execute("SELECT force_password_change FROM users WHERE id = ?", (user["id"],))
        fc_row = await fc_cursor.fetchone()
        if fc_row and fc_row["force_password_change"]:
            force_change = True
    except Exception:
        pass

    token = create_access_token(user["id"])
    return {"token": token, "user_id": user["id"], "force_password_change": force_change}


@router.post("/otp/request-registration")
async def request_registration_otp(req: OTPRequestModel, db: aiosqlite.Connection = Depends(get_db)):
    """Send OTP to verify phone number during registration (before account exists)."""
    try:
        validate_phone(req.phone)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    # Check if phone is already registered
    cursor = await db.execute("SELECT id FROM users WHERE phone = ?", (req.phone,))
    existing = await cursor.fetchone()
    if existing:
        raise HTTPException(status_code=400, detail="Phone number already registered. Please log in instead.")

    return await send_otp(req.phone)


@router.post("/otp/verify-registration")
async def verify_registration_otp(req: OTPVerifyRequest):
    """Verify OTP for phone number during registration (no account needed)."""
    if not await check_otp(req.phone, req.otp):
        raise HTTPException(status_code=401, detail="Invalid OTP")

    _verified_registration_phones[req.phone] = datetime.now(timezone.utc) + timedelta(minutes=30)
    return {"message": "Phone number verified successfully"}


async def _resolve_login(db: aiosqlite.Connection, raw: str, country_code: Optional[str]):
    """Returns (user_row, otp_identifier, country_code, national). Phones are matched without the country code;
    only when the same number exists in two countries must the user pick one."""
    identifier = normalize_identifier(raw)
    if is_email(identifier):
        row = await (await db.execute("SELECT id FROM users WHERE LOWER(email) = ?", (identifier,))).fetchone()
        return row, identifier, None, None
    explicit = bool(country_code) or identifier.startswith("+") or identifier.startswith("00")
    cc, national = split_phone(identifier, country_code)
    if explicit:
        rows = await (await db.execute(
            "SELECT id, country_code FROM users WHERE phone = ? AND country_code = ?", (national, cc)
        )).fetchall()
    else:
        rows = await (await db.execute("SELECT id, country_code FROM users WHERE phone = ?", (national,))).fetchall()
        if len({r["country_code"] for r in rows}) > 1:
            codes = ",".join(sorted({r["country_code"] for r in rows}))
            raise HTTPException(status_code=409, detail=f"CHOOSE_COUNTRY:{codes}")
    row = rows[0] if rows else None
    if row:
        cc = row["country_code"]
    return row, e164(cc, national), cc, national


@router.get("/sms-countries")
async def sms_countries():
    """Countries we send SMS codes to (ISO codes), or null for every country."""
    return {"allowed": sms_allowed_countries()}


@router.post("/otp/request")
async def request_otp(req: OTPRequestModel, db: aiosqlite.Connection = Depends(get_db)):
    """Send a login OTP to a phone number or email; the account is created on verification if new."""
    ident = normalize_identifier(req.phone)
    if not is_email(ident):
        try:
            check_sms_country(*validate_phone(ident, req.country_code))
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
    user, otp_id, cc, _ = await _resolve_login(db, req.phone, req.country_code)
    result = await send_otp(otp_id)
    result["new_user"] = user is None
    result["country_code"] = cc
    return result


async def _find_user_by_identifier(db: aiosqlite.Connection, identifier: str):
    if is_email(identifier):
        cursor = await db.execute("SELECT id FROM users WHERE LOWER(email) = ?", (identifier,))
    else:
        cc, national = split_phone(identifier)
        cursor = await db.execute("SELECT id FROM users WHERE phone = ? AND country_code = ?", (national, cc))
    return await cursor.fetchone()


@router.post("/otp/verify")
async def verify_otp(req: OTPVerifyRequest, db: aiosqlite.Connection = Depends(get_db)):
    """Verify OTP and return auth token, creating the account for a new phone number or email."""
    user, otp_id, login_cc, national = await _resolve_login(db, req.phone, req.country_code)
    if not await check_otp(otp_id, req.otp):
        raise HTTPException(status_code=401, detail="Invalid OTP")
    identifier = normalize_identifier(req.phone) if login_cc is None else national

    if not user:
        user_code = await generate_user_code(db)
        if is_email(identifier):
            display_name = identifier.split("@")[0]
            phone, email, phone_verified = f"e-{user_code}", identifier, 0
        else:
            display_name = identifier
            phone, email, phone_verified = identifier, None, 1
        cursor = await db.execute(
            """INSERT INTO users (user_code, first_name, last_name, name, phone, email, phone_verified,
               notification_preference, sports, locations, sport_positions)
               VALUES (?, '', '', ?, ?, ?, ?, 'whatsapp', '', '', '')""",
            (user_code, display_name, phone, email, phone_verified)
        )
        user_id = cursor.lastrowid
        if login_cc:
            await db.execute("UPDATE users SET country_code = ? WHERE id = ?", (login_cc, user_id))
        await _assign_roles(db, user_id)
        await db.commit()
        token = create_access_token(user_id)
        return {"token": token, "user_id": user_id, "new_user": True}

    # Check if user is disabled
    try:
        dis_cursor = await db.execute("SELECT is_disabled, disabled_reason FROM users WHERE id = ?", (user["id"],))
        dis_row = await dis_cursor.fetchone()
        if dis_row and dis_row["is_disabled"]:
            reason = dis_row["disabled_reason"] or ""
            detail = "Your account has been disabled by an administrator."
            if reason:
                detail += f" Reason: {reason}"
            raise HTTPException(status_code=403, detail=detail)
    except HTTPException:
        raise
    except Exception:
        pass

    if login_cc is not None:
        await db.execute("UPDATE users SET phone_verified = 1 WHERE id = ?", (user["id"],))
        await db.commit()

    token = create_access_token(user["id"])
    return {"token": token, "user_id": user["id"]}


@router.post("/google")
async def google_auth(req: GoogleAuthRequest, db: aiosqlite.Connection = Depends(get_db)):
    """Authenticate or register via Google SSO.

    Accepts a Google ID token from Google Identity Services, verifies it
    server-side, and returns a JWT. Creates a new user if the Google account
    is not yet registered.
    """
    if not GOOGLE_CLIENT_ID:
        raise HTTPException(
            status_code=501,
            detail="Google authentication is not configured. Set GOOGLE_CLIENT_ID env var."
        )

    from google.oauth2 import id_token as google_id_token
    from google.auth.transport import requests as google_requests

    try:
        idinfo = google_id_token.verify_oauth2_token(
            req.id_token, google_requests.Request(), GOOGLE_AUDIENCES
        )
    except ValueError:
        raise HTTPException(status_code=401, detail="Invalid Google ID token")

    google_sub = idinfo["sub"]
    email = idinfo.get("email", "")
    first_name = idinfo.get("given_name", "")
    last_name = idinfo.get("family_name", "")

    if not email:
        raise HTTPException(status_code=400, detail="Google account has no email")

    # Look up by google_id first, then by email
    cursor = await db.execute("SELECT id FROM users WHERE google_id = ?", (google_sub,))
    user = await cursor.fetchone()

    if not user:
        # Check if an account with this email exists (link Google to it)
        cursor = await db.execute("SELECT id FROM users WHERE email = ?", (email,))
        user = await cursor.fetchone()
        if user:
            await db.execute("UPDATE users SET google_id = ? WHERE id = ?", (google_sub, user["id"]))
            await db.commit()

    if user:
        # Check if user is disabled
        try:
            dis_cursor = await db.execute("SELECT is_disabled, disabled_reason FROM users WHERE id = ?", (user["id"],))
            dis_row = await dis_cursor.fetchone()
            if dis_row and dis_row["is_disabled"]:
                reason = dis_row["disabled_reason"] or ""
                detail = "Your account has been disabled by an administrator."
                if reason:
                    detail += f" Reason: {reason}"
                raise HTTPException(status_code=403, detail=detail)
        except HTTPException:
            raise
        except Exception:
            pass

        token = create_access_token(user["id"])
        return {"token": token, "user_id": user["id"]}

    # New user — register
    full_name = f"{first_name} {last_name}".strip() or email.split("@")[0]
    user_code = await generate_user_code(db)
    # Use a placeholder phone since the column is NOT NULL UNIQUE;
    # the user can update it later in their profile.
    placeholder_phone = f"g-{google_sub[:20]}"

    cursor = await db.execute(
        """INSERT INTO users (user_code, first_name, last_name, name, phone, email,
           google_id, notification_preference, sports, locations, sport_positions)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'whatsapp', '', '', '')""",
        (user_code, first_name, last_name, full_name, placeholder_phone, email, google_sub)
    )
    user_id = cursor.lastrowid
    await _assign_roles(db, user_id)
    await db.commit()

    token = create_access_token(user_id)
    return {"token": token, "user_id": user_id, "message": "Registration via Google successful"}


@router.post("/apple")
async def apple_auth(req: AppleAuthRequest, db: aiosqlite.Connection = Depends(get_db)):
    """Authenticate or register via Sign in with Apple.

    Verifies the identity token against Apple's public keys and returns a JWT.
    Creates a new user if the Apple account is not yet registered.
    """
    try:
        signing_key = _apple_jwks.get_signing_key_from_jwt(req.identity_token)
        claims = jwt.decode(
            req.identity_token,
            signing_key.key,
            algorithms=["RS256"],
            audience=APPLE_CLIENT_IDS,
            issuer="https://appleid.apple.com",
        )
    except jwt.PyJWTError:
        raise HTTPException(status_code=401, detail="Invalid Apple identity token")

    apple_sub = claims["sub"]
    email = claims.get("email", "")

    cursor = await db.execute("SELECT id FROM users WHERE apple_id = ?", (apple_sub,))
    user = await cursor.fetchone()

    if not user and email:
        cursor = await db.execute("SELECT id FROM users WHERE email = ?", (email,))
        user = await cursor.fetchone()
        if user:
            await db.execute("UPDATE users SET apple_id = ? WHERE id = ?", (apple_sub, user["id"]))
            await db.commit()

    if user:
        dis_cursor = await db.execute("SELECT is_disabled, disabled_reason FROM users WHERE id = ?", (user["id"],))
        dis_row = await dis_cursor.fetchone()
        if dis_row and dis_row["is_disabled"]:
            reason = dis_row["disabled_reason"] or ""
            detail = "Your account has been disabled by an administrator."
            if reason:
                detail += f" Reason: {reason}"
            raise HTTPException(status_code=403, detail=detail)
        token = create_access_token(user["id"])
        return {"token": token, "user_id": user["id"]}

    first_name = req.given_name or ""
    last_name = req.family_name or ""
    full_name = f"{first_name} {last_name}".strip() or (email.split("@")[0] if email else "Apple User")
    user_code = await generate_user_code(db)
    placeholder_phone = f"a-{apple_sub[:20]}"

    cursor = await db.execute(
        """INSERT INTO users (user_code, first_name, last_name, name, phone, email,
           apple_id, notification_preference, sports, locations, sport_positions)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'whatsapp', '', '', '')""",
        (user_code, first_name, last_name, full_name, placeholder_phone, email or None, apple_sub)
    )
    user_id = cursor.lastrowid
    await _assign_roles(db, user_id)
    await db.commit()

    token = create_access_token(user_id)
    return {"token": token, "user_id": user_id, "message": "Registration via Apple successful"}


@router.post("/change-password")
async def change_password(
    req: ChangePasswordRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Change password. Used for force-change and voluntary change."""
    if len(req.new_password) < 6:
        raise HTTPException(status_code=400, detail="Password must be at least 6 characters")

    cursor = await db.execute("SELECT password_hash, force_password_change FROM users WHERE id = ?", (user_id,))
    user = await cursor.fetchone()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    # If not a forced change, verify current password
    force_change = False
    try:
        force_change = bool(user["force_password_change"])
    except Exception:
        pass

    if not force_change:
        if not req.current_password:
            raise HTTPException(status_code=400, detail="Current password is required")
        if not user["password_hash"]:
            raise HTTPException(status_code=400, detail="No password set on this account. Use Google login or request a password reset.")
        if not verify_password(req.current_password, user["password_hash"]):
            raise HTTPException(status_code=401, detail="Current password is incorrect")

    new_hash = hash_password(req.new_password)
    await db.execute(
        "UPDATE users SET password_hash = ?, force_password_change = 0 WHERE id = ?",
        (new_hash, user_id)
    )
    await db.commit()
    return {"message": "Password changed successfully", "force_logout": True}


@router.post("/forgot-password")
async def forgot_password(
    req: ForgotPasswordRequest,
    db: aiosqlite.Connection = Depends(get_db)
):
    """Send password reset email with a token link."""
    cursor = await db.execute("SELECT id, email FROM users WHERE email = ?", (req.email,))
    user = await cursor.fetchone()
    if not user:
        # Don't reveal if email exists
        return {"message": "If the email is registered, a reset link has been sent."}

    # Generate reset token
    reset_token = uuid.uuid4().hex
    expires = datetime.now(timezone.utc) + timedelta(hours=1)
    await db.execute(
        "UPDATE users SET password_reset_token = ?, password_reset_expires = ? WHERE id = ?",
        (reset_token, expires.isoformat(), user["id"])
    )
    await db.commit()

    # In production, send email with reset link. For demo, return the token.
    return {
        "message": "If the email is registered, a reset link has been sent.",
        "reset_token_demo": reset_token
    }


@router.post("/reset-password-token")
async def reset_password_with_token(
    req: ResetPasswordTokenRequest,
    db: aiosqlite.Connection = Depends(get_db)
):
    """Reset password using a token from forgot-password email."""
    if len(req.new_password) < 6:
        raise HTTPException(status_code=400, detail="Password must be at least 6 characters")

    cursor = await db.execute(
        "SELECT id, password_reset_token, password_reset_expires FROM users WHERE password_reset_token = ?",
        (req.token,)
    )
    user = await cursor.fetchone()
    if not user:
        raise HTTPException(status_code=400, detail="Invalid or expired reset token")

    # Check expiry
    try:
        expires = datetime.fromisoformat(user["password_reset_expires"])
        if expires.tzinfo is None:
            expires = expires.replace(tzinfo=timezone.utc)
        if datetime.now(timezone.utc) > expires:
            raise HTTPException(status_code=400, detail="Reset token has expired")
    except (ValueError, TypeError):
        raise HTTPException(status_code=400, detail="Invalid or expired reset token")

    new_hash = hash_password(req.new_password)
    await db.execute(
        "UPDATE users SET password_hash = ?, force_password_change = 0, password_reset_token = NULL, password_reset_expires = NULL WHERE id = ?",
        (new_hash, user["id"])
    )
    await db.commit()
    return {"message": "Password reset successfully. Please login with your new password.", "force_logout": True}


@router.get("/me")
async def get_profile(
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    import json as json_lib
    cursor = await db.execute(
        """SELECT id, user_code, first_name, last_name, name, display_name, date_of_birth, phone, email,
           notification_preference, sports, locations, sport_positions, profile_pic, created_at
           FROM users WHERE id = ?""",
        (user_id,)
    )
    user = await cursor.fetchone()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    # Get currency and phone_verified safely
    currency = "Rs"
    phone_verified = 0
    upi_id = ""
    games_filter = ""
    theme_pref = ""
    try:
        cursor2 = await db.execute("SELECT currency, phone_verified, payout_upi, games_filter, theme_pref FROM users WHERE id = ?", (user_id,))
        extra = await cursor2.fetchone()
        if extra:
            currency = extra["currency"] or "Rs"
            phone_verified = extra["phone_verified"] or 0
            upi_id = extra["payout_upi"] or ""
            games_filter = extra["games_filter"] or ""
            theme_pref = extra["theme_pref"] or ""
    except Exception:
        pass

    cursor = await db.execute("SELECT role FROM user_roles WHERE user_id = ?", (user_id,))
    roles_rows = await cursor.fetchall()
    roles = [r["role"] for r in roles_rows]

    first_name = user["first_name"] or ""
    last_name = user["last_name"] or ""
    display_name = user["name"] or f"{first_name} {last_name}".strip()
    sports = [s for s in (user["sports"] or "").split(",") if s]
    locations = [loc for loc in (user["locations"] or "").split(",") if loc]
    sport_positions = {}
    if user["sport_positions"]:
        try:
            sport_positions = json_lib.loads(user["sport_positions"])
        except Exception:
            pass

    user_code = ""
    profile_pic = ""
    try:
        user_code = user["user_code"] or ""
    except Exception:
        pass
    try:
        profile_pic = user["profile_pic"] or ""
    except Exception:
        pass

    return {
        "id": user["id"],
        "user_code": user_code,
        "first_name": first_name,
        "last_name": last_name,
        "name": display_name,
        "display_name": user["display_name"] or "",
        "gender": (user["gender"] if "gender" in user.keys() else "") or "",
        "date_of_birth": user["date_of_birth"] or "",
        "phone": user["phone"],
        "country_code": user["country_code"] if "country_code" in user.keys() else "91",
        "email": user["email"],
        "notification_preference": user["notification_preference"],
        "sports": sports,
        "locations": locations,
        "sport_positions": sport_positions,
        "profile_pic": profile_pic,
        "currency": currency,
        "upi_id": upi_id,
        "phone_verified": phone_verified,
        "roles": roles,
        "games_filter": games_filter,
        "theme_pref": theme_pref,
        "created_at": user["created_at"]
    }


class GamesFilterRequest(BaseModel):
    filter: str = ""


@router.put("/me/games-filter")
async def set_games_filter(
    req: GamesFilterRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Remember the user's Games tab filter (e.g. 'active' or 'upcoming,cancelled') across devices."""
    value = req.filter.strip()[:40]
    await db.execute("UPDATE users SET games_filter = ? WHERE id = ?", (value, user_id))
    await db.commit()
    return {"games_filter": value}


class ThemePrefRequest(BaseModel):
    theme: str = "system"


@router.put("/me/theme")
async def set_theme_pref(
    req: ThemePrefRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Remember Light / Dark / System for the user on every device."""
    if req.theme not in ("light", "dark", "system"):
        raise HTTPException(status_code=400, detail="Theme must be light, dark or system")
    await db.execute("UPDATE users SET theme_pref = ? WHERE id = ?", (req.theme, user_id))
    await db.commit()
    return {"theme_pref": req.theme}


@router.put("/me")
async def update_profile(
    req: UpdateProfileRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    updates = []
    params = []
    if req.first_name is not None:
        updates.append("first_name = ?")
        params.append(req.first_name)
    if req.last_name is not None:
        updates.append("last_name = ?")
        params.append(req.last_name)
    if req.first_name is not None or req.last_name is not None:
        # Also update the display name
        cursor = await db.execute("SELECT first_name, last_name FROM users WHERE id = ?", (user_id,))
        current = await cursor.fetchone()
        fn = req.first_name if req.first_name is not None else (current["first_name"] or "")
        ln = req.last_name if req.last_name is not None else (current["last_name"] or "")
        updates.append("name = ?")
        params.append(f"{fn} {ln}".strip())
    if req.display_name is not None:
        dn = req.display_name.strip()
        if len(dn) > 30:
            raise HTTPException(status_code=400, detail="Display name must be 30 characters or fewer")
        updates.append("display_name = ?")
        params.append(dn)
    if req.gender is not None:
        g = req.gender.strip().lower()
        if g not in ("", "male", "female"):
            raise HTTPException(status_code=400, detail="Gender must be male, female or blank")
        updates.append("gender = ?")
        params.append(g)
    if req.date_of_birth is not None:
        dob = req.date_of_birth.strip()
        if dob:
            age = age_from_dob(dob)
            if age is None or age < 3 or age > 100:
                raise HTTPException(status_code=400, detail="Enter a valid date of birth")
        updates.append("date_of_birth = ?")
        params.append(dob)
    if req.email is not None:
        # Check email uniqueness
        cursor = await db.execute("SELECT id FROM users WHERE email = ? AND id != ?", (req.email, user_id))
        if await cursor.fetchone():
            raise HTTPException(status_code=400, detail="Email already in use")
        updates.append("email = ?")
        params.append(req.email)
    if req.notification_preference is not None:
        updates.append("notification_preference = ?")
        params.append(req.notification_preference)
    if req.sports is not None:
        updates.append("sports = ?")
        params.append(",".join(req.sports))
    if req.locations is not None:
        updates.append("locations = ?")
        params.append(",".join(req.locations))
    if req.sport_positions is not None:
        import json as json_lib
        updates.append("sport_positions = ?")
        params.append(json_lib.dumps(req.sport_positions))
    if req.currency is not None:
        updates.append("currency = ?")
        params.append(req.currency)
    if req.upi_id is not None:
        upi = req.upi_id.strip()
        if upi and not re.fullmatch(r"[A-Za-z0-9.\-_]{2,256}@[A-Za-z]{2,64}", upi):
            raise HTTPException(status_code=400, detail="Enter a valid UPI ID, e.g. 98xxxxxx45@okhdfcbank")
        updates.append("payout_upi = ?")
        params.append(upi)
    if req.phone is not None or req.country_code is not None:
        current = await (await db.execute("SELECT phone, country_code FROM users WHERE id = ?", (user_id,))).fetchone()
        try:
            cc, national = validate_phone(req.phone if req.phone is not None else current["phone"],
                                          req.country_code or current["country_code"])
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        cursor = await db.execute(
            "SELECT id FROM users WHERE phone = ? AND country_code = ? AND id != ?", (national, cc, user_id)
        )
        if await cursor.fetchone():
            raise HTTPException(status_code=400, detail="Phone number already in use")
        updates.append("phone = ?")
        params.append(national)
        updates.append("country_code = ?")
        params.append(cc)
        updates.append("phone_verified = ?")
        params.append(0)

    if not updates:
        raise HTTPException(status_code=400, detail="No fields to update")

    params.append(user_id)
    await db.execute(f"UPDATE users SET {', '.join(updates)} WHERE id = ?", params)
    await db.commit()
    result = {"message": "Profile updated"}
    if req.upi_id and req.upi_id.strip():
        from .. import cashfree
        if cashfree.configured():
            from .gateway_router import sync_payout_vendor
            try:
                account = await sync_payout_vendor(db, user_id, req.upi_id.strip())
                result["payout_status"] = account["status"]
            except HTTPException as e:
                result["payout_error"] = e.detail
    return result


class PhoneVerifyConfirm(BaseModel):
    otp: str


async def _own_phone_otp_id(db: aiosqlite.Connection, user_id: int) -> str:
    row = await (await db.execute("SELECT phone, country_code FROM users WHERE id = ?", (user_id,))).fetchone()
    phone = (row["phone"] or "") if row else ""
    if not phone or phone.startswith("e-"):
        raise HTTPException(status_code=400, detail="Add your mobile number and tap Save first")
    return e164(row["country_code"] or "91", phone)


@router.post("/me/verify-phone/request")
async def request_phone_verification(user_id: int = Depends(get_current_user_id), db: aiosqlite.Connection = Depends(get_db)):
    """Send the usual OTP to the user's saved mobile number."""
    return await send_otp(await _own_phone_otp_id(db, user_id))


@router.post("/me/verify-phone/confirm")
async def confirm_phone_verification(req: PhoneVerifyConfirm, user_id: int = Depends(get_current_user_id), db: aiosqlite.Connection = Depends(get_db)):
    if not await check_otp(await _own_phone_otp_id(db, user_id), req.otp.strip()):
        raise HTTPException(status_code=400, detail="Invalid code, please try again")
    await db.execute("UPDATE users SET phone_verified = 1 WHERE id = ?", (user_id,))
    await db.commit()
    return {"phone_verified": 1}


@router.post("/me/profile-pic")
async def upload_profile_pic(
    file: UploadFile = File(...),
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Upload a profile picture for the current user."""
    if not file.content_type or not file.content_type.startswith("image/"):
        raise HTTPException(status_code=400, detail="Only image files are allowed")

    # Limit file size to 5MB using chunked reads
    max_size = 5 * 1024 * 1024
    chunks = []
    total = 0
    while chunk := await file.read(8192):
        total += len(chunk)
        if total > max_size:
            raise HTTPException(status_code=400, detail="File too large. Max 5MB.")
        chunks.append(chunk)
    contents = b"".join(chunks)

    # Generate unique filename
    ext = Path(file.filename or "pic.jpg").suffix or ".jpg"
    filename = f"profile_{user_id}_{uuid.uuid4().hex[:8]}{ext}"
    file_path = UPLOAD_DIR / filename

    # Delete old profile pic if exists
    try:
        cursor = await db.execute("SELECT profile_pic FROM users WHERE id = ?", (user_id,))
        row = await cursor.fetchone()
        if row and row["profile_pic"]:
            old_file = UPLOAD_DIR / row["profile_pic"]
            if old_file.exists():
                old_file.unlink()
    except Exception:
        pass

    # Save file
    with open(file_path, "wb") as f:
        f.write(contents)

    # Update database; the profile photo is also the 'profile' entry in My Photos
    await db.execute("UPDATE users SET profile_pic = ? WHERE id = ?", (filename, user_id))
    for old in await (await db.execute(
        "SELECT id, filename FROM user_photos WHERE user_id = ? AND purpose = 'profile'", (user_id,)
    )).fetchall():
        old_file = UPLOAD_DIR / old["filename"]
        if old["filename"] != filename and old_file.exists():
            old_file.unlink()
        await db.execute("DELETE FROM user_photos WHERE id = ?", (old["id"],))
    await db.execute(
        "INSERT INTO user_photos (user_id, filename, purpose) VALUES (?, ?, 'profile')", (user_id, filename)
    )
    await db.commit()

    return {"message": "Profile picture uploaded", "filename": filename}


@router.get("/profile-pic/{filename}")
async def get_profile_pic(filename: str):
    """Serve a profile picture file."""
    # Sanitize filename to prevent path traversal
    safe_name = Path(filename).name
    file_path = UPLOAD_DIR / safe_name
    if not file_path.exists() or not file_path.is_relative_to(UPLOAD_DIR):
        raise HTTPException(status_code=404, detail="File not found")
    return FileResponse(str(file_path))


VALID_PHOTO_PURPOSES = ('profile', 'soccer', 'cricket', 'badminton', 'basketball', 'hockey')


@router.post("/me/photos")
async def upload_user_photo(
    file: UploadFile = File(...),
    purpose: str = Form("profile"),
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Upload a photo and assign it to a purpose (profile, soccer, cricket, etc.)."""
    if not file.content_type or not file.content_type.startswith("image/"):
        raise HTTPException(status_code=400, detail="Only image files are allowed")

    purpose = purpose.lower().strip()
    if purpose not in VALID_PHOTO_PURPOSES:
        raise HTTPException(status_code=400, detail=f"Invalid purpose. Must be one of: {', '.join(VALID_PHOTO_PURPOSES)}")

    # Limit file size to 5MB using chunked reads
    max_size = 5 * 1024 * 1024
    chunks = []
    total = 0
    while chunk := await file.read(8192):
        total += len(chunk)
        if total > max_size:
            raise HTTPException(status_code=400, detail="File too large. Max 5MB.")
        chunks.append(chunk)
    contents = b"".join(chunks)

    # Generate unique filename
    ext = Path(file.filename or "pic.jpg").suffix or ".jpg"
    filename = f"userphoto_{user_id}_{uuid.uuid4().hex[:8]}{ext}"
    file_path = UPLOAD_DIR / filename

    # Save file
    with open(file_path, "wb") as f:
        f.write(contents)

    # Remove any existing photo with the same purpose for this user
    cursor = await db.execute(
        "SELECT id, filename FROM user_photos WHERE user_id = ? AND purpose = ?",
        (user_id, purpose)
    )
    old = await cursor.fetchone()
    if old:
        old_file = UPLOAD_DIR / old["filename"]
        if old_file.exists():
            old_file.unlink()
        await db.execute("DELETE FROM user_photos WHERE id = ?", (old["id"],))

    # Insert the new photo
    cursor = await db.execute(
        "INSERT INTO user_photos (user_id, filename, purpose) VALUES (?, ?, ?)",
        (user_id, filename, purpose)
    )
    photo_id = cursor.lastrowid
    await db.commit()

    # If this is the 'profile' purpose photo, also update users.profile_pic for backward compat
    if purpose == "profile":
        await db.execute("UPDATE users SET profile_pic = ? WHERE id = ?", (filename, user_id))
        await db.commit()

    return {"message": "Photo uploaded", "id": photo_id, "filename": filename, "purpose": purpose}


@router.get("/me/photos")
async def list_user_photos(
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """List all photos for the current user."""
    cursor = await db.execute(
        "SELECT id, filename, purpose, caption, created_at FROM user_photos WHERE user_id = ? ORDER BY created_at DESC",
        (user_id,)
    )
    rows = await cursor.fetchall()
    photos = [{"id": r["id"], "filename": r["filename"], "purpose": r["purpose"],
               "caption": r["caption"], "created_at": r["created_at"]} for r in rows]

    # Also include the legacy profile_pic if it exists and isn't in user_photos
    cursor = await db.execute("SELECT profile_pic FROM users WHERE id = ?", (user_id,))
    user_row = await cursor.fetchone()
    legacy_pic = user_row["profile_pic"] if user_row else ""
    if legacy_pic:
        has_profile = any(p["purpose"] == "profile" for p in photos)
        if not has_profile:
            photos.insert(0, {"id": 0, "filename": legacy_pic, "purpose": "profile",
                              "caption": "", "created_at": ""})

    return {"photos": photos}


@router.put("/me/photos/{photo_id}/purpose")
async def update_photo_purpose(
    photo_id: int,
    purpose: str = "profile",
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Change the purpose of an existing photo."""
    purpose = purpose.lower().strip()
    if purpose not in VALID_PHOTO_PURPOSES:
        raise HTTPException(status_code=400, detail=f"Invalid purpose. Must be one of: {', '.join(VALID_PHOTO_PURPOSES)}")

    # Verify photo belongs to user
    cursor = await db.execute(
        "SELECT id, filename FROM user_photos WHERE id = ? AND user_id = ?",
        (photo_id, user_id)
    )
    photo = await cursor.fetchone()
    if not photo:
        raise HTTPException(status_code=404, detail="Photo not found")

    # Remove any existing photo with the target purpose (one photo per purpose)
    cursor = await db.execute(
        "SELECT id, filename FROM user_photos WHERE user_id = ? AND purpose = ? AND id != ?",
        (user_id, purpose, photo_id)
    )
    old = await cursor.fetchone()
    if old:
        old_file = UPLOAD_DIR / old["filename"]
        if old_file.exists():
            old_file.unlink()
        await db.execute("DELETE FROM user_photos WHERE id = ?", (old["id"],))

    await db.execute("UPDATE user_photos SET purpose = ? WHERE id = ?", (purpose, photo_id))
    await db.commit()

    # Update users.profile_pic for backward compat
    if purpose == "profile":
        await db.execute("UPDATE users SET profile_pic = ? WHERE id = ?", (photo["filename"], user_id))
    else:
        await db.execute(
            "UPDATE users SET profile_pic = '' WHERE id = ? AND profile_pic = ?", (user_id, photo["filename"])
        )
    await db.commit()

    return {"message": "Photo purpose updated", "purpose": purpose}


@router.delete("/me/photos/{photo_id}")
async def delete_user_photo(
    photo_id: int,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Delete a user photo."""
    cursor = await db.execute(
        "SELECT id, filename, purpose FROM user_photos WHERE id = ? AND user_id = ?",
        (photo_id, user_id)
    )
    photo = await cursor.fetchone()
    if not photo:
        raise HTTPException(status_code=404, detail="Photo not found")

    # Delete file from disk
    file_path = UPLOAD_DIR / photo["filename"]
    if file_path.exists():
        file_path.unlink()

    was_profile = photo["purpose"] == "profile"
    await db.execute("DELETE FROM user_photos WHERE id = ?", (photo_id,))
    await db.commit()

    # Sport photos never become the profile photo
    if was_profile:
        await db.execute("UPDATE users SET profile_pic = '' WHERE id = ?", (user_id,))
        await db.commit()

    return {"message": "Photo deleted"}


@router.get("/user/{target_user_id}/photos")
async def get_user_photos(
    target_user_id: int,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Get all photos for a given user (public view)."""
    cursor = await db.execute(
        "SELECT id, filename, purpose, created_at FROM user_photos WHERE user_id = ? ORDER BY created_at DESC",
        (target_user_id,)
    )
    rows = await cursor.fetchall()
    photos = [{"id": r["id"], "filename": r["filename"], "purpose": r["purpose"],
               "created_at": r["created_at"]} for r in rows]

    # Fallback: include legacy profile_pic if no photos in user_photos table
    if not photos:
        cursor = await db.execute("SELECT profile_pic FROM users WHERE id = ?", (target_user_id,))
        user_row = await cursor.fetchone()
        legacy_pic = user_row["profile_pic"] if user_row else ""
        if legacy_pic:
            photos.append({"id": 0, "filename": legacy_pic, "purpose": "profile", "created_at": ""})

    return {"photos": photos}


class PayFirstRequest(BaseModel):
    pay_first: bool


@router.put("/user/{target_user_id}/pay-first")
async def set_pay_first(
    target_user_id: int,
    req: PayFirstRequest,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Moderators/Admins: a pay-first player is added to a game's list only after paying."""
    allowed = await (await db.execute(
        "SELECT 1 FROM user_roles WHERE user_id = ? AND role IN ('admin', 'moderator')", (user_id,)
    )).fetchone()
    if not allowed:
        raise HTTPException(status_code=403, detail="Only moderators and admins can change this")
    cursor = await db.execute(
        "UPDATE users SET always_prepay = ? WHERE id = ?", (1 if req.pay_first else 0, target_user_id)
    )
    if cursor.rowcount == 0:
        raise HTTPException(status_code=404, detail="User not found")
    await db.commit()
    return {"pay_first": req.pay_first}


@router.get("/user/{target_user_id}/summary")
async def get_user_summary(
    target_user_id: int,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Everything the shared player popup shows. Contact details are visible to the
    player themself and to admins, moderators and ground managers; others see a masked phone."""
    import json as json_lib
    from .games_router import _build_rankings

    cursor = await db.execute("SELECT * FROM users WHERE id = ?", (target_user_id,))
    u = await cursor.fetchone()
    if not u:
        raise HTTPException(status_code=404, detail="Player not found")

    cursor = await db.execute(
        "SELECT 1 FROM user_roles WHERE user_id = ? AND role IN ('admin', 'moderator', 'ground_management')",
        (user_id,),
    )
    full = user_id == target_user_id or (await cursor.fetchone()) is not None
    from ..database import get_app_setting
    phone_public = "phone_visible" in await get_app_setting(db, 'player_name_display', 'first_phone_masked')
    can_set_pay_first = await (await db.execute(
        "SELECT 1 FROM user_roles WHERE user_id = ? AND role IN ('admin', 'moderator')", (user_id,)
    )).fetchone() is not None

    cursor = await db.execute("SELECT role FROM user_roles WHERE user_id = ?", (target_user_id,))
    roles = [r["role"] for r in await cursor.fetchall()]

    positions = {}
    if u["sport_positions"]:
        try:
            positions = json_lib.loads(u["sport_positions"])
        except Exception:
            pass

    rankings = await _build_rankings(db)
    me = dict(next((r for r in rankings if r["user_id"] == target_user_id), {}))
    if not me.get("games_played"):
        me["games_played"] = (await (await db.execute(
            """SELECT COUNT(DISTINCT gp.game_id) AS n FROM game_players gp JOIN games g ON g.id = gp.game_id
               WHERE gp.user_id = ? AND gp.status = 'selected' AND g.status = 'completed'""", (target_user_id,)
        )).fetchone())["n"] or 0

    cursor = await db.execute(
        "SELECT id, filename, purpose, created_at FROM user_photos WHERE user_id = ? ORDER BY created_at DESC",
        (target_user_id,),
    )
    photos = [dict(r) for r in await cursor.fetchall()]
    if u["profile_pic"] and not any(p["purpose"] == "profile" for p in photos):
        photos.insert(0, {"id": 0, "filename": u["profile_pic"], "purpose": "profile", "created_at": ""})
    photos.sort(key=lambda p: p["purpose"] != "profile")
    profile_photo = next((p["filename"] for p in photos if p["purpose"] == "profile"), "")

    cursor = await db.execute(
        """SELECT dm.id, dm.file_path, dm.caption, dm.created_at, g.id AS game_id, g.ground_name, g.game_date
           FROM discussion_media dm JOIN games g ON dm.game_id = g.id
           WHERE dm.user_id = ? AND dm.media_type LIKE 'image%'
           ORDER BY dm.created_at DESC LIMIT 30""",
        (target_user_id,),
    )
    game_photos = [dict(r) for r in await cursor.fetchall()]

    cursor = await db.execute(
        """SELECT g.ground_name, COUNT(*) AS games FROM game_players gp JOIN games g ON gp.game_id = g.id
           WHERE gp.user_id = ? AND g.status = 'completed' AND gp.status NOT IN ('waiting', 'awaiting_payment')
           GROUP BY g.ground_name ORDER BY games DESC""",
        (target_user_id,),
    )
    grounds = [dict(r) for r in await cursor.fetchall()]

    first_name = u["first_name"] or ""
    last_name = u["last_name"] or ""
    return {
        "id": u["id"],
        "user_code": u["user_code"] or "",
        "name": u["name"] or f"{first_name} {last_name}".strip(),
        "first_name": first_name,
        "last_name": last_name,
        "display_name": u["display_name"] or "",
        "gender": (u["gender"] if "gender" in u.keys() else "") or "",
        "phone": u["phone"] if full or phone_public else mask_phone(u["phone"]),
        "email": (u["email"] or "") if full else "",
        "contact_visible": full,
        "pay_first": bool(u["always_prepay"]) if can_set_pay_first else False,
        "can_set_pay_first": can_set_pay_first,
        "age": age_from_dob(u["date_of_birth"]),
        "sports": [s for s in (u["sports"] or "").split(",") if s],
        "sport_positions": positions,
        "locations": [x for x in (u["locations"] or "").split(",") if x],
        "roles": roles,
        "member_since": u["created_at"] or "",
        "profile_pic": profile_photo,
        "stats": {
            "rank": me.get("rank"),
            "games_played": me.get("games_played", 0),
            "potd_wins": me.get("potd_wins", 0),
            "potd_points": me.get("potd_points", 0),
            "goals": me.get("total_goals", 0),
        },
        "grounds": grounds,
        "photos": photos,
        "game_photos": game_photos,
    }


@router.get("/user/{target_user_id}/sport-photo/{sport}")
async def get_user_sport_photo(
    target_user_id: int,
    sport: str,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Get the photo filename for a user for a specific sport. Falls back to profile photo."""
    sport = sport.lower().strip()

    # Try sport-specific photo first
    cursor = await db.execute(
        "SELECT filename FROM user_photos WHERE user_id = ? AND purpose = ?",
        (target_user_id, sport)
    )
    row = await cursor.fetchone()
    if row:
        return {"filename": row["filename"], "purpose": sport}

    # Fall back to profile photo from user_photos
    cursor = await db.execute(
        "SELECT filename FROM user_photos WHERE user_id = ? AND purpose = 'profile'",
        (target_user_id,)
    )
    row = await cursor.fetchone()
    if row:
        return {"filename": row["filename"], "purpose": "profile"}

    # Fall back to legacy profile_pic
    cursor = await db.execute("SELECT profile_pic FROM users WHERE id = ?", (target_user_id,))
    user_row = await cursor.fetchone()
    pic = user_row["profile_pic"] if user_row else ""
    return {"filename": pic, "purpose": "profile"}


@router.get("/user/{target_user_id}/persona")
async def get_user_persona(
    target_user_id: int,
    user_id: int = Depends(get_current_user_id),
    db: aiosqlite.Connection = Depends(get_db)
):
    """Get a user's full persona: profile, ranks across sports, grounds they play on."""
    import json as json_lib

    cursor = await db.execute(
        "SELECT id, user_code, first_name, last_name, name, phone, sports, locations, sport_positions, profile_pic FROM users WHERE id = ?",
        (target_user_id,)
    )
    user = await cursor.fetchone()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    user_code = ""
    profile_pic = ""
    try:
        user_code = user["user_code"] or ""
    except Exception:
        pass
    try:
        profile_pic = user["profile_pic"] or ""
    except Exception:
        pass

    first_name = user["first_name"] or ""
    last_name = user["last_name"] or ""
    display_name = user["name"] or f"{first_name} {last_name}".strip()
    sports = [s for s in (user["sports"] or "").split(",") if s]
    sport_positions = {}
    if user["sport_positions"]:
        try:
            sport_positions = json_lib.loads(user["sport_positions"])
        except Exception:
            pass

    # Get roles
    cursor = await db.execute("SELECT role FROM user_roles WHERE user_id = ?", (target_user_id,))
    roles_rows = await cursor.fetchall()
    roles = [r["role"] for r in roles_rows]

    # Get POTD points per sport (3 for 1st pref, 2 for 2nd, 1 for 3rd)
    sport_rankings = []
    try:
        cursor = await db.execute(
            """SELECT g.sport_type,
                SUM(CASE WHEN pv.preference = 1 THEN 3 WHEN pv.preference = 2 THEN 2 WHEN pv.preference = 3 THEN 1 ELSE 0 END) as points,
                COUNT(DISTINCT pv.game_id) as games_voted
            FROM potd_votes pv
            JOIN games g ON pv.game_id = g.id
            WHERE pv.player_id = ?
            GROUP BY g.sport_type
            ORDER BY points DESC""",
            (target_user_id,)
        )
        rows = await cursor.fetchall()
        for row in rows:
            # Get rank for this sport
            rank_cursor = await db.execute(
                """SELECT player_id, SUM(CASE WHEN pv2.preference = 1 THEN 3 WHEN pv2.preference = 2 THEN 2 WHEN pv2.preference = 3 THEN 1 ELSE 0 END) as pts
                FROM potd_votes pv2
                JOIN games g2 ON pv2.game_id = g2.id
                WHERE g2.sport_type = ?
                GROUP BY player_id
                ORDER BY pts DESC""",
                (row["sport_type"],)
            )
            rank_rows = await rank_cursor.fetchall()
            rank = 1
            for i, rr in enumerate(rank_rows):
                if rr["player_id"] == target_user_id:
                    rank = i + 1
                    break
            sport_rankings.append({
                "sport": row["sport_type"],
                "points": row["points"],
                "rank": rank,
                "games_voted": row["games_voted"],
            })
    except Exception:
        pass

    # Get goals per sport
    goal_stats = []
    try:
        cursor = await db.execute(
            """SELECT g.sport_type, SUM(gs.goals) as total_goals
            FROM goal_scorers gs
            JOIN games g ON gs.game_id = g.id
            WHERE gs.user_id = ?
            GROUP BY g.sport_type
            ORDER BY total_goals DESC""",
            (target_user_id,)
        )
        rows = await cursor.fetchall()
        for row in rows:
            goal_stats.append({
                "sport": row["sport_type"],
                "total_goals": row["total_goals"],
            })
    except Exception:
        pass

    # Get grounds this user plays on
    grounds_played = []
    try:
        cursor = await db.execute(
            """SELECT DISTINCT g.ground_name FROM games g
            JOIN game_players gp ON gp.game_id = g.id
            WHERE gp.user_id = ? AND gp.status = 'selected'
            ORDER BY g.ground_name""",
            (target_user_id,)
        )
        rows = await cursor.fetchall()
        for row in rows:
            # Try to get ground_code for this ground
            ground_code_display = ""
            try:
                parts = row["ground_name"].split(" - ")
                if len(parts) == 2:
                    gc = await db.execute(
                        "SELECT ground_code FROM grounds WHERE location = ? AND name = ?",
                        (parts[0].strip(), parts[1].strip())
                    )
                    gr = await gc.fetchone()
                    if gr and gr["ground_code"]:
                        ground_code_display = f"{gr['ground_code']}-{row['ground_name'].replace(' - ', '-').replace(' ', '')}"
            except Exception:
                pass
            grounds_played.append({
                "ground_name": row["ground_name"],
                "ground_code_display": ground_code_display,
            })
    except Exception:
        pass

    # Total games played
    cursor = await db.execute(
        "SELECT COUNT(DISTINCT game_id) as cnt FROM game_players WHERE user_id = ? AND status = 'selected'",
        (target_user_id,)
    )
    total_games = (await cursor.fetchone())["cnt"] or 0

    # Get sport-specific photos map
    sport_photos: dict[str, str] = {}
    try:
        cursor = await db.execute(
            "SELECT purpose, filename FROM user_photos WHERE user_id = ?",
            (target_user_id,)
        )
        photo_rows = await cursor.fetchall()
        for pr in photo_rows:
            sport_photos[pr["purpose"]] = pr["filename"]
    except Exception:
        pass
    # If no profile photo in user_photos, use legacy profile_pic
    if "profile" not in sport_photos and profile_pic:
        sport_photos["profile"] = profile_pic

    return {
        "id": user["id"],
        "user_code": user_code,
        "first_name": first_name,
        "last_name": last_name,
        "name": display_name,
        "phone": user["phone"],
        "country_code": user["country_code"] if "country_code" in user.keys() else "91",
        "sports": sports,
        "sport_positions": sport_positions,
        "profile_pic": profile_pic,
        "sport_photos": sport_photos,
        "roles": roles,
        "sport_rankings": sport_rankings,
        "goal_stats": goal_stats,
        "grounds_played": grounds_played,
        "total_games_played": total_games,
    }


@router.post("/delete-account")
async def delete_account(req: DeleteAccountRequest, db: aiosqlite.Connection = Depends(get_db)):
    """Public endpoint for account deletion (Play Store requirement).
    Verifies phone + password, then soft-deletes the user.
    Data is retained for 90 days (user can re-join). After 90 days,
    phone and email are replaced with dummy values."""
    cursor = await db.execute(
        "SELECT id, password_hash, deleted_at FROM users WHERE phone = ?", (req.phone,)
    )
    user = await cursor.fetchone()
    if not user:
        raise HTTPException(status_code=404, detail="No account found with this phone number")
    if user["deleted_at"]:
        raise HTTPException(status_code=400, detail="This account is already marked for deletion")
    if not user["password_hash"] or not verify_password(req.password, user["password_hash"]):
        raise HTTPException(status_code=401, detail="Invalid password")

    user_id = user["id"]
    now = datetime.now(timezone.utc).isoformat()

    # Soft-delete: mark the account as deleted, keep all data for 90 days
    await db.execute(
        "UPDATE users SET deleted_at = ?, deletion_reason = ? WHERE id = ?",
        (now, req.reason or '', user_id)
    )
    await db.commit()

    return {
        "message": "Account scheduled for deletion. Your data will be retained for 90 days. "
                   "If you log back in within 90 days, your account will be restored."
    }


@router.post("/delete-account-auth")
async def delete_account_authenticated(
    db: aiosqlite.Connection = Depends(get_db),
    user_id: int = Depends(get_current_user_id)
):
    """Authenticated endpoint: delete the currently logged-in user's account."""
    cursor = await db.execute(
        "SELECT id, deleted_at FROM users WHERE id = ?", (user_id,)
    )
    user = await cursor.fetchone()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    if user["deleted_at"]:
        raise HTTPException(status_code=400, detail="Account is already marked for deletion")

    now = datetime.now(timezone.utc).isoformat()
    await db.execute(
        "UPDATE users SET deleted_at = ?, deletion_reason = 'User requested deletion from app' WHERE id = ?",
        (now, user_id)
    )
    await db.commit()

    return {
        "message": "Account scheduled for deletion. Your data will be retained for 90 days. "
                   "If you log back in within 90 days, your account will be restored."
    }


@router.post("/purge-deleted-accounts")
async def purge_deleted_accounts(db: aiosqlite.Connection = Depends(get_db)):
    """Purge accounts that were soft-deleted more than 90 days ago.
    Replaces phone and email with dummy values so the user record becomes anonymous.
    Call this periodically (e.g. via cron or on app startup)."""
    cutoff = (datetime.now(timezone.utc) - timedelta(days=90)).isoformat()
    cursor = await db.execute(
        "SELECT id FROM users WHERE deleted_at IS NOT NULL AND deleted_at < ?", (cutoff,)
    )
    rows = await cursor.fetchall()
    purged = 0
    for row in rows:
        uid = row["id"]
        dummy_phone = f"deleted_{uid}_{random.randint(10000,99999)}"
        dummy_email = f"deleted_{uid}@purged.turfbooking.app"
        await db.execute(
            "UPDATE users SET phone = ?, email = ?, name = 'Deleted User', "
            "first_name = 'Deleted', last_name = 'User', profile_pic = '', "
            "password_hash = NULL, google_id = NULL WHERE id = ?",
            (dummy_phone, dummy_email, uid)
        )
        # Clean up related data
        await db.execute("DELETE FROM game_players WHERE user_id = ?", (uid,))
        await db.execute("DELETE FROM potd_votes WHERE voter_id = ? OR voted_for_id = ?", (uid, uid))
        await db.execute("DELETE FROM payments WHERE user_id = ?", (uid,))
        await db.execute("DELETE FROM notifications WHERE user_id = ?", (uid,))
        await db.execute("DELETE FROM user_photos WHERE user_id = ?", (uid,))
        await db.execute("DELETE FROM ground_members WHERE user_id = ?", (uid,))
        await db.execute("DELETE FROM ground_join_requests WHERE user_id = ?", (uid,))
        await db.execute("DELETE FROM notification_settings WHERE user_id = ?", (uid,))
        await db.execute("DELETE FROM ground_alert_pauses WHERE user_id = ?", (uid,))
        await db.execute("DELETE FROM user_roles WHERE user_id = ?", (uid,))
        purged += 1
    await db.commit()
    return {"purged": purged}
