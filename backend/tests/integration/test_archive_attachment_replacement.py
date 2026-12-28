"""Attachment uploads preserve the existing file until its replacement commits."""

import asyncio
import errno
import io
import sqlite3
import threading
import zipfile
from contextlib import closing
from pathlib import Path

import pytest
from sqlalchemy import event, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import Session
from starlette.datastructures import UploadFile

from backend.app.api.routes import settings as backup_routes
from backend.app.core import database
from backend.app.core.config import settings
from backend.app.models.archive import PrintArchive

pytestmark = pytest.mark.integration


def _attachment_bytes(kind: str, marker: str) -> bytes:
    if kind == "f3d":
        return marker.encode()
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as archive:
        archive.writestr("[Content_Types].xml", f"<{marker}/>")
    return buf.getvalue()


def _upload_url(archive: PrintArchive, kind: str, match_name: bool = False) -> str:
    if match_name:
        return f"/api/v1/archives/upload-source?print_name={archive.print_name}"
    return f"/api/v1/archives/{archive.id}/{kind}"


@pytest.fixture
async def archive_with_attachment(archive_factory, printer_factory, async_client, tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "base_dir", tmp_path)

    async def create(kind, *, fallback=False):
        printer = await printer_factory()
        archive = await archive_factory(
            printer.id,
            print_name="Attachment",
            file_path="" if fallback else "archive/1/print/sliced.3mf",
        )
        extension = "f3d" if kind == "f3d" else "3mf"
        filename = f"original.{extension}"
        original = _attachment_bytes(kind, "original")
        response = await async_client.post(_upload_url(archive, kind), files={"file": (filename, original)})
        assert response.status_code == 200, response.text
        field = "f3d_path" if kind == "f3d" else "source_3mf_path"
        path = response.json()[field]
        assert (tmp_path / path).read_bytes() == original
        return archive, filename, field, path, original

    return create


async def _assert_saved_attachment(client, db, archive, kind, field, path, content):
    await db.refresh(archive)
    assert getattr(archive, field) == path
    response = await client.get(_upload_url(archive, kind))
    assert response.status_code == 200, response.text
    assert response.content == content
    assert Path(path).name in response.headers["content-disposition"]


@pytest.mark.parametrize("match_name", [False, True])
async def test_invalid_source_replacement_keeps_existing_attachment(
    async_client, db_session, archive_with_attachment, match_name
):
    archive, filename, field, path, original = await archive_with_attachment("source")
    response = await async_client.post(
        _upload_url(archive, "source", match_name), files={"file": (filename, b"not a 3MF")}
    )

    assert response.status_code == 400
    await _assert_saved_attachment(async_client, db_session, archive, "source", field, path, original)


@pytest.mark.parametrize(("kind", "match_name"), [("source", False), ("source", True), ("f3d", False)])
async def test_partial_write_keeps_existing_attachment(
    async_client, db_session, archive_with_attachment, kind, match_name, tmp_path, monkeypatch
):
    archive, filename, field, path, original = await archive_with_attachment(kind)
    write_bytes = Path.write_bytes

    def fail_after_partial_write(file_path, data):
        if file_path.is_relative_to(tmp_path):
            write_bytes(file_path, data[:2])
            raise OSError("injected write failure")
        return write_bytes(file_path, data)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "write_bytes", fail_after_partial_write)
        with pytest.raises(OSError, match="injected write failure"):
            await async_client.post(
                _upload_url(archive, kind, match_name), files={"file": (filename, _attachment_bytes(kind, "new"))}
            )

    await _assert_saved_attachment(async_client, db_session, archive, kind, field, path, original)
    assert not list(tmp_path.rglob(".attachment-*"))


@pytest.mark.parametrize("kind", ["source", "f3d"])
async def test_failed_commit_keeps_existing_attachment(
    async_client, db_session, archive_with_attachment, kind, tmp_path
):
    archive, filename, field, path, original = await archive_with_attachment(kind)

    def fail_commit(session):
        for row in session.identity_map.values():
            if isinstance(row, PrintArchive) and getattr(row, field) != path:
                raise RuntimeError("injected commit failure")

    event.listen(Session, "before_commit", fail_commit)
    try:
        with pytest.raises(RuntimeError, match="injected commit failure"):
            await async_client.post(
                _upload_url(archive, kind), files={"file": (filename, _attachment_bytes(kind, "new"))}
            )
    finally:
        event.remove(Session, "before_commit", fail_commit)

    await _assert_saved_attachment(async_client, db_session, archive, kind, field, path, original)
    assert not list(tmp_path.rglob(".attachment-*"))


