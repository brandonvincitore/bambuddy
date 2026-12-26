"""Exercise the opted-in browser session through the API gateway and the route gates."""

from datetime import datetime, timedelta, timezone
from http.cookies import SimpleCookie

import jwt
import pyotp
import pytest
from httpx import AsyncClient, Response
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.auth import ALGORITHM, SECRET_KEY
from backend.app.core.config import settings
from backend.app.models.auth_ephemeral import AuthEphemeralToken, TokenType
from backend.app.models.settings import Settings
from backend.app.models.user import User
from backend.app.utils.local_time import utcnow_naive

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]

AUTH = "/api/v1/auth"
COOKIE = "bambuddy_session"
CREDENTIALS = {"username": "browseruser", "password": "SessionPass1!"}
REMEMBER = {"X-Bambuddy-Session": "persistent"}
RESTORE = {"X-Bambuddy-Session": "restore"}


@pytest.fixture
async def client(async_client: AsyncClient) -> AsyncClient:
    response = await async_client.post(
        f"{AUTH}/setup",
        json={
            "auth_enabled": True,
            "admin_username": CREDENTIALS["username"],
            "admin_password": CREDENTIALS["password"],
        },
    )
    assert response.status_code == 200
    return async_client


def _auth(marker: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {marker}"}


def _browser_marker(response: Response) -> str:
    assert response.status_code == 200
    marker = response.json()["access_token"]
    assert marker.startswith("browser.")
    assert response.cookies[COOKIE] not in response.text
    assert "no-store" in response.headers["cache-control"]
    return marker


@pytest.mark.parametrize(
    ("mode", "policy_hours", "expected_hours"),
    [("session", 168, 24), ("session", 1, 1), ("persistent", 168, 168), ("persistent", 1, 1)],
)
async def test_cookie_lifetime_follows_policy(
    client: AsyncClient, db_session: AsyncSession, mode: str, policy_hours: int, expected_hours: int
):
    db_session.add(Settings(key="session_max_hours", value=str(policy_hours)))
    await db_session.commit()
    result = await client.post(f"{AUTH}/login", json=CREDENTIALS, headers={"X-Bambuddy-Session": mode})
    marker = _browser_marker(result)
    cookie = SimpleCookie(result.headers["set-cookie"])[COOKIE]
    assert cookie["httponly"] and cookie["samesite"].lower() == "strict"
    assert cookie["path"] == "/api/v1" and not cookie["domain"]
    assert not cookie["secure"]  # HTTP LAN installations must be able to send it back.
    if mode == "persistent":
        assert int(cookie["max-age"]) == expected_hours * 3600
    else:
        assert not cookie["max-age"] and not cookie["expires"]
    claims = jwt.decode(cookie.value, SECRET_KEY, algorithms=[ALGORITHM])
    assert claims["exp"] - claims["iat"] == expected_hours * 3600
    assert (await client.get(f"{AUTH}/me", headers=_auth(marker))).status_code == 200


async def test_https_uses_secure_cookie_and_restores_without_renewal(client: AsyncClient):
    client.base_url = "https://test"
    login = await client.post(f"{AUTH}/login", json=CREDENTIALS, headers=REMEMBER)
    marker = _browser_marker(login)
    cookie = SimpleCookie(login.headers["set-cookie"])[COOKIE]
    assert cookie["secure"] and int(cookie["max-age"]) == 24 * 3600

    # A new tab knows no bearer. Restore only the marker, keeping the original expiry.
    assert not (await client.get(f"{AUTH}/status")).json().get("browser_session")
    status = await client.get(f"{AUTH}/status", headers=RESTORE)
    assert status.json()["browser_session"] == marker
    assert "no-store" in status.headers["cache-control"]
    assert cookie.value not in status.text and "user" not in status.json()
    assert "set-cookie" not in status.headers
    assert (await client.get("/api/v1/printers/", headers=_auth(marker))).status_code == 200


async def test_cookie_and_marker_are_both_required_and_bound_to_one_login(client: AsyncClient):
    old = _browser_marker(await client.post(f"{AUTH}/login", json=CREDENTIALS, headers=REMEMBER))
    current = _browser_marker(await client.post(f"{AUTH}/login", json=CREDENTIALS, headers=REMEMBER))
    assert old != current
    assert (await client.get(f"{AUTH}/me")).status_code == 401
    assert (await client.post(f"{AUTH}/logout", headers=_auth(old))).status_code == 401
    assert (await client.get(f"{AUTH}/me", headers=_auth("wrong-bearer"))).status_code == 401
    mixed = _auth(current) | {"X-API-Key": "bb_wrong_key"}
    assert (await client.get(f"{AUTH}/me", headers=mixed)).status_code == 401
    assert (await client.get(f"{AUTH}/me", headers=_auth(current))).status_code == 200
    client.cookies.clear()
    assert (await client.get(f"{AUTH}/me", headers=_auth(current))).status_code == 401
    assert not (await client.get(f"{AUTH}/status", headers=RESTORE)).json().get("browser_session")


async def test_rejects_cross_origin_login_restore_and_use(client: AsyncClient):
    # Same host, different port is same-site but a different origin.
    foreign = {"Origin": "http://test:9999"}
    login = await client.post(f"{AUTH}/login", json=CREDENTIALS, headers=REMEMBER | foreign)
    assert login.status_code == 403 and COOKIE not in client.cookies
    marker = _browser_marker(await client.post(f"{AUTH}/login", json=CREDENTIALS, headers=REMEMBER))
    assert (await client.get(f"{AUTH}/status", headers=RESTORE | foreign)).status_code == 403
    cross_site = RESTORE | {"Sec-Fetch-Site": "cross-site"}
    assert (await client.get(f"{AUTH}/status", headers=cross_site)).status_code == 403
    assert (await client.post(f"{AUTH}/logout", headers=_auth(marker) | foreign)).status_code == 403
    same_origin = _auth(marker) | {"Origin": "http://test", "Sec-Fetch-Site": "same-origin"}
    assert (await client.get(f"{AUTH}/me", headers=same_origin)).status_code == 200


async def test_logout_clears_cookie_and_revokes_even_a_copied_pair(client: AsyncClient):
    marker = _browser_marker(await client.post(f"{AUTH}/login", json=CREDENTIALS, headers=REMEMBER))
    original = client.cookies[COOKIE]
    assert (await client.post(f"{AUTH}/logout", headers=_auth(marker))).status_code == 200
    assert COOKIE not in client.cookies
    client.cookies.set(COOKIE, original, path="/api/v1")
    assert (await client.get(f"{AUTH}/me", headers=_auth(marker))).status_code == 401


async def test_password_change_invalidates_browser_session(client: AsyncClient, db_session: AsyncSession):
    marker = _browser_marker(await client.post(f"{AUTH}/login", json=CREDENTIALS, headers=REMEMBER))
    # The password change must be in a later second than the JWT's whole-second iat.
    await db_session.execute(
        update(User)
        .where(User.username == CREDENTIALS["username"])
        .values(password_changed_at=utcnow_naive() + timedelta(seconds=2))
    )
    await db_session.commit()
    assert (await client.get(f"{AUTH}/me", headers=_auth(marker))).status_code == 401


@pytest.mark.parametrize("method", ["totp", "backup"])
async def test_cookie_issued_only_after_second_factor(client: AsyncClient, method: str):
    # Ordinary API clients still receive a standalone bearer.
    plain = await client.post(f"{AUTH}/login", json=CREDENTIALS)
    assert COOKIE not in plain.cookies
    headers = _auth(plain.json()["access_token"])
    setup = await client.post(f"{AUTH}/2fa/totp/setup", headers=headers)
    totp = pyotp.TOTP(setup.json()["secret"])
    enabled = await client.post(f"{AUTH}/2fa/totp/enable", headers=headers, json={"code": totp.now()})
    assert enabled.status_code == 200
    challenge = await client.post(f"{AUTH}/login", json=CREDENTIALS, headers=REMEMBER)
    assert challenge.json()["requires_2fa"] and COOKIE not in client.cookies
    code = totp.now() if method == "totp" else enabled.json()["backup_codes"][0]
    verified = await client.post(
        f"{AUTH}/2fa/verify",
        headers=REMEMBER,
        json={"pre_auth_token": challenge.json()["pre_auth_token"], "method": method, "code": code},
    )
    marker = _browser_marker(verified)
    assert (await client.get(f"{AUTH}/me", headers=_auth(marker))).status_code == 200


async def test_oidc_exchange_issues_remembered_session(client: AsyncClient, db_session: AsyncSession):
    db_session.add(
        AuthEphemeralToken(
            token="browser-oidc-exchange",
            token_type=TokenType.OIDC_EXCHANGE,
            username=CREDENTIALS["username"],
            expires_at=datetime.now(timezone.utc) + timedelta(minutes=5),
        )
    )
    await db_session.commit()
    exchange = await client.post(
        f"{AUTH}/oidc/exchange", headers=REMEMBER, json={"oidc_token": "browser-oidc-exchange"}
    )
    marker = _browser_marker(exchange)
    assert (await client.get(f"{AUTH}/me", headers=_auth(marker))).status_code == 200


async def test_optional_bearer_cap_does_not_extend_ordinary_logins(client: AsyncClient, db_session, monkeypatch):
    db_session.add(Settings(key="session_max_hours", value="168"))
    await db_session.commit()
    monkeypatch.setattr(settings, "bambuddy_bearer_max_hours", 24)
    legacy = await client.post(f"{AUTH}/login", json=CREDENTIALS)
    claims = jwt.decode(legacy.json()["access_token"], SECRET_KEY, algorithms=[ALGORITHM])
    assert claims["exp"] - claims["iat"] == 24 * 3600
    remembered = await client.post(f"{AUTH}/login", json=CREDENTIALS, headers=REMEMBER)
    assert int(SimpleCookie(remembered.headers["set-cookie"])[COOKIE]["max-age"]) == 168 * 3600
    assert (await client.get(f"{AUTH}/advanced-auth/status")).json()["session_max_hours"] == 168
