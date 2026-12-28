"""Fixtures shared by unit tests."""

import pytest
from sqlalchemy.ext.asyncio import create_async_engine

from backend.app.models.notification_template import NotificationTemplate


@pytest.fixture
async def notification_template_engine():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(NotificationTemplate.__table__.create)
        yield engine
    finally:
        await engine.dispose()
