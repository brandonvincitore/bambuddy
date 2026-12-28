"""Expected-print registration and the print callbacks with auto-archive off (#839)."""

import time
from unittest.mock import AsyncMock, Mock

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker

from backend.app import main
from backend.app.main import (
    _active_prints,
    _expected_print_creators,
    _expected_print_registered_at,
    _expected_prints,
    _get_start_plate_id,
    _print_ams_mappings,
    _print_plate_ids,
    register_expected_print,
)
from backend.app.models.archive import PrintArchive
from backend.app.models.print_queue import PrintQueueItem
from backend.app.models.settings import Settings
from backend.app.services import usage_tracker
from backend.app.services.bambu_mqtt import PrinterState
from backend.tests.integration.test_print_complete_end_to_end import _complete


@pytest.fixture(autouse=True)
def _clear_dicts():
    tracking = (
        _expected_prints,
        _expected_print_registered_at,
        _expected_print_creators,
        _print_ams_mappings,
        _print_plate_ids,
        _active_prints,
        main._owned_print_archive_ids,
    )
    for entries in tracking:
        entries.clear()
    yield
    for entries in tracking:
        entries.clear()


@pytest.fixture
def print_start_callback(test_engine, monkeypatch):
    maker = async_sessionmaker(test_engine, expire_on_commit=False)
    monkeypatch.setattr(main, "async_session", maker)
    monkeypatch.setattr("backend.app.core.database.async_session", maker)
    monkeypatch.setattr(main.printer_manager, "_awaiting_plate_clear", set())
    monkeypatch.setattr(main.smart_plug_manager, "on_print_start", AsyncMock())
    monkeypatch.setattr(main, "_send_print_start_notification", AsyncMock())
    monkeypatch.setattr(main, "_capture_timelapse_baseline_at_start", AsyncMock())
    monkeypatch.setattr(main, "_schedule_archive_cost_estimate", Mock())
    monkeypatch.setattr(main, "get_cached_3mf", Mock(return_value=None))
    monkeypatch.setattr(main, "ftps_handshake_blocked", Mock(return_value=True))
    monkeypatch.setattr(main, "_schedule_fallback_3mf_retry", Mock())
    return main.on_print_start


class TestRegisterExpectedPrint:
    def test_registers_filename_and_variants(self):
        register_expected_print(1, "Box.3mf", archive_id=54, ams_mapping=[1])

        assert _expected_prints[(1, "Box.3mf")] == 54
        assert _expected_prints[(1, "Box")] == 54
        assert _expected_prints[(1, "Box.gcode")] == 54

    def test_stores_ams_mapping(self):
        register_expected_print(1, "test.3mf", archive_id=10, ams_mapping=[2, -1, 3])
        assert _print_ams_mappings[(1, 10)] == [2, -1, 3]

    def test_no_ams_mapping_when_none(self):
        register_expected_print(1, "test.3mf", archive_id=10, ams_mapping=None)
        assert (1, 10) not in _print_ams_mappings

    def test_stores_creator(self):
        register_expected_print(1, "test.3mf", archive_id=10, created_by_id=5)
        assert _expected_print_creators[(1, "test.3mf")] == 5

    def test_stores_registered_at(self):
        before = time.monotonic()
        register_expected_print(1, "test.3mf", archive_id=10)
        after = time.monotonic()

        ts = _expected_print_registered_at[(1, "test.3mf")]
        assert before <= ts <= after

    def test_stores_plate_id(self):
        """plate_id is registered so usage tracking can scope multi-plate 3MFs (#1697)."""
        register_expected_print(1, "test.3mf", archive_id=10, plate_id=2)
        assert _print_plate_ids[(1, 10)] == 2

    def test_no_plate_id_when_none(self):
        """Direct-Print of a single-plate file passes plate_id=None; nothing stored."""
        register_expected_print(1, "test.3mf", archive_id=10, plate_id=None)
        assert (1, 10) not in _print_plate_ids

    def test_get_start_plate_id_reads_back(self):
        register_expected_print(1, "test.3mf", archive_id=10, plate_id=3)
        assert _get_start_plate_id(1, 10) == 3

    def test_get_start_plate_id_returns_none_for_unregistered(self):
        assert _get_start_plate_id(1, 10) is None
        assert _get_start_plate_id(1, None) is None


@pytest.fixture
async def dispatch(printer_factory, archive_factory):
    printer = await printer_factory(auto_archive=False)
    archive = await archive_factory(
        printer.id, filename="Stored part.3mf", print_name="Stored part", status="pending", with_run=False
    )
    return printer, archive


