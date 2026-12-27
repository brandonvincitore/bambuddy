"""The T3 handoff is a personal selection, never an implicit queue action."""

import hashlib
import zipfile
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select

from backend.app.core.auth import generate_api_key
from backend.app.models.api_key import APIKey
from backend.app.models.library import LibraryFile
from backend.app.models.print_queue import PrintQueueItem
from backend.app.models.user import User

URL = "/api/v1/library/prepared-prints"
QUEUE = "/api/v1/queue/"


async def key_for(db, owner, **kwargs):
    raw, hashed, prefix = generate_api_key()
    db.add(APIKey(name=str(uuid4()), key_hash=hashed, key_prefix=prefix, user_id=owner, **kwargs))
    await db.commit()
    return {"X-API-Key": raw}


@pytest.fixture
async def workshop(async_client, db_session, printer_factory, tmp_path):
    client = async_client
    await client.post(
        "/api/v1/auth/setup", json={"auth_enabled": True, "admin_username": "workshop", "admin_password": "AdminPass1!"}
    )
    login = await client.post("/api/v1/auth/login", json={"username": "workshop", "password": "AdminPass1!"})
    session = {"Authorization": "Bearer " + login.json()["access_token"]}
    owner = await db_session.scalar(select(User.id).where(User.username == "workshop"))
    headers = await key_for(db_session, owner, can_queue=False, can_control_printer=False)
    printer = await printer_factory(model="H2D")
    path = tmp_path / "winder.gcode.3mf"
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("Metadata/plate_1.png", b"image only")
        archive.writestr("other/plate_1.gcode", b"not the path used by dispatch")
        archive.writestr("Metadata/plate_2.gcode", b"; test fixture\n")
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    file = LibraryFile(
        filename=path.name,
        file_path=str(path),
        file_size=path.stat().st_size,
        file_hash=digest,
        file_type="gcode.3mf",
        created_by_id=owner,
        file_metadata={"sliced_for_model": "H2D"},
    )
    db_session.add(file)
    await db_session.commit()
    await db_session.refresh(file)
    payload = {
        "job_key": "winders",
        "revision": "smooth",
        "file_id": file.id,
        "file_hash": digest,
        "plate_id": 2,
        "printer_id": printer.id,
        "title": "Five winders",
        "filament": "Blue PLA · A4",
        "seconds": 21300,
        "warnings": ["Inspect the hinge."],
        "environment_id": str(uuid4()),
        "thread_id": "mcp:example",
    }
    return payload, headers, session, file, path


def _submit(item):
    return {
        "printer_id": item["printer_id"],
        "plate_id": item["plate_id"],
        "library_file_id": item["file_id"],
        "prepared_print_id": item["id"],
        "manual_start": True,
    }


async def _no_jobs(db_session):
    assert await db_session.scalar(select(func.count()).select_from(PrintQueueItem)) == 0


async def test_only_selected_revision_visible_and_consumable(workshop, async_client, db_session):
    payload, agent, user, file, path = workshop
    client = async_client
    response = await client.post(URL, headers=agent, json=payload)
    assert response.status_code == 200, response.text
    first = response.json()
    assert UUID(first["id"]) and first["warnings"] == payload["warnings"]
    assert (await client.post(URL, headers=agent, json=payload)).json() == first
    changed = {**payload, "warnings": ["A4 is no longer available."]}
    assert (await client.post(URL, headers=agent, json=changed)).status_code == 409
    assert (await client.get(URL, headers=user)).json() == [first]
    for _ in range(2):
        assert (await client.get(URL + "/" + first["id"], headers=user)).json() == first
    selected = (await client.post(URL, headers=agent, json={**payload, "revision": "textured"})).json()
    assert (await client.get(URL, headers=user)).json() == [selected]
    assert (await client.get(URL + "/" + first["id"], headers=user)).status_code == 404
    assert (await client.post(URL, headers=agent, json=payload)).status_code == 409
    assert (await client.post(QUEUE, headers=user, json=_submit(first))).status_code == 409
    job = _submit(selected)
    for edit in ({"plate_id": 1}, {"plate_id": None}, {"printer_id": None}, {"quantity": 2}):
        assert (await client.post(QUEUE, headers=user, json={**job, **edit})).status_code == 409
    assert (await client.post(QUEUE, headers=agent, json=job)).status_code == 403
    await _no_jobs(db_session)
    submit = await client.post(QUEUE, headers=user, json=job)
    assert submit.status_code == 200, submit.text
    assert submit.json()["plate_id"] == 2 and submit.json()["library_file_id"] == file.id
    assert (await client.get(URL, headers=user)).json() == []
    assert (await client.post(QUEUE, headers=user, json=job)).status_code == 409
    assert await db_session.scalar(select(func.count()).select_from(PrintQueueItem)) == 1


