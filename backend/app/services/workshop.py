"""Follow exact queue and run identities. Archive summaries change on reprint."""

import json
from uuid import uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.models.archive import PrintArchive
from backend.app.models.library import PreparedPrint
from backend.app.models.print_log import PrintLogEntry
from backend.app.models.print_queue import PrintQueueItem
from backend.app.models.workshop import WorkshopAttempt


def _settings(item, archive=None):
    values = {
        key: getattr(item, key)
        for key in (
            "bed_levelling",
            "flow_cali",
            "layer_inspect",
            "timelapse",
            "use_ams",
            "vibration_cali",
            "nozzle_offset_cali",
        )
    }
    if item.ams_mapping:
        try:
            slots = json.loads(item.ams_mapping)
            if isinstance(slots, list) and all(isinstance(slot, int) for slot in slots):
                values["ams_mapping"] = slots
        except (ValueError, TypeError):
            pass
    if archive:
        for key in (
            "layer_height",
            "bed_type",
            "nozzle_diameter",
            "filament_type",
            "bed_temperature",
            "nozzle_temperature",
        ):
            value = getattr(archive, key)
            if value is not None:
                values[key] = value
    return values


async def track_submission(db: AsyncSession, preparation_id: str, item: PrintQueueItem) -> None:
    await db.flush()
    db.add(WorkshopAttempt(id=str(uuid4()), preparation_id=preparation_id, queue_id=item.id, settings=_settings(item)))


async def bind_run(db: AsyncSession, run: PrintLogEntry) -> None:
    """Bind once, even when reconnect reports the same end twice.

    A queue entry can be retried. A later print of the same archive can
    also be attributed when just one submitted revision owns this plate.
    Never guess from filenames, the latest archive status or a time window.
    """
    if not run.queue_item_id or not run.printer_id:
        return
    existing = (
        await db.execute(
            select(WorkshopAttempt, PreparedPrint)
            .join(PreparedPrint, PreparedPrint.id == WorkshopAttempt.preparation_id)
            .where(WorkshopAttempt.queue_id == run.queue_item_id, PreparedPrint.printer_id == run.printer_id)
        )
    ).all()
    if any(attempt.run_id == run.id for attempt, _ in existing):
        return
    if existing:
        preparation = existing[0][1]
    elif run.archive_id and run.plate_id and run.created_by_id:
        candidates = (
            await db.scalars(
                select(PreparedPrint.id)
                .join(WorkshopAttempt, WorkshopAttempt.preparation_id == PreparedPrint.id)
                .join(PrintLogEntry, PrintLogEntry.id == WorkshopAttempt.run_id)
                .where(
                    PreparedPrint.printer_id == run.printer_id,
                    PreparedPrint.owner_id == run.created_by_id,
                    PreparedPrint.plate_id == run.plate_id,
                    PrintLogEntry.archive_id == run.archive_id,
                    PrintLogEntry.plate_id == run.plate_id,
                )
                .distinct()
                .limit(2)
            )
        ).all()
        if len(candidates) != 1:
            return
        preparation = await db.get(PreparedPrint, candidates[0])
        if not preparation:
            return
    else:
        return
    item = await db.get(PrintQueueItem, run.queue_item_id)
    if not item or item.created_by_id != preparation.owner_id or item.printer_id != preparation.printer_id:
        return
    if (run.plate_id or item.plate_id) != preparation.plate_id or run.created_by_id not in (None, preparation.owner_id):
        return
    if item.library_file_id and item.library_file_id != preparation.file_id:
        return
    archive = await db.get(PrintArchive, run.archive_id) if run.archive_id else None
    attempt = next((a for a, _ in existing if a.run_id is None), None)
    if attempt is None:
        attempt = WorkshopAttempt(id=str(uuid4()), preparation_id=preparation.id, queue_id=item.id)
        db.add(attempt)
    attempt.run_id = run.id
    attempt.settings = _settings(item, archive)
    await db.flush()
