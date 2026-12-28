"""Regression tests for the GHSA-6mf4-q26m-47pv fail-open auth bypass.

The previous version of ``is_auth_enabled`` caught every exception and
returned False (auth disabled). An attacker could trigger a DB-side
exception — the documented PoC exhausts file descriptors via a flood on
``/api/v1/auth/login`` until the next SQLite ``connect`` raises — and then
hit any protected endpoint during that fail-open window with no token at
all. Severity CVSS 9.8.

These tests pin the fail-closed contract:

1. ``is_auth_enabled`` propagates any DB exception (instead of swallowing
   it and returning False).
2. The "no settings row" path still returns False (auth was legitimately
   never configured).
3. ``setting.value == "true"`` still returns True.
"""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from backend.app.core.auth import is_auth_enabled


async def test_is_auth_enabled_propagates_db_exception_instead_of_failing_open():
    """The core regression for GHSA-6mf4-q26m-47pv. A DB error during the
    auth-enabled probe must propagate — fail closed — instead of returning
    False and treating the system as auth-disabled."""

    db = AsyncMock()
    db.execute = AsyncMock(side_effect=OSError("simulated file-descriptor exhaustion"))

    with pytest.raises(OSError, match="simulated file-descriptor exhaustion"):
        await is_auth_enabled(db)


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        pytest.param(None, False, id="auth-never-configured"),
        pytest.param("true", True, id="enabled"),
        pytest.param("false", False, id="disabled"),
    ],
)
async def test_is_auth_enabled_with_settings_query_result(value, expected):
    # A missing row legitimately means auth has never been configured.
    setting = None if value is None else SimpleNamespace(value=value)
    result = MagicMock()
    result.scalar_one_or_none.return_value = setting
    db = AsyncMock()
    db.execute.return_value = result

    assert await is_auth_enabled(db) is expected