async def test_stale_replacement_leaves_current_attachment_alone(
    async_client, db_session, test_engine, archive_with_attachment, tmp_path, monkeypatch
):
    archive, filename, field, path, original = await archive_with_attachment("source")
    new_path = str(Path(path).with_name("another.3mf"))
    current = _attachment_bytes("source", "concurrent")
    (tmp_path / new_path).write_bytes(current)
    read = UploadFile.read
    sessions = async_sessionmaker(test_engine, class_=AsyncSession)

    async def change_saved_path_before_staging(upload, size=-1):
        async with sessions.begin() as session:
            await session.execute(
                update(PrintArchive).where(PrintArchive.id == archive.id).values(source_3mf_path=new_path)
            )
        return await read(upload, size)

    monkeypatch.setattr(UploadFile, "read", change_saved_path_before_staging)
    response = await async_client.post(
        _upload_url(archive, "source"), files={"file": (filename, _attachment_bytes("source", "stale"))}
    )

    assert response.status_code == 409
    await _assert_saved_attachment(async_client, db_session, archive, "source", field, new_path, current)
    assert (tmp_path / path).read_bytes() == original
    assert not list(tmp_path.rglob(".attachment-*"))


@pytest.mark.parametrize("kind", ["source", "f3d"])
async def test_same_name_replacement_keeps_download_name(
    async_client, db_session, archive_with_attachment, kind, tmp_path
):
    archive, filename, field, path, _ = await archive_with_attachment(kind, fallback=kind == "f3d")
    if kind == "f3d":
        assert path == f"archive/no_source/{archive.id}/f3d/{filename}"

    content = _attachment_bytes(kind, "replacement")
    response = await async_client.post(_upload_url(archive, kind), files={"file": (filename, content)})

    assert response.status_code == 200, response.text
    assert response.json()["filename"] == filename
    await _assert_saved_attachment(async_client, db_session, archive, kind, field, response.json()[field], content)
    assert not (tmp_path / path).exists()


async def test_attachment_can_publish_without_hard_links(
    async_client, db_session, archive_with_attachment, tmp_path, monkeypatch
):
    def hard_links_unsupported(*args):
        raise OSError(errno.EOPNOTSUPP, "Hard links are unsupported")

    monkeypatch.setattr(Path, "hardlink_to", hard_links_unsupported)
    archive, filename, field, path, contents = await archive_with_attachment("source")

    assert Path(path).name == filename
    await _assert_saved_attachment(async_client, db_session, archive, "source", field, path, contents)
    assert list(tmp_path.rglob(filename)) == [tmp_path / path]
    assert not list(tmp_path.rglob("upload.tmp"))


async def test_attachment_upload_waits_for_another_upload(
    async_client, db_session, archive_with_attachment, monkeypatch
):
    archive, filename, field, _, _ = await archive_with_attachment("source")
    queued = asyncio.Event()

    class ObservedLock(asyncio.Lock):
        async def acquire(self):
            if self.locked():
                queued.set()
            return await super().acquire()

    lock = ObservedLock()
    monkeypatch.setattr(backup_routes, "_backup_lock", lock)
    new_content = _attachment_bytes("source", "new")
    async with lock:
        upload = asyncio.create_task(
            async_client.post(_upload_url(archive, "source"), files={"file": (filename, new_content)})
        )
        await asyncio.wait_for(queued.wait(), timeout=5)
        assert not upload.done()

    response = await asyncio.wait_for(upload, timeout=5)
    assert response.status_code == 200, response.text
    await _assert_saved_attachment(
        async_client, db_session, archive, "source", field, response.json()[field], new_content
    )


async def test_attachment_replacement_does_not_clean_up_outside_data_dir(
    async_client, db_session, archive_with_attachment, tmp_path, tmp_path_factory
):
    archive, filename, field, _, original = await archive_with_attachment("source")
    outside = tmp_path_factory.mktemp("outside-attachment-data")
    protected = outside / filename
    protected.write_bytes(original)
    (tmp_path / "external").symlink_to(outside, target_is_directory=True)
    archive.source_3mf_path = f"external/{filename}"
    await db_session.commit()

    response = await async_client.post(
        _upload_url(archive, "source"), files={"file": (filename, _attachment_bytes("source", "new"))}
    )

    assert response.status_code == 200, response.text
    assert protected.read_bytes() == original


