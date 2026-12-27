"""Check the host test environment without importing the app or touching configured databases."""

import asyncio
import os
import sys
from importlib import import_module


async def check_database():
    from sqlalchemy.ext.asyncio import create_async_engine

    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    try:
        async with engine.begin() as db:
            await db.exec_driver_sql("CREATE TABLE probe (value INTEGER)")
            await db.exec_driver_sql("INSERT INTO probe VALUES (1)")
            if (await db.exec_driver_sql("SELECT value FROM probe")).scalar_one() != 1:
                raise RuntimeError("SQLite round trip failed")
    finally:
        await engine.dispose()


def check(workers):
    if sys.version_info < (3, 11):  # noqa: UP036 - preflight can be run with an outdated venv
        raise SystemExit("Backend tests require Python 3.11 or later")
    for module in ("pytest", "xdist", "pytest_asyncio", "fastapi", "httpx", "sqlalchemy", "aiosqlite", "asyncpg"):
        try:
            import_module(module)
        except ImportError as exc:
            raise SystemExit(
                f"Could not import {module} in {sys.executable}. See Backend Setup in CONTRIBUTING.md. {exc}"
            )
    asyncio.run(check_database())
    cpus = len(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else os.cpu_count()
    if cpus and workers > cpus:
        print(
            f"Requested {workers} test workers on {cpus} CPUs. Consider lowering BAMBUDDY_TEST_WORKERS.",
            file=sys.stderr,
        )
    print(f"Backend preflight passed with Python {sys.version.split()[0]}, SQLite and {workers} configured workers.")


if __name__ == "__main__":
    check(int(sys.argv[1]))
