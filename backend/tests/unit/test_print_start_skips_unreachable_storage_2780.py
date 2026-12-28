"""The 3MF sweep is skipped when it cannot succeed, and the card says why (#2780).

The unit tests around ``print_storage`` pin the decision; this pins that
``on_print_start`` actually acts on it. Two things have to hold and neither is
visible from the helper alone:

* The sweep does not run. It is six filename variants across five directories
  with up to four retries, and on the reporter's P2S every one of those failed
  -- 1813 failures in a day against a printer that, on the leading theory, was
  refusing precisely because of the connection volume. What replaced it for an
  internal-storage URL is a single probe of the one name the dispatch gave
  (#2856); the bound is what mattered here, not the silence.
* The fallback archive records *which* reason applied. Without it the archives
  banner falls back to its original wording, which tells the user to switch on
  a setting that in this case is already on and would not have helped.

The regression case matters as much: a printer whose file service is fine must
still sweep exactly as before.
"""

from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from backend.tests.unit.test_print_start_no_second_download_3308 import (
    _clear_dicts,  # noqa: F401 - requested by usefixtures
    _printer,
    _printer_session,
)

pytestmark = [pytest.mark.unit, pytest.mark.usefixtures("_clear_dicts")]


def _state(current_project_url, sdcard=True, sdcard_reported=True):
    return MagicMock(
        current_project_url=current_project_url,
        sdcard=sdcard,
        sdcard_reported=sdcard_reported,
    )


async def _run_print_start(state, added):
    """Drive on_print_start for a print with no matching archive, capturing
    whatever rows it adds and whether it reached the FTP layer.

    The honest FTP 550 and the missed bounded probe model a missing file,
    as opposed to a transfer that timed out after the file was found.
    """
    from backend.app.services.bambu_ftp import FileNotOnPrinterError

    printer = _printer(printer_id=1, model="H2C", ip_address="192.168.1.210")
    session = _printer_session(printer)
    session.add = MagicMock(side_effect=added.append)
    download = AsyncMock(side_effect=FileNotOnPrinterError("550"))
    probe = AsyncMock(return_value=None)
    schedule = MagicMock()

    with (
        patch("backend.app.main.async_session") as session_maker,
        patch("backend.app.main.notification_service") as notif,
        patch("backend.app.main.smart_plug_manager") as plug,
        patch("backend.app.main.ws_manager") as ws,
        patch("backend.app.main.mqtt_relay") as relay,
        patch("backend.app.main.printer_manager") as pm,
        patch("backend.app.main.download_file_async", new=download),
        patch("backend.app.main.download_file_try_paths_async", new=probe),
        patch("backend.app.main.with_ftp_retry", new=AsyncMock(return_value=False)) as retry,
        patch("backend.app.main.get_cached_3mf", return_value=None),
        # Imported inside the function, so it has to be patched at its source
        # or the directory-search fallback opens real sockets to a printer
        # that is not there and the test hangs on connect timeouts.
        patch("backend.app.services.bambu_ftp.list_files_async", new=AsyncMock(return_value=[])),
        patch("backend.app.main.ftps_handshake_blocked", return_value=False),
        patch("backend.app.main.get_ftp_retry_settings", new=AsyncMock(return_value=(False, 3, 2.0, 30))),
        patch("backend.app.main._record_energy_start", new_callable=AsyncMock),
        patch("backend.app.main._send_print_start_notification", new_callable=AsyncMock),
        patch("backend.app.main._maybe_start_layer_timelapse"),
        patch("backend.app.main._capture_timelapse_baseline_at_start", new_callable=AsyncMock),
        # Real, it would spawn a task that sleeps a minute past the end of the
        # test; what each test cares about is whether it was called at all.
        patch("backend.app.main._schedule_fallback_3mf_retry", new=schedule),
    ):
        session_maker.return_value = session
        notif.on_print_start = AsyncMock()
        plug.on_print_start = AsyncMock()
        ws.send_print_start = AsyncMock()
        ws.send_archive_updated = AsyncMock()
        # Awaited after the fallback row is added, so without it the handler
        # raises there and never reaches what follows.
        ws.send_archive_created = AsyncMock()
        relay.on_print_start = AsyncMock()
        pm.get_status = MagicMock(return_value=state)
        pm.get_printer = MagicMock(return_value=MagicMock(serial_number="TEST2780"))

        from backend.app.main import on_print_start

        await on_print_start(
            1,
            {"filename": "/data/Metadata/plate_1.gcode", "subtask_name": "Halterung"},
        )

    return download, retry, probe, schedule


def _fallback(added):
    """The archive row the fallback path created, if any."""
    for row in added:
        extra = getattr(row, "extra_data", None)
        if isinstance(extra, dict) and extra.get("no_3mf_available"):
            return row
    return None


async def test_a_print_on_internal_storage_probes_once_instead_of_sweeping():
    """The sweep stays off, but the claim gets checked (#2856): one connection
    walking the five known directories for the one name the dispatch gave,
    against the sweep's ~110 that cannot succeed."""
    added = []

    download, retry, probe, _schedule = await _run_print_start(_state("brtc://emmc/Halterung.gcode.3mf"), added)

    probe.assert_awaited_once()
    assert probe.await_args.args[2] == [
        "/Halterung.gcode.3mf",
        "/cache/Halterung.gcode.3mf",
        "/model/Halterung.gcode.3mf",
        "/data/Halterung.gcode.3mf",
        "/data/Metadata/Halterung.gcode.3mf",
    ]
    download.assert_not_called()
    retry.assert_not_called()

    archive = _fallback(added)
    assert archive is not None, "the print still has to be archived, just without slice data"
    assert archive.extra_data["no_3mf_reason"] == "internal_storage"


async def test_an_empty_slot_never_touches_ftp():
    """No URL, no card: nothing to probe with and nothing to serve it, so this
    one stays a pure short-circuit."""
    added = []

    download, retry, probe, _schedule = await _run_print_start(_state(None, sdcard=False, sdcard_reported=True), added)

    download.assert_not_called()
    retry.assert_not_called()
    probe.assert_not_awaited()
    assert _fallback(added).extra_data["no_3mf_reason"] == "no_external_storage"


async def test_a_print_on_external_storage_still_sweeps():
    """The regression guard: every install whose archives work today reaches
    the download exactly as it did before the gate existed."""
    added = []

    download, _retry, _probe, _schedule = await _run_print_start(_state("ftp://Halterung.gcode.3mf"), added)

    download.assert_called()


async def test_a_printer_that_said_nothing_still_sweeps():
    """Silence is not evidence. A printer whose broker refuses the request
    topic never gives us a URL, and its firmware may never publish `sdcard`
    either -- that install must behave exactly as before."""
    added = []

    download, _retry, _probe, _schedule = await _run_print_start(
        _state(None, sdcard=False, sdcard_reported=False), added
    )

    download.assert_called()


async def test_a_sweep_that_simply_found_nothing_records_no_reason():
    """The original cause -- the slicer left no file on a card that is present
    and working -- is still reported with the original wording, because that
    advice is right for it.

    Every path answered 550, which is the printer saying the file is not there.
    Nothing about that improves with time, so no retry is scheduled (#3063).
    """
    added = []

    _download, _retry, _probe, schedule = await _run_print_start(_state("ftp://Halterung.gcode.3mf"), added)

    assert _fallback(added).extra_data["no_3mf_reason"] is None
    schedule.assert_not_called()
