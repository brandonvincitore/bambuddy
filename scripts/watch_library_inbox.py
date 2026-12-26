#!/usr/bin/env python3
"""Copy stable 3MFs into a running Bambuddy library. Never queue or dispatch a job."""

import argparse
import fcntl
import hashlib
import inspect
import logging
import math
import os
import sqlite3
import stat
import subprocess
import time
import zipfile
import zlib
from contextlib import closing
from pathlib import Path


async def import_in_container(owner_id, name, digest):
    """Self-contained entry point executed by the installed Bambuddy Python."""
    import os
    import shutil
    import sys
    import tempfile
    from pathlib import Path

    # Compose exec bypasses deploy/docker-entrypoint.sh. Match its app user
    # before opening the database or writing library files.
    if os.geteuid() == 0:
        os.setgroups([])
        os.setgid(int(os.environ.get("PGID") or 1000))
        os.setuid(int(os.environ.get("PUID") or 1000))

    from sqlalchemy import select
    from sqlalchemy.orm import selectinload

    from backend.app.api.routes.library import (
        calculate_file_hash,
        get_library_files_dir,
        save_3mf_bytes_to_library,
        validate_print_file_upload,
    )
    from backend.app.core.database import async_session, engine
    from backend.app.core.permissions import Permission
    from backend.app.models.library import LibraryFile
    from backend.app.models.user import User
    from backend.app.utils.filename import validate_print_filename

    validate_print_filename(name)
    if owner_id <= 0 or not name.lower().endswith(".3mf") or name.startswith("."):
        raise ValueError("Invalid owner or 3MF filename")

    with tempfile.NamedTemporaryFile(dir=get_library_files_dir()) as upload:
        shutil.copyfileobj(sys.stdin.buffer, upload)
        upload.seek(0)
        validate_print_file_upload(name, upload.read(4))
        path = Path(upload.name)
        if calculate_file_hash(path) != digest:
            raise ValueError("The file changed during transfer")
        try:
            async with async_session() as db:
                owner = await db.scalar(
                    select(User).options(selectinload(User.groups)).where(User.id == owner_id, User.is_active.is_(True))
                )
                if owner is None or not owner.has_permission(Permission.LIBRARY_UPLOAD.value):
                    raise PermissionError("An active owner with library:upload is required")
                existing = await db.scalar(
                    LibraryFile.active()
                    .where(
                        LibraryFile.created_by_id == owner_id,
                        LibraryFile.folder_id.is_(None),
                        LibraryFile.is_external.is_(False),
                        LibraryFile.filename == name,
                        LibraryFile.file_hash == digest,
                    )
                    .limit(1)
                )
                if existing is None:
                    await save_3mf_bytes_to_library(
                        db, source_path=path, filename=name, owner_id=owner_id, source_type="watch_folder"
                    )
        finally:
            await engine.dispose()


IMPORT_CODE = (
    inspect.getsource(import_in_container)
    + """
import asyncio, sys
asyncio.run(import_in_container(int(sys.argv[1]), sys.argv[2], sys.argv[3]))
"""
)


