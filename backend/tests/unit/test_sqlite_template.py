"""Check the opt-in SQLite fixture without sharing a database across test cases."""

import pytest
from sqlalchemy import Column, Integer, MetaData, Table
from sqlalchemy.ext.asyncio import create_async_engine

from backend.app.core.database import Base, load_all_models
from backend.tests import conftest


async def _schema(conn):
    return (await conn.exec_driver_sql("SELECT type, name, sql FROM sqlite_master ORDER BY type, name")).all()


async def test_template_matches_all_models_and_discards_schema_changes(monkeypatch):
    load_all_models()
    monkeypatch.setattr(conftest, "_sqlite_template", None)
    for iteration in range(2):
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        try:
            async with engine.begin() as conn:
                await conftest._create_sqlite_schema(conn, Base.metadata)
                if iteration == 0:
                    original = await _schema(conn)
                    await conn.exec_driver_sql("CREATE TABLE transient (id INTEGER)")
                    monkeypatch.setattr(Base.metadata, "create_all", lambda *_: pytest.fail("rebuilt template"))
                else:
                    assert await _schema(conn) == original
        finally:
            await engine.dispose()


async def test_template_starts_empty_and_refreshes_for_new_models(monkeypatch):
    monkeypatch.setattr(conftest, "_sqlite_template", None)
    models = MetaData()
    Table("sample", models, Column("id", Integer, primary_key=True), sqlite_autoincrement=True)
    for iteration in range(3):
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        try:
            if iteration == 2:
                Table("extra", models, Column("id", Integer))
            async with engine.begin() as conn:
                await conftest._create_sqlite_schema(conn, models)
                if iteration == 2:
                    await conn.exec_driver_sql("SELECT * FROM extra")
                result = await conn.exec_driver_sql("INSERT INTO sample DEFAULT VALUES")
                assert result.lastrowid == 1
        finally:
            await engine.dispose()
