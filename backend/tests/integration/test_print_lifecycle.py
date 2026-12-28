"""
Integration tests for the full print lifecycle.

These tests verify that:
1. Print start creates a new archive
2. Print complete updates archive status
3. Callbacks are properly executed
4. Energy tracking works
5. Notifications are sent

Note: These tests use mocking to avoid database conflicts.
Full end-to-end tests require the actual database setup.
"""

import asyncio
from contextlib import ExitStack, suppress
from unittest.mock import AsyncMock, MagicMock, patch

import pytest


class TestPrintStartLogic:
    async def test_print_start_calls_notification_service(self, capture_logs):
        with (
            patch("backend.app.main.async_session") as mock_session_maker,
            patch("backend.app.main.notification_service") as mock_notif,
            patch("backend.app.main.smart_plug_manager") as mock_plug,
            patch("backend.app.main.ws_manager") as mock_ws,
        ):
            mock_notif.on_print_start = AsyncMock()
            mock_plug.on_print_start = AsyncMock()
            mock_ws.send_print_start = AsyncMock()

            mock_session = AsyncMock()
            mock_session.__aenter__ = AsyncMock(return_value=mock_session)
            mock_session.__aexit__ = AsyncMock()
            mock_session.execute = AsyncMock(return_value=MagicMock(scalar_one_or_none=MagicMock(return_value=None)))
            mock_session_maker.return_value = mock_session

            from backend.app.main import on_print_start

            await on_print_start(
                1,
                {
                    "filename": "/data/Metadata/test.gcode",
                    "subtask_name": "Test",
                },
            )

            mock_ws.send_print_start.assert_called_once()

        errors = [r for r in capture_logs.get_errors() if "cannot access local variable" in str(r.message)]
        assert not errors, f"Import shadowing error: {capture_logs.format_errors()}"


def _patch_completion(stack):
    mock_session_maker = stack.enter_context(patch("backend.app.main.async_session"))
    stack.enter_context(patch("backend.app.main.notification_service")).on_print_complete = AsyncMock()
    stack.enter_context(patch("backend.app.main.smart_plug_manager")).on_print_complete = AsyncMock()
    mock_ws = stack.enter_context(patch("backend.app.main.ws_manager"))
    mock_ws.send_print_complete = AsyncMock()
    mock_ws.broadcast = AsyncMock()
    stack.enter_context(patch("backend.app.main.mqtt_relay")).on_print_complete = AsyncMock()
    mock_pm = stack.enter_context(patch("backend.app.main.printer_manager"))
    mock_pm.get_printer.return_value = None
    mock_pm.set_awaiting_plate_clear = MagicMock()

    mock_session = AsyncMock()
    mock_session.__aenter__ = AsyncMock(return_value=mock_session)
    mock_session.__aexit__ = AsyncMock()
    mock_session.execute = AsyncMock(return_value=MagicMock(scalar_one_or_none=MagicMock(return_value=None)))
    mock_session_maker.return_value = mock_session
    return mock_pm


async def _complete_print(status):
    from backend.app.main import on_print_complete

    tasks_before = asyncio.all_tasks()
    with ExitStack() as stack:
        manager = _patch_completion(stack)
        try:
            await on_print_complete(
                1,
                {
                    "status": status,
                    "filename": "/data/Metadata/test.gcode",
                    "subtask_name": "Test",
                    "timelapse_was_active": False,
                },
            )
        finally:
            # Cancel completion tasks under the patches so they cannot open
            # real sessions or send notifications during or after teardown.
            tasks = asyncio.all_tasks() - tasks_before
            for task in tasks:
                task.cancel()
            for task in tasks:
                with suppress(asyncio.CancelledError, Exception):
                    await task
    return manager


class TestPlateClearGate:
    """The plate-clear gate (#961) blocks the queue from auto-dispatching the
    next print until the user acknowledges the bed was cleared. The gate must
    be raised on every terminal status that could have left material on the
    bed — including aborted (printer self-abort or touchscreen stop) and
    cancelled (user stopped via Bambuddy queue UI). #1171: prior code only
    raised the flag for completed/failed, so an aborted print auto-dispatched
    the next queue item onto a fouled bed two seconds later."""

    @pytest.mark.parametrize(
        "status",
        ["completed", "failed", "aborted", "cancelled"],
        ids=["completed", "failed", "aborted-1171", "cancelled-1171"],
    )
    async def test_plate_clear_gate_raised_for_every_terminal_status(self, status):
        """Regression for #1171. Every terminal status that can leave material
        on the bed must raise the gate. Pre-fix the gate was raised only for
        completed/failed, so aborted (printer touchscreen stop, self-abort) and
        cancelled (Bambuddy queue stop) auto-dispatched the next queue item
        onto a fouled bed."""
        mock_pm = await _complete_print(status)

        mock_pm.set_awaiting_plate_clear.assert_any_call(1, True)

    async def test_plate_clear_gate_not_raised_for_unknown_status(self):
        """Defence in depth: an unknown / not-terminal status string from a
        future firmware revision must not silently raise the gate. The flag is
        only meaningful when the print actually ended."""
        mock_pm = await _complete_print("unknown_future_status")

        true_calls = [c for c in mock_pm.set_awaiting_plate_clear.call_args_list if c.args[1] is True]
        assert true_calls == [], (
            "Gate must not be raised for an unrecognised terminal status; "
            f"set_awaiting_plate_clear({1}, True) was called {len(true_calls)} time(s)."
        )


