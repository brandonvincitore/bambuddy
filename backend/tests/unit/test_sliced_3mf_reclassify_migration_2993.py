"""The one-shot pass that reaches library rows already stored (#2993).

The forward fix classifies on content, which does nothing for the files a user
has already imported -- the reporter's whole complaint was about files they had
downloaded and imported before this existed. This backfill re-opens them.

Two properties matter as much as the re-typing itself. It must run once: a
genuine source 3MF keeps matching ``file_type = '3mf'`` forever, so an ungated
pass would re-open every model in the library on every boot. And it must leave
external rows alone: they point at a mount that can be slow, unmounted, or
enormous, and startup is the worst place to discover that.
"""

from __future__ import annotations

import zipfile
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from backend.app.core.database import run_migrations


@pytest.fixture(autouse=True)
def base_dir(tmp_path, monkeypatch):
    """Relative file_path values resolve against settings.base_dir."""
    from backend.app.core.database import settings

    monkeypatch.setattr(settings, "base_dir", tmp_path)
    return tmp_path


def _write_3mf(path: Path, *, sliced: bool) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    names = ["3D/3dmodel.model"] + (["Metadata/plate_3.gcode"] if sliced else ["Metadata/plate_1.png"])
    with zipfile.ZipFile(path, "w") as zf:
        for name in names:
            zf.writestr(name, b"x")


async def _insert_file(conn, *, file_id: int, filename: str, path: str, external: bool = False) -> None:
    await conn.execute(
        text(
            "INSERT INTO library_files "
            "(id, filename, file_path, file_type, file_size, is_external, print_count) "
            "VALUES (:id, :filename, :path, '3mf', 0, :ext, 0)"
        ),
        {"id": file_id, "filename": filename, "path": path, "ext": 1 if external else 0},
    )


async def _types(engine) -> dict[int, str]:
    async with engine.connect() as conn:
        return dict((await conn.execute(text("SELECT id, file_type FROM library_files ORDER BY id"))).fetchall())


async def test_a_stored_sliced_3mf_is_re_typed(sqlite_engine, base_dir):
    _write_3mf(base_dir / "files/sliced.3mf", sliced=True)
    _write_3mf(base_dir / "files/model.3mf", sliced=False)
    async with sqlite_engine.begin() as conn:
        await _insert_file(conn, file_id=1, filename="Labyrinth.3mf", path="files/sliced.3mf")
        await _insert_file(conn, file_id=2, filename="Labyrinth.3mf", path="files/model.3mf")

    async with sqlite_engine.begin() as conn:
        await run_migrations(conn)

    types = await _types(sqlite_engine)
    assert types[1] == "gcode.3mf"
    assert types[2] == "3mf", "a genuine project must not gain a Print button"


async def test_a_missing_file_does_not_stop_the_pass(sqlite_engine, base_dir):
    """A library with holes in it still finishes -- the row after the gap is
    the one that proves it."""
    _write_3mf(base_dir / "files/sliced.3mf", sliced=True)
    async with sqlite_engine.begin() as conn:
        await _insert_file(conn, file_id=1, filename="gone.3mf", path="files/gone.3mf")
        await _insert_file(conn, file_id=2, filename="Labyrinth.3mf", path="files/sliced.3mf")

    async with sqlite_engine.begin() as conn:
        await run_migrations(conn)

    types = await _types(sqlite_engine)
    assert types[1] == "3mf"
    assert types[2] == "gcode.3mf"


async def test_external_rows_are_left_to_their_own_scan(sqlite_engine, base_dir):
    """Even a sliced one. The folder's scan re-types it without putting a
    possibly-unreachable mount on the startup path."""
    _write_3mf(base_dir / "mount/sliced.3mf", sliced=True)
    async with sqlite_engine.begin() as conn:
        await _insert_file(conn, file_id=1, filename="Labyrinth.3mf", path="mount/sliced.3mf", external=True)

    async with sqlite_engine.begin() as conn:
        await run_migrations(conn)

    assert (await _types(sqlite_engine))[1] == "3mf"


async def test_it_runs_once(sqlite_engine, base_dir):
    """Every boot re-runs the migration set. A source 3MF matches the query
    forever, so without the flag this re-opens the whole library each time."""
    _write_3mf(base_dir / "files/model.3mf", sliced=False)
    async with sqlite_engine.begin() as conn:
        await _insert_file(conn, file_id=1, filename="Labyrinth.3mf", path="files/model.3mf")

    async with sqlite_engine.begin() as conn:
        await run_migrations(conn)

    # Second boot: the file becomes readable-as-sliced, and must be ignored,
    # which can only happen if the pass is genuinely gated rather than merely
    # idempotent in its effect.
    _write_3mf(base_dir / "files/model.3mf", sliced=True)
    async with sqlite_engine.begin() as conn:
        await run_migrations(conn)

    assert (await _types(sqlite_engine))[1] == "3mf"
