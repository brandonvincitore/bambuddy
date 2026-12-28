"""Unit tests for the print speed control endpoint.

Tests POST /api/v1/printers/{printer_id}/print-speed?mode=N
where mode is 1=silent, 2=standard, 3=sport, 4=ludicrous.
"""

from unittest.mock import patch

import pytest
from httpx import AsyncClient


@pytest.fixture
async def connected_printer(printer_factory):
    printer = await printer_factory()
    with patch("backend.app.api.routes.printers.printer_manager") as manager:
        yield printer, manager.get_client.return_value


class TestPrintSpeedAPI:
    async def test_print_speed_not_found(self, async_client: AsyncClient):
        response = await async_client.post("/api/v1/printers/99999/print-speed?mode=2")
        assert response.status_code == 404

    async def test_print_speed_not_connected(self, async_client: AsyncClient, printer_factory):
        printer = await printer_factory(name="Disconnected Printer")

        with patch("backend.app.api.routes.printers.printer_manager") as mock_pm:
            mock_pm.get_client.return_value = None

            response = await async_client.post(f"/api/v1/printers/{printer.id}/print-speed?mode=2")

            assert response.status_code == 400
            assert "not connected" in response.json()["detail"].lower()

    async def test_print_speed_failure(self, async_client: AsyncClient, connected_printer):
        printer, mock_client = connected_printer
        mock_client.set_print_speed.return_value = False

        response = await async_client.post(f"/api/v1/printers/{printer.id}/print-speed?mode=2")

        assert response.status_code == 500
        assert "failed" in response.json()["detail"].lower()

    @pytest.mark.parametrize(
        "mode, expected_name",
        [
            (1, "Silent"),
            (2, "Standard"),
            (3, "Sport"),
            (4, "Ludicrous"),
        ],
    )
    async def test_print_speed_success(self, async_client: AsyncClient, connected_printer, mode, expected_name):
        printer, mock_client = connected_printer
        mock_client.set_print_speed.return_value = True

        response = await async_client.post(f"/api/v1/printers/{printer.id}/print-speed?mode={mode}")

        assert response.status_code == 200
        result = response.json()
        assert result["success"] is True
        assert expected_name in result["message"]
        mock_client.set_print_speed.assert_called_once_with(mode)
