"""Private reviewed plates. Publishing or viewing one never touches the queue."""

import asyncio
import hashlib
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated, Literal, cast
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select, update
from sqlalchemy.engine import CursorResult
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.api.routes.workshop_make import finish_request
from backend.app.core.auth import (
    ApiKeyActor,
    RequestActor,
    RequestPrinterScope,
    require_ownership_permission,
    require_permission_if_auth_enabled,
)
from backend.app.core.config import settings
from backend.app.core.database import get_db
from backend.app.core.permissions import Permission
from backend.app.core.printer_scope import PrinterScope
from backend.app.models.library import LibraryFile, PreparedPrint
from backend.app.models.printer import Printer
from backend.app.models.user import User
from backend.app.schemas.print_queue import PrintQueueItemCreate
from backend.app.utils.printer_models import is_gcode_compatible

router = APIRouter(
    prefix="/prepared-prints",
    dependencies=[Depends(require_ownership_permission(Permission.LIBRARY_READ_ALL, Permission.LIBRARY_READ_OWN))],
)
_STALE = "This preparation was replaced, removed or already submitted. Review the current selection on Home."
_CHANGED = "The prepared file or plate no longer matches. Prepare it again before printing."
_FIELDS = {"job_key", "file_id", "file_hash", "plate_id", "printer_id", "revision"}


class Preparation(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, allow_inf_nan=False)
    job_key: str = Field(min_length=1, max_length=128)
    revision: str = Field(min_length=1, max_length=80)
    title: str = Field(min_length=1, max_length=160)
    file_id: int = Field(gt=0)
    file_hash: str = Field(pattern=r"^[0-9a-f]{64}$")
    plate_id: int = Field(gt=0, le=65535)
    printer_id: int = Field(gt=0)
    source: str | None = Field(None, max_length=300)
    source_file_id: int | None = Field(None, gt=0)
    summary: str | None = Field(None, max_length=600)
    warnings: list[Annotated[str, Field(max_length=240)]] = Field(default_factory=list, max_length=12)
    filament: str | None = Field(None, max_length=180)
    grams: float | None = Field(None, ge=0)
    seconds: int | None = Field(None, ge=0)
    thread_id: str | None = Field(None, max_length=256, pattern=r"^[a-zA-Z0-9_-][a-zA-Z0-9_.:-]*$")
    environment_id: UUID | None = None
    request_id: UUID | None = None
    source_files: list[Annotated[str, Field(min_length=1, max_length=240)]] = Field(default_factory=list, max_length=8)
    alternatives: list[Annotated[str, Field(min_length=1, max_length=160)]] = Field(default_factory=list, max_length=8)
    question: str | None = Field(None, min_length=1, max_length=240)
    preview: Literal["model", "image", "unknown"] = "unknown"

    @field_validator("source_files")
    @classmethod
    def project_paths(cls, values):
        for path in values:
            if (
                "\\" in path
                or ":" in path
                or any(ord(c) < 32 for c in path)
                or any(not part or part.startswith((".", "~")) for part in path.split("/"))
            ):
                raise ValueError("Use editable source paths relative to the printing project")
        return values


class PreparedResponse(Preparation):
    id: UUID
    created_at: datetime


def _response(row: PreparedPrint) -> PreparedResponse:
    return PreparedResponse(
        id=UUID(row.id),
        created_at=row.created_at.replace(tzinfo=timezone.utc),
        **{k: getattr(row, k) for k in _FIELDS},
        **row.details,
    )


def _owner(actor: User | ApiKeyActor | None) -> int:
    if actor is None or actor.id is None:
        raise HTTPException(403, "Prepared prints require a personal account")
    return actor.id


