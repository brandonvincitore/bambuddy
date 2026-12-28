"""The backup says which version made it, and restore refuses one it cannot import.

Restoring a backup into a different version of Bambuddy is ordinary -- an
upgrade, a rebuild, a move to another host. What is not ordinary is the Postgres
restore path, which throws the backup's schema away and rebuilds from the
running ORM. A NOT NULL column the running version has and the backup does not
then has nothing to put in it, and the import fails on the INSERT: after the
drop, with the install's data already gone.

So the incompatibility has to be found before any of that, and it has to say
something an operator can act on. A column name does not; a pair of version
numbers does, which is what the manifest is for.
"""

from __future__ import annotations

import asyncio
import io
import json
import os
import shutil
import sqlite3
import threading
import zipfile
from contextlib import closing
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest

from backend.app.core.config import APP_VERSION, settings as app_settings
from backend.tests._fixtures.sqlite_backup import create_legacy_backup_schema


@pytest.mark.asyncio
@pytest.mark.integration
async def test_the_backup_records_the_version_that_made_it(async_client, monkeypatch, tmp_path):
    from backend.app.api.routes.settings import create_backup_zip

    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(app_settings, "base_dir", tmp_path)

    zip_path, _filename, _warnings = await create_backup_zip(output_path=tmp_path)
    try:
        with zipfile.ZipFile(zip_path) as zf:
            assert "manifest.json" in zf.namelist()
            manifest = json.loads(zf.read("manifest.json"))
    finally:
        zip_path.unlink(missing_ok=True)

    assert manifest["app_version"] == APP_VERSION
    assert manifest["format"] == 1
    assert manifest["database"] in ("sqlite", "postgresql")
    assert manifest["created_at"]


def _incompatible_backup(tmp_path: Path, *, version: str) -> bytes:
    """A backup whose `cost_centers` has no `name` -- NOT NULL, no default."""
    db = tmp_path / "bambuddy.db"
    conn = sqlite3.connect(db)
    create_legacy_backup_schema(conn)
    conn.execute("CREATE TABLE cost_centers (id INTEGER PRIMARY KEY, code TEXT)")
    conn.execute("INSERT INTO cost_centers (id, code) VALUES (1, 'abc')")
    conn.commit()
    conn.close()

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as zf:
        zf.write(db, "bambuddy.db")
        zf.writestr("manifest.json", json.dumps({"format": 1, "app_version": version}))
    return buffer.getvalue()


@pytest.mark.asyncio
@pytest.mark.integration
async def test_an_unimportable_backup_is_refused_with_both_versions(async_client, tmp_path):
    """A 400 naming the two versions, and -- the point -- nothing touched.

    is_sqlite is patched false because this is the PostgreSQL path: a SQLite
    install restores by copying the backup's pages, schema and all, and has
    never had this problem.
    """
    payload = _incompatible_backup(tmp_path, version="99.9.9")

    with patch("backend.app.core.db_dialect.is_sqlite", return_value=False):
        response = await async_client.post(
            "/api/v1/settings/restore",
            files={"file": ("backup.zip", payload, "application/zip")},
        )

    assert response.status_code == 400, response.text
    detail = response.json()["detail"]
    assert "cost_centers.name" in detail
    assert "99.9.9" in detail
    assert APP_VERSION in detail
    assert "Nothing has been changed" in detail


@pytest.fixture
def restore_env(monkeypatch, tmp_path):
    # Keep the restored database separate from the integration-test engine.
    db_path = tmp_path / "bambuddy.db"
    with sqlite3.connect(db_path) as db:
        create_legacy_backup_schema(db)
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(app_settings, "base_dir", tmp_path)
    monkeypatch.setattr(app_settings, "database_url", f"sqlite+aiosqlite:///{db_path}")
    monkeypatch.setattr(app_settings, "plate_calibration_dir", tmp_path / "plate_calibration")
    with (
        patch("backend.app.core.database.close_all_connections", new_callable=AsyncMock),
        patch("backend.app.core.database.reinitialize_database", new_callable=AsyncMock),
        patch("backend.app.core.database.init_db", new_callable=AsyncMock),
        patch("backend.app.core.database.invalidate_all_sessions", new_callable=AsyncMock),
        patch("backend.app.services.print_scheduler.scheduler.stop"),
        patch("backend.app.services.smart_plug_manager.smart_plug_manager.stop_scheduler"),
        patch("backend.app.services.notification_service.notification_service.stop_digest_scheduler"),
    ):
        yield tmp_path


