"""Print callback regressions for phantom archive and queue matches (#374)."""

import logging

import pytest
from sqlalchemy import select

from backend.app.main import _active_prints, printer_manager
from backend.app.models.archive import PrintArchive
from backend.app.models.library import LibraryFile
from backend.app.models.print_queue import PrintQueueItem
from backend.tests.integration.test_print_complete_end_to_end import _complete
from backend.tests.unit.test_print_start_expected_promotion import (  # noqa: F401 - pytest fixtures
    _clear_dicts,
    print_start_callback,
)


@pytest.mark.parametrize(
    ("subtask", "filename", "archive_name", "archive_filename"),
    [
        ("Clip", "/sdcard/unrelated.gcode", "Clip", "renamed.3mf"),
        ("", "/sdcard/Clip.gcode", "Renamed on the archives page", "Clip.3mf"),
        ("", "/sdcard/Clip.gcode", "Renamed on the archives page", "Clip.gcode.3mf"),
    ],
    ids=["exact-subtask", "archive-filename", "gcode-archive-filename"],
)
async def test_print_start_reattaches_the_exact_archive(
    printer_factory,
    archive_factory,
    db_session,
    print_start_callback,
    subtask,
    filename,
    archive_name,
    archive_filename,
):
    printer = await printer_factory()
    archive = await archive_factory(
        printer.id, filename=archive_filename, print_name=archive_name, status="printing", with_run=False
    )

    await print_start_callback(printer.id, {"filename": filename, "subtask_name": subtask})

    assert list(await db_session.scalars(select(PrintArchive.id))) == [archive.id]
    assert _active_prints[(printer.id, filename)] == archive.id


async def test_print_start_does_not_reattach_a_partial_name(
    printer_factory, archive_factory, db_session, print_start_callback
):
    printer = await printer_factory()
    other = await archive_factory(
        printer.id, filename="Cable Clip.3mf", print_name="Cable Clip", status="printing", with_run=False
    )

    await print_start_callback(printer.id, {"filename": "/sdcard/Clip.gcode", "subtask_name": "Clip"})

    archive = await db_session.scalar(select(PrintArchive).where(PrintArchive.id != other.id))
    assert archive is not None
    assert archive.print_name == "Clip"
    assert archive.status == "printing"
    assert _active_prints[(printer.id, "Clip")] == archive.id


@pytest.mark.parametrize("count", [0, 1, 3])
async def test_completion_warns_only_when_multiple_items_are_printing(
    test_engine, db_session, printer_factory, archive_factory, caplog, monkeypatch, count
):
    monkeypatch.setattr(printer_manager, "_awaiting_plate_clear", set())
    printer = await printer_factory()
    archive = await archive_factory(printer.id, with_run=False)
    source = LibraryFile(
        filename="queued.gcode.3mf", file_path="library/queued.gcode.3mf", file_type="gcode.3mf", file_size=1
    )
    db_session.add(source)
    await db_session.flush()
    rows = [
        PrintQueueItem(
            printer_id=printer.id,
            archive_id=archive.id if position == 0 else None,
            library_file_id=source.id if position else None,
            position=position,
            status="printing",
        )
        for position in range(count)
    ]
    db_session.add_all(rows)
    await db_session.commit()

    with caplog.at_level(logging.WARNING, logger="backend.app.main"):
        await _complete(test_engine, printer.id, "completed", extra={"subtask_name": ""})

    warning_args = [
        record.args for record in caplog.records if "Multiple queue items in 'printing' status" in record.getMessage()
    ]
    if count > 1:
        ((warned_printer, warned_rows),) = warning_args
        assert warned_printer == printer.id
        assert set(warned_rows) == {(row.id, row.archive_id, row.library_file_id) for row in rows}
    else:
        assert not warning_args

    statuses = list(await db_session.scalars(select(PrintQueueItem.status)))
    assert statuses.count("completed") == min(count, 1)
    assert statuses.count("printing") == max(count - 1, 0)
