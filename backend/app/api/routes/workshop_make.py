"""A durable, owner-scoped inbox. Only the Mac sees the local T3 webhook."""

import hashlib
import hmac
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.auth import (
    ApiKeyActor,
    RequestActor,
    RequestPrinterScope,
    require_ownership_permission,
    require_permission_if_auth_enabled,
)
from backend.app.core.database import get_db
from backend.app.core.permissions import Permission
from backend.app.core.printer_scope import PrinterScope
from backend.app.models.printer import Printer
from backend.app.models.user import User
from backend.app.models.workshop import MakeRequest

router = APIRouter(
    prefix="/workshop/requests",
    dependencies=[
        Depends(require_ownership_permission(Permission.LIBRARY_READ_ALL, Permission.LIBRARY_READ_OWN)),
        Depends(require_permission_if_auth_enabled(Permission.LIBRARY_UPLOAD)),
    ],
)
relay = APIRouter(prefix="/workshop/delivery")
_CONFIG = Path("/run/secrets/workshop.json")
_STALE = "This request has changed. Refresh before continuing."
DB = Annotated[AsyncSession, Depends(get_db, scope="function")]
Actor = User | ApiKeyActor | None


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Connection(BaseModel):
    owner_id: int = Field(gt=0)
    printer_id: int = Field(gt=0)
    environment_id: UUID
    relay_digest: str = Field(pattern="^[0-9a-f]{64}$")


def connection() -> Connection:
    try:
        return Connection.model_validate(json.loads(_CONFIG.read_bytes()))
    except (ValueError, OSError):
        raise HTTPException(503, "Make is not connected to a printing project.") from None


class NewRequest(Strict):
    prompt: str = Field(min_length=1, max_length=2000)
    printer_id: int = Field(gt=0)
    source_url: str | None = Field(None, max_length=2048)

    @field_validator("source_url")
    @classmethod
    def valid_source(cls, value):
        if value is not None:
            parts = urlsplit(value)
            if (
                parts.scheme != "https"
                or not parts.hostname
                or parts.username is not None
                or "\\" in value
                or any(c.isspace() or ord(c) < 32 for c in value)
            ):
                raise ValueError("Use an HTTPS model link without credentials")
            _ = parts.port
        return value


class Event(Strict):
    event_id: UUID


class Reply(Event):
    answer: str = Field(min_length=1, max_length=1500)


class Progress(Event):
    environment_id: UUID
    thread_id: str = Field(max_length=256, pattern=r"^[a-zA-Z0-9_-][a-zA-Z0-9_.:-]*$")
    status: Literal["working", "question", "failed"]
    progress: str | None = Field(None, max_length=500)
    question: str | None = Field(None, min_length=1, max_length=500)


