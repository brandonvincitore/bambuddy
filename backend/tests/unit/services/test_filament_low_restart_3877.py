"""Low-filament alerts are not sent again after a restart (#3877).

The scheduler remembered which slots it had already alerted on only in memory,
so every Bambuddy restart sent each low-filament alert that was still true once
more, like HMS faults before #3486. A new ``PrintScheduler`` here is what a
restart leaves: the in-memory records empty, the database as it was.
"""

from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from backend.app.models.filament_low_notified import FilamentLowNotified
from backend.app.models.printer import Printer
from backend.app.models.spool import Spool
from backend.app.models.spool_assignment import SpoolAssignment
from backend.app.services.print_scheduler import PrintScheduler
from backend.tests.unit.services.test_filament_low_producer_2913 import (
    _low_spool,
    _pass,
    notify as notify,
    relay as relay,
    stored_alerts_in_test_db as stored_alerts_in_test_db,
)

pytestmark = pytest.mark.usefixtures("stored_alerts_in_test_db")


async def _stored(db) -> set[tuple]:
    rows = await db.execute(
        select(
            FilamentLowNotified.channel,
            FilamentLowNotified.printer_id,
            FilamentLowNotified.ams_id,
            FilamentLowNotified.tray_id,
            FilamentLowNotified.spool_id,
        )
    )
    return {tuple(row) for row in rows}


async def test_a_slot_still_low_is_not_alerted_again_after_a_restart(db_session, notify):
    printer, spool = await _low_spool(db_session)

    await _pass(PrintScheduler(), db_session)
    assert notify.on_filament_low.await_count == 1
    assert await _stored(db_session) == {("notify", printer.id, 0, 0, spool.id)}

    await _pass(PrintScheduler(), db_session)
    assert notify.on_filament_low.await_count == 1


async def test_a_slot_refilled_across_the_restart_alerts_again_when_low(db_session, notify):
    """Going back above the threshold still re-arms, and the stored row goes with it."""
    _printer, spool = await _low_spool(db_session)
    await _pass(PrintScheduler(), db_session)

    spool.weight_used = 0.0
    await db_session.commit()
    restarted = PrintScheduler()
    await _pass(restarted, db_session)
    assert await _stored(db_session) == set()

    spool.weight_used = 900.0
    await db_session.commit()
    await _pass(restarted, db_session)
    assert notify.on_filament_low.await_count == 2


async def test_the_relay_event_is_not_published_again_after_a_restart(db_session, notify, relay):
    printer, spool = await _low_spool(db_session)

    await _pass(PrintScheduler(), db_session)
    assert await _stored(db_session) == {
        ("notify", printer.id, 0, 0, spool.id),
        ("relay", printer.id, 0, 0, spool.id),
    }

    await _pass(PrintScheduler(), db_session)
    assert relay.on_filament_low.await_count == 1
    assert notify.on_filament_low.await_count == 1


async def test_switching_the_event_off_forgets_the_stored_slots(db_session, notify):
    """Off forgets what was sent, so whoever switches it back on hears about the low spools."""
    await _low_spool(db_session)
    await _pass(PrintScheduler(), db_session)

    notify._get_providers_for_event = AsyncMock(return_value=[])
    await _pass(PrintScheduler(), db_session)
    assert await _stored(db_session) == set()

    notify._get_providers_for_event = AsyncMock(return_value=[MagicMock()])
    await _pass(PrintScheduler(), db_session)
    assert notify.on_filament_low.await_count == 2


async def test_a_deleted_printers_slot_is_not_stored(db_session, notify):
    """Its key can outlive it in memory; storing it would break the foreign key and every later save."""
    printer, spool = await _low_spool(db_session)
    scheduler = PrintScheduler()
    scheduler._notified_filament_low.add((printer.id + 100, 0, 0, spool.id))

    await _pass(scheduler, db_session)

    assert await _stored(db_session) == {("notify", printer.id, 0, 0, spool.id)}


async def test_a_failing_store_does_not_stop_the_alert(db_session, notify):
    await _low_spool(db_session)
    with (
        patch(
            "backend.app.services.filament_low_notified.load_filament_low_notified",
            AsyncMock(side_effect=RuntimeError("db down")),
        ),
        patch(
            "backend.app.services.filament_low_notified.save_filament_low_notified",
            AsyncMock(side_effect=RuntimeError("db down")),
        ),
    ):
        await _pass(PrintScheduler(), db_session)

    notify.on_filament_low.assert_awaited_once()