@pytest.mark.parametrize(
    ("dispatch_filename", "filename", "subtask"),
    [
        ("Box.gcode.3mf", "", "Box"),
        ("Box.3mf", "Box.3mf", ""),
        ("Box.3mf", "/sdcard/Box.gcode", ""),
        ("Box3.0 (2)_plate_5.3mf", "/sdcard/Box3.0 (2)_plate_5.gcode", ""),
    ],
    ids=["subtask", "archive-filename", "gcode-path", "spaces-and-parentheses"],
)
async def test_expected_print_starts_with_auto_archive_off(
    dispatch, db_session, print_start_callback, dispatch_filename, filename, subtask
):
    printer, archive = dispatch
    register_expected_print(printer.id, dispatch_filename, archive.id)

    await print_start_callback(printer.id, {"filename": filename, "subtask_name": subtask})

    await db_session.refresh(archive)
    assert archive.status == "printing"
    assert _active_prints[(printer.id, filename or subtask)] == archive.id


@pytest.mark.parametrize("mismatch", ["name", "printer"])
async def test_other_dispatch_is_left_pending(dispatch, db_session, print_start_callback, printer_factory, mismatch):
    printer, archive = dispatch
    register_expected_print(printer.id, "Box.3mf", archive.id)
    if mismatch == "name":
        event_printer, subtask = printer, "Benchy"
    else:
        event_printer, subtask = await printer_factory(auto_archive=False), "Box"

    await print_start_callback(event_printer.id, {"filename": f"{subtask}.gcode", "subtask_name": subtask})

    await db_session.refresh(archive)
    assert archive.status == "pending"
    assert not _active_prints
    assert _expected_prints[(printer.id, "Box.3mf")] == archive.id
    assert list(await db_session.scalars(select(PrintArchive.id))) == [archive.id]


async def test_completion_uses_the_promoted_archive_and_dispatch_mapping(
    dispatch, db_session, test_engine, print_start_callback, monkeypatch
):
    printer, archive = dispatch
    db_session.add(Settings(key="capture_finish_photo", value="false"))
    await db_session.commit()
    register_expected_print(printer.id, "Box.3mf", archive.id, ams_mapping=[1], plate_id=2)
    track_usage = AsyncMock(return_value=[])
    monkeypatch.setattr(usage_tracker, "on_print_complete", track_usage)

    await print_start_callback(printer.id, {"filename": "Box.gcode", "subtask_name": "Box"})

    assert not _expected_prints
    assert not _expected_print_registered_at
    assert _print_ams_mappings[(printer.id, archive.id)] == [1]

    # The archive has a different stored name, so completion must find the active binding.
    await _complete(test_engine, printer.id, "completed", name="Box")

    await db_session.refresh(archive)
    assert list(await db_session.scalars(select(PrintArchive.id))) == [archive.id]
    assert archive.status == "completed"
    track_usage.assert_awaited_once()
    assert track_usage.await_args.kwargs["archive_id"] == archive.id
    assert track_usage.await_args.kwargs["ams_mapping"] == [1]
    assert not _active_prints
    assert (printer.id, archive.id) not in _print_ams_mappings


@pytest.mark.parametrize(
    ("mqtt_mapping", "queue_plate", "expected_mapping", "expected_plate"),
    [
        (None, None, [1], 2),
        ([5, 6], 3, [5, 6], 3),
    ],
    ids=["direct-print", "queue-print"],
)
async def test_promotion_fills_missing_usage_session_metadata(
    dispatch,
    db_session,
    print_start_callback,
    monkeypatch,
    mqtt_mapping,
    queue_plate,
    expected_mapping,
    expected_plate,
):
    printer, archive = dispatch
    if queue_plate is not None:
        db_session.add(
            PrintQueueItem(printer_id=printer.id, archive_id=archive.id, status="printing", plate_id=queue_plate)
        )
        await db_session.commit()

    state = PrinterState(raw_data={"ams": [{"id": "0", "tray": [{"id": "1", "remain": 80}]}]}, tray_now=1)
    monkeypatch.setattr(main.printer_manager, "get_status", Mock(return_value=state))
    register_expected_print(printer.id, "Box.3mf", archive.id, ams_mapping=[1], plate_id=2)

    await print_start_callback(
        printer.id, {"filename": "Box.gcode", "subtask_name": "Box", "ams_mapping": mqtt_mapping}
    )

    session = usage_tracker._active_sessions[printer.id]
    assert session.ams_mapping == expected_mapping
    assert session.plate_id == expected_plate