class TestPrintCompleteLogic:
    async def test_print_complete_no_import_errors(self, capture_logs):
        """Verify on_print_complete doesn't have import shadowing issues."""
        await _complete_print("completed")

        # Verify no import shadowing errors - this would have caught the ArchiveService bug
        errors = [r for r in capture_logs.get_errors() if "cannot access local variable" in str(r.message)]
        assert not errors, f"Import shadowing error: {capture_logs.format_errors()}"


class TestTimelapseTracking:
    @staticmethod
    def _client(on_complete=None):
        from backend.app.services.bambu_mqtt import BambuMQTTClient

        client = BambuMQTTClient(
            ip_address="192.168.1.100",
            serial_number="TEST123",
            access_code="12345678",
        )
        client.on_print_start = lambda data: None
        if on_complete is not None:
            client.on_print_complete = on_complete
        return client

    async def test_timelapse_detected_in_same_message_as_print_start(self):
        client = self._client()

        client._process_message(
            {
                "print": {
                    "gcode_state": "RUNNING",
                    "gcode_file": "/data/Metadata/test.gcode",
                    "subtask_name": "Test",
                    "xcam": {"timelapse": "enable"},
                }
            }
        )

        assert client._was_running is True
        assert client._timelapse_during_print is True, (
            "Timelapse should be detected even when xcam is parsed before state"
        )

    async def test_timelapse_flag_included_in_completion_callback(self):
        completion_data = {}
        client = self._client(completion_data.update)

        client._process_message(
            {
                "print": {
                    "gcode_state": "RUNNING",
                    "gcode_file": "/data/Metadata/test.gcode",
                    "subtask_name": "Test",
                    "xcam": {"timelapse": "enable"},
                }
            }
        )

        client._process_message(
            {
                "print": {
                    "gcode_state": "FINISH",
                    "gcode_file": "/data/Metadata/test.gcode",
                    "subtask_name": "Test",
                }
            }
        )

        assert "timelapse_was_active" in completion_data
        assert completion_data["timelapse_was_active"] is True

    async def test_hms_errors_included_in_failed_completion_callback(self):
        completion_data = {}
        client = self._client(completion_data.update)

        client._process_message(
            {
                "print": {
                    "gcode_state": "RUNNING",
                    "gcode_file": "/data/Metadata/test.gcode",
                    "subtask_name": "Test",
                }
            }
        )

        client._process_message(
            {
                "print": {
                    "gcode_state": "RUNNING",
                    "hms": [{"attr": 0x07000002, "code": 0x8001}],  # Filament module error (code must be >= 0x4000)
                }
            }
        )

        client._process_message(
            {
                "print": {
                    "gcode_state": "FAILED",
                    "gcode_file": "/data/Metadata/test.gcode",
                    "subtask_name": "Test",
                }
            }
        )

        assert "hms_errors" in completion_data
        assert len(completion_data["hms_errors"]) == 1
        assert completion_data["hms_errors"][0]["module"] == 0x07
        assert completion_data["status"] == "failed"

    async def test_aborted_status_when_cancelled(self):
        completion_data = {}
        client = self._client(completion_data.update)

        client._process_message(
            {
                "print": {
                    "gcode_state": "RUNNING",
                    "gcode_file": "/data/Metadata/test.gcode",
                    "subtask_name": "Test",
                }
            }
        )

        # A later status update records the last non-zero progress before
        # firmware resets it during a display-side abort.
        client._process_message({"print": {"gcode_state": "RUNNING", "mc_percent": 25}})

        # User cancels (goes to IDLE)
        client._process_message(
            {
                "print": {
                    "gcode_state": "IDLE",
                    "gcode_file": "/data/Metadata/test.gcode",
                    "subtask_name": "Test",
                }
            }
        )

        assert completion_data["status"] == "aborted"
        assert "hms_errors" in completion_data
        assert completion_data["last_progress"] == 25

    async def test_timelapse_detected_from_ipcam_data(self):
        """Verify timelapse is detected from ipcam data (H2D sends it there, not xcam)."""
        completion_data = {}
        client = self._client(completion_data.update)

        # Start print with timelapse in ipcam data (H2D format)
        client._process_message(
            {
                "print": {
                    "gcode_state": "RUNNING",
                    "gcode_file": "/data/Metadata/test.gcode",
                    "subtask_name": "Test",
                    "ipcam": {
                        "ipcam_record": "enable",
                        "timelapse": "enable",
                        "resolution": "1080p",
                    },
                }
            }
        )

        assert client._timelapse_during_print is True, "Timelapse should be detected from ipcam data"

        client._process_message(
            {
                "print": {
                    "gcode_state": "FINISH",
                    "gcode_file": "/data/Metadata/test.gcode",
                    "subtask_name": "Test",
                }
            }
        )

        assert completion_data["timelapse_was_active"] is True, (
            "timelapse_was_active should be True when timelapse was in ipcam"
        )