async def test_bad_plate_changed_bytes_and_dismiss(workshop, async_client, db_session):
    payload, agent, user, file, path = workshop
    client = async_client
    for edit, expected in (
        ({"plate_id": 1}, 409),
        ({"file_hash": "a" * 64}, 409),
        ({"file_hash": "missing"}, 422),
        ({"thread_id": "../unsafe"}, 422),
        ({"source_file_id": 9999}, 404),
        ({"printer_id": 9999}, 404),
        ({"manual_start": False}, 422),
    ):
        result = await client.post(URL, headers=agent, json={**payload, **edit})
        assert result.status_code == expected, result.text
    selected = (await client.post(URL, headers=agent, json=payload)).json()
    link = URL + "/" + selected["id"]
    original = path.read_bytes()
    path.write_bytes(original + b"modified")
    assert (await client.get(link, headers=user)).status_code == 409
    assert (await client.post(QUEUE, headers=user, json=_submit(selected))).status_code == 409
    path.write_bytes(original)
    assert (await client.delete(link, headers=agent)).status_code == 403
    assert (await client.delete(link, headers=user)).status_code == 204
    assert (await client.get(link, headers=user)).status_code == 404
    assert (await client.post(URL, headers=agent, json=payload)).status_code == 409
    assert (await client.get(f"/api/v1/library/files/{file.id}", headers=user)).status_code == 200
    assert path.read_bytes() == original
    await _no_jobs(db_session)


async def test_owner_and_printer_scope(workshop, async_client, db_session):
    payload, agent, user, file, path = workshop
    client = async_client
    assert (await client.get(URL)).status_code == 401
    item = (await client.post(URL, headers=agent, json=payload)).json()
    link = URL + "/" + item["id"]
    denied = await key_for(db_session, file.created_by_id, can_manage_library=False)
    assert (await client.post(URL, headers=denied, json=payload)).status_code == 403
    restricted = await key_for(db_session, file.created_by_id, printer_ids=[9999])
    assert (await client.post(URL, headers=restricted, json=payload)).status_code == 404
    assert (await client.get(URL, headers=restricted)).json() == []
    assert (await client.get(link, headers=restricted)).status_code == 404
    file.created_by_id = None
    await db_session.commit()
    assert (await client.get(link, headers=user)).status_code == 404
    assert (await client.get(URL, headers=user)).json() == []
    await _no_jobs(db_session)


WORKSHOP = "/api/v1/library/workshop"
REQUESTS = WORKSHOP + "/requests"
HISTORY = WORKSHOP + "/history"
DELIVERY = WORKSHOP + "/delivery"


@pytest.fixture
async def connected(workshop, db_session, monkeypatch, tmp_path):
    import json

    from backend.app.api.routes import workshop_make

    item, agent, user, file, _ = workshop
    path = tmp_path / "workshop.json"
    path.write_text(
        json.dumps(
            {
                "owner_id": file.created_by_id,
                "printer_id": item["printer_id"],
                "environment_id": item["environment_id"],
                "relay_digest": hashlib.sha256(b"local").hexdigest(),
            }
        )
    )
    monkeypatch.setattr(workshop_make, "_CONFIG", path)
    return item, agent, user, {"X-API-Key": "local"}