@pytest.mark.sqlite_only
@pytest.mark.parametrize("kind", ["source", "f3d"])
async def test_attachment_mutations_keep_in_progress_backup_consistent(
    async_client, db_session, test_engine, archive_with_attachment, kind, tmp_path, monkeypatch
):
    archive, filename, field, path, original = await archive_with_attachment(kind)

    # The real backup needs a file-backed SQLite source. Seed that file from
    # the same test database whose archive is used by the running API.
    db_path = tmp_path / "bambuddy.db"
    async with test_engine.connect() as conn:
        raw_connection = await conn.get_raw_connection()
        with closing(sqlite3.connect(db_path)) as backup_source:
            await raw_connection.driver_connection.backup(backup_source)
    monkeypatch.setattr(database, "engine", test_engine)
    monkeypatch.setattr(settings, "database_url", f"sqlite+aiosqlite:///{db_path}")
    monkeypatch.setattr(settings, "plate_calibration_dir", tmp_path / "plate_calibration")
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(backup_routes, "_backup_lock", asyncio.Lock())

    copy_started = asyncio.Event()
    release_copy = threading.Event()
    loop = asyncio.get_running_loop()
    copy_dirs = backup_routes._copy_backup_dirs

    def pause_copy(*args):
        loop.call_soon_threadsafe(copy_started.set)
        if not release_copy.wait(10):
            raise RuntimeError("Timed out waiting for attachment requests")
        return copy_dirs(*args)

    monkeypatch.setattr(backup_routes, "_copy_backup_dirs", pause_copy)
    backup = asyncio.create_task(async_client.get("/api/v1/settings/backup"))
    try:
        await asyncio.wait_for(copy_started.wait(), timeout=5)
        upload = await asyncio.wait_for(
            async_client.post(
                _upload_url(archive, kind, match_name=kind == "source"),
                files={"file": (filename, _attachment_bytes(kind, "new"))},
            ),
            timeout=3,
        )
        delete = await asyncio.wait_for(async_client.delete(_upload_url(archive, kind)), timeout=3)
        for response in (upload, delete):
            assert response.status_code == 409, response.text
            assert response.json()["detail"] == {"code": "backup_running", "message": "A backup is already running"}
    finally:
        release_copy.set()
        snapshot = await asyncio.wait_for(backup, timeout=10)

    assert snapshot.status_code == 200, snapshot.text
    with (
        zipfile.ZipFile(io.BytesIO(snapshot.content)) as zf,
        closing(sqlite3.connect(zf.extract("bambuddy.db", tmp_path / "snapshot"))) as captured_db,
    ):
        captured_db.row_factory = sqlite3.Row
        row = captured_db.execute(
            "SELECT source_3mf_path, f3d_path FROM print_archives WHERE id = ?", (archive.id,)
        ).fetchone()
        assert row[field] == path
        assert zf.read(row[field]) == original
    await _assert_saved_attachment(async_client, db_session, archive, kind, field, path, original)

    response = await async_client.delete(_upload_url(archive, kind))
    assert response.status_code == 200, response.text
    await db_session.refresh(archive)
    assert getattr(archive, field) is None
    assert not (tmp_path / path).exists()


async def test_attachment_mutations_are_refused_during_restore(
    async_client, db_session, archive_with_attachment, monkeypatch
):
    archive, filename, field, path, original = await archive_with_attachment("source")
    restore_started = asyncio.Event()
    release_restore = asyncio.Event()
    monkeypatch.setattr(backup_routes, "_backup_lock", asyncio.Lock())

    async def pause_restore(*args):
        restore_started.set()
        await release_restore.wait()
        return {"status": "restored"}

    monkeypatch.setattr(backup_routes, "_restore_backup_zip", pause_restore)
    restore = asyncio.create_task(async_client.post("/api/v1/settings/restore", files={"file": ("backup.zip", b"zip")}))
    try:
        await asyncio.wait_for(restore_started.wait(), timeout=5)
        upload = await asyncio.wait_for(
            async_client.post(
                _upload_url(archive, "source"), files={"file": (filename, _attachment_bytes("source", "new"))}
            ),
            timeout=3,
        )
        delete = await asyncio.wait_for(async_client.delete(_upload_url(archive, "source")), timeout=3)
        for response in (upload, delete):
            assert response.status_code == 409, response.text
            assert response.json()["detail"] == {"code": "restore_running", "message": "A restore is running"}
    finally:
        release_restore.set()
        result = await asyncio.wait_for(restore, timeout=10)

    assert result.status_code == 200, result.text
    await _assert_saved_attachment(async_client, db_session, archive, "source", field, path, original)
