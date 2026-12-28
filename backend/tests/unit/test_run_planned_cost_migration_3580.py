"""Existing runs predate their own cost (#3580) and have no pending charge (#3581)."""

import pytest
from sqlalchemy import text

from backend.app.core.database import load_all_models, run_migrations


async def _columns(conn, names):
    rows = await conn.execute(text("PRAGMA table_info(print_log_entries)"))
    return {row[1]: (row[3], row[4]) for row in rows if row[1] in names}


@pytest.mark.parametrize(
    "columns",
    [("planned_cost", "planned_grams"), ("pending_charge",)],
    ids=["planned-cost-3580", "pending-charge-3581"],
)
async def test_existing_run_keeps_cost_and_gains_nullable_columns(sqlite_engine, columns):
    async with sqlite_engine.begin() as conn:
        fresh = await _columns(conn, columns)
        runs = load_all_models().tables["print_log_entries"]
        await conn.execute(runs.insert().values(id=1, status="completed", cost=3.6))
        for column in columns:
            await conn.execute(text(f"ALTER TABLE print_log_entries DROP COLUMN {column}"))
        assert await _columns(conn, columns) == {}

    async with sqlite_engine.begin() as conn:
        await run_migrations(conn)
        assert await _columns(conn, columns) == fresh == dict.fromkeys(columns, (0, None))
        await run_migrations(conn)
        row = (await conn.execute(runs.select().where(runs.c.id == 1))).mappings().one()
        assert row["cost"] == 3.6
        for column in columns:
            assert row[column] is None, column
