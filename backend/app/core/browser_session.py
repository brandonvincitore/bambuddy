"""Opt-in browser transport for the existing, revocable login JWT.

Only the HttpOnly cookie carries the JWT. The SPA uses a session-bound CSRF
marker in the same Authorization header its fetches already send. A browser
cannot add that header to a form/image request, and a stale tab cannot act on
another login's cookie. Native clients continue to use ordinary bearer tokens.
"""

import hashlib
import secrets
from datetime import timedelta

from fastapi import Request, Response
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.datastructures import MutableHeaders
from starlette.responses import JSONResponse

from backend.app.core.auth import ACCESS_TOKEN_EXPIRE_MINUTES, create_access_token, resolve_session_max_minutes
from backend.app.core.config import settings

COOKIE = "bambuddy_session"
COOKIE_PATH = "/api/v1"
SESSION_HEADER = "X-Bambuddy-Session"
MARKER_PREFIX = "browser."


def _marker(token: str) -> str:
    # A one-way fingerprint of a signed, high-entropy credential. No copy of
    # the credential (including its claims) reaches JavaScript.
    return MARKER_PREFIX + hashlib.sha256(token.encode()).hexdigest()


async def issue_login_token(db: AsyncSession, request: Request, response: Response, username: str) -> str:
    """Only called after the last authentication factor has succeeded."""
    mode = request.headers.get(SESSION_HEADER)
    minutes = await resolve_session_max_minutes(db)
    if mode == "session":
        minutes = min(minutes, ACCESS_TOKEN_EXPIRE_MINUTES)
    elif mode != "persistent" and settings.bambuddy_bearer_max_hours is not None:
        minutes = min(minutes, settings.bambuddy_bearer_max_hours * 60)
    token = create_access_token({"sub": username}, expires_delta=timedelta(minutes=minutes))
    response.headers["Cache-Control"] = "no-store"
    if mode not in ("session", "persistent"):
        return token

    response.set_cookie(
        COOKIE,
        token,
        path=COOKIE_PATH,
        httponly=True,
        secure=request.url.scheme == "https",
        samesite="strict",
        max_age=minutes * 60 if mode == "persistent" else None,
    )
    return _marker(token)


def restore_marker(request: Request) -> str | None:
    """The SPA still has to verify the session at /auth/me before showing it."""
    token = request.cookies.get(COOKIE)
    if token and request.headers.get(SESSION_HEADER) == "restore":
        return _marker(token)
    return None


def clear_browser_session(request: Request, response: Response) -> None:
    if getattr(request.state, "browser_session", False):
        response.delete_cookie(
            COOKIE, path=COOKIE_PATH, httponly=True, secure=request.url.scheme == "https", samesite="strict"
        )


def bind_browser_session(request: Request) -> JSONResponse | None:
    """Require explicit same-origin opt-in, then run the normal JWT checks.

    Adapt the header before the gateway and *all* route dependencies, including
    scoped media routes with their own checks. Never authenticate by cookie
    alone. No credential is silently substituted for an API key or legacy JWT.
    """
    authorization = request.headers.get("authorization", "")
    mode = request.headers.get(SESSION_HEADER)
    if mode is None and not authorization.startswith("Bearer " + MARKER_PREFIX):
        return None

    origin = request.headers.get("origin")
    if request.headers.get("sec-fetch-site", "same-origin") != "same-origin" or (
        origin is not None and origin != f"{request.url.scheme}://{request.url.netloc}"
    ):
        return JSONResponse({"detail": "Cross-origin browser session request"}, status_code=403)

    if not authorization.startswith("Bearer " + MARKER_PREFIX):
        return None
    token = request.cookies.get(COOKIE)
    if (
        not token
        or token.count(".") != 2
        or not token.isascii()
        or not authorization.isascii()
        or not secrets.compare_digest(authorization, "Bearer " + _marker(token))
        or request.headers.get("x-api-key")
    ):
        return JSONResponse({"detail": "Invalid browser session"}, status_code=401)

    MutableHeaders(raw=request.scope["headers"])["authorization"] = "Bearer " + token
    request.state.browser_session = True
    return None
