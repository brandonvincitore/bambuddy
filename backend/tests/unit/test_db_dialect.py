"""Unit tests for database dialect helpers and PostgreSQL compatibility."""

from unittest.mock import AsyncMock, MagicMock, patch, sentinel

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError, OperationalError, ProgrammingError
from sqlalchemy.ext.asyncio import create_async_engine

from backend.app.core import database
from backend.tests._fixtures.migration_sql import capture_migration_sql


class TestDialectDetection:
    def test_sqlite_detected(self):
        with patch("backend.app.core.config.settings") as mock_settings:
            mock_settings.database_url = "sqlite+aiosqlite:///path/to/db.sqlite"
            from backend.app.core.db_dialect import is_postgres, is_sqlite

            assert is_sqlite() is True
            assert is_postgres() is False

    def test_postgres_detected(self):
        with patch("backend.app.core.config.settings") as mock_settings:
            mock_settings.database_url = "postgresql+asyncpg://user:pass@host:5432/db"
            from backend.app.core.db_dialect import is_postgres, is_sqlite

            assert is_postgres() is True
            assert is_sqlite() is False


@pytest.fixture
async def sqlite_conn():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    try:
        async with engine.begin() as conn:
            yield conn
    finally:
        await engine.dispose()


@pytest.fixture
async def sqlite_migration_sql():
    return await capture_migration_sql(is_sqlite=True)


class TestSafeExecutePattern:
    async def test_safe_execute_reraises_integrity_error(self, sqlite_conn):
        await sqlite_conn.execute(text("CREATE TABLE example (value INTEGER)"))
        await sqlite_conn.execute(text("INSERT INTO example VALUES (1), (1)"))

        with pytest.raises(IntegrityError):
            await database._safe_execute(sqlite_conn, "CREATE UNIQUE INDEX ix_example_value ON example (value)")

    async def test_safe_execute_reraises_non_idempotency_errors(self, sqlite_conn):
        with pytest.raises(OperationalError):
            await database._safe_execute(sqlite_conn, "SELECT * FROM nonexistent_table_xyz")

    async def test_safe_execute_swallows_already_exists(self, sqlite_conn):
        sql = "CREATE TABLE example (id INTEGER)"
        await sqlite_conn.execute(text(sql))
        await database._safe_execute(sqlite_conn, sql)

    async def test_safe_execute_allows_a_replayed_sqlite_rename(self, sqlite_conn):
        await sqlite_conn.execute(text("CREATE TABLE example (id INTEGER, old_name INTEGER)"))
        sql = "ALTER TABLE example RENAME COLUMN old_name TO new_name"
        await database._safe_execute(sqlite_conn, sql)
        await database._safe_execute(sqlite_conn, sql)

    async def test_safe_execute_reraises_missing_index_column_on_sqlite(self, sqlite_conn):
        await sqlite_conn.execute(text("CREATE TABLE example (id INTEGER)"))
        with pytest.raises(OperationalError, match="no such column"):
            await database._safe_execute(sqlite_conn, "CREATE INDEX ix_example_missing ON example (missing)")

    async def test_safe_execute_swallows_duplicate_key(self):
        """'duplicate key' errors (PostgreSQL unique-constraint violations on re-run)
        must be silently swallowed for idempotent DDL migrations."""

        from backend.app.core.database import _safe_execute

        fake_exc = OperationalError("duplicate key value violates unique constraint", [], Exception())

        mock_conn = MagicMock()
        mock_conn.execute = AsyncMock(side_effect=fake_exc)

        # Must NOT raise — "duplicate key" is in the swallow-list
        await _safe_execute(mock_conn, "CREATE UNIQUE INDEX ...")

    async def test_safe_execute_reraises_does_not_exist_without_column(self):
        """'does not exist' without 'column' in the message must NOT be swallowed.

        This verifies that the narrowing from the broad 'does not exist' substring
        to the compound RENAME-COLUMN-only guard works correctly.  A missing-relation
        error must propagate so the operator sees a startup failure rather than a
        silent schema gap.
        """

        from backend.app.core.database import _safe_execute

        # PostgreSQL error for a missing relation — contains "does not exist" but NOT "column"
        fake_exc = ProgrammingError('relation "oidc_providers" does not exist', [], Exception())

        mock_conn = MagicMock()
        mock_conn.execute = AsyncMock(side_effect=fake_exc)

        # Must RAISE — "column" is absent so this is not RENAME COLUMN idempotency
        with pytest.raises(ProgrammingError):
            await _safe_execute(
                mock_conn, "ALTER TABLE oidc_providers ADD COLUMN auto_link_existing_accounts BOOLEAN DEFAULT false"
            )

    async def test_safe_execute_column_not_exists_only_swallowed_for_rename(self):
        """'column … does not exist' is swallowed only when the SQL is RENAME COLUMN.

        The compound guard must NOT swallow the same error pattern when the SQL is
        an ADD COLUMN statement — that would indicate schema corruption, not idempotency.
        """

        from backend.app.core.database import _safe_execute

        fake_exc = ProgrammingError('column "auto_link_existing_accounts" does not exist', [], Exception())

        mock_conn = MagicMock()
        mock_conn.execute = AsyncMock(side_effect=fake_exc)

        # ADD COLUMN statement — must RAISE even though message contains "column" + "does not exist"
        with pytest.raises(ProgrammingError):
            await _safe_execute(
                mock_conn, "ALTER TABLE oidc_providers ADD COLUMN auto_link_existing_accounts BOOLEAN DEFAULT false"
            )

        # RENAME COLUMN statement — must NOT raise (idempotency)
        await _safe_execute(
            mock_conn, "ALTER TABLE oidc_providers RENAME COLUMN auto_link_existing_accounts TO auto_link"
        )


