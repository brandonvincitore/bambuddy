"""Regression test for the VP mode wire-value rename migration (#1429 follow-up).

The UI buttons "Archive" and "Queue" had always saved the wire values
`immediate` and `print_queue` — confusing in every support bundle. Later
`archive` became `library`, when uploads moved to the File Manager. The
rename migration in ``run_migrations`` rewrites existing rows to the
canonical names. This test verifies it on both fresh and legacy schemas
and confirms it's idempotent so reruns are safe (boot-on-boot).
"""

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from backend.app.core.database import run_migrations


async def test_legacy_mode_rows_get_canonical_names(sqlite_engine):
    """Existing rows with `immediate` / `archive` / `print_queue` get
    rewritten to `library` / `queue` while canonical values and unrelated
    modes pass through untouched."""
    async with sqlite_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO virtual_printers (id, name, enabled, mode, serial_suffix, position) VALUES "
                "(1, 'A', 0, 'immediate', '391800001', 1),"
                "(2, 'B', 0, 'print_queue', '391800002', 2),"
                "(3, 'C', 0, 'review', '391800003', 3),"
                "(4, 'D', 0, 'proxy', '391800004', 4),"
                "(5, 'E', 0, 'archive', '391800005', 5),"
                "(6, 'F', 0, 'queue', '391800006', 6),"
                "(7, 'G', 0, 'library', '391800007', 7)"
            )
        )

    async with sqlite_engine.begin() as conn:
        await run_migrations(conn)

    async with sqlite_engine.connect() as conn:
        result = await conn.execute(text("SELECT id, mode FROM virtual_printers ORDER BY id"))
        rows = dict(result.fetchall())

    assert rows[1] == "library"  # immediate → archive → library
    assert rows[2] == "queue"  # print_queue → queue
    assert rows[3] == "review"  # untouched
    assert rows[4] == "proxy"  # untouched
    assert rows[5] == "library"  # archive → library
    assert rows[6] == "queue"  # already canonical
    assert rows[7] == "library"  # already canonical


async def test_legacy_settings_row_gets_canonical_name(sqlite_engine):
    """The legacy single-VP `virtual_printer_mode` setting also gets renamed
    so the GET response (which feeds the support bundle and the settings
    page) reads the canonical name."""
    async with sqlite_engine.begin() as conn:
        await conn.execute(text("INSERT INTO settings (key, value) VALUES ('virtual_printer_mode', 'immediate')"))

    async with sqlite_engine.begin() as conn:
        await run_migrations(conn)

    async with sqlite_engine.connect() as conn:
        result = await conn.execute(text("SELECT value FROM settings WHERE key = 'virtual_printer_mode'"))
        value = result.scalar()

    assert value == "library"


async def test_migration_is_idempotent(sqlite_engine):
    """Running the migration twice must be a no-op on canonical values —
    every boot re-runs the migration set."""
    async with sqlite_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO virtual_printers (id, name, enabled, mode, serial_suffix, position) "
                "VALUES (1, 'A', 0, 'immediate', '391800001', 1)"
            )
        )

    async with sqlite_engine.begin() as conn:
        await run_migrations(conn)
    # Second run on already-canonical values.
    async with sqlite_engine.begin() as conn:
        await run_migrations(conn)

    async with sqlite_engine.connect() as conn:
        result = await conn.execute(text("SELECT mode FROM virtual_printers WHERE id = 1"))
        assert result.scalar() == "library"
