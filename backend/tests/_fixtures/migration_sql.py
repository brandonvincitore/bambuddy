from unittest.mock import AsyncMock, MagicMock, patch

from backend.app.core import database as db_module


async def capture_migration_sql(*, is_sqlite: bool) -> list[str]:
    """Capture migration DDL with unrelated sub-migrations stubbed."""
    conn = MagicMock()
    conn.execute = AsyncMock(return_value=MagicMock(fetchone=MagicMock(return_value=None)))

    with (
        patch.object(db_module, "is_sqlite", return_value=is_sqlite),
        patch.object(db_module, "_safe_execute") as execute,
        patch.object(db_module, "_migrate_update_auto_link_constraint", AsyncMock()),
        patch.object(db_module, "_migrate_widen_spoolman_slot_ams_id_range", AsyncMock()),
    ):
        await db_module.run_migrations(conn)

    return [call.args[1] for call in execute.await_args_list]