async def _restore_zip(client, payload):
    response = await client.post(
        "/api/v1/settings/restore",
        files={"file": ("backup.zip", payload, "application/zip")},
    )
    assert response.status_code == 200, response.text
    assert response.json()["success"]
    return response.json()


def _restore_payload(db: Path) -> bytes:
    payload = io.BytesIO()
    with zipfile.ZipFile(payload, "w") as archive:
        archive.write(db, "bambuddy.db")
        archive.writestr(".mfa_encryption_key", b"backup key")
        archive.writestr("archive/print.3mf", b"backup print")
    return payload.getvalue()


def _corrupt_backup_data_page(path: Path) -> None:
    with closing(sqlite3.connect(path)) as db, db:
        create_legacy_backup_schema(db)
        db.execute("CREATE TABLE bulk_payload (data BLOB)")
        db.execute("INSERT INTO bulk_payload VALUES (zeroblob(65536))")
        (page,) = db.execute("SELECT rootpage FROM sqlite_master WHERE name = 'bulk_payload'").fetchone()
        (page_size,) = db.execute("PRAGMA page_size").fetchone()
    assert page > 4
    with path.open("r+b") as backup_file:
        backup_file.seek((page - 1) * page_size)
        backup_file.write(b"\x00")  # Invalid B-tree page type, past the intact schema pages.
    with closing(sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True)) as db:
        assert db.execute("SELECT name FROM sqlite_master WHERE name = 'settings'").fetchone() == ("settings",)
        assert {row[1] for row in db.execute("PRAGMA table_info(settings)")} == {"id", "key", "value"}


@pytest.mark.asyncio
@pytest.mark.integration
@pytest.mark.parametrize("restore_to_sqlite", [True, False], ids=["sqlite", "postgresql"])
@pytest.mark.parametrize(
    ("database_content", "detail"),
    [
        (b"", "does not contain the Bambuddy schema"),
        ("VACUUM", "does not contain the Bambuddy schema"),
        ("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)", "does not contain the Bambuddy schema"),
        (
            "CREATE TABLE settings (id INTEGER PRIMARY KEY, key TEXT, value TEXT); "
            "CREATE TABLE printers (id INTEGER PRIMARY KEY, serial_number TEXT); "
            "CREATE TABLE print_archives (id INTEGER PRIMARY KEY)",
            "does not contain the Bambuddy schema",
        ),
        (b"not a database", "is not readable"),
        (_corrupt_backup_data_page, "failed its SQLite integrity check"),
    ],
    ids=["zero-bytes", "schema-less", "unrelated", "wrong-columns", "not-sqlite", "corrupt-data-page"],
)
async def test_invalid_database_leaves_live_install_untouched(
    async_client, monkeypatch, restore_env, restore_to_sqlite, database_content, detail
):
    from backend.app.core import database
    from backend.app.services.notification_service import notification_service
    from backend.app.services.print_scheduler import scheduler
    from backend.app.services.smart_plug_manager import smart_plug_manager
    from backend.app.services.virtual_printer import virtual_printer_manager

    live_path = restore_env / "bambuddy.db"
    with closing(sqlite3.connect(live_path)) as db, db:
        db.execute("INSERT INTO settings (key, value) VALUES ('currency', 'EUR')")
    live_bytes = live_path.read_bytes()
    key = restore_env / ".mfa_encryption_key"
    key.write_bytes(b"current key")
    live_print = restore_env / "archive" / "print.3mf"
    live_print.parent.mkdir()
    live_print.write_bytes(b"current print")

    invalid_path = restore_env / "invalid.db"
    if isinstance(database_content, bytes):
        invalid_path.write_bytes(database_content)
    elif callable(database_content):
        database_content(invalid_path)
    else:
        with closing(sqlite3.connect(invalid_path)) as db:
            db.executescript(database_content)

    monkeypatch.setitem(virtual_printer_manager._instances, 4242, object())
    with (
        patch("backend.app.core.db_dialect.is_sqlite", return_value=restore_to_sqlite),
        patch.object(virtual_printer_manager, "stop_all", new_callable=AsyncMock) as stop_all,
        patch("backend.app.api.routes.settings._import_sqlite_to_postgres", new_callable=AsyncMock) as import_db,
    ):
        response = await async_client.post(
            "/api/v1/settings/restore",
            files={"file": ("backup.zip", _restore_payload(invalid_path), "application/zip")},
        )

    assert response.status_code == 400, response.text
    assert detail in response.json()["detail"]
    assert live_path.read_bytes() == live_bytes
    assert key.read_bytes() == b"current key"
    assert live_print.read_bytes() == b"current print"
    stop_all.assert_not_awaited()
    scheduler.stop.assert_not_called()
    smart_plug_manager.stop_scheduler.assert_not_called()
    notification_service.stop_digest_scheduler.assert_not_called()
    database.close_all_connections.assert_not_awaited()
    import_db.assert_not_awaited()