def _verify_slice(path: Path, expected: str, plate_id: int) -> None:
    # Verify from the same open handle, not just the library metadata. A
    # multi-plate archive may have a thumbnail but no G-code for this plate.
    try:
        with path.open("rb") as file:
            if hashlib.file_digest(file, "sha256").hexdigest() != expected:
                raise HTTPException(409, _CHANGED)
            file.seek(0)
            with zipfile.ZipFile(file) as archive:
                # The printer requests this literal member. Other paths and
                # zero-padded names may work for viewers but not dispatch.
                member = f"Metadata/plate_{plate_id}.gcode"
                if archive.namelist().count(member) != 1 or not archive.getinfo(member).file_size:
                    raise HTTPException(409, _CHANGED)
    except (OSError, zipfile.BadZipFile) as exc:
        raise HTTPException(409, _CHANGED) from exc


async def _validate(row: Preparation | PreparedPrint, file: LibraryFile, printer: Printer) -> None:
    if (
        file.is_external
        or row.file_hash != file.file_hash
        or not printer.is_active
        or not is_gcode_compatible((file.file_metadata or {}).get("sliced_for_model"), printer.model)
    ):
        raise HTTPException(409, _CHANGED)
    await asyncio.to_thread(_verify_slice, settings.base_dir / file.file_path, row.file_hash, row.plate_id)


def _visible(owner_id: int, scope: PrinterScope):
    query = (
        select(PreparedPrint, LibraryFile, Printer)
        .join(LibraryFile, LibraryFile.id == PreparedPrint.file_id)
        .join(Printer, Printer.id == PreparedPrint.printer_id)
        .where(
            PreparedPrint.owner_id == owner_id,
            PreparedPrint.state == "ready",
            LibraryFile.created_by_id == owner_id,
            LibraryFile.deleted_at.is_(None),
        )
    )
    clause = scope.where_strict(PreparedPrint.printer_id)
    return query if clause is None else query.where(clause)


@router.get("")
async def list_prepared_prints(
    db: AsyncSession = Depends(get_db, scope="function"),
    actor: User | ApiKeyActor | None = RequestActor,
    scope: PrinterScope = RequestPrinterScope,
) -> list[PreparedResponse]:
    if actor is None:
        return []
    # Home is polled. Save file I/O for the review and final submission.
    query = (
        _visible(_owner(actor), scope)
        .where(
            Printer.is_active.is_(True),
            LibraryFile.file_hash == PreparedPrint.file_hash,
            LibraryFile.is_external.is_(False),
        )
        .order_by(PreparedPrint.created_at.desc(), PreparedPrint.id)
    )
    return [_response(row) for row in (await db.scalars(query)).all()]


@router.get("/{preparation_id}")
async def get_prepared_print(
    preparation_id: UUID,
    db: AsyncSession = Depends(get_db, scope="function"),
    actor: User | ApiKeyActor | None = RequestActor,
    scope: PrinterScope = RequestPrinterScope,
) -> PreparedResponse:
    query = _visible(_owner(actor), scope).where(PreparedPrint.id == str(preparation_id))
    match = (await db.execute(query)).one_or_none()
    if not match:
        raise HTTPException(404, _STALE)
    row, file, printer = match
    await _validate(row, file, printer)
    return _response(row)


