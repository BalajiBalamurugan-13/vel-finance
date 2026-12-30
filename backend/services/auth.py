"""
Private Family Authentication for VEL Finance DL (Requirement 4).

Design guarantees:
- Uses DL's OWN Supabase project (never Group Finance's database or credentials).
- Supports BOTH modern Supabase keys (`sb_publishable_*`, `sb_secret_*`) and
  legacy JWT keys (`anon`, `service_role`).
- Validates every protected API request live against DL's Supabase Auth
  (`/auth/v1/user`) after fast-rejecting malformed or expired JWTs locally.
- Enforces a server-side approved-email allowlist (`DL_ALLOWED_EMAILS`).
  Additional family members can be added purely via config — zero code edits.
- Fails closed (503) whenever auth configuration (`DL_SUPABASE_URL`, auth key,
  or `DL_ALLOWED_EMAILS`) is missing.
- Never logs or returns passwords, tokens, or Supabase secret keys.
"""
from __future__ import annotations

import base64
import json
import os
import threading
import time
from datetime import datetime, timezone
from typing import Optional

import httpx
from fastapi import Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

bearer_scheme = HTTPBearer(auto_error=False)

AUTH_HTTP_TIMEOUT = 15.0
_shared_client_lock = threading.Lock()
_shared_client: Optional[httpx.Client] = None


def _get_shared_http_client() -> httpx.Client:
    """
    Shared keep-alive HTTP client for Supabase Auth calls.
    Reuses TCP/TLS connections across requests (saves ~100ms/call) while
    still validating every token live against `/auth/v1/user`.
    """
    global _shared_client
    if _shared_client is None or _shared_client.is_closed:
        with _shared_client_lock:
            if _shared_client is None or _shared_client.is_closed:
                _shared_client = httpx.Client(
                    timeout=AUTH_HTTP_TIMEOUT,
                    limits=httpx.Limits(
                        max_connections=20,
                        max_keepalive_connections=10,
                        keepalive_expiry=30.0,
                    ),
                )
    return _shared_client


def _http_client() -> httpx.Client:
    """Context-safe shim returning the shared keep-alive client (without closing on exit)."""
    return _SharedClientProxy(_get_shared_http_client())


class _SharedClientProxy:
    def __init__(self, client: httpx.Client) -> None:
        self._client = client

    def __enter__(self) -> httpx.Client:
        return self._client

    def __exit__(self, *args) -> bool:
        return False

    def get(self, *args, **kwargs):
        return self._client.get(*args, **kwargs)

    def post(self, *args, **kwargs):
        return self._client.post(*args, **kwargs)


def get_supabase_url() -> str:
    return (os.getenv("DL_SUPABASE_URL") or os.getenv("SUPABASE_URL") or "").strip().rstrip("/")


def get_supabase_secret_key() -> str:
    return (
        os.getenv("DL_SUPABASE_SECRET_KEY")
        or os.getenv("SUPABASE_SECRET_KEY")
        or os.getenv("SUPABASE_SERVICE_ROLE_KEY")
        or os.getenv("SUPABASE_KEY")
        or ""
    ).strip()


def get_supabase_auth_key() -> str:
    """
    Key used for user-scoped GoTrue requests (`/auth/v1/token`, `/auth/v1/user`, `/auth/v1/logout`).
    Prefers DL's publishable/anon key; falls back to the backend secret key if no separate auth key is set.
    """
    return (
        os.getenv("DL_SUPABASE_AUTH_KEY")
        or os.getenv("DL_SUPABASE_PUBLISHABLE_KEY")
        or os.getenv("SUPABASE_PUBLISHABLE_KEY")
        or os.getenv("SUPABASE_ANON_KEY")
        or get_supabase_secret_key()
    ).strip()


def get_allowed_emails() -> frozenset[str]:
    raw = os.getenv("DL_ALLOWED_EMAILS") or ""
    emails = {
        part.strip().lower()
        for part in raw.replace(";", ",").split(",")
        if part.strip()
    }
    return frozenset(emails)


def is_production_env() -> bool:
    env = (os.getenv("DL_ENV") or os.getenv("ENVIRONMENT") or os.getenv("APP_ENV") or "").strip().lower()
    render = (os.getenv("RENDER") or "").strip().lower()
    return env in ("prod", "production") or render in ("true", "1", "yes")


