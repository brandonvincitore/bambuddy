"""Minimal SQLite schema for tests focused on the restore workflow."""

import sqlite3


def create_legacy_backup_schema(db: sqlite3.Connection) -> None:
    db.executescript(
        """
        CREATE TABLE settings (id INTEGER PRIMARY KEY, key TEXT, value TEXT);
        CREATE TABLE printers (id INTEGER PRIMARY KEY, serial_number TEXT);
        CREATE TABLE print_archives (id INTEGER PRIMARY KEY, filename TEXT, file_path TEXT);
        """
    )
