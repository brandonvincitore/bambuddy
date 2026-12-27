"""Home summaries reuse the normal owner, printer and attempt visibility checks."""

from datetime import datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

from backend.app.api.routes import workshop_history, workshop_make
from backend.app.core.printer_scope import PrinterScope
from backend.app.models.library import LibraryFile, PreparedPrint
from backend.app.models.print_queue import PrintQueueItem
from backend.app.models.user import User
from backend.app.models.workshop import MakeRequest, WorkshopAttempt


async def test_home_history_keeps_only_latest_visible_result(db_session, printer_1):
    db = db_session
    owner = User(username="maker")
    db.add(owner)
    await db.flush()
    actor = SimpleNamespace(id=owner.id, has_permission=lambda _: True)
    file = LibraryFile(
        filename="job", file_path="job", file_size=42, file_type="3mf", file_hash="a" * 64, created_by_id=owner.id
    )
    db.add(file)
    await db.flush()
    model = PreparedPrint(
        id=str(uuid4()),
        owner_id=owner.id,
        printer_id=1,
        plate_id=1,
        file_id=file.id,
        file_hash=file.file_hash,
        job_key="job",
        revision="1",
        state="submitted",
        details={"title": "Tray"},
    )
    db.add(model)
    await db.flush()
    ids = []
    for n, status in enumerate(["completed", "failed", "pending"]):
        queue = PrintQueueItem(printer_id=1, plate_id=1, created_by_id=actor.id, status=status)
        db.add(queue)
        await db.flush()
        ids.append(str(uuid4()))
        db.add(
            WorkshopAttempt(
                id=ids[-1],
                preparation_id=model.id,
                queue_id=queue.id,
                settings={"bed": "PEI"},
                created_at=datetime(2026, 1, 1) + timedelta(days=n),
            )
        )
    await db.flush()
    db.expunge_all()

    async def read(summary=True, scope=PrinterScope()):
        return await workshop_history.history(
            db, actor=actor, scope=scope, printer_id=1, summary=summary, limit=100, offset=0
        )

    assert await read(scope=PrinterScope(frozenset())) == []
    [card] = await read()
    [attempt] = card.attempts
    assert str(attempt.id) == ids[1]
    assert attempt.settings == {}
    [detail] = await read(False)
    assert len(detail.attempts) == 3
    assert detail.attempts[0].settings == {"bed": "PEI"}
    latest = await db.get(WorkshopAttempt, ids[1])
    latest.feedback = {"rating": "great", "updated_at": "2026-01-10T00:00:00Z"}
    await db.flush()
    assert await read() == []
    [detail] = await read(False)
    rated = next(item for item in detail.attempts if str(item.id) == latest.id)
    assert rated.feedback.rating == "great"


async def test_home_inbox_retains_questions_latest_failure_and_ready_handoff(
    db_session, printer_1, monkeypatch, tmp_path
):
    owner = User(username="maker")
    db_session.add(owner)
    await db_session.flush()
    config = tmp_path / "connection"
    config.touch()
    monkeypatch.setattr(workshop_make, "_CONFIG", config)
    monkeypatch.setattr(workshop_make, "connection", lambda: SimpleNamespace(owner_id=owner.id, printer_id=1))
    for n, status in enumerate(["ready", "question", "ready", "cancelled", "failed"]):
        stamp = datetime(2026, 1, 1) + timedelta(days=n)
        db_session.add(
            MakeRequest(
                id=str(uuid4()),
                event_id=str(uuid4()),
                owner_id=owner.id,
                printer_id=1,
                status=status,
                prompt=str(n),
                updated_at=stamp,
                created_at=stamp,
            )
        )
    await db_session.flush()
    items = await workshop_make.list_requests(
        db_session, actor=owner, scope=PrinterScope(), printer_id=1, limit=100, offset=0, summary=True
    )
    assert [item.prompt for item in items] == ["4", "2", "1"]