async def test_make_private_delivery_reply_and_handoff(connected, async_client, db_session):
    item, agent, user, relay = connected
    client = async_client
    form = {
        "prompt": "Five in blue",
        "printer_id": item["printer_id"],
        "source_url": "https://makerworld.com/en/models/1",
    }
    assert (await client.post(REQUESTS, headers=agent, json=form)).status_code == 403
    for url in ("file:///etc", "https://foo@host.com", "javascript:x"):
        assert (await client.post(REQUESTS, headers=user, json={**form, "source_url": url})).status_code == 422
    response = await client.post(REQUESTS, headers=user, json=form)
    assert response.status_code == 200, response.text
    request = response.json()
    assert request["status"] == "waiting"
    assert "owner_id" not in request
    assert request["created_at"].endswith("Z") and request["updated_at"].endswith("Z")
    rid = request["id"]
    path = REQUESTS + "/" + rid
    assert (await client.get(path, headers=user)).json() == request
    assert (await client.get(REQUESTS, headers=user)).json() == [request]
    event = {"event_id": request["event_id"]}
    for h in (user, agent, {}):
        assert (await client.get(DELIVERY, headers=h)).status_code == 401
    assert (await client.get(DELIVERY, headers=relay)).json() == [{"request_id": rid, **event}]
    assert (await client.post(DELIVERY + "/" + rid, headers=relay, json=event)).status_code == 204
    assert (await client.get(path, headers=user)).json()["status"] == "sent"
    claim = {**event, "status": "working", "environment_id": item["environment_id"], "thread_id": "first"}
    assert (await client.post(path + "/progress", headers=agent, json=claim)).status_code == 403
    assert (await client.post(path + "/progress", headers=user, json=claim)).json()["status"] == "working"
    assert (
        await client.post(path + "/progress", headers=user, json={**claim, "thread_id": "other"})
    ).status_code == 409
    question = {**claim, "status": "question", "question": "Smooth or textured?"}
    assert (await client.post(path + "/progress", headers=user, json=question)).json()["question"] == question[
        "question"
    ]
    reply = {**event, "answer": "Textured"}
    resumed = (await client.post(path + "/reply", headers=user, json=reply)).json()
    assert resumed["event_id"] != event["event_id"]
    assert resumed["answers"] == [{"question": question["question"], "answer": "Textured"}]
    assert (await client.post(path + "/reply", headers=user, json=reply)).status_code == 409
    assert (await client.post(path + "/progress", headers=user, json=claim)).status_code == 409
    again = {**claim, "thread_id": item["thread_id"], "event_id": resumed["event_id"]}
    assert (await client.post(path + "/progress", headers=user, json=again)).status_code == 200
    payload = {**item, "request_id": rid}
    assert (await client.post(URL, headers=user, json={**payload, "thread_id": "first"})).status_code == 409
    assert (await client.get(URL, headers=user)).json() == []
    result = await client.post(URL, headers=user, json=payload)
    assert result.status_code == 200, result.text
    assert (await client.post(URL, headers=user, json=payload)).json() == result.json()
    ready = (await client.get(REQUESTS, headers=user)).json()[0]
    assert ready["prepared_id"] == result.json()["id"] and ready["status"] == "ready"
    assert (await client.get(DELIVERY, headers=relay)).json() == []
    await _no_jobs(db_session)


async def test_cancelled_make_cannot_replace_existing_plate(connected, async_client, db_session):
    item, agent, user, relay = connected
    client = async_client
    first = (await client.post(URL, headers=user, json=item)).json()
    form = {"printer_id": item["printer_id"], "prompt": "Blue"}
    req = (await client.post(REQUESTS, headers=user, json=form)).json()
    path = REQUESTS + "/" + req["id"]
    event = {"event_id": req["event_id"]}
    other = await key_for(db_session, await db_session.scalar(select(User.id).where(User.username == "workshop")))
    assert (await client.get(path, headers=other)).status_code == 403
    claim = {**event, "status": "working", "environment_id": item["environment_id"], "thread_id": item["thread_id"]}
    assert (await client.post(path + "/progress", headers=user, json=claim)).status_code == 200
    assert (await client.post(path + "/retry", headers=user, json=event)).status_code == 409
    assert (await client.post(path + "/progress", headers=user, json={**claim, "status": "failed"})).status_code == 200
    retry = (await client.post(path + "/retry", headers=user, json=event)).json()
    assert retry["event_id"] != event["event_id"]
    assert (await client.post(path + "/cancel", headers=user, json={"event_id": retry["event_id"]})).status_code == 200
    assert (await client.post(path + "/progress", headers=user, json=claim)).status_code == 409
    payload = {**item, "request_id": req["id"], "revision": "second"}
    assert (await client.post(URL, headers=user, json=payload)).status_code == 409
    assert (await client.get(URL, headers=user)).json() == [first]
    assert (await client.get(DELIVERY, headers=relay)).json() == []
    await _no_jobs(db_session)


