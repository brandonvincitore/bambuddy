"""Unit tests for bug report service and route."""

import time
from unittest.mock import AsyncMock, MagicMock, patch

import pytest


@pytest.fixture
def relay():
    db = AsyncMock(add=MagicMock())
    client = AsyncMock()
    client.__aenter__.return_value = client

    with (
        patch("backend.app.services.bug_report.httpx.AsyncClient", return_value=client),
        patch("backend.app.services.bug_report.async_session") as session,
        patch("backend.app.services.bug_report._rate_limit_timestamps", []),
        patch("backend.app.services.bug_report.BUG_REPORT_RELAY_URL", "https://example.com/api/bug-report"),
    ):
        session.return_value.__aenter__.return_value = db
        yield client, db


class TestBugReportService:
    @pytest.mark.unit
    async def test_submit_success(self, relay):
        """Successful relay call saves report and returns issue details."""
        from backend.app.services.bug_report import submit_report

        mock_response = MagicMock()
        mock_response.status_code = 200
        mock_response.json.return_value = {
            "success": True,
            "message": "Created",
            "issue_url": "https://github.com/maziggy/bambuddy/issues/99",
            "issue_number": 99,
        }

        mock_client, mock_db = relay
        mock_client.post.return_value = mock_response

        result = await submit_report(
            description="Test bug",
            reporter_email="user@test.com",
            screenshot_base64=None,
            support_info=None,
        )

        assert result["success"] is True
        assert result["issue_number"] == 99
        assert result["issue_url"] == "https://github.com/maziggy/bambuddy/issues/99"
        mock_db.add.assert_called_once()

    @pytest.mark.unit
    async def test_submit_rate_limited(self):
        """Returns failure when rate limit exceeded."""

        from backend.app.services.bug_report import submit_report

        timestamps = [time.time()] * 5  # Already at limit

        with patch("backend.app.services.bug_report._rate_limit_timestamps", timestamps):
            result = await submit_report(
                description="Test",
                reporter_email=None,
                screenshot_base64=None,
                support_info=None,
            )

        assert result["success"] is False
        assert "Rate limit" in result["message"]

    @pytest.mark.unit
    async def test_submit_no_relay_url(self):
        """Returns failure when relay URL is not configured."""
        from backend.app.services.bug_report import submit_report

        with (
            patch("backend.app.services.bug_report._rate_limit_timestamps", []),
            patch("backend.app.services.bug_report.BUG_REPORT_RELAY_URL", ""),
        ):
            result = await submit_report(
                description="Test",
                reporter_email=None,
                screenshot_base64=None,
                support_info=None,
            )

        assert result["success"] is False
        assert "not configured" in result["message"]

    @pytest.mark.unit
    async def test_submit_relay_http_error(self, relay):
        """Non-200 relay response saves failed report."""
        from backend.app.services.bug_report import submit_report

        mock_response = MagicMock()
        mock_response.status_code = 500

        mock_client, mock_db = relay
        mock_client.post.return_value = mock_response

        result = await submit_report(
            description="Test",
            reporter_email=None,
            screenshot_base64=None,
            support_info=None,
        )

        assert result["success"] is False
        assert "not available" in result["message"]
        mock_db.add.assert_called_once()

    @pytest.mark.unit
    async def test_submit_relay_connection_error(self, relay):
        """Connection failure saves failed report."""
        from backend.app.services.bug_report import submit_report

        mock_client, _ = relay
        mock_client.post.side_effect = ConnectionError("Connection refused")

        result = await submit_report(
            description="Test",
            reporter_email=None,
            screenshot_base64=None,
            support_info=None,
        )

        assert result["success"] is False
        assert "Failed to submit" in result["message"]

    @pytest.mark.unit
    async def test_submit_relay_failure_response(self, relay):
        """Relay returns success=false in JSON body."""
        from backend.app.services.bug_report import submit_report

        mock_response = MagicMock()
        mock_response.status_code = 200
        mock_response.json.return_value = {
            "success": False,
            "message": "GitHub API error",
        }

        mock_client, _ = relay
        mock_client.post.return_value = mock_response

        result = await submit_report(
            description="Test",
            reporter_email=None,
            screenshot_base64=None,
            support_info=None,
        )

        assert result["success"] is False
        assert "GitHub API error" in result["message"]


class TestStartLogging:
    @pytest.mark.unit
    async def test_enables_debug_when_not_already_enabled(self):
        """Debug logging is enabled and printers are pushed."""
        from backend.app.api.routes.bug_report import start_logging

        with (
            patch("backend.app.api.routes.bug_report.async_session"),
            patch("backend.app.api.routes.bug_report._get_debug_setting", return_value=(False, None)),
            patch("backend.app.api.routes.bug_report._set_debug_setting", new_callable=AsyncMock) as mock_set,
            patch("backend.app.api.routes.bug_report._apply_log_level") as mock_apply,
            patch("backend.app.api.routes.bug_report.printer_manager") as mock_pm,
        ):
            mock_pm._clients = {"printer1": MagicMock()}

            result = await start_logging()

        assert result.started is True
        assert result.was_debug is False
        mock_apply.assert_called_once_with(True)
        mock_set.assert_called_once()
        mock_pm.request_status_update.assert_called_once_with("printer1")

    @pytest.mark.unit
    async def test_skips_enable_when_already_debug(self):
        """Debug logging not toggled when already enabled."""

        from backend.app.api.routes.bug_report import start_logging

        with (
            patch("backend.app.api.routes.bug_report.async_session"),
            patch("backend.app.api.routes.bug_report._get_debug_setting", return_value=(True, None)),
            patch("backend.app.api.routes.bug_report._set_debug_setting", new_callable=AsyncMock) as mock_set,
            patch("backend.app.api.routes.bug_report._apply_log_level") as mock_apply,
            patch("backend.app.api.routes.bug_report.printer_manager") as mock_pm,
        ):
            mock_pm._clients = {}

            result = await start_logging()

        assert result.started is True
        assert result.was_debug is True
        mock_apply.assert_not_called()
        mock_set.assert_not_called()

    @pytest.mark.unit
    async def test_pushes_all_connected_printers(self):
        """Sends status update request to all connected printers."""

        from backend.app.api.routes.bug_report import start_logging

        with (
            patch("backend.app.api.routes.bug_report.async_session"),
            patch("backend.app.api.routes.bug_report._get_debug_setting", return_value=(True, None)),
            patch("backend.app.api.routes.bug_report._set_debug_setting", new_callable=AsyncMock),
            patch("backend.app.api.routes.bug_report._apply_log_level"),
            patch("backend.app.api.routes.bug_report.printer_manager") as mock_pm,
        ):
            mock_pm._clients = {"printer1": MagicMock(), "printer2": MagicMock()}

            await start_logging()

        assert mock_pm.request_status_update.call_count == 2


