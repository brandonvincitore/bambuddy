"""A 200 from the SPA fallback is insufficient for a live check."""

import sqlite3
from contextlib import closing

import pytest

from scripts import check_live_container as live


@pytest.fixture
def endpoints(monkeypatch):
    responses = {
        "/health": ("application/json", b'{"status":"healthy"}'),
        "/api/v1/settings": ("application/json", b'{"theme":"system"}'),
        "/": ("text/html", b'<script type="module" src="/assets/index-1.js"></script>'),
        "/assets/index-1.js": ("text/javascript", b"export {}"),
    }
    monkeypatch.setattr(live, "get", responses.__getitem__)
    return responses


def test_live_probe_requires_initialized_database(tmp_path, endpoints):
    path = tmp_path / "bambuddy.db"
    with pytest.raises(sqlite3.OperationalError):
        live.check(path)
    assert not path.exists()
    with closing(sqlite3.connect(path)) as db:
        db.executescript(
            "CREATE TABLE printers(id,name); CREATE TABLE library_files(file_hash,folder_id); "
            "CREATE TABLE print_queue(id,plate_id);"
        )
    live.check(path)


def test_probe_refuses_unhealthy_and_spa_fallback(endpoints, tmp_path):
    endpoints["/assets/index-1.js"] = endpoints["/"]
    with pytest.raises(RuntimeError, match="fallback"):
        live.check(tmp_path / "unused")
    endpoints["/health"] = ("application/json", b'{"status":"unhealthy"}')
    with pytest.raises(RuntimeError, match="unhealthy"):
        live.check(tmp_path / "unused")