async def test_revision_history_settings_run_feedback_and_reprint(workshop, async_client, db_session, archive_factory):
    from datetime import datetime, timedelta

    from backend.app.services.print_log import write_log_entry

    payload, agent, user, file, _ = workshop
    client = async_client
    for path in ("/Users/name/secret", "~/model", "../secret", "foo/.key", "D:\\secret"):
        assert (await client.post(URL, headers=agent, json={**payload, "source_files": [path]})).status_code == 422
    first = (await client.post(URL, headers=agent, json=payload)).json()
    revision = {
        **payload,
        "source_files": ["prints/winder/blue.scad"],
        "alternatives": ["Smooth"],
        "question": "Do the hinges move?",
        "revision": "blue",
    }
    selected = (await client.post(URL, headers=agent, json=revision)).json()
    queued = (await client.post(QUEUE, headers=user, json={**_submit(selected), "timelapse": True})).json()

    async def history():
        response = await client.get(HISTORY + "?job_key=winders", headers=agent)
        assert response.status_code == 200, response.text
        rows = {r["id"]: r for r in response.json()}
        assert rows[first["id"]]["state"] == "superseded"
        assert rows[selected["id"]]["state"] == "submitted"
        return rows[selected["id"]]["attempts"]

    attempt = (await history())[0]
    assert attempt["status"] == "pending" and attempt["settings"]["timelapse"]
    url = WORKSHOP + "/attempts/" + attempt["id"] + "/feedback"
    feedback = {"rating": "issues", "notes": "Add clearance around the hinge"}
    assert (await client.put(url, headers=user, json=feedback)).status_code == 409
    queue_id = queued["id"]
    pid = payload["printer_id"]
    archive = await archive_factory(
        pid,
        with_run=False,
        created_by_id=file.created_by_id,
        plate_id=2,
        layer_height=0.16,
        photos=["winder.png"],
        library_file_id=file.id,
    )
    started = datetime(2026, 1, 1)

    async def end_run(qid, status, when):
        await write_log_entry(
            db_session,
            archive_id=archive.id,
            queue_item_id=qid,
            status=status,
            printer_id=pid,
            plate_id=2,
            created_by_id=file.created_by_id,
            started_at=when,
            completed_at=when + timedelta(seconds=90),
            filament_used_grams=4.5,
        )
        await db_session.commit()

    await end_run(queue_id, "failed", started)
    current = (await history())[0]
    assert current["id"] == attempt["id"] and current["status"] == "failed"
    assert current["grams"] == 4.5 and current["seconds"] == 90 and current["settings"]["layer_height"] == 0.16
    assert current["photos"] == ["winder.png"]
    upload = f"/api/v1/archives/{archive.id}/photos?attempt_id="
    photo = {"file": ("result.png", b"test photo", "image/png")}
    assert (await client.post(upload + str(uuid4()), headers=user, files=photo)).status_code == 404
    attached = await client.post(upload + attempt["id"], headers=user, files=photo)
    assert attached.status_code == 200, attached.text
    assert (await history())[0]["photos"] == [attached.json()["filename"]]
    assert (await client.put(url, headers=agent, json=feedback)).status_code == 403
    assert (await client.put(url, headers=user, json=feedback)).status_code == 200
    restricted = await key_for(db_session, file.created_by_id, printer_ids=[99999])
    assert (await client.get(HISTORY, headers=restricted)).json() == []
    old = await db_session.get(PrintQueueItem, queue_id)
    await db_session.delete(old)
    await db_session.commit()
    new = PrintQueueItem(archive_id=archive.id, printer_id=pid, plate_id=2, created_by_id=file.created_by_id)
    db_session.add(new)
    await db_session.commit()
    await end_run(new.id, "completed", started + timedelta(days=1))
    attempts = await history()
    assert len(attempts) == 2
    by_status = {a["status"]: a for a in attempts}
    assert by_status["failed"]["queue_id"] is None
    assert by_status["failed"]["feedback"]["notes"] == feedback["notes"]
    assert by_status["completed"]["feedback"] is None
    assert (await client.get(HISTORY + "?job_key=other", headers=user)).json() == []