@router.post("", dependencies=[Depends(require_permission_if_auth_enabled(Permission.LIBRARY_UPLOAD))])
async def prepare_print(
    data: Preparation,
    db: AsyncSession = Depends(get_db, scope="function"),
    actor: User | ApiKeyActor | None = RequestActor,
    scope: PrinterScope = RequestPrinterScope,
) -> PreparedResponse:
    owner_id = _owner(actor)
    scope.ensure(data.printer_id)
    printer = await db.get(Printer, data.printer_id)
    if not printer:
        raise HTTPException(404, "Printer not found")
    file = await db.scalar(
        LibraryFile.active().where(LibraryFile.id == data.file_id, LibraryFile.created_by_id == owner_id)
    )
    if not file:
        raise HTTPException(404, "Library file not found")
    if data.source_file_id is not None:
        source = await db.scalar(LibraryFile.active().where(LibraryFile.id == data.source_file_id))
        if not source or (
            source.created_by_id != owner_id
            and (actor is None or not actor.has_permission(Permission.LIBRARY_READ_ALL.value))
        ):
            raise HTTPException(404, "Source file not found")
    await _validate(data, file, printer)
    selection = (
        PreparedPrint.owner_id == owner_id,
        PreparedPrint.job_key == data.job_key,
        PreparedPrint.printer_id == data.printer_id,
    )
    previous = await db.scalar(
        select(PreparedPrint).where(
            *selection,
            PreparedPrint.revision == data.revision,
            PreparedPrint.file_hash == data.file_hash,
            PreparedPrint.plate_id == data.plate_id,
        )
    )
    details = data.model_dump(mode="json", exclude=_FIELDS)
    if previous:
        if previous.state != "ready" or previous.file_id != data.file_id:
            raise HTTPException(409, _STALE)
        if _response(previous).model_dump(mode="json", exclude=_FIELDS | {"id", "created_at"}) != details:
            raise HTTPException(409, "Review details changed. Publish a new revision.")
        return _response(previous)

    # Publishing a different revision retires the old link in the same
    # transaction. Neither the old file nor a scheduled job is modified.
    await db.execute(update(PreparedPrint).where(*selection, PreparedPrint.state == "ready").values(state="superseded"))
    row = PreparedPrint(
        id=str(uuid4()),
        owner_id=owner_id,
        state="ready",
        **data.model_dump(include=_FIELDS),
        details=details,
    )
    db.add(row)
    try:
        await db.flush()
    except IntegrityError as exc:
        raise HTTPException(409, "Preparation changed during upload. Refresh before retrying.") from exc
    if data.request_id is not None:
        await finish_request(db, actor, scope, data, row.id)
    await db.refresh(row)
    return _response(row)


async def _retire(db: AsyncSession, row: PreparedPrint, state: str) -> None:
    result = await db.execute(
        update(PreparedPrint).where(PreparedPrint.id == row.id, PreparedPrint.state == "ready").values(state=state)
    )
    if cast(CursorResult, result).rowcount != 1:
        raise HTTPException(409, _STALE)


@router.delete("/{preparation_id}", status_code=204)
async def dismiss_prepared_print(
    preparation_id: UUID,
    db: AsyncSession = Depends(get_db, scope="function"),
    actor: User | ApiKeyActor | None = RequestActor,
    scope: PrinterScope = RequestPrinterScope,
) -> None:
    if isinstance(actor, ApiKeyActor):
        raise HTTPException(403, "Dismiss in Bambuddy")
    row = await db.scalar(_visible(_owner(actor), scope).where(PreparedPrint.id == str(preparation_id)))
    if not row:
        raise HTTPException(404, _STALE)
    await _retire(db, row, "dismissed")


async def consume_preparation(
    db: AsyncSession, actor: User | ApiKeyActor | None, data: PrintQueueItemCreate, file: LibraryFile | None
) -> None:
    """Inside the existing queue transaction. Any later failure rolls this back too."""
    if isinstance(actor, ApiKeyActor):
        raise HTTPException(403, "Review this print in Bambuddy")
    row = await db.get(PreparedPrint, data.prepared_print_id)
    if not row or row.owner_id != _owner(actor) or row.state != "ready":
        raise HTTPException(409, _STALE)
    if (
        not file
        or file.id != row.file_id
        or file.created_by_id != row.owner_id
        or data.printer_id != row.printer_id
        or data.plate_id != row.plate_id
        or data.archive_id
        or data.cleanup_library_after_dispatch
        or data.variants
        or data.quantity != 1
        or data.batch_id
    ):
        raise HTTPException(409, _CHANGED)
    printer = await db.get(Printer, row.printer_id)
    if not printer:
        raise HTTPException(409, _CHANGED)
    await _validate(row, file, printer)
    await _retire(db, row, "submitted")