@pytest.mark.parametrize("table", ["active_print_spoolman", "spool_usage_history"])
async def test_spoolman_table_migration_sqlite(table, sqlite_conn, sqlite_migration_sql):
    sql = next(sql for sql in sqlite_migration_sql if sql.strip().startswith(f"CREATE TABLE IF NOT EXISTS {table} ("))
    await database._safe_execute(sqlite_conn, sql)

    schema = await sqlite_conn.scalar(
        text("SELECT sql FROM sqlite_master WHERE type='table' AND name=:table"), {"table": table}
    )
    assert "INTEGER PRIMARY KEY AUTOINCREMENT" in schema
    if table == "active_print_spoolman":
        assert "filament_usage TEXT," in schema
        assert "tray_now_at_start INTEGER" in schema
    else:
        assert "DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP" in schema


async def test_spoolman_table_migration_postgres():
    statements = await capture_migration_sql(is_sqlite=False)
    for table in ("active_print_spoolman", "spool_usage_history"):
        sql = next(sql for sql in statements if sql.strip().startswith(f"CREATE TABLE IF NOT EXISTS {table} ("))
        assert "SERIAL PRIMARY KEY" in sql
        assert "AUTOINCREMENT" not in sql
        if table == "spool_usage_history":
            assert "TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP" in sql
            assert "DATETIME" not in sql


async def test_oidc_boolean_defaults_on_sqlite(sqlite_conn, sqlite_migration_sql):
    await sqlite_conn.execute(text("CREATE TABLE oidc_providers (id INTEGER PRIMARY KEY)"))
    for column in ("auto_link_existing_accounts", "require_email_verified"):
        sql = next(
            sql for sql in sqlite_migration_sql if sql.startswith(f"ALTER TABLE oidc_providers ADD COLUMN {column} ")
        )
        await database._safe_execute(sqlite_conn, sql)

    await sqlite_conn.execute(text("INSERT INTO oidc_providers (id) VALUES (1)"))
    row = await sqlite_conn.execute(
        text("SELECT auto_link_existing_accounts, require_email_verified FROM oidc_providers")
    )
    assert row.one() == (0, 1)


