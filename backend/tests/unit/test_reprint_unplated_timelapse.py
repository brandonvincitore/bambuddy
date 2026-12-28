"""A reprint of a single-plate archive does not leave the old video behind.

A video attached by hand, or before the plate column existed, has no plate on
record. On a reprint it was always kept, because on a Send All archive it can
be another plate's only copy; on an archive with one plate there is no other
plate, so it was just an orphan file per reprint. It is now deleted there, and
still kept when the archive's 3MF has several plates or cannot be read.
"""

import zipfile
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from backend.app.main import register_expected_print
from backend.tests.unit.test_reprint_clears_stale_timelapse import (  # noqa: F401
    _clear_dicts,
    _drive_expected_start,
)

pytestmark = pytest.mark.asyncio


def _three_mf(path, plates: int | None):
    path.parent.mkdir(parents=True, exist_ok=True)
    if plates is None:
        path.write_bytes(b"not a zip")
        return
    body = "".join(f'<plate><metadata key="index" value="{n}"/></plate>' for n in range(1, plates + 1))
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("Metadata/slice_info.config", f"<config>{body}</config>")


async def _reprint(tmp_path, plates):
    relpath = "archives/42/timelapse/by-hand.mp4"
    video = tmp_path / relpath
    video.parent.mkdir(parents=True, exist_ok=True)
    video.write_bytes(b"old video")
    _three_mf(tmp_path / "archives/42/MyModel.3mf", plates)

    archive = MagicMock(
        id=42,
        filename="MyModel.3mf",
        subtask_id=None,
        print_time_seconds=None,
        created_by_id=None,
        printer_id=1,
        print_name="MyModel",
        status="archived",
        file_path="archives/42/MyModel.3mf",
        energy_start_kwh=None,
        timelapse_path=relpath,
        timelapse_plate_id=None,  # not on record
    )
    register_expected_print(1, "MyModel.3mf", archive_id=42, ams_mapping=None, plate_id=1)
    # The mock printer has no camera to reach.
    await _drive_expected_start(
        tmp_path,
        archive,
        extra_patches=(patch("backend.app.services.camera.capture_camera_frame_bytes", AsyncMock(return_value=None)),),
    )
    return video, archive


async def test_on_a_single_plate_archive_it_is_deleted(tmp_path):
    video, archive = await _reprint(tmp_path, plates=1)

    assert archive.timelapse_path is None
    assert not video.exists()


@pytest.mark.parametrize("plates", [2, None], ids=["several-plates", "unreadable-3mf"])
async def test_where_it_could_be_another_plates_it_is_kept(tmp_path, plates):
    video, archive = await _reprint(tmp_path, plates=plates)

    assert archive.timelapse_path is None
    assert video.exists()
