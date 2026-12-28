"""Retention settings share the caller's transaction."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.models.settings import Settings


async def read_setting(db: AsyncSession, key: str) -> str | None:
    result = await db.execute(select(Settings.value).where(Settings.key == key))
    return result.scalar_one_or_none()


async def write_setting(db: AsyncSession, key: str, value: str) -> None:
    result = await db.execute(select(Settings).where(Settings.key == key))
    row = result.scalar_one_or_none()
    if row is None:
        db.add(Settings(key=key, value=value))
    else:
        row.value = value