@pytest.mark.sqlite_only
@pytest.mark.asyncio
@pytest.mark.integration
async def test_a_legacy_backup_without_manifest_restores_its_data(async_client, restore_env):
    backup_path = restore_env / "legacy.db"
    with closing(sqlite3.connect(backup_path)) as db, db:
        create_legacy_backup_schema(db)
        db.execute("INSERT INTO settings (key, value) VALUES ('currency', 'USD')")

    live_path = restore_env / "bambuddy.db"
    with closing(sqlite3.connect(live_path)) as db, db:
        db.execute("INSERT INTO settings (key, value) VALUES ('currency', 'EUR')")

    await _restore_zip(async_client, _restore_payload(backup_path))

    with closing(sqlite3.connect(live_path)) as db:
        assert db.execute("SELECT value FROM settings WHERE key = 'currency'").fetchall() == [("USD",)]
    assert (restore_env / ".mfa_encryption_key").read_bytes() == b"backup key"
    assert (restore_env / "archive" / "print.3mf").read_bytes() == b"backup print"


def _patch_staged_sqlite_connection(monkeypatch, connection_type):
    connect = sqlite3.connect

    def connect_with_factory(path, *args, **kwargs):
        if kwargs.get("uri") and str(path).endswith("/bambuddy.db?mode=ro"):
            kwargs["factory"] = connection_type
        return connect(path, *args, **kwargs)

    monkeypatch.setattr(sqlite3, "connect", connect_with_factory)


@pytest.mark.sqlite_only
@pytest.mark.asyncio
@pytest.mark.integration
@pytest.mark.parametrize("existing_key", [True, False])
async def test_sqlite_copy_failure_preserves_live_database_and_key(
    async_client, monkeypatch, restore_env, existing_key
):
    live_path = restore_env / "bambuddy.db"
    live_bytes = live_path.read_bytes()
    key = restore_env / ".mfa_encryption_key"
    if existing_key:
        key.write_bytes(b"current key")

    class FailedCopy(sqlite3.Connection):
        def backup(self, *args, **kwargs):
            assert key.read_bytes() == b"backup key"
            raise sqlite3.OperationalError("copy failed after key publication")

    _patch_staged_sqlite_connection(monkeypatch, FailedCopy)
    response = await async_client.post(
        "/api/v1/settings/restore", files={"file": ("backup.zip", _restore_payload(live_path), "application/zip")}
    )

    assert response.status_code == 500, response.text
    assert "Restart Bambuddy to resume paused services" in response.json()["message"]
    assert live_path.read_bytes() == live_bytes
    assert (key.read_bytes() if key.is_file() else None) == (b"current key" if existing_key else None)
    assert not list(restore_env.glob(".mfa-restore-*"))


