"""Tests for `PrintScheduler._check_previous_success` (#1667).

Pre-fix behaviour: the lookback `.in_([...])` list excluded `cancelled` and
included `skipped`, so a single user-cancelled print blocked every downstream
item with `require_previous_success=True` permanently (the reporter saw 18
items blocked over 3 days from one cancellation, because each new skip
became the next skip's "failed predecessor").

Post-fix behaviour:
- `cancelled` is a neutral outcome → returns True (a deliberate user action
  is not a print failure)
- `skipped` is excluded from the lookback → an already-skipped item never
  counts as a predecessor; the query walks back to the most recent real
  print attempt
- `failed` and `aborted` still gate as before
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from backend.app.models.print_queue import PrintQueueItem
from backend.app.services.print_scheduler import PrintScheduler


@pytest.fixture
def scheduler():
    return PrintScheduler()


@pytest.fixture
async def queue_factory(db_session, printer_factory):
    printer = await printer_factory()
    base_time = datetime(2026, 6, 6, 12, 0, 0, tzinfo=timezone.utc)
    counter = 0

    async def add(status, *, error_message=None, gate_acknowledged=False):
        nonlocal counter
        counter += 1
        item = PrintQueueItem(
            printer_id=printer.id,
            status=status,
            error_message=error_message,
            completed_at=None if status == "pending" else base_time + timedelta(minutes=counter),
            require_previous_success=True,
            gate_acknowledged=gate_acknowledged,
        )
        db_session.add(item)
        await db_session.commit()
        await db_session.refresh(item)
        return item

    return add


_SKIPPED = {"status": "skipped", "error_message": "Previous print failed or was aborted"}
_COMPLETED = {"status": "completed"}
_FAILED = {"status": "failed"}
_CANCELLED = {"status": "cancelled"}
_ACK_FAILED = {"status": "failed", "gate_acknowledged": True}


@pytest.mark.parametrize(
    ("history", "expected"),
    [
        pytest.param([], True, id="no-predecessor"),
        pytest.param([_COMPLETED], True, id="completed"),
        pytest.param([_FAILED], False, id="failed"),
        pytest.param([{"status": "aborted"}], False, id="aborted"),
        pytest.param([_CANCELLED], True, id="cancelled"),
        pytest.param([_COMPLETED, _SKIPPED], True, id="walk-past-skipped"),
        pytest.param([_SKIPPED, _SKIPPED], True, id="skipped-only"),
        pytest.param([_FAILED, _CANCELLED, _SKIPPED], True, id="reported-cascade"),
        pytest.param([_FAILED, _CANCELLED], True, id="cancelled-after-failure"),
        pytest.param([_COMPLETED, _FAILED], False, id="failed-after-completion"),
        pytest.param([_ACK_FAILED], True, id="acknowledged-failure"),
        pytest.param([{"status": "aborted", "gate_acknowledged": True}], True, id="acknowledged-abort"),
        pytest.param([_ACK_FAILED, _FAILED], False, id="fresh-failure-after-acknowledgement"),
        pytest.param([_COMPLETED, _ACK_FAILED], True, id="walk-back-to-completed-after-acknowledgement"),
    ],
)
async def test_previous_success_gate(scheduler, db_session, queue_factory, history, expected):
    for item in history:
        await queue_factory(**item)
    pending = await queue_factory("pending")

    assert await scheduler._check_previous_success(db_session, pending) is expected
