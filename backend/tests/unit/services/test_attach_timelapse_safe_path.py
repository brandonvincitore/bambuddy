"""Regression tests for ArchiveService.attach_timelapse path-traversal guard.

``filename`` ultimately comes from a printer's FTP listing or a query
parameter on ``POST /archives/{id}/timelapse/select``. A compromised printer
that returns a malicious filename (e.g. ``"../../etc/passwd"``) used to land
the write outside the archive directory. The safe-join helper now rejects
such names; this test locks the behaviour in.
"""

from __future__ import annotations

from pathlib import Path
from unittest.mock import AsyncMock, MagicMock

import pytest

from backend.app.services.archive import ArchiveService


@pytest.fixture
def archive_service(tmp_path: Path, monkeypatch):
    archive_dir = tmp_path / "archive" / "1" / "20260101_test"
    archive_dir.mkdir(parents=True)
    # Both the service and the shared archive_dir helper read settings, through
    # separate module-level bindings — patch both or the helper keeps the real
    # data directory and the write escapes tmp_path.
    fake_settings = MagicMock(base_dir=tmp_path, archive_dir=tmp_path / "archive")
    monkeypatch.setattr("backend.app.services.archive.settings", fake_settings)
    monkeypatch.setattr("backend.app.utils.archive_paths.settings", fake_settings)

    db = MagicMock()
    db.commit = AsyncMock()
    service = ArchiveService(db)

    # Mock the archive lookup to return a row whose file_path resolves under tmp_path.
    fake_archive = MagicMock()
    fake_archive.file_path = "archive/1/20260101_test/file.3mf"
    service.get_archive = AsyncMock(return_value=fake_archive)

    return service, archive_dir


async def test_attach_timelapse_rejects_dotdot_filename(tmp_path: Path, archive_service):
    """A ``..`` traversal in filename must not land bytes outside archive_dir."""
    service, archive_dir = archive_service

    # The attacker-controlled filename in the threat model.
    malicious = "../../etc/passwd_pwned"

    result = await service.attach_timelapse(
        archive_id=1,
        timelapse_data=b"would-be-attacker-payload",
        filename=malicious,
    )

    # The helper rejected the join → service returns False.
    assert result is False
    # And no payload landed at the target outside archive_dir.
    target_outside = tmp_path / "etc" / "passwd_pwned"
    assert not target_outside.exists(), "Attacker payload landed outside archive_dir"
    # And no payload landed under archive_dir either (since we rejected before write).
    assert not list(archive_dir.glob("*"))


async def test_attach_timelapse_rejects_absolute_filename(archive_service):
    """An absolute path in filename must not collapse the join."""
    service, _ = archive_service

    result = await service.attach_timelapse(
        archive_id=1,
        timelapse_data=b"x",
        filename="/tmp/owned_via_absolute",  # nosec B108
    )

    assert result is False
    assert not Path("/tmp/owned_via_absolute").exists()  # nosec B108


async def test_attach_timelapse_accepts_legit_filename(archive_service):
    """The legitimate happy path must still work — the fix isn't over-strict."""
    service, archive_dir = archive_service
    service.db.scalar = AsyncMock(return_value=None)  # no run logged
    service.get_archive.return_value.timelapse_path = None

    result = await service.attach_timelapse(
        archive_id=1,
        timelapse_data=b"hello-timelapse",
        filename="timelapse_2026-01-01_12-00-00.mp4",
    )

    assert result is True
    landed = archive_dir / "timelapse_2026-01-01_12-00-00.mp4"
    assert landed.exists()
    assert landed.read_bytes() == b"hello-timelapse"