@pytest.mark.sqlite_only
@pytest.mark.asyncio
@pytest.mark.integration
async def test_cancelled_restore_holds_lock_through_finalization(monkeypatch, restore_env):
    from fastapi import UploadFile

    from backend.app.api.routes import settings as route
    from backend.app.core import database, encryption

    live_path = restore_env / "bambuddy.db"
    backup_path = restore_env / "source.db"
    with closing(sqlite3.connect(backup_path)) as db, db:
        create_legacy_backup_schema(db)
        db.execute("INSERT INTO settings (key, value) VALUES ('currency', 'USD')")
    key = restore_env / ".mfa_encryption_key"
    key.write_bytes(b"current key")
    encryption._fernet_instance = object()
    started = threading.Event()
    finish = threading.Event()
    lock_during_session_invalidation = []
    database.invalidate_all_sessions.side_effect = lambda *_: lock_during_session_invalidation.append(
        route._backup_lock.locked()
    )

    class SlowCopy(sqlite3.Connection):
        def backup(self, *args, **kwargs):
            started.set()
            assert finish.wait(timeout=10)
            return super().backup(*args, **kwargs)

    _patch_staged_sqlite_connection(monkeypatch, SlowCopy)
    upload = UploadFile(io.BytesIO(_restore_payload(backup_path)), filename="backup.zip")
    restore = asyncio.create_task(route.restore_backup(upload, db=None))
    try:
        assert await asyncio.to_thread(started.wait, 10)
        restore.cancel()
        await asyncio.sleep(0)
        assert not restore.done()
        assert route._backup_lock.locked()
        assert key.read_bytes() == b"backup key"
    finally:
        finish.set()
        with pytest.raises(asyncio.CancelledError):
            await restore

    assert not route._backup_lock.locked()
    assert key.read_bytes() == b"backup key"
    assert (restore_env / "archive" / "print.3mf").read_bytes() == b"backup print"
    assert lock_during_session_invalidation == [True]
    assert encryption._fernet_instance is None
    with closing(sqlite3.connect(live_path)) as db:
        assert db.execute("SELECT value FROM settings WHERE key = 'currency'").fetchall() == [("USD",)]
    assert not list(restore_env.glob(".mfa-restore-*"))