def is_auth_configured() -> bool:
    return bool(get_supabase_url() and get_supabase_auth_key() and get_allowed_emails())


def _require_auth_config() -> tuple[str, str, frozenset[str]]:
    url = get_supabase_url()
    auth_key = get_supabase_auth_key()
    allowed = get_allowed_emails()
    if not url or not auth_key or not allowed:
        raise HTTPException(
            status_code=503,
            detail="Authentication configuration is missing. Access is disabled until DL_SUPABASE_URL, auth key, and DL_ALLOWED_EMAILS are configured.",
        )
    return url, auth_key, allowed


def _is_legacy_jwt_key(key: str) -> bool:
    return bool(key) and not key.startswith("sb_") and len(key.split(".")) == 3


def _build_supabase_headers(api_key: str, user_access_token: Optional[str] = None) -> dict[str, str]:
    headers = {
        "apikey": api_key,
        "Content-Type": "application/json",
    }
    if user_access_token:
        headers["Authorization"] = f"Bearer {user_access_token}"
    elif _is_legacy_jwt_key(api_key):
        # Legacy JWT keys require Authorization: Bearer <key>; modern sb_* keys use apikey header only.
        headers["Authorization"] = f"Bearer {api_key}"
    return headers


def _fast_check_jwt_expiry(access_token: str) -> None:
    """
    Fast local check for malformed or already-expired JWT tokens before calling Supabase.
    Does NOT trust the signature — full verification happens live via Supabase Auth `/auth/v1/user`.
    """
    parts = access_token.split(".")
    if len(parts) != 3:
        raise HTTPException(
            status_code=401,
            detail="Invalid authentication token.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    try:
        padded = parts[1] + "=" * (-len(parts[1]) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded).decode("utf-8"))
    except Exception:
        raise HTTPException(
            status_code=401,
            detail="Invalid authentication token.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    exp = payload.get("exp")
    if isinstance(exp, (int, float)) and exp <= time.time():
        raise HTTPException(
            status_code=401,
            detail="Session expired. Please sign in again.",
            headers={"WWW-Authenticate": "Bearer"},
        )


def _is_user_banned(user_obj: dict) -> bool:
    banned_until = user_obj.get("banned_until")
    if not banned_until:
        return False
    try:
        raw = str(banned_until).replace("Z", "+00:00")
        dt = datetime.fromisoformat(raw)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt > datetime.now(timezone.utc)
    except ValueError:
        return True


def _validate_user_authorization(user_obj: dict, allowed_emails: frozenset[str]) -> dict:
    email = (user_obj.get("email") or "").strip().lower()
    if not email:
        raise HTTPException(
            status_code=403,
            detail="Authenticated account has no email address.",
        )
    if not user_obj.get("email_confirmed_at"):
        raise HTTPException(
            status_code=403,
            detail="Email address is not verified yet.",
        )
    if _is_user_banned(user_obj):
        raise HTTPException(
            status_code=403,
            detail="This account has been disabled.",
        )
    if email not in allowed_emails:
        raise HTTPException(
            status_code=403,
            detail="This account is not authorized to access VEL Finance DL.",
        )
    return {
        "id": user_obj.get("id"),
        "email": email,
    }


def verify_access_token_live(access_token: str) -> dict:
    url, auth_key, allowed = _require_auth_config()
    if not access_token or not access_token.strip():
        raise HTTPException(
            status_code=401,
            detail="Authentication required.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    token = access_token.strip()
    _fast_check_jwt_expiry(token)

    try:
        with _http_client() as client:
            resp = client.get(
                f"{url}/auth/v1/user",
                headers=_build_supabase_headers(auth_key, user_access_token=token),
            )
    except httpx.HTTPError:
        raise HTTPException(
            status_code=503,
            detail="Authentication service is temporarily unreachable. Please retry.",
        )

    if resp.status_code in (401, 403):
        raise HTTPException(
            status_code=401,
            detail="Invalid or expired session. Please sign in again.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if resp.status_code != 200:
        raise HTTPException(
            status_code=503,
            detail="Authentication verification failed. Please retry.",
        )

    try:
        user_obj = resp.json()
    except ValueError:
        raise HTTPException(status_code=503, detail="Invalid response from authentication service.")

    return _validate_user_authorization(user_obj, allowed)


def require_approved_user(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
) -> dict:
    """FastAPI dependency protecting every sensitive DL route."""
    _require_auth_config()
    if credentials is None or (credentials.scheme or "").lower() != "bearer" or not credentials.credentials:
        raise HTTPException(
            status_code=401,
            detail="Authentication required.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return verify_access_token_live(credentials.credentials)


def sign_out_token(access_token: Optional[str]) -> None:
    """Best-effort session revocation on DL Supabase Auth. Never raises on network failure."""
    if not access_token or not access_token.strip():
        return
    url = get_supabase_url()
    auth_key = get_supabase_auth_key()
    if not url or not auth_key:
        return
    try:
        with _http_client() as client:
            client.post(
                f"{url}/auth/v1/logout",
                headers=_build_supabase_headers(auth_key, user_access_token=access_token.strip()),
            )
    except httpx.HTTPError:
        pass


def _build_session_response(payload: dict, allowed_emails: frozenset[str]) -> dict:
    access_token = payload.get("access_token")
    refresh_token = payload.get("refresh_token")
    user_obj = payload.get("user") or {}

    if not access_token or not refresh_token:
        raise HTTPException(status_code=502, detail="Authentication service returned an incomplete session.")

    try:
        safe_user = _validate_user_authorization(user_obj, allowed_emails)
    except HTTPException:
        # Immediately revoke token so an unapproved/unconfirmed account never holds a live session
        sign_out_token(access_token)
        raise

    expires_in = int(payload.get("expires_in") or 3600)
    expires_at = payload.get("expires_at")
    if not isinstance(expires_at, (int, float)):
        expires_at = int(time.time()) + expires_in

    return {
        "access_token": access_token,
        "refresh_token": refresh_token,
        "token_type": "bearer",
        "expires_in": expires_in,
        "expires_at": int(expires_at),
        "user": safe_user,
    }


def sign_in_with_password(email: str, password: str) -> dict:
    url, auth_key, allowed = _require_auth_config()
    norm_email = (email or "").strip().lower()
    if not norm_email or not password:
        raise HTTPException(status_code=400, detail="Email and password are required.")

    try:
        with _http_client() as client:
            resp = client.post(
                f"{url}/auth/v1/token?grant_type=password",
                headers=_build_supabase_headers(auth_key),
                json={"email": norm_email, "password": password},
            )
    except httpx.HTTPError:
        raise HTTPException(
            status_code=503,
            detail="Authentication service is temporarily unreachable. Please retry.",
        )

    if resp.status_code in (400, 401):
        raise HTTPException(status_code=401, detail="Invalid email or password.")
    if resp.status_code == 429:
        raise HTTPException(status_code=429, detail="Too many sign-in attempts. Please wait and try again.")
    if resp.status_code != 200:
        raise HTTPException(status_code=503, detail="Sign-in service returned an error. Please retry.")

    try:
        payload = resp.json()
    except ValueError:
        raise HTTPException(status_code=502, detail="Invalid response from authentication service.")

    return _build_session_response(payload, allowed)


def refresh_with_token(refresh_token: str) -> dict:
    url, auth_key, allowed = _require_auth_config()
    token = (refresh_token or "").strip()
    if not token:
        raise HTTPException(status_code=401, detail="Refresh token is required.")

    try:
        with _http_client() as client:
            resp = client.post(
                f"{url}/auth/v1/token?grant_type=refresh_token",
                headers=_build_supabase_headers(auth_key),
                json={"refresh_token": token},
            )
    except httpx.HTTPError:
        raise HTTPException(
            status_code=503,
            detail="Authentication service is temporarily unreachable. Please retry.",
        )

    if resp.status_code in (400, 401, 403):
        raise HTTPException(status_code=401, detail="Session expired. Please sign in again.")
    if resp.status_code != 200:
        raise HTTPException(status_code=503, detail="Token refresh failed. Please retry.")

    try:
        payload = resp.json()
    except ValueError:
        raise HTTPException(status_code=502, detail="Invalid response from authentication service.")

    return _build_session_response(payload, allowed)
