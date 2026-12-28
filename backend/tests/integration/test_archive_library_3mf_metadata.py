"""Archive and library routes expose slightly different views of the same 3MF."""

import zipfile

import pytest

from backend.app.core.config import settings
from backend.app.models.library import LibraryFile

pytestmark = pytest.mark.integration


async def test_archive_and_library_plate_metadata(
    async_client, archive_factory, printer_factory, db_session, monkeypatch, tmp_path
):
    monkeypatch.setattr(settings, "base_dir", tmp_path)
    path = tmp_path / "shared.3mf"
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr(
            "Metadata/project_settings.config",
            '{"physical_extruder_map":["1","0"], "extruder_max_nozzle_count":["1","6"], '
            '"extruder_nozzle_stats":["High Flow#1","High Flow#6"]}',
        )
        zf.writestr(
            "Metadata/slice_info.config",
            "<config>"
            "<plate><metadata key='index' value='2'/><metadata key='curr_bed_type' value='Cool Plate'/>"
            "<filament id='2' group_id='1' type='PLA' color='#FFFFFF' used_g='3.5' used_m='1' "
            "nozzle_diameter='0.40' volume_type='High Flow'/>"
            "<nozzle id='1' extruder_id='2'/>"
            "</plate>"
            "<plate><metadata key='index'/><filament id='3' type='PETG' used_g='2'/></plate>"
            "</config>",
        )
        zf.writestr("Metadata/plate_2.gcode", "; plate 2")
        zf.writestr("Metadata/plate_2.png", b"preview")
        zf.writestr("Metadata/plate_2.json", '{"bbox_objects": [{"name": "Gear"}]}')
        zf.writestr("Metadata/plate_1.json", '{"bbox_objects": [{"name": "Frame"}]}')

    printer = await printer_factory()
    archive = await archive_factory(printer.id, filename=path.name, file_path=path.name)
    library_file = LibraryFile(filename=path.name, file_path=path.name, file_type="3mf", file_size=path.stat().st_size)
    db_session.add(library_file)
    await db_session.commit()

    archive_url = f"/api/v1/archives/{archive.id}"
    library_url = f"/api/v1/library/files/{library_file.id}"
    for url, is_archive in ((archive_url, True), (library_url, False)):
        response = await async_client.get(f"{url}/plates")
        assert response.status_code == 200, response.text
        data = response.json()
        (plate,) = data["plates"]
        assert plate["index"] == 2
        assert plate["objects"] == ["Gear"]
        assert plate["thumbnail_url"] == f"{url}/plate-thumbnail/2"
        assert ("has_gcode" in data) == is_archive
        assert ("bed_type" in plate) == is_archive
        if is_archive:
            assert data["has_gcode"] is True
            assert plate["bed_type"] == "Cool Plate"

        response = await async_client.get(f"{url}/filament-requirements", params={"plate_id": 0})
        assert response.status_code == 200, response.text
        expected_slots = [3] if is_archive else []
        assert [filament["slot_id"] for filament in response.json()["filaments"]] == expected_slots

        response = await async_client.get(f"{url}/filament-requirements", params={"plate_id": 2})
        assert response.status_code == 200, response.text
        (filament,) = response.json()["filaments"]
        assert filament["slot_id"] == 2
        assert filament["group_id"] == 1
        assert filament["group"]["on_rack"] is True