@pytest.mark.skipif(not os.getenv("TEST_POSTGRES_URL"), reason="needs the disposable PostgreSQL test server")
@pytest.mark.asyncio
@pytest.mark.integration
async def test_postgres_insert_failure_rolls_back_schema_and_leaves_key(async_client, monkeypatch, tmp_path, caplog):
    from sqlalchemy import text

    from backend.app.core import database

    monkeypatch.setattr(app_settings, "base_dir", tmp_path)
    monkeypatch.setattr(app_settings, "plate_calibration_dir", tmp_path / "plate_calibration")
    key = tmp_path / ".mfa_encryption_key"
    key.write_bytes(b"current key")
    async with database.engine.begin() as conn:
        await conn.execute(text("CREATE TABLE restore_legacy_marker (label TEXT PRIMARY KEY)"))
        await conn.execute(text("INSERT INTO restore_legacy_marker VALUES ('live row')"))

    backup_path = tmp_path / "source.db"
    with closing(sqlite3.connect(backup_path)) as db, db:
        create_legacy_backup_schema(db)
        db.execute("CREATE TABLE cost_centers (id INTEGER PRIMARY KEY, code TEXT, name TEXT)")
        db.execute("INSERT INTO cost_centers VALUES (1, 'center', ?)", ("X" * 151,))

    with (
        patch("backend.app.core.database.reinitialize_database", new_callable=AsyncMock),
        patch("backend.app.core.database.init_db", new_callable=AsyncMock),
        patch("backend.app.services.print_scheduler.scheduler.stop"),
        patch("backend.app.services.smart_plug_manager.smart_plug_manager.stop_scheduler"),
        patch("backend.app.services.notification_service.notification_service.stop_digest_scheduler"),
    ):
        response = await async_client.post(
            "/api/v1/settings/restore", files={"file": ("backup.zip", _restore_payload(backup_path), "application/zip")}
        )
        assert response.status_code == 500, response.text
        assert "value too long for type character varying(150)" in caplog.text
        assert key.read_bytes() == b"current key"
        async with database.engine.begin() as conn:
            assert (await conn.execute(text("SELECT label FROM restore_legacy_marker"))).scalar_one() == "live row"

        with closing(sqlite3.connect(backup_path)) as db, db:
            db.execute("UPDATE cost_centers SET name = 'Restored center'")

        replace = Path.replace

        def refuse_key_rename(path, destination):
            if path.name == ".mfa_encryption_key.restore-tmp":
                raise OSError("MFA key could not be renamed")
            return replace(path, destination)

        with monkeypatch.context() as key_failure:
            key_failure.setattr(Path, "replace", refuse_key_rename)
            response = await async_client.post(
                "/api/v1/settings/restore",
                files={"file": ("backup.zip", _restore_payload(backup_path), "application/zip")},
            )
        assert response.status_code == 500, response.text
        assert "Database is unchanged" in response.json()["detail"]
        assert key.read_bytes() == b"current key"
        async with database.engine.begin() as conn:
            assert (await conn.execute(text("SELECT label FROM restore_legacy_marker"))).scalar_one() == "live row"

        await _restore_zip(async_client, _restore_payload(backup_path))

    assert key.read_bytes() == b"backup key"
    async with database.engine.begin() as conn:
        assert (await conn.execute(text("SELECT to_regclass('restore_legacy_marker')"))).scalar_one() is None
        assert (await conn.execute(text("SELECT name FROM cost_centers"))).scalar_one() == "Restored center"
        await conn.execute(text("DELETE FROM cost_centers WHERE code = 'center'"))


@pytest.mark.sqlite_only
@pytest.mark.asyncio
@pytest.mark.integration
async def test_overlay_logo_survives_backup_and_restore(async_client, restore_env):
    from backend.app.api.routes.settings import create_backup_zip

    logo_dir = restore_env / "overlay-branding"
    logo_dir.mkdir()
    logo = logo_dir / "logo.png"
    original = b"saved overlay logo"
    logo.write_bytes(original)

    zip_path, *_ = await create_backup_zip(output_path=restore_env)
    with zipfile.ZipFile(zip_path) as archive:
        assert archive.read("overlay-branding/logo.png") == original
    logo.write_bytes(b"replacement logo")
    (logo_dir / "stale.png").write_bytes(b"stale")

    await _restore_zip(async_client, zip_path.read_bytes())
    assert logo.read_bytes() == original
    assert not (logo_dir / "stale.png").exists()


