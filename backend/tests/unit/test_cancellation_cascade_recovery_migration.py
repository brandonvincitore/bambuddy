"""Regression test for the cancellation-cascade recovery migration (#1667).

Pre-fix: the scheduler's `_check_previous_success` lookback included
`skipped` and excluded `cancelled`, so a single user-cancelled print
poisoned every downstream item with `require_previous_success=True`
indefinitely (reporter saw 18 items blocked over 3 days from one
cancellation).

This migration reverses the bug surgically: ONLY skipped items whose
immediate real predecessor (by `completed_at` desc, excluding skipped
items themselves) was `cancelled` get reset to `pending`. Items whose
true predecessor was `failed` or `aborted` stay skipped — those were
legitimate failure-gated skips.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from backend.app.core.database import run_migrations

BASE_TIME = datetime(2026, 6, 6, 12, 0, 0, tzinfo=timezone.utc)


async def _insert_queue_item(
    engine, *, id: int, printer_id: int, status: str, minutes_offset: int, error_message: str | None = None
) -> None:
    """Insert a print_queue row via the ORM so Python-side defaults
    (manual_start, position, bed_levelling, …) all apply without us having
    to mirror every NOT NULL column."""
    from backend.app.models.print_queue import PrintQueueItem

    async with AsyncSession(engine) as session:
        session.add(
            PrintQueueItem(
                id=id,
                printer_id=printer_id,
                status=status,
                error_message=error_message,
                completed_at=BASE_TIME + timedelta(minutes=minutes_offset),
                require_previous_success=True,
                position=id,
            )
        )
        await session.commit()


async def _get_status(engine, item_id: int) -> tuple[str, str | None]:
    async with engine.connect() as conn:
        row = (
            await conn.execute(text("SELECT status, error_message FROM print_queue WHERE id = :id"), {"id": item_id})
        ).first()
    return row.status, row.error_message


_CASCADE_REASON = "Previous print failed or was aborted"


@pytest.mark.parametrize(
    ("predecessor", "reason", "expected_status", "expected_reason"),
    [
        ("cancelled", _CASCADE_REASON, "pending", None),
        ("failed", _CASCADE_REASON, "skipped", _CASCADE_REASON),
        ("aborted", _CASCADE_REASON, "skipped", _CASCADE_REASON),
        ("cancelled", "Some other reason", "skipped", "Some other reason"),
    ],
)
async def test_only_cancellation_cascade_skips_are_reset(
    sqlite_engine, predecessor, reason, expected_status, expected_reason
):
    await _insert_queue_item(sqlite_engine, id=10, printer_id=1, status=predecessor, minutes_offset=1)
    await _insert_queue_item(
        sqlite_engine, id=11, printer_id=1, status="skipped", minutes_offset=2, error_message=reason
    )

    for _ in range(2):
        async with sqlite_engine.begin() as conn:
            await run_migrations(conn)
        assert await _get_status(sqlite_engine, 11) == (expected_status, expected_reason)


async def test_reporter_exact_cascade_resets_all_three(sqlite_engine):
    """The reporter's exact pattern: failed → cancelled → skipped → skipped.
    Predecessors (by completed_at desc, skipped excluded) are cancelled for
    both stuck items, so both reset."""
    await _insert_queue_item(sqlite_engine, id=50, printer_id=1, status="failed", minutes_offset=1)
    await _insert_queue_item(sqlite_engine, id=51, printer_id=1, status="cancelled", minutes_offset=2)
    await _insert_queue_item(
        sqlite_engine,
        id=52,
        printer_id=1,
        status="skipped",
        minutes_offset=3,
        error_message="Previous print failed or was aborted",
    )
    await _insert_queue_item(
        sqlite_engine,
        id=53,
        printer_id=1,
        status="skipped",
        minutes_offset=4,
        error_message="Previous print failed or was aborted",
    )

    async with sqlite_engine.begin() as conn:
        await run_migrations(conn)

    assert (await _get_status(sqlite_engine, 52))[0] == "pending"
    assert (await _get_status(sqlite_engine, 53))[0] == "pending"
    # The original failed/cancelled items are untouched
    assert (await _get_status(sqlite_engine, 50))[0] == "failed"
    assert (await _get_status(sqlite_engine, 51))[0] == "cancelled"


async def test_per_printer_isolation(sqlite_engine):
    """A cancelled item on printer A must not affect a skipped item on
    printer B (different printer queues are independent)."""
    await _insert_queue_item(sqlite_engine, id=70, printer_id=1, status="cancelled", minutes_offset=1)
    await _insert_queue_item(sqlite_engine, id=71, printer_id=2, status="failed", minutes_offset=1)
    await _insert_queue_item(
        sqlite_engine,
        id=72,
        printer_id=2,
        status="skipped",
        minutes_offset=2,
        error_message="Previous print failed or was aborted",
    )

    async with sqlite_engine.begin() as conn:
        await run_migrations(conn)

    # printer 2's skipped item had a failed predecessor → stays skipped
    status, _ = await _get_status(sqlite_engine, 72)
    assert status == "skipped"
