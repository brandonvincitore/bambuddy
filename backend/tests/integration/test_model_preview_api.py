"""A preview has the same access scope as its file and never touches the printer."""

import gzip
from unittest.mock import AsyncMock
from zipfile import ZipFile

import pytest

from backend.app.api import model_preview
from backend.app.core.config import settings
from backend.app.models.library import LibraryFile
from backend.tests.integration.test_ownership_permissions import TestOwnershipPermissionsSetup

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]


@pytest.fixture
async def preview_files(db_session, printer_factory, archive_factory, monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "base_dir", tmp_path)

    async def create(owner=None):
        path = tmp_path / "demo.gcode.3mf"
        with ZipFile(path, "w") as zf:
            zf.writestr("Metadata/plate_1.png", b"\x89PNG\r\n\x1a\nwrong plate")
            zf.writestr("Metadata/plate_3.gcode", b"G1 X12")
            zf.writestr("Metadata/plate_3.png", b"\x89PNG\r\n\x1a\nangle")
            zf.writestr("Metadata/top_3.png", b"\x89PNG\r\n\x1a\ntop")
        printer = await printer_factory()
        archive = await archive_factory(printer.id, file_path=path.name, created_by_id=owner)
        file = LibraryFile(
            filename=path.name,
            file_path=path.name,
            file_type="gcode.3mf",
            file_size=path.stat().st_size,
            created_by_id=owner,
        )
        db_session.add(file)
        await db_session.commit()
        return [f"/api/v1/{route}/model-preview" for route in (f"archives/{archive.id}", f"library/files/{file.id}")]

    return create


async def test_preview_info_and_images_never_start_conversion(async_client, preview_files, monkeypatch):
    convert = AsyncMock()
    monkeypatch.setattr(model_preview, "get_model_preview", convert)
    for url in await preview_files():
        info = await async_client.get(url)
        assert info.json() == {"plates": [{"index": 3, "top": True, "angle": True, "gcode": True}]}
        for angle in ("angle", "top"):
            png = await async_client.get(url, params={"view": angle, "plate": 3})
            assert png.headers["content-type"] == "image/png"
            assert png.content.endswith(angle.encode())
        assert (await async_client.get(url + "?view=model&plate=1")).status_code == 204
        assert (await async_client.get(url + "?view=top&plate=0")).status_code == 422
        assert (await async_client.get(url + "?view=other")).status_code == 422
    convert.assert_not_awaited()


async def test_preview_gzip_and_missing_mesh(async_client, preview_files, monkeypatch):
    convert = AsyncMock(return_value=gzip.compress(b"glTF binary"))
    monkeypatch.setattr(model_preview, "get_model_preview", convert)
    paths = await preview_files()
    for url in paths:
        resp = await async_client.get(url + "?view=model")
        assert resp.status_code == 200
        assert resp.headers["content-encoding"] == "gzip"
        assert resp.headers["content-type"] == "model/gltf-binary"
        assert "no-store" in resp.headers["cache-control"]
        assert resp.content == b"glTF binary"
        assert convert.await_args.args[1] == 3
    convert.return_value = None
    for url in paths:
        assert (await async_client.get(url + "?view=model&plate=3")).status_code == 204


class TestPreviewOwnership(TestOwnershipPermissionsSetup):
    async def test_private_previews(self, async_client, auth_setup, preview_files, monkeypatch):
        convert = AsyncMock()
        monkeypatch.setattr(model_preview, "get_model_preview", convert)
        paths = await preview_files(auth_setup["admin_user"]["id"])
        for url in paths:
            for view in ("info", "angle", "top", "model"):
                endpoint = f"{url}?view={view}&plate=3"
                assert (await async_client.get(endpoint)).status_code == 401
                resp = await async_client.get(
                    endpoint, headers={"Authorization": f"Bearer {auth_setup['viewer_token']}"}
                )
                assert resp.status_code == 404
        convert.assert_not_awaited()