@pytest.mark.sqlite_only
@pytest.mark.asyncio
@pytest.mark.integration
@pytest.mark.parametrize("legacy", [False, True], ids=["captured", "legacy"])
async def test_restore_of_empty_data_directories(async_client, restore_env, legacy):
    names = ["archive", "virtual_printer", "plate_calibration", "icons", "projects", "overlay-branding"]
    for name in names:
        (restore_env / name).mkdir()
    saved = restore_env / "projects" / "design.pdf"
    if legacy:
        saved.write_bytes(b"saved")

    snapshot = await async_client.get("/api/v1/settings/backup")
    assert snapshot.status_code == 200
    payload = snapshot.content
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        manifest = json.loads(archive.read("manifest.json"))
        if legacy:
            manifest.pop("captured_dirs", None)
            buffer = io.BytesIO()
            with zipfile.ZipFile(buffer, "w") as old:
                for member in archive.namelist():
                    old.writestr(member, json.dumps(manifest) if member == "manifest.json" else archive.read(member))
            payload = buffer.getvalue()

    saved.write_bytes(b"changed")
    for name in names:
        (restore_env / name / "later").write_bytes(b"later")
    if not legacy:
        shutil.rmtree(restore_env / "icons")  # A captured empty folder can be absent at restore time.
    await _restore_zip(async_client, payload)
    for name in names:
        assert (restore_env / name).is_dir()
        assert (restore_env / name / "later").exists() == (legacy and name != "projects"), name
    if legacy:
        assert saved.read_bytes() == b"saved"
    else:
        assert not saved.exists()
        assert set(manifest["captured_dirs"]) == set(names)


@pytest.mark.sqlite_only
@pytest.mark.asyncio
@pytest.mark.integration
async def test_restore_preserves_a_partly_unreadable_directory(async_client, restore_env, monkeypatch):
    from backend.app.api.routes.settings import create_backup_zip

    projects = restore_env / "projects"
    projects.mkdir()
    nested = projects / "nested"
    nested.mkdir()
    (nested / "readable").write_text("saved")
    (nested / "recover").write_text("recover me")
    (nested / "unreadable").write_text("private")
    (restore_env / "icons").mkdir()
    copyfile = shutil.copyfile

    def copy_file(src, dst, **kwargs):
        if Path(src).name == "unreadable":
            Path(dst).write_text("truncated")
            raise PermissionError("File is unreadable")
        return copyfile(src, dst, **kwargs)

    with monkeypatch.context() as patched:
        patched.setattr(shutil, "copyfile", copy_file)
        path, _, warnings = await create_backup_zip(output_path=restore_env)
    assert warnings == ["projects/nested/unreadable"]
    with zipfile.ZipFile(path) as archive:
        assert archive.read("projects/nested/readable") == b"saved"
        assert "projects/nested/unreadable" not in archive.namelist()
        manifest = json.loads(archive.read("manifest.json"))

    (nested / "unreadable").write_text("still here")
    (nested / "readable").write_text("changed")
    (nested / "recover").unlink()
    (projects / "later").write_text("still here")
    (restore_env / "icons" / "later").touch()
    archive_dir = restore_env / "archive"  # Did not exist at backup time.
    archive_dir.mkdir()
    (archive_dir / "later").touch()
    result = await _restore_zip(async_client, path.read_bytes())
    assert "could not be fully restored (projects)" in result["message"]
    assert (nested / "unreadable").read_text() == "still here"
    assert (nested / "readable").read_text() == "saved"
    assert (nested / "recover").read_text() == "recover me"
    assert (projects / "later").read_text() == "still here"
    assert list((restore_env / "icons").iterdir()) == []
    assert (archive_dir / "later").is_file()
    assert manifest["captured_dirs"] == ["icons"]


@pytest.mark.sqlite_only
@pytest.mark.asyncio
@pytest.mark.integration
@pytest.mark.parametrize("invalid", ["icons", ["icons", None]])
async def test_invalid_directory_list_is_rejected_before_restore(async_client, restore_env, invalid):
    payload = io.BytesIO()
    with zipfile.ZipFile(payload, "w") as archive:
        archive.writestr("bambuddy.db", b"invalid database")
        archive.writestr("manifest.json", json.dumps({"captured_dirs": invalid}))
    icons = restore_env / "icons"
    icons.mkdir()
    (icons / "current").write_bytes(b"current")
    response = await async_client.post(
        "/api/v1/settings/restore", files={"file": ("backup.zip", payload.getvalue(), "application/zip")}
    )
    assert response.status_code == 400
    assert "captured_dirs" in response.json()["detail"]
    with sqlite3.connect(restore_env / "bambuddy.db") as db:
        assert db.execute("SELECT COUNT(*) FROM settings").fetchone() == (0,)
    assert (icons / "current").read_bytes() == b"current"