class Receipt(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    event_id: UUID
    printer_id: int
    prompt: str
    source_url: str | None
    status: str
    progress: str | None
    question: str | None
    answers: list[dict[str, str]]
    environment_id: UUID | None
    thread_id: str | None
    created_at: datetime
    updated_at: datetime
    prepared_id: UUID | None

    @field_validator("created_at", "updated_at")
    @classmethod
    def utc(cls, value):
        return value.replace(tzinfo=timezone.utc)


def _owner(actor: Actor) -> int:
    config = connection()
    if actor is None or actor.id != config.owner_id:
        raise HTTPException(403, "This project belongs to another account.")
    # Requests can start agent work. Use the same personal sign-in used for
    # reviewed uploads. A status or general-purpose library key is insufficient.
    if isinstance(actor, ApiKeyActor):
        raise HTTPException(403, "Sign in to use Make")
    return config.owner_id


def _requests(owner: int, scope: PrinterScope):
    q = select(MakeRequest).where(MakeRequest.owner_id == owner, MakeRequest.printer_id == connection().printer_id)
    clause = scope.where_strict(MakeRequest.printer_id)
    return q if clause is None else q.where(clause)


async def _find(db, owner, scope, request_id) -> MakeRequest:
    row = await db.scalar(_requests(owner, scope).where(MakeRequest.id == str(request_id)))
    if not row:
        raise HTTPException(404, "Request not found")
    return row


def _now():
    return datetime.now(timezone.utc).replace(tzinfo=None)


async def _change(db, row: MakeRequest, expected_event, allowed, **values) -> MakeRequest:
    # A late callback or two tabs answering at once must never resurrect an old turn.
    if row.status not in allowed or str(expected_event) != row.event_id:
        raise HTTPException(409, _STALE)
    result = await db.execute(
        update(MakeRequest)
        .where(
            MakeRequest.id == row.id,
            MakeRequest.event_id == row.event_id,
            MakeRequest.status == row.status,
            MakeRequest.updated_at == row.updated_at,
        )
        .values(updated_at=_now(), **values)
    )
    if result.rowcount != 1:
        raise HTTPException(409, _STALE)
    await db.refresh(row)
    return row


@router.get("", response_model=list[Receipt])
async def list_requests(
    db: DB,
    printer_id: int | None = None,
    limit: int = Query(100, ge=1, le=200),
    offset: int = Query(0, ge=0),
    summary: bool = False,
    actor: Actor = RequestActor,
    scope: PrinterScope = RequestPrinterScope,
) -> list[MakeRequest]:
    if actor is None or not _CONFIG.is_file():
        return []
    query = _requests(_owner(actor), scope)
    if printer_id is not None:
        query = query.where(MakeRequest.printer_id == printer_id)
    page = query.order_by(MakeRequest.updated_at.desc(), MakeRequest.id).offset(offset).limit(limit)
    if summary:
        # Keep the newest entry (including failures), open requests and
        # the latest ready handoff from the same page as the dialog.
        ids = list(await db.execute(page.with_only_columns(MakeRequest.id, MakeRequest.status)))
        if not ids:
            return []
        keep = {ids[0].id}
        keep.update(row.id for row in ids if row.status in {"waiting", "sent", "working", "question"})
        ready = next((row.id for row in ids if row.status == "ready"), None)
        if ready:
            keep.add(ready)
        page = query.where(MakeRequest.id.in_(keep)).order_by(MakeRequest.updated_at.desc(), MakeRequest.id)
    return list(await db.scalars(page))


@router.get("/{request_id}", response_model=Receipt)
async def get_request(
    request_id: UUID, db: DB, actor: Actor = RequestActor, scope: PrinterScope = RequestPrinterScope
) -> MakeRequest:
    return await _find(db, _owner(actor), scope, request_id)


@router.post("", response_model=Receipt)
async def create_request(
    data: NewRequest, db: DB, actor: Actor = RequestActor, scope: PrinterScope = RequestPrinterScope
) -> MakeRequest:
    owner = _owner(actor)
    scope.ensure(data.printer_id)
    printer = await db.get(Printer, data.printer_id)
    if not printer or not printer.is_active or printer.id != connection().printer_id:
        raise HTTPException(404, "Printer not connected to Make")
    now = _now()
    row = MakeRequest(
        id=str(uuid4()),
        event_id=str(uuid4()),
        owner_id=owner,
        status="waiting",
        created_at=now,
        updated_at=now,
        **data.model_dump(),
    )
    db.add(row)
    await db.flush()
    return row


@router.post("/{request_id}/progress", response_model=Receipt)
async def progress(
    request_id: UUID, data: Progress, db: DB, actor: Actor = RequestActor, scope: PrinterScope = RequestPrinterScope
) -> MakeRequest:
    row = await _find(db, _owner(actor), scope, request_id)
    if data.environment_id != connection().environment_id or (
        row.status == "working" and row.thread_id != data.thread_id
    ):
        raise HTTPException(409, _STALE)
    initial = row.status in ("waiting", "sent")
    if initial and data.status != "working":
        raise HTTPException(409, "Claim this request before reporting progress")
    if (data.status == "question") != bool(data.question):
        raise HTTPException(422, "Include a question only when an answer is needed")
    return await _change(
        db, row, data.event_id, {"waiting", "sent", "working"}, **data.model_dump(mode="json", exclude={"event_id"})
    )


@router.post("/{request_id}/reply", response_model=Receipt)
async def reply(
    request_id: UUID, data: Reply, db: DB, actor: Actor = RequestActor, scope: PrinterScope = RequestPrinterScope
) -> MakeRequest:
    row = await _find(db, _owner(actor), scope, request_id)
    if len(row.answers) >= 32:
        raise HTTPException(409, "Continue this project in T3")
    return await _change(
        db,
        row,
        data.event_id,
        {"question"},
        status="waiting",
        event_id=str(uuid4()),
        answers=[*row.answers, {"question": row.question, "answer": data.answer}],
        question=None,
        progress=None,
    )


@router.post("/{request_id}/retry", response_model=Receipt)
async def retry(
    request_id: UUID, data: Event, db: DB, actor: Actor = RequestActor, scope: PrinterScope = RequestPrinterScope
) -> MakeRequest:
    row = await _find(db, _owner(actor), scope, request_id)
    if row.status != "failed" and row.updated_at > _now() - timedelta(minutes=30):
        raise HTTPException(409, "Preparation is still in progress")
    return await _change(
        db,
        row,
        data.event_id,
        {"sent", "working", "failed"},
        status="waiting",
        event_id=str(uuid4()),
        question=None,
        progress=None,
    )


@router.post("/{request_id}/cancel", response_model=Receipt)
async def cancel(
    request_id: UUID, data: Event, db: DB, actor: Actor = RequestActor, scope: PrinterScope = RequestPrinterScope
) -> MakeRequest:
    row = await _find(db, _owner(actor), scope, request_id)
    return await _change(
        db,
        row,
        data.event_id,
        {"waiting", "sent", "working", "question", "failed"},
        status="cancelled",
        question=None,
        progress=None,
    )


async def finish_request(db, actor, scope, data, prepared_id):
    """Registering a plate and finishing its request share the same transaction."""
    row = await _find(db, _owner(actor), scope, data.request_id)
    if (
        row.printer_id != data.printer_id
        or row.thread_id != data.thread_id
        or row.environment_id != str(data.environment_id)
    ):
        raise HTTPException(409, _STALE)
    await _change(db, row, row.event_id, {"working"}, status="ready", prepared_id=prepared_id, progress=None)


def require_workshop_delivery(x_workshop_relay: Annotated[str | None, Header(alias="X-API-Key")] = None) -> Connection:
    if not x_workshop_relay:
        raise HTTPException(401, "Missing delivery credentials")
    config = connection()
    if not hmac.compare_digest(hashlib.sha256(x_workshop_relay.encode()).hexdigest(), config.relay_digest):
        raise HTTPException(401, "Invalid delivery credentials")
    return config


@relay.get("")
async def waiting(db: DB, config: Connection = Depends(require_workshop_delivery)) -> list[dict[str, str]]:
    """The poller can see opaque IDs only. Credentials for this never enter T3 or the UI."""
    rows = await db.execute(
        select(MakeRequest.id, MakeRequest.event_id)
        .join(User, User.id == MakeRequest.owner_id)
        .join(Printer, Printer.id == MakeRequest.printer_id)
        .where(
            MakeRequest.owner_id == config.owner_id,
            MakeRequest.printer_id == config.printer_id,
            MakeRequest.status == "waiting",
            User.is_active.is_(True),
            Printer.is_active.is_(True),
        )
        .order_by(MakeRequest.updated_at)
        .limit(1)
    )
    return [{"request_id": rid, "event_id": eid} for rid, eid in rows]


@relay.post("/{request_id}", status_code=204)
async def sent(request_id: UUID, data: Event, db: DB, config: Connection = Depends(require_workshop_delivery)) -> None:
    # The agent may already have claimed the event before the Mac receives HTTP 202.
    await db.execute(
        update(MakeRequest)
        .where(
            MakeRequest.id == str(request_id),
            MakeRequest.owner_id == config.owner_id,
            MakeRequest.printer_id == config.printer_id,
            MakeRequest.event_id == str(data.event_id),
            MakeRequest.status == "waiting",
        )
        .values(status="sent", updated_at=_now())
    )