class TestStopLogging:
    @pytest.mark.unit
    async def test_collects_logs_and_restores_level(self):
        """Collects logs and restores log level when was_debug=False."""
        from backend.app.api.routes.bug_report import stop_logging

        with (
            patch("backend.app.api.routes.bug_report.async_session"),
            patch("backend.app.api.routes.bug_report._set_debug_setting", new_callable=AsyncMock) as mock_set,
            patch("backend.app.api.routes.bug_report._apply_log_level") as mock_apply,
            patch("backend.app.api.routes.bug_report._get_recent_sanitized_logs", return_value="DEBUG log line"),
        ):
            result = await stop_logging(was_debug=False)

        assert result.logs == "DEBUG log line"
        mock_apply.assert_called_once_with(False)
        mock_set.assert_called_once()

    @pytest.mark.unit
    async def test_skips_restore_when_was_debug(self):
        """Does not restore log level when was_debug=True."""
        from backend.app.api.routes.bug_report import stop_logging

        with (
            patch("backend.app.api.routes.bug_report.async_session"),
            patch("backend.app.api.routes.bug_report._set_debug_setting", new_callable=AsyncMock) as mock_set,
            patch("backend.app.api.routes.bug_report._apply_log_level") as mock_apply,
            patch("backend.app.api.routes.bug_report._get_recent_sanitized_logs", return_value="logs"),
        ):
            result = await stop_logging(was_debug=True)

        assert result.logs == "logs"
        mock_apply.assert_not_called()
        mock_set.assert_not_called()


class TestSubmitBugReportRoute:
    @pytest.mark.unit
    async def test_uses_provided_debug_logs(self):
        """When debug_logs is provided, it is used as recent_logs."""
        from backend.app.api.routes.bug_report import BugReportRequest, submit_bug_report

        report = BugReportRequest(
            description="Test bug",
            debug_logs="pre-collected debug logs",
        )

        with (
            patch("backend.app.api.routes.bug_report._collect_support_info", return_value={"version": "1.0"}),
            patch("backend.app.api.routes.bug_report.submit_report", new_callable=AsyncMock) as mock_submit,
        ):
            mock_submit.return_value = {
                "success": True,
                "message": "Created",
                "issue_url": "https://github.com/maziggy/bambuddy/issues/1",
                "issue_number": 1,
            }

            result = await submit_bug_report(report)

        assert result.success is True
        call_kwargs = mock_submit.call_args[1]
        assert call_kwargs["support_info"]["recent_logs"] == "pre-collected debug logs"

    @pytest.mark.unit
    async def test_no_logs_when_debug_logs_not_provided(self):
        """When debug_logs is None, recent_logs is not added."""
        from backend.app.api.routes.bug_report import BugReportRequest, submit_bug_report

        report = BugReportRequest(description="Test bug")

        with (
            patch("backend.app.api.routes.bug_report._collect_support_info", return_value={"version": "1.0"}),
            patch("backend.app.api.routes.bug_report.submit_report", new_callable=AsyncMock) as mock_submit,
        ):
            mock_submit.return_value = {
                "success": True,
                "message": "Created",
                "issue_url": None,
                "issue_number": None,
            }

            await submit_bug_report(report)

        call_kwargs = mock_submit.call_args[1]
        assert "recent_logs" not in call_kwargs["support_info"]


class TestRateLimit:
    def test_check_rate_limit_allows_first(self):
        """First request within window is allowed."""
        from backend.app.services.bug_report import _check_rate_limit

        with patch("backend.app.services.bug_report._rate_limit_timestamps", []):
            assert _check_rate_limit() is True

    def test_check_rate_limit_blocks_at_max(self):
        """Requests at max limit are blocked."""

        from backend.app.services.bug_report import _check_rate_limit

        now = time.time()
        timestamps = [now] * 5

        with patch("backend.app.services.bug_report._rate_limit_timestamps", timestamps):
            assert _check_rate_limit() is False

    def test_check_rate_limit_clears_old(self):
        """Old timestamps outside window are cleared."""

        from backend.app.services.bug_report import _check_rate_limit

        old_time = time.time() - 7200  # 2 hours ago
        timestamps = [old_time] * 5

        with patch("backend.app.services.bug_report._rate_limit_timestamps", timestamps):
            assert _check_rate_limit() is True
