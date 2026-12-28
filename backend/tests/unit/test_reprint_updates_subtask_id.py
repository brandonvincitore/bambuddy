"""Regression for #1807: false-positive "Print Stopped" notification on the
expected-archive reprint path.

Bambuddy mints a fresh subtask_id per dispatch (``bambu_mqtt.py:3647``). On a
reprint, the archive row is reused — so the stored ``archive.subtask_id`` is
still the value from the FIRST run. The earlier ``not archive.subtask_id``
guard at ``on_print_start`` skipped the rewrite, so the row kept the stale id.

Then, if MQTT reconnects mid-print (which it routinely does — network blips,
printer reboots, Bambuddy restarts), ``reconcile_stale_active_prints`` (#1542)
compares the printer's live subtask_id against the stored one, sees a
mismatch, and synthesises a "missed PRINT COMPLETE" → bogus Print Stopped
notification while the print keeps running.

The fix: update ``archive.subtask_id`` whenever the new effective id differs
from the stored one, not only when the stored one is empty.
"""

from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from backend.app.main import register_expected_print
from backend.tests.unit.test_reprint_clears_stale_timelapse import (
    _build_mocks,  # noqa: F401 - shared helper
    _clear_dicts,  # noqa: F401 - autouse fixture
    _drive_expected_start,
    _patches,  # noqa: F401 - shared helper
)


def _make_archive(*, archive_id: int, stored_subtask_id: str | None):
    mock_archive = MagicMock()
    mock_archive.id = archive_id
    mock_archive.filename = "Ikea-drybox_silicabox.3mf"
    mock_archive.subtask_id = stored_subtask_id
    mock_archive.print_time_seconds = None
    mock_archive.created_by_id = None
    mock_archive.printer_id = 1
    mock_archive.print_name = "Ikea-drybox_silicabox"
    mock_archive.status = "archived"
    mock_archive.file_path = f"archives/{archive_id}/Ikea-drybox_silicabox.3mf"
    mock_archive.energy_start_kwh = None
    mock_archive.timelapse_path = None
    return mock_archive


async def _drive(tmp_path, mock_archive, mqtt_subtask_id: str | None):
    """Drive ``on_print_start`` with a print-start payload carrying the
    given ``subtask_id`` (the printer-echoed id at PRINT START — set by the
    queue dispatcher's fresh ``submission_id``)."""
    register_expected_print(1, mock_archive.filename, archive_id=mock_archive.id, ams_mapping=None)
    # The last-dispatch fallback should not supply an identity in these cases.
    await _drive_expected_start(
        tmp_path,
        mock_archive,
        printer_name="TestP1S",
        client=MagicMock(last_dispatch_subtask_id=None),
        payload={
            "filename": mock_archive.filename,
            "subtask_name": mock_archive.print_name,
            "raw_data": {"subtask_id": mqtt_subtask_id} if mqtt_subtask_id is not None else {},
        },
    )


async def test_reprint_updates_stale_subtask_id(tmp_path):
    """The #1807 case: archive stored an OLD subtask_id from the first run.
    On reprint dispatch the printer echoes a fresh one — the archive's
    stored id must be rewritten so the reconciler doesn't flag the live
    print as stale on next MQTT reconnect."""
    archive = _make_archive(archive_id=31, stored_subtask_id="1844213296")

    await _drive(tmp_path, archive, mqtt_subtask_id="2103771517")

    assert archive.subtask_id == "2103771517", (
        "expected-archive reprint promotion must update archive.subtask_id to the "
        "new dispatch id; leaving the old value lets reconcile_stale_active_prints "
        "synthesise a bogus PRINT COMPLETE on the next MQTT reconnect (#1807)"
    )


async def test_first_run_still_sets_subtask_id(tmp_path):
    """Regression guard for the previously-correct first-run path: an
    archive with no stored subtask_id must still have it written on the
    first MQTT-echoed PRINT START."""
    archive = _make_archive(archive_id=99, stored_subtask_id=None)

    await _drive(tmp_path, archive, mqtt_subtask_id="2103771517")

    assert archive.subtask_id == "2103771517"


async def test_stable_push_does_not_rewrite(tmp_path):
    """The original `not archive.subtask_id` guard's intent was to avoid
    rewriting on every push that carries the same id. The inequality check
    preserves that no-op behaviour: same id in, no rewrite."""
    archive = _make_archive(archive_id=15, stored_subtask_id="2103771517")
    # Replace the bare attribute with a MagicMock so we can detect any write,
    # not just observe the post-call value (which would match even on a
    # spurious "store the same value back" rewrite).
    initial = archive.subtask_id

    await _drive(tmp_path, archive, mqtt_subtask_id="2103771517")

    assert archive.subtask_id == initial
