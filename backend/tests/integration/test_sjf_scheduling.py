"""Queue persistence and shortest-job-first scheduling."""

from types import SimpleNamespace

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker

from backend.app.models.print_queue import PrintQueueItem
from backend.app.models.settings import Settings
from backend.tests.unit.test_scheduler_global_queue_order_3200 import _run

pytestmark = pytest.mark.integration


@pytest.fixture
def queue_item_factory(db_session, archive_factory):
    async def create(printer, **kwargs):
        archive = await archive_factory(printer.id, with_run=False)
        item = PrintQueueItem(printer_id=printer.id, archive_id=archive.id, status="pending", **kwargs)
        db_session.add(item)
        await db_session.commit()
        await db_session.refresh(item)
        return item

    return create


@pytest.fixture
async def sjf_context(test_engine, db_session):
    db_session.add(Settings(key="queue_shortest_first", value="true"))
    await db_session.commit()
    return SimpleNamespace(session_maker=async_sessionmaker(test_engine, expire_on_commit=False))


async def test_queue_item_has_print_time_seconds(printer_factory, queue_item_factory):
    printer = await printer_factory()
    item = await queue_item_factory(printer, print_time_seconds=3600, position=1)

    assert item.print_time_seconds == 3600


async def test_queue_item_has_been_jumped(printer_factory, queue_item_factory):
    printer = await printer_factory()
    first = await queue_item_factory(printer, position=1)
    second = await queue_item_factory(printer, position=2, been_jumped=True)

    assert first.been_jumped is False
    assert second.been_jumped is True


async def test_unknown_duration_goes_after_a_job_with_an_estimate(
    sjf_context, db_session, printer_factory, queue_item_factory
):
    printer = await printer_factory()
    unknown = await queue_item_factory(printer, position=1, print_time_seconds=None)
    known = await queue_item_factory(printer, position=2, print_time_seconds=600)

    assert await _run(sjf_context, idle_printers={printer.id}) == {known.id: printer.id}

    await db_session.refresh(unknown)
    assert unknown.been_jumped is True


async def test_equal_durations_use_queue_position(sjf_context, printer_factory, queue_item_factory):
    printer = await printer_factory()
    await queue_item_factory(printer, position=2, print_time_seconds=3600)
    first = await queue_item_factory(printer, position=1, print_time_seconds=3600)

    assert await _run(sjf_context, idle_printers={printer.id}) == {first.id: printer.id}


async def test_fifo_ignores_print_times(test_engine, printer_factory, queue_item_factory):
    printer = await printer_factory()
    first = await queue_item_factory(printer, position=1, print_time_seconds=3600)
    await queue_item_factory(printer, position=2, print_time_seconds=600)
    queue = SimpleNamespace(session_maker=async_sessionmaker(test_engine, expire_on_commit=False))

    assert await _run(queue, idle_printers={printer.id}) == {first.id: printer.id}
