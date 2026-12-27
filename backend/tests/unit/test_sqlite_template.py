"""Check the opt-in SQLite fixture without sharing a database across test cases."""

from contextlib import asynccontextmanager

import pytest
from sqlalchemy import CheckConstraint, Column, Index, Integer, MetaData, Table, event, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import create_async_engine

from backend.app.core.database import Base, load_all_models
from backend.tests import conftest


async def _schema(conn):
    return (await conn.exec_driver_sql("SELECT type, name, sql FROM sqlite_master ORDER BY type, name")).all()


@asynccontextmanager
async def _fresh_database(models):
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    try:
        async with engine.begin() as conn:
            await conftest._create_sqlite_schema(conn, models)
            yield conn
    finally:
        await engine.dispose()


async def test_template_matches_all_models_and_discards_schema_changes(monkeypatch):
    load_all_models()
    monkeypatch.setattr(conftest, "_sqlite_template", None)
    async with _fresh_database(Base.metadata) as conn:
        original = await _schema(conn)
        await conn.exec_driver_sql("CREATE TABLE transient (id INTEGER)")
    monkeypatch.setattr(Base.metadata, "create_all", lambda *_: pytest.fail("rebuilt template"))
    async with _fresh_database(Base.metadata) as conn:
        assert await _schema(conn) == original


async def test_template_starts_empty_and_refreshes_for_new_models(monkeypatch):
    monkeypatch.setattr(conftest, "_sqlite_template", None)
    models = MetaData()
    Table("sample", models, Column("id", Integer, primary_key=True), sqlite_autoincrement=True)
    for iteration in range(3):
        if iteration == 2:
            Table("extra", models, Column("id", Integer))
        async with _fresh_database(models) as conn:
            if iteration == 2:
                await conn.exec_driver_sql("SELECT * FROM extra")
            result = await conn.exec_driver_sql("INSERT INTO sample DEFAULT VALUES")
            assert result.lastrowid == 1


async def test_template_tracks_in_place_nullability_changes(monkeypatch):
    monkeypatch.setattr(conftest, "_sqlite_template", None)
    models = MetaData()
    table = Table("sample", models, Column("value", Integer))
    for nullable in (True, False, False, True):
        table.c.value.nullable = nullable
        async with _fresh_database(models) as conn:
            if nullable:
                await conn.exec_driver_sql("INSERT INTO sample VALUES (NULL)")
            else:
                with pytest.raises(IntegrityError, match="NOT NULL"):
                    await conn.exec_driver_sql("INSERT INTO sample VALUES (NULL)")


async def test_template_tracks_in_place_check_constraint_changes(monkeypatch):
    monkeypatch.setattr(conftest, "_sqlite_template", None)
    models = MetaData()
    positive = CheckConstraint("value >= 0")
    Table("sample", models, Column("value", Integer), positive)
    async with _fresh_database(models) as conn:
        await conn.exec_driver_sql("INSERT INTO sample VALUES (0)")
    positive.sqltext = text("value > 0")
    async with _fresh_database(models) as conn:
        with pytest.raises(IntegrityError, match="CHECK"):
            await conn.exec_driver_sql("INSERT INTO sample VALUES (0)")


async def test_template_tracks_in_place_index_changes(monkeypatch):
    monkeypatch.setattr(conftest, "_sqlite_template", None)
    models = MetaData()
    table = Table("sample", models, Column("value", Integer))
    index = Index("ix_sample", table.c.value)
    async with _fresh_database(models) as conn:
        await conn.exec_driver_sql("INSERT INTO sample VALUES (1), (1)")
    index.unique = True
    async with _fresh_database(models) as conn:
        with pytest.raises(IntegrityError, match="UNIQUE"):
            await conn.exec_driver_sql("INSERT INTO sample VALUES (1), (1)")
    index.ddl_if(dialect="postgresql")
    async with _fresh_database(models) as conn:
        assert not (await conn.exec_driver_sql("PRAGMA index_list(sample)")).all()


async def test_template_honors_creation_hooks_on_each_new_database(monkeypatch):
    monkeypatch.setattr(conftest, "_sqlite_template", None)
    models = MetaData()
    table = Table("sample", models, Column("value", Integer))
    async with _fresh_database(models) as conn:
        assert not (await conn.exec_driver_sql("SELECT * FROM sample")).all()

    @event.listens_for(table, "after_create")
    def seed(_target, connection, **_kwargs):
        connection.exec_driver_sql("INSERT INTO sample VALUES (7)")

    for _ in range(2):
        async with _fresh_database(models) as conn:
            assert (await conn.exec_driver_sql("SELECT value FROM sample")).scalar_one() == 7
