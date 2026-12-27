"""Probe the running application and its disposable startup database from inside Compose."""

import json
import re
import sqlite3
import urllib.request
from contextlib import closing
from pathlib import Path


def get(path):
    with urllib.request.urlopen("http://127.0.0.1:8000" + path, timeout=10) as response:  # noqa: S310
        if response.status != 200:
            raise RuntimeError(f"Unexpected status for {path}")
        return response.headers.get_content_type(), response.read(2 * 1024 * 1024)


def check(db_path):
    if json.loads(get("/health")[1]).get("status") != "healthy":
        raise RuntimeError("Service unhealthy")
    settings = json.loads(get("/api/v1/settings")[1])
    if not isinstance(settings, dict) or not settings:
        raise RuntimeError("Settings unavailable")
    kind, index = get("/")
    script = re.search(rb'src="(/assets/[a-zA-Z0-9_.-]+\.js)"', index)
    if kind != "text/html" or not script:
        raise RuntimeError("Application bundle missing from index")
    kind, bundle = get(script[1].decode("ascii"))
    if kind not in ("text/javascript", "application/javascript") or not bundle:
        raise RuntimeError("Missing JavaScript or unexpected SPA fallback")
    with closing(sqlite3.connect(db_path.as_uri() + "?mode=ro", uri=True)) as db:
        db.execute("SELECT id, name FROM printers LIMIT 0")
        db.execute("SELECT file_hash, folder_id FROM library_files LIMIT 0")
        db.execute("SELECT id, plate_id FROM print_queue LIMIT 0")
    print("Live health, settings, SPA, bundle and startup schema passed")


if __name__ == "__main__":
    check(Path("/app/data/bambuddy.db"))