def signature(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def scan(directory):
    files = {}
    for name in os.listdir(directory):
        if name.startswith(".") or not name.lower().endswith(".3mf"):
            continue
        try:
            info = os.stat(name, dir_fd=directory, follow_symlinks=False)
        except FileNotFoundError:
            continue
        if stat.S_ISREG(info.st_mode):
            files[name] = signature(info)
    return files


def check_archive(source):
    if source.read(4) != b"PK\x03\x04":
        raise ValueError("Missing ZIP header")
    with zipfile.ZipFile(source) as archive:
        if not any(i.file_size and i.filename.lower().endswith((".model", ".gcode")) for i in archive.infolist()):
            raise ValueError("No model or plate G-code in this archive")
        if archive.testzip() is not None:
            raise ValueError("Corrupt ZIP entry")


def import_file(args, receipts, directory, name, expected):
    if any(c in '<>:"/\\|?*' or ord(c) < 32 for c in name) or len(name.encode("utf-8")) > 255:
        raise ValueError("Invalid printer filename")
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    # Docker inherits the descriptor. A buffered seek may rewind only Python's
    # view of the file, handing Compose a descriptor still positioned at EOF.
    with os.fdopen(fd, "rb", buffering=0) as source:
        if signature(os.fstat(fd)) != expected:
            return
        checksum = hashlib.sha256()
        while chunk := source.read(1024 * 1024):
            checksum.update(chunk)
        digest = checksum.hexdigest()
        key = (str(args.compose_dir), args.owner_id, name, digest)
        if receipts.execute(
            "SELECT 1 FROM imports WHERE project=? AND owner=? AND name=? AND digest=?", key
        ).fetchone():
            return
        source.seek(0)
        check_archive(source)
        if signature(os.stat(name, dir_fd=directory, follow_symlinks=False)) != expected:
            return
        source.seek(0)
        command = ["docker", "compose", "exec", "-T", "bambuddy", "python", "-c", IMPORT_CODE]
        subprocess.run(
            [*command, str(args.owner_id), name, digest],
            cwd=args.compose_dir,
            stdin=source,
            timeout=900,
            check=True,
        )
    with receipts:
        receipts.execute("INSERT INTO imports VALUES (?, ?, ?, ?)", key)
    logging.info("In library: %r", name)


def watch(args, receipts, directory):
    receipts.execute(
        "CREATE TABLE IF NOT EXISTS imports (project TEXT, owner INTEGER, name TEXT, digest TEXT, "
        "PRIMARY KEY(project, owner, name, digest))"
    )
    previous = scan(directory)
    handled = {}
    while True:
        time.sleep(args.settle_seconds)
        # A file manager can replace the entire folder. Let the service
        # reopen its configured path instead of watching an orphaned inode.
        if not os.path.samestat(os.fstat(directory), args.inbox.stat(follow_symlinks=False)):
            raise OSError("The watched inbox was replaced")
        current = scan(directory)
        failed = False
        handled = {name: result for name, result in handled.items() if current.get(name) == result[0]}
        for name, fingerprint in current.items():
            if previous.get(name) != fingerprint:
                continue
            if name in handled and time.monotonic() < handled[name][1]:
                continue
            try:
                import_file(args, receipts, directory, name, fingerprint)
            except (ValueError, zipfile.BadZipFile, RuntimeError, EOFError, zlib.error) as exc:
                logging.warning("Skipping %r until it changes: %s", name, exc)
                failed = True
            except (OSError, subprocess.SubprocessError) as exc:
                # Avoid logging the entire embedded Python command on a failed exec.
                logging.error("Will retry %r (%s)", name, type(exc).__name__)
                handled[name] = (fingerprint, time.monotonic() + 60)
                failed = True
                continue
            handled[name] = (fingerprint, math.inf)
        if args.once:
            return int(failed)
        previous = current


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inbox", type=Path, required=True, help="Existing directory to watch, non-recursively")
    parser.add_argument("--compose-dir", type=Path, required=True, help="Working directory of the running Compose app")
    parser.add_argument("--owner-id", type=int, required=True, help="Active Bambuddy upload owner")
    parser.add_argument("--state-dir", type=Path, required=True, help="Private receipt directory outside the inbox")
    parser.add_argument("--settle-seconds", type=float, default=5, help="Delay between scans (default 5)")
    parser.add_argument("--once", action="store_true", help="Run one pair of scans, then exit")
    args = parser.parse_args(argv)
    if args.owner_id <= 0 or args.owner_id >= 2**63:
        parser.error("--owner-id must be a positive database ID")
    if not math.isfinite(args.settle_seconds) or args.settle_seconds <= 0:
        parser.error("--settle-seconds must be positive and finite")
    args.compose_dir = args.compose_dir.expanduser().resolve()
    args.inbox = args.inbox.expanduser()
    args.state_dir = args.state_dir.expanduser().resolve()
    if not args.compose_dir.is_dir() or not args.inbox.is_dir() or args.inbox.is_symlink():
        parser.error("Provide an existing Compose directory and a real inbox directory")
    if args.state_dir.is_relative_to(args.inbox.resolve()):
        parser.error("--state-dir must be outside the inbox")
    args.state_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (args.state_dir / "watch.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            parser.error("A watcher is already using this state directory")
        with closing(sqlite3.connect(args.state_dir / "receipts.sqlite3")) as receipts:
            directory = os.open(args.inbox, os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                return watch(args, receipts, directory)
            finally:
                os.close(directory)


if __name__ == "__main__":
    os.umask(0o077)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    raise SystemExit(main())