@pytest.mark.asyncio
@pytest.mark.integration
@pytest.mark.sqlite_only  # backs up and restores the app's own SQLite database file
async def test_a_restore_stops_the_virtual_printers(async_client, monkeypatch, tmp_path):
    """vp-2: the "stop virtual printer" step called the legacy configure(),
    which ignores its arguments and re-syncs from the database not yet
    replaced, so their FTP, MQTT and SSDP services ran on through the file
    swap. A successful restore asks for a restart, as for the other services."""
    from backend.app.api.routes.settings import create_backup_zip
    from backend.app.services.virtual_printer import virtual_printer_manager

    db_path = tmp_path / "bambuddy.db"
    with sqlite3.connect(db_path) as db:
        create_legacy_backup_schema(db)
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(app_settings, "base_dir", tmp_path)
    monkeypatch.setattr(app_settings, "database_url", f"sqlite+aiosqlite:///{db_path}")
    zip_path, *_ = await create_backup_zip(output_path=tmp_path)
    monkeypatch.setitem(virtual_printer_manager._instances, 4242, object())

    with (
        patch("backend.app.core.database.close_all_connections", new_callable=AsyncMock),
        patch("backend.app.core.database.reinitialize_database", new_callable=AsyncMock),
        patch("backend.app.core.database.init_db", new_callable=AsyncMock),
        patch("backend.app.core.database.invalidate_all_sessions", new_callable=AsyncMock),
        patch("backend.app.services.print_scheduler.scheduler.stop"),
        patch("backend.app.services.smart_plug_manager.smart_plug_manager.stop_scheduler"),
        patch("backend.app.services.notification_service.notification_service.stop_digest_scheduler"),
        patch.object(virtual_printer_manager, "stop_all", new_callable=AsyncMock) as stop_all,
        patch.object(virtual_printer_manager, "configure", new_callable=AsyncMock) as configure,
    ):
        response = await async_client.post(
            "/api/v1/settings/restore",
            files={"file": ("backup.zip", zip_path.read_bytes(), "application/zip")},
        )

    assert response.status_code == 200, response.text
    stop_all.assert_awaited_once()
    configure.assert_not_awaited()


def test_a_link_in_a_captured_folder_is_removed_not_followed(tmp_path):
    """A symlink to a folder in the destination is unlinked; rmtree refuses
    one, which left it behind, and what it points to is not touched."""
    from backend.app.api.routes.settings import _restore_data_dirs

    staged = tmp_path / "staged"
    (staged / "icons").mkdir(parents=True)
    (staged / "icons" / "a.png").write_bytes(b"backup")
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "keep.txt").write_text("not part of the data")
    dest = tmp_path / "icons"
    dest.mkdir()
    (dest / "link").symlink_to(outside, target_is_directory=True)

    skipped = _restore_data_dirs([("icons", dest)], staged, ["icons"])

    assert skipped == []
    assert sorted(p.name for p in dest.iterdir()) == ["a.png"]
    assert (outside / "keep.txt").read_text() == "not part of the data"


def test_a_file_that_cannot_be_deleted_is_reported(tmp_path):
    """The backup's files still go in, but the restore must not claim the
    folder now matches the backup."""
    from backend.app.api.routes.settings import _restore_data_dirs

    staged = tmp_path / "staged"
    (staged / "icons").mkdir(parents=True)
    (staged / "icons" / "a.png").write_bytes(b"backup")
    dest = tmp_path / "icons"
    (dest / "stuck").mkdir(parents=True)

    with patch("backend.app.api.routes.settings.shutil.rmtree", side_effect=OSError("busy")):
        skipped = _restore_data_dirs([("icons", dest)], staged, ["icons"])

    assert skipped == ["icons"]
    assert (dest / "a.png").read_bytes() == b"backup"