async def test_oidc_migrations_repair_legacy_rows(sqlite_conn, monkeypatch):
    # The pre-constraint provider table let users enable auto-link for an unverified email claim.
    await sqlite_conn.execute(
        text(
            "CREATE TABLE oidc_providers (id INTEGER PRIMARY KEY, "
            "auto_link_existing_accounts BOOLEAN, require_email_verified BOOLEAN, email_claim TEXT)"
        )
    )
    metadata = database.load_all_models()
    await sqlite_conn.run_sync(metadata.create_all)
    await sqlite_conn.execute(
        text("INSERT INTO oidc_providers VALUES (1, 1, 0, 'email'), (2, 1, 0, 'upn'), (3, 1, 1, 'email')")
    )
    users = metadata.tables["users"]
    await sqlite_conn.execute(users.insert(), [{"id": user_id, "username": f"oidc-{user_id}"} for user_id in (1, 2, 3)])
    await sqlite_conn.execute(
        text(
            "INSERT INTO user_oidc_links (user_id, provider_id, provider_user_id, provider_email) VALUES "
            "(1, 1, 'sub1', 'User@Example.COM'), (2, 1, 'sub2', 'already@lower.com'), (3, 1, 'sub3', NULL)"
        )
    )

    monkeypatch.setattr(database, "is_sqlite", lambda: True)
    await database.run_migrations(sqlite_conn)

    providers = await sqlite_conn.scalars(text("SELECT auto_link_existing_accounts FROM oidc_providers ORDER BY id"))
    assert providers.all() == [0, 1, 1]
    emails = await sqlite_conn.scalars(text("SELECT provider_email FROM user_oidc_links ORDER BY user_id"))
    assert emails.all() == ["user@example.com", "already@lower.com", None]


@pytest.mark.parametrize(
    ("migration", "flag"),
    [
        (database._migrate_scope_run_filament_to_plate, "_backfill_2614_plate_filament_done"),
        (database._reclassify_sliced_3mf_library_files, "_backfill_2993_sliced_3mf_type_done"),
        (database._reclassify_unsliced_gcode_3mf_library_files, "_backfill_3435_unsliced_gcode_3mf_type_done"),
    ],
)
async def test_empty_backfill_marker_still_skips_migration(sqlite_conn, migration, flag):
    await sqlite_conn.execute(text("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)"))
    await sqlite_conn.execute(text("INSERT INTO settings VALUES (:flag, '')"), {"flag": flag})

    # Only the settings table exists, so starting a data scan would fail.
    await migration(sqlite_conn)
    assert await sqlite_conn.scalar(text("SELECT value FROM settings WHERE key = :flag"), {"flag": flag}) == ""


async def test_library_path_migration_matches_a_literal_directory(sqlite_conn, monkeypatch, tmp_path):
    base_dir = tmp_path / "data%_folder"
    other_dir = tmp_path / "dataX_folder"
    monkeypatch.setattr(database.settings, "base_dir", base_dir)
    monkeypatch.setattr(database, "is_sqlite", lambda: True)
    metadata = database.load_all_models()
    await sqlite_conn.run_sync(metadata.create_all)
    files = metadata.tables["library_files"]
    await sqlite_conn.execute(
        files.insert(),
        [
            {
                "filename": "part.stl",
                "file_type": "stl",
                "file_size": 100,
                "is_external": directory == other_dir,
                "file_path": str(directory / "part.stl"),
                "thumbnail_path": str(directory / "part.png"),
            }
            for directory in (base_dir, other_dir)
        ],
    )

    await database.run_migrations(sqlite_conn)

    paths = await sqlite_conn.execute(text("SELECT file_path, thumbnail_path FROM library_files ORDER BY id"))
    assert paths.all() == [("part.stl", "part.png"), (str(other_dir / "part.stl"), str(other_dir / "part.png"))]


