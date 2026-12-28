"""Exercise both icon-column migration branches without a live PostgreSQL engine (#1333)."""

import pytest

from backend.tests._fixtures.migration_sql import capture_migration_sql


@pytest.mark.parametrize(
    ("is_sqlite", "expected", "unexpected"),
    [(False, "BYTEA", "BLOB"), (True, "BLOB", "BYTEA")],
    ids=["postgresql", "sqlite"],
)
async def test_icon_column_types(is_sqlite, expected, unexpected):
    executed = await capture_migration_sql(is_sqlite=is_sqlite)
    icon_data = [sql for sql in executed if "ADD COLUMN icon_data" in sql]
    assert len(icon_data) == 1, icon_data
    assert expected in icon_data[0]
    assert unexpected not in icon_data[0]

    for column in ("icon_content_type", "icon_etag"):
        statements = [sql for sql in executed if f"ADD COLUMN {column}" in sql]
        assert len(statements) == 1, statements
        assert "VARCHAR" in statements[0].upper()
