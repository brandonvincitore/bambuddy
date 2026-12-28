"""Selected plate persists onto the archive and backfills from the queue (#2603).

A whole multi-plate 3MF is uploaded under one filename with no plate suffix, so
the archive parser can't recover the selected plate and Print History fell back
to Plate 1. The queue row keeps the correct ``plate_id``; these tests cover
copying it onto the archive, the startup backfill for pre-existing rows, and that
``run_migrations`` can repeat that backfill without changing existing selections.
"""

from sqlalchemy.ext.asyncio import async_sessionmaker

from backend.app.core.database import run_migrations
from backend.app.models.archive import PrintArchive
from backend.app.models.print_queue import PrintQueueItem
from backend.app.models.printer import Printer
from backend.app.models.settings import Settings


async def _printer(db) -> int:
    printer = Printer(name="P", serial_number="S", ip_address="10.0.0.1", access_code="code", model="X1C")
    db.add(printer)
    await db.flush()
    return printer.id


async def test_archive_row_stores_plate_id(sqlite_engine):
    """The column round-trips a selected plate."""
    sessions = async_sessionmaker(sqlite_engine)
    async with sessions() as db:
        archive = PrintArchive(filename="heart 3.gcode.3mf", file_path="x", file_size=1, status="printing", plate_id=22)
        db.add(archive)
        await db.commit()
        await db.refresh(archive)
        assert archive.plate_id == 22


async def test_run_migrations_adds_column_and_backfills_in_order(sqlite_engine):
    # Existing rows predate the archive_fts index. Updating them without
    # rebuilding that index first used to corrupt the migration (#2603).
    sessions = async_sessionmaker(sqlite_engine)
    async with sessions() as db:
        printer_id = await _printer(db)
        db.add_all(
            [
                PrintArchive(id=436, filename="heart 3.gcode.3mf", file_path="x", file_size=1, status="cancelled"),
                PrintArchive(id=437, filename="a.3mf", file_path="a", file_size=1, status="cancelled", plate_id=7),
                PrintArchive(id=438, filename="b.3mf", file_path="b", file_size=1, status="completed"),
            ]
        )
        await db.flush()
        db.add_all(
            [
                PrintQueueItem(id=177, printer_id=printer_id, archive_id=436, status="cancelled", plate_id=22),
                PrintQueueItem(id=178, printer_id=printer_id, archive_id=437, status="cancelled", plate_id=3),
                Settings(key="_archive_fts_rebuilt_once", value="true"),
            ]
        )
        await db.commit()

    for _ in range(2):
        async with sqlite_engine.begin() as conn:
            await run_migrations(conn)
        async with sessions() as db:
            assert (await db.get(PrintArchive, 436)).plate_id == 22
            assert (await db.get(PrintArchive, 437)).plate_id == 7
            assert (await db.get(PrintArchive, 438)).plate_id is None
