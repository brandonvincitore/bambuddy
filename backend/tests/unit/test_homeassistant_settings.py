"""Unit tests for Home Assistant settings with environment variable support."""

from unittest.mock import AsyncMock, patch

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

DB_URL = "http://db-url:8123"
DB_TOKEN = "db-token"
ENV_URL = "http://supervisor/core"
ENV_TOKEN = "env-token"


@pytest.mark.unit
@pytest.mark.parametrize(
    ("env_url", "env_token", "db_url", "db_token", "db_enabled", "expected_url", "expected_token", "enabled"),
    [
        pytest.param(None, None, DB_URL, DB_TOKEN, "true", DB_URL, DB_TOKEN, True, id="database-only"),
        pytest.param(ENV_URL, ENV_TOKEN, DB_URL, DB_TOKEN, "false", ENV_URL, ENV_TOKEN, True, id="env-enables"),
        pytest.param(ENV_URL, None, DB_URL, DB_TOKEN, "false", ENV_URL, DB_TOKEN, False, id="env-url-only"),
        pytest.param(None, ENV_TOKEN, DB_URL, DB_TOKEN, "false", DB_URL, ENV_TOKEN, False, id="env-token-only"),
        pytest.param("", "", DB_URL, DB_TOKEN, "false", DB_URL, DB_TOKEN, False, id="empty-env"),
        pytest.param(None, None, "", "", "false", "", "", False, id="empty-database"),
        pytest.param(ENV_URL, ENV_TOKEN, "", "", "false", ENV_URL, ENV_TOKEN, True, id="env-with-empty-database"),
        pytest.param(ENV_URL, None, "", "", "false", ENV_URL, "", False, id="url-with-empty-database"),
        pytest.param(None, ENV_TOKEN, "", "", "false", "", ENV_TOKEN, False, id="token-with-empty-database"),
        pytest.param(ENV_URL, ENV_TOKEN, DB_URL, DB_TOKEN, "true", ENV_URL, ENV_TOKEN, True, id="env-already-enabled"),
    ],
)
async def test_get_homeassistant_settings(
    monkeypatch, env_url, env_token, db_url, db_token, db_enabled, expected_url, expected_token, enabled
):
    from backend.app.api.routes.settings import get_homeassistant_settings

    for key, value in (("HA_URL", env_url), ("HA_TOKEN", env_token)):
        if value is None:
            monkeypatch.delenv(key, raising=False)
        else:
            monkeypatch.setenv(key, value)

    db = AsyncMock(spec=AsyncSession)
    settings = {"ha_url": db_url, "ha_token": db_token, "ha_enabled": db_enabled}
    with patch("backend.app.api.routes.settings.get_setting", side_effect=lambda db, key: settings.get(key, "")):
        result = await get_homeassistant_settings(db)

    assert result == {
        "ha_url": expected_url,
        "ha_token": expected_token,
        "ha_enabled": enabled,
        "ha_url_from_env": bool(env_url),
        "ha_token_from_env": bool(env_token),
        "ha_env_managed": bool(env_url and env_token),
    }