class TestAutoLinkConstraintMigration:
    async def test_constraint_migration_sqlite_recreates_table(self):
        """SQLite path recreates oidc_providers with new constraint when old formula is present."""

        from backend.app.core.database import _migrate_update_auto_link_constraint

        # Create table with old constraint formula
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        async with engine.begin() as conn:
            await conn.execute(
                text(
                    "CREATE TABLE oidc_providers ("
                    "id INTEGER NOT NULL PRIMARY KEY, "
                    "name VARCHAR(100) NOT NULL UNIQUE, "
                    "issuer_url VARCHAR(500) NOT NULL, "
                    "client_id VARCHAR(255) NOT NULL, "
                    "client_secret VARCHAR(512) NOT NULL, "
                    "scopes VARCHAR(500), "
                    "is_enabled BOOLEAN, "
                    "auto_create_users BOOLEAN, "
                    "auto_link_existing_accounts BOOLEAN DEFAULT 0, "
                    "email_claim VARCHAR(64) DEFAULT 'email', "
                    "require_email_verified BOOLEAN DEFAULT 1, "
                    "icon_url TEXT, "
                    "created_at DATETIME DEFAULT CURRENT_TIMESTAMP, "
                    "updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, "
                    "CONSTRAINT ck_auto_link_requires_verified_email_claim "
                    "CHECK (auto_link_existing_accounts = FALSE OR "
                    "(require_email_verified = TRUE AND email_claim = 'email'))"
                    ")"
                )
            )
            await conn.execute(
                text(
                    "INSERT INTO oidc_providers (id, name, issuer_url, client_id, client_secret, "
                    "scopes, is_enabled, auto_create_users, auto_link_existing_accounts, "
                    "email_claim, require_email_verified, icon_url, created_at, updated_at) "
                    "VALUES (1, 'TestIdP', 'https://idp.test', 'cid', 'secret', "
                    "'openid email', 1, 0, 0, 'email', 1, NULL, "
                    "CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                )
            )

        async with engine.begin() as conn:
            with patch("backend.app.core.database.is_sqlite", return_value=True):
                await _migrate_update_auto_link_constraint(conn)

            # Verify data survived
            result = await conn.execute(text("SELECT id, name FROM oidc_providers"))
            rows = result.fetchall()
            assert len(rows) == 1
            assert rows[0][0] == 1

            insert = text(
                "INSERT INTO oidc_providers (name, issuer_url, client_id, client_secret, "
                "auto_link_existing_accounts, email_claim, require_email_verified) "
                "VALUES (:name, 'https://idp.test', 'cid', 'secret', :auto_link, :claim, :verified)"
            )
            await conn.execute(insert, {"name": "Disabled", "auto_link": 0, "claim": "email", "verified": 0})
            await conn.execute(insert, {"name": "Verified", "auto_link": 1, "claim": "email", "verified": 1})
            await conn.execute(insert, {"name": "AzureIdP", "auto_link": 1, "claim": "upn", "verified": 0})
            with pytest.raises(IntegrityError, match="ck_auto_link_requires_verified_email_claim"):
                await conn.execute(insert, {"name": "Unsafe", "auto_link": 1, "claim": "email", "verified": 0})

            # Verify schema has new formula
            schema = (
                await conn.execute(text("SELECT sql FROM sqlite_master WHERE type='table' AND name='oidc_providers'"))
            ).fetchone()[0]
            assert "require_email_verified = TRUE AND email_claim = 'email'" not in schema
            assert "email_claim != 'email'" in schema

        await engine.dispose()

    async def test_constraint_migration_postgres_drops_and_recreates(self):
        with (
            patch.object(database, "is_sqlite", return_value=False),
            patch.object(database, "_safe_execute") as safe_execute,
        ):
            await database._migrate_update_auto_link_constraint(sentinel.connection)

        executed_sqls = [args[1] for args, _ in safe_execute.await_args_list]
        assert len(executed_sqls) == 2
        drop_sql, add_sql = executed_sqls
        assert "DROP CONSTRAINT IF EXISTS" in drop_sql.upper()
        assert "ck_auto_link_requires_verified_email_claim" in drop_sql
        assert "ADD CONSTRAINT" in add_sql.upper()
        assert "email_claim != 'email'" in add_sql
        assert "require_email_verified = TRUE AND email_claim = 'email'" not in add_sql

    async def test_constraint_migration_sqlite_count_guard_raises_on_mismatch(self):
        """RuntimeError is raised when the copied row count doesn't match the source."""
        from backend.app.core.database import _migrate_update_auto_link_constraint

        _OLD_SQL = (
            "CREATE TABLE oidc_providers (id INTEGER NOT NULL, "
            "CONSTRAINT ck_auto_link_requires_verified_email_claim "
            "CHECK (auto_link_existing_accounts = FALSE OR "
            "(require_email_verified = TRUE AND email_claim = 'email')))"
        )

        async def fake_execute(stmt):
            sql = str(stmt)
            result = MagicMock()
            if "sqlite_master" in sql:
                result.fetchone.return_value = (_OLD_SQL,)
            elif "count(*)" in sql.lower() and "oidc_providers_v2" not in sql:
                result.scalar_one.return_value = 2  # source has 2 rows
            elif "count(*)" in sql.lower() and "oidc_providers_v2" in sql:
                result.scalar_one.return_value = 1  # copy only has 1 — mismatch
            else:
                result.fetchone.return_value = None
            return result

        mock_conn = MagicMock()
        mock_conn.execute = AsyncMock(side_effect=fake_execute)

        with (
            patch("backend.app.core.database.is_sqlite", return_value=True),
            pytest.raises(RuntimeError, match="mismatch"),
        ):
            await _migrate_update_auto_link_constraint(mock_conn)
