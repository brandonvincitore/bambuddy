"""Revision history is private to the person who prepared the plate."""

from collections.abc import AsyncIterator, Mapping
from datetime import datetime, timezone
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import load_only

from backend.app.api.routes.prepared_prints import PreparedResponse, _owner, _response
from backend.app.api.routes.workshop_make import DB, Actor
from backend.app.core.auth import ApiKeyActor, RequestActor, RequestPrinterScope, require_ownership_permission
from backend.app.core.permissions import Permission
from backend.app.core.printer_scope import PrinterScope
from backend.app.models.archive import PrintArchive
from backend.app.models.library import LibraryFile, PreparedPrint
from backend.app.models.print_log import PrintLogEntry
from backend.app.models.print_queue import PrintQueueItem
from backend.app.models.user import User
from backend.app.models.workshop import WorkshopAttempt

router = APIRouter(
    prefix="/workshop",
    dependencies=[
        Depends(require_ownership_permission(Permission.LIBRARY_READ_ALL, Permission.LIBRARY_READ_OWN)),
        Depends(require_ownership_permission(Permission.ARCHIVES_READ_ALL, Permission.ARCHIVES_READ_OWN)),
    ],
)


class Rating(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    rating: Literal["great", "issues", "redesign"]
    notes: str = Field("", max_length=1500)


class Feedback(Rating):
    updated_at: datetime


class Attempt(BaseModel):
    id: UUID
    queue_id: int | None
    archive_id: int | None
    created_at: datetime
    status: str
    settings: dict
    grams: float | None
    seconds: int | None
    failure: str | None
    photos: list[str]
    feedback: Feedback | None


class Revision(PreparedResponse):
    state: str
    attempts: list[Attempt] = Field(default_factory=list)


def _revisions(owner, scope):
    query = (
        select(PreparedPrint)
        .join(LibraryFile, LibraryFile.id == PreparedPrint.file_id)
        .where(
            PreparedPrint.owner_id == owner,
            LibraryFile.created_by_id == owner,
            LibraryFile.deleted_at.is_(None),
            LibraryFile.file_hash == PreparedPrint.file_hash,
        )
    )
    clause = scope.where_strict(PreparedPrint.printer_id)
    return query if clause is None else query.where(clause)


async def _attempts(
    db: DB,
    actor: User | ApiKeyActor,
    scope: PrinterScope,
    rows: Mapping[str, PreparedPrint | Revision],
    attempt_id: UUID | None = None,
    *,
    summary: bool = False,
) -> AsyncIterator[tuple[WorkshopAttempt, Attempt]]:
    query = (
        select(WorkshopAttempt, PrintQueueItem, PrintLogEntry, PrintArchive)
        .outerjoin(PrintQueueItem, PrintQueueItem.id == WorkshopAttempt.queue_id)
        .outerjoin(PrintLogEntry, PrintLogEntry.id == WorkshopAttempt.run_id)
        .outerjoin(PrintArchive, PrintArchive.id == PrintLogEntry.archive_id)
        .where(WorkshopAttempt.preparation_id.in_(rows))
        .execution_options(include_open_runs=True)
        .order_by(WorkshopAttempt.created_at.desc(), WorkshopAttempt.id)
    )
    if summary:
        # Home needs the newest finished attempt visible to this caller, not
        # every archive's settings, photos or other large JSON columns.
        query = query.options(
            load_only(WorkshopAttempt.preparation_id, WorkshopAttempt.created_at, WorkshopAttempt.feedback),
            load_only(
                PrintQueueItem.created_by_id, PrintQueueItem.printer_id, PrintQueueItem.plate_id, PrintQueueItem.status
            ),
            load_only(
                PrintLogEntry.created_by_id, PrintLogEntry.printer_id, PrintLogEntry.plate_id, PrintLogEntry.status
            ),
            load_only(PrintArchive.deleted_at, PrintArchive.created_by_id),
        )
    if attempt_id:
        query = query.where(WorkshopAttempt.id == str(attempt_id))
    queue_access = any(actor.has_permission(p.value) for p in (Permission.QUEUE_READ_ALL, Permission.QUEUE_READ_OWN))
    all_archives = actor.has_permission(Permission.ARCHIVES_READ_ALL.value)
    for record, queue, run, archive in await db.execute(query):
        rev = rows[record.preparation_id]
        if queue and (
            not queue_access
            or queue.created_by_id != actor.id
            or queue.printer_id != rev.printer_id
            or queue.plate_id != rev.plate_id
        ):
            queue = None
        if run and (
            run.printer_id != rev.printer_id
            or run.plate_id not in (None, rev.plate_id)
            or (run.created_by_id != actor.id and not all_archives)
        ):
            continue
        if archive and (archive.deleted_at or (archive.created_by_id != actor.id and not all_archives)):
            continue
        if summary:
            status = run.status if run else queue.status if queue else "removed"
            if status.lower() not in {"completed", "failed", "stopped", "cancelled", "aborted", "finished", "success"}:
                continue
            # Do not fall back to a previous result once the latest is rated.
            if not record.feedback:
                yield (
                    record,
                    Attempt(
                        id=UUID(record.id),
                        queue_id=None,
                        archive_id=None,
                        created_at=record.created_at.replace(tzinfo=timezone.utc),
                        status=status,
                        settings={},
                        grams=None,
                        seconds=None,
                        failure=None,
                        photos=[],
                        feedback=None,
                    ),
                )
            return
        photos = []
        if archive and archive.photos:
            from backend.app.api.routes.archives import _visible_photos

            photos = await _visible_photos(archive, scope) or []
            if run.photos is not None:
                photos = [name for name in photos if name in run.photos]
        if not queue and not run and not record.feedback:
            continue
        settings = record.settings.copy()
        if run and run.user_verdict:
            settings["user_verdict"] = run.user_verdict
        yield (
            record,
            Attempt(
                id=UUID(record.id),
                queue_id=queue.id if queue else None,
                archive_id=archive.id if archive else None,
                created_at=record.created_at.replace(tzinfo=timezone.utc),
                status=run.status if run else queue.status if queue else "removed",
                settings=settings,
                grams=run.filament_used_grams if run else None,
                seconds=run.duration_seconds if run and not run.duration_unmeasured else None,
                failure=run.failure_reason if run else None,
                photos=photos,
                feedback=Feedback.model_validate(record.feedback) if record.feedback is not None else None,
            ),
        )


@router.get("/history")
async def history(
    db: DB,
    actor: Actor = RequestActor,
    scope: PrinterScope = RequestPrinterScope,
    printer_id: int | None = None,
    job_key: str | None = None,
    summary: bool = False,
    limit: int = Query(100, ge=1, le=200),
    offset: int = Query(0, ge=0),
) -> list[Revision]:
    if actor is None:
        return []
    query = _revisions(_owner(actor), scope)
    if printer_id is not None:
        query = query.where(PreparedPrint.printer_id == printer_id)
    if job_key is not None:
        query = query.where(PreparedPrint.job_key == job_key)
    query = query.order_by(PreparedPrint.created_at.desc(), PreparedPrint.id).offset(offset).limit(limit)
    if summary:
        models = {row.id: row for row in await db.scalars(query)}
        if models:
            async for record, attempt in _attempts(db, actor, scope, models, summary=True):
                model = models[record.preparation_id]
                return [Revision(**_response(model).model_dump(), state=model.state, attempts=[attempt])]
        return []
    rows = {row.id: Revision(**_response(row).model_dump(), state=row.state) for row in await db.scalars(query)}
    if rows:
        async for record, attempt in _attempts(db, actor, scope, rows):
            rows[record.preparation_id].attempts.append(attempt)
    return list(rows.values())


@router.put("/attempts/{attempt_id}/feedback")
async def feedback(
    attempt_id: UUID, data: Rating, db: DB, actor: Actor = RequestActor, scope: PrinterScope = RequestPrinterScope
) -> Feedback:
    if not isinstance(actor, User):
        raise HTTPException(403, "Leave feedback in Bambuddy")
    query = _revisions(_owner(actor), scope).join(WorkshopAttempt).where(WorkshopAttempt.id == str(attempt_id))
    rev = await db.scalar(query)
    if rev:
        async for record, attempt in _attempts(db, actor, scope, {rev.id: rev}, attempt_id):
            if attempt.status not in {"completed", "failed", "stopped", "aborted", "cancelled"}:
                raise HTTPException(409, "Wait for the print to finish")
            result = Feedback(**data.model_dump(), updated_at=datetime.now(timezone.utc))
            record.feedback = result.model_dump(mode="json")
            return result
    raise HTTPException(404, "Print attempt not found")
