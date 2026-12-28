"""Startup preserves explicitly saved filament lead times through schema upgrades."""

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker

from backend.app.api.routes.inventory import FilamentSkuSettingsUpsert, list_sku_settings, upsert_sku_settings
from backend.app.core import database


@pytest.mark.parametrize("legacy_schema", [False, True], ids=["fresh", "legacy"])
async def test_startup_preserves_saved_lead_times(test_engine, monkeypatch, legacy_schema):
    sessions = async_sessionmaker(test_engine, expire_on_commit=False)
    monkeypatch.setattr(database, "engine", test_engine)
    monkeypatch.setattr(database, "async_session", sessions)

    async with test_engine.begin() as conn:
        await conn.execute(text("DROP TABLE filament_sku_settings"))
        if legacy_schema:
            id_column = "INTEGER PRIMARY KEY" if database.is_sqlite() else "SERIAL PRIMARY KEY"
            await conn.execute(
                text(f"""CREATE TABLE filament_sku_settings (
                    id {id_column},
                    material VARCHAR(50) NOT NULL,
                    subtype VARCHAR(50),
                    brand VARCHAR(100),
                    lead_time_days INTEGER NOT NULL DEFAULT 0,
                    safety_margin_days INTEGER NOT NULL DEFAULT 14,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    CONSTRAINT uq_filament_sku UNIQUE (material, subtype, brand)
                )""")
            )
            await conn.execute(
                text("""INSERT INTO filament_sku_settings (material, brand, lead_time_days, safety_margin_days)
                        VALUES ('PLA', 'legacy', 7, 22)""")
            )

    await database.init_db()

    async with sessions() as session:
        if legacy_schema:
            legacy = (await list_sku_settings(db=session))[0]
            assert legacy.lead_time_days == 7
            assert legacy.safety_margin_value == 22
        for days in (6, 7, 8):
            await upsert_sku_settings(
                FilamentSkuSettingsUpsert(material="PLA", brand=f"brand-{days}", lead_time_days=days),
                db=session,
            )

    await database.init_db()

    expected = {"brand-6": 6, "brand-7": 7, "brand-8": 8}
    if legacy_schema:
        expected["legacy"] = 7
    async with sessions() as session:
        assert {row.brand: row.lead_time_days for row in await list_sku_settings(db=session)} == expected
