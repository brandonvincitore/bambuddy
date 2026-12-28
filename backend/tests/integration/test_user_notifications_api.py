import pytest
from httpx import AsyncClient


class TestUserNotificationsAPI:
    @pytest.mark.integration
    async def test_get_preferences_returns_defaults_when_no_auth(self, async_client: AsyncClient):
        response = await async_client.get("/api/v1/user-notifications/preferences")

        assert response.status_code == 200
        data = response.json()
        assert data["notify_print_start"] is True
        assert data["notify_print_complete"] is True
        assert data["notify_print_failed"] is True
        assert data["notify_print_stopped"] is True

    @pytest.mark.integration
    async def test_update_preferences_fails_without_auth(self, async_client: AsyncClient):
        data = {
            "notify_print_start": False,
            "notify_print_complete": True,
            "notify_print_failed": True,
            "notify_print_stopped": False,
        }

        response = await async_client.put("/api/v1/user-notifications/preferences", json=data)

        assert response.status_code == 400
        assert "Authentication must be enabled" in response.json()["detail"]

    @pytest.mark.integration
    async def test_update_preferences_rejects_missing_fields(self, async_client: AsyncClient):
        data = {
            "notify_print_start": True,
        }

        response = await async_client.put("/api/v1/user-notifications/preferences", json=data)

        assert response.status_code == 422  # Pydantic validation error

    @pytest.mark.integration
    async def test_update_preferences_rejects_invalid_type(self, async_client: AsyncClient):
        """PUT should reject values that cannot be coerced to boolean."""
        data = {
            "notify_print_start": [1, 2, 3],
            "notify_print_complete": True,
            "notify_print_failed": True,
            "notify_print_stopped": True,
        }

        response = await async_client.put("/api/v1/user-notifications/preferences", json=data)

        assert response.status_code == 422
