"""Unit tests for the archive service."""

import json
import zipfile
from pathlib import Path

import pytest

from backend.app.services.archive import ThreeMFParser, estimate_filament_cost


def _write_3mf(tmp_path: Path, members: dict[str, str | bytes]) -> Path:
    path = tmp_path / "print.3mf"
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, data in ({"3D/3dmodel.model": "<model/>"} | members).items():
            zf.writestr(name, data)
    return path


class TestArchiveCost:
    async def test_price_uses_first_material_or_default(self, db_session):
        from backend.app.models.filament import Filament

        db_session.add(Filament(name="Test spool", type="PLA+", cost_per_kg=32.5))
        await db_session.flush()

        assert await estimate_filament_cost(db_session, 150, "Unknown") == 3.75
        assert await estimate_filament_cost(db_session, 150, "PLA+, PETG") == 4.88
        assert await estimate_filament_cost(db_session, None, "PLA+") is None


class TestArchiveThumbnails:
    @pytest.mark.parametrize(
        ("plate", "title", "expected"),
        [(1, "Gears", "Gears"), (12, "Gears", "Gears - Plate 12"), (3, "Gears - Plate 3", "Gears - Plate 3")],
    )
    def test_exported_plate_selects_its_thumbnail_and_title(self, tmp_path, plate, title, expected):
        path = tmp_path / "export.3mf"
        with zipfile.ZipFile(path, "w") as zf:
            zf.writestr("3D/3dmodel.model", f'<model><metadata name="Title">{title}</metadata></model>')
            zf.writestr(
                "Metadata/slice_info.config",
                f'<config><plate><metadata key="index" value="{plate}"/></plate></config>',
            )
            if plate != 1:
                zf.writestr("Metadata/plate_1.png", b"default")
            zf.writestr(f"Metadata/plate_{plate}.png", b"selected")

        parser = ThreeMFParser(path)
        result = parser.parse()
        assert parser.plate_number == plate
        assert result["print_name"] == expected
        assert result["_thumbnail_data"] == b"selected"

    def test_extract_thumbnail_falls_back_to_auxiliaries(self, tmp_path):
        """#1493 follow-up: when BambuStudio's CLI runs with --arrange it
        rearranges objects but doesn't always emit a fresh
        ``Metadata/plate_N.png`` for the rearranged plate. The project-wide
        thumbnail under ``Auxiliaries/.thumbnails/`` survives though, and
        we use it as a cover-image fallback so re-sliced archive cards
        still render with a thumbnail."""

        threemf_path = tmp_path / "sliced.3mf"
        with zipfile.ZipFile(threemf_path, "w") as zf:
            zf.writestr("3D/3dmodel.model", "<model/>")
            # No Metadata/plate_1.png / thumbnail.png — only the
            # Auxiliaries project-wide thumbnail (what arranged slices
            # carry in practice).
            zf.writestr("Auxiliaries/.thumbnails/thumbnail_middle.png", b"PNGMIDDLE")

        parser = ThreeMFParser(threemf_path, plate_number=1)
        parsed = parser.parse()
        assert parsed.get("_thumbnail_data") == b"PNGMIDDLE"
        assert parsed.get("_thumbnail_ext") == ".png"

    def test_per_plate_png_wins_over_auxiliaries_fallback(self, tmp_path):
        """Order matters: when BOTH the per-plate preview and the
        Auxiliaries fallback are present, the per-plate one wins because
        it reflects the actual sliced layout."""

        threemf_path = tmp_path / "sliced.3mf"
        with zipfile.ZipFile(threemf_path, "w") as zf:
            zf.writestr("3D/3dmodel.model", "<model/>")
            zf.writestr("Metadata/plate_1.png", b"PLATE1")
            zf.writestr("Auxiliaries/.thumbnails/thumbnail_middle.png", b"PROJECT_WIDE")

        parser = ThreeMFParser(threemf_path, plate_number=1)
        parsed = parser.parse()
        assert parsed.get("_thumbnail_data") == b"PLATE1"


class TestThreeMFMetadataHTMLUnescape:
    """3MF `<metadata name="Title">…</metadata>` values are XML-encoded.
    BambuStudio sometimes writes triple-encoded payloads (the
    ProjectPageParser comment documents this). Without an unescape loop,
    a Title like ``Foo & Bar`` lands in the DB as raw ``Foo &amp; Bar`` and
    React then escapes the `&` on render to ``Foo &amp;amp; Bar`` — the
    user-visible symptom reported on #1658."""

    def test_title_with_ampersand_is_unescaped(self, tmp_path):
        model = (
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            '<model><metadata name="Title">PCB Vise &amp; Solder Station</metadata>'
            '<metadata name="Designer">Chefkoch</metadata></model>'
        )
        path = _write_3mf(tmp_path, {"3D/3dmodel.model": model})
        parsed = ThreeMFParser(path).parse()
        assert parsed.get("print_name") == "PCB Vise & Solder Station"
        assert parsed.get("designer") == "Chefkoch"

    def test_title_with_triple_encoded_ampersand_is_fully_unescaped(self, tmp_path):
        """BambuStudio has been observed writing triple-encoded payloads
        (`&amp;amp;amp;`). The decoder loops until the string stops changing
        so all layers get peeled in one pass."""

        model = (
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            '<model><metadata name="Title">Foo &amp;amp;amp; Bar</metadata></model>'
        )
        path = _write_3mf(tmp_path, {"3D/3dmodel.model": model})
        parsed = ThreeMFParser(path).parse()
        assert parsed.get("print_name") == "Foo & Bar"

    def test_title_without_entities_passes_through_unchanged(self, tmp_path):
        """The unescape loop must be a no-op when there's nothing to unescape —
        regression guard against accidentally munging plain ASCII titles."""

        model = '<?xml version="1.0" encoding="UTF-8"?>\n<model><metadata name="Title">Benchy</metadata></model>'
        path = _write_3mf(tmp_path, {"3D/3dmodel.model": model})
        parsed = ThreeMFParser(path).parse()
        assert parsed.get("print_name") == "Benchy"


class TestModelMetadataSkipsMeshes:
    """The metadata scans stream past ``<mesh>`` bodies instead of reading the
    whole model entry: a combined plate keeps hundreds of MB of geometry inline
    in 3D/3dmodel.model (#3162). Metadata after ``</build>``, where
    BambuStudio writes its MakerWorld fields, must still be found."""

    MESH = (
        '<mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/>'
        '<vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/>'
        "</triangles></mesh>"
    )

    def _model(self) -> str:
        return (
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            '<model><metadata name="Title">Before &amp; mesh</metadata><resources>'
            f'<object id="1" type="model">{self.MESH}</object>'
            f'<object id="2" type="model">{self.MESH}</object>'
            '</resources><build><item objectid="1"/></build>'
            '<metadata name="Designer">After build</metadata>'
            '<metadata name="CopyRight">https://makerworld.com/en/models/130726</metadata>'
            "</model>"
        )

    def test_meshes_are_dropped_and_everything_else_kept(self, tmp_path):
        from backend.app.services.archive import read_3dmodel_without_meshes

        model = self._model()
        with zipfile.ZipFile(_write_3mf(tmp_path, {"3D/3dmodel.model": model})) as zf:
            text = read_3dmodel_without_meshes(zf)

        assert "<vertex" not in text and "<triangle" not in text
        assert text == model.replace(self.MESH, "")

    def test_tags_split_across_chunks(self, tmp_path, monkeypatch):
        """Every chunk size from 1 byte up puts ``<mesh`` and ``</mesh>``
        across a boundary somewhere; the result must not change."""

        from backend.app.services import archive

        model = self._model()
        path = _write_3mf(tmp_path, {"3D/3dmodel.model": model})
        expected = model.replace(self.MESH, "")
        for chunk in range(1, 40):
            monkeypatch.setattr(archive, "_MODEL_READ_CHUNK", chunk)
            with zipfile.ZipFile(path) as zf:
                assert archive.read_3dmodel_without_meshes(zf) == expected, chunk

    def test_parsers_still_find_metadata_after_the_build(self, tmp_path):
        from backend.app.services.archive import ProjectPageParser

        path = _write_3mf(tmp_path, {"3D/3dmodel.model": self._model()})

        parsed = ThreeMFParser(str(path)).parse()
        assert parsed.get("print_name") == "Before & mesh"
        assert parsed.get("designer") == "After build"
        assert parsed.get("makerworld_model_id") == "130726"

        page = ProjectPageParser(str(path)).parse(archive_id=1)
        assert page["title"] == "Before & mesh"
        assert page["designer"] == "After build"


class TestGcodeHeaderFilamentUsage:
    """ThreeMFParser pulls total filament usage from the produced 3MF's G-code
    header. Some slicer-sidecar builds leave the X-Filament-Used-* response
    headers unset, so the slice would otherwise report "0 g" for a real
    multi-hour print."""

    def test_extracts_filament_weight_and_length_from_header(self, tmp_path):
        header = (
            "; HEADER_BLOCK_START\n"
            "; BambuStudio 02.06.00.51\n"
            "; total layer number: 503\n"
            "; total filament length [mm] : 41661.40\n"
            "; total filament volume [cm^3] : 100207.42\n"
            "; total filament weight [g] : 126.26\n"
        )
        meta = ThreeMFParser(_write_3mf(tmp_path, {"Metadata/plate_1.gcode": header + "\nG1 X0 Y0\n"})).parse()
        assert meta.get("filament_used_grams") == 126.26
        assert meta.get("filament_used_mm") == 41661.40
        assert meta.get("total_layers") == 503

    def test_no_filament_keys_when_header_lacks_them(self, tmp_path):
        meta = ThreeMFParser(
            _write_3mf(tmp_path, {"Metadata/plate_1.gcode": "; total layer number: 10\n\nG1 X0 Y0\n"})
        ).parse()
        assert "filament_used_grams" not in meta
        assert "filament_used_mm" not in meta


class TestMultiPlateSliceInfoSum:
    """Multi-plate ``.gcode.3mf`` exports must produce file-level totals that
    are the SUM of every plate's prediction + weight, not plate-1 only.

    Pre-fix the parser used ``root.find(".//plate")`` and only read the
    first plate's metadata, so the archive card and project rollup
    under-reported by roughly the number of plates (#1593).
    """

    def test_three_plate_file_sums_prediction_and_weight(self, tmp_path):
        """The reporter's case: three plates with distinct prediction +
        weight values must yield file-level totals that are the sum.
        """

        slice_info_xml = """<?xml version="1.0" encoding="UTF-8"?>
        <config>
            <plate>
                <metadata key="index" value="1" />
                <metadata key="prediction" value="7140" />
                <metadata key="weight" value="19.2" />
            </plate>
            <plate>
                <metadata key="index" value="2" />
                <metadata key="prediction" value="6000" />
                <metadata key="weight" value="20.0" />
            </plate>
            <plate>
                <metadata key="index" value="3" />
                <metadata key="prediction" value="6300" />
                <metadata key="weight" value="18.8" />
            </plate>
        </config>
        """
        parser = ThreeMFParser(_write_3mf(tmp_path, {"Metadata/slice_info.config": slice_info_xml}))
        meta = parser.parse()
        assert meta["print_time_seconds"] == 7140 + 6000 + 6300  # 19440
        assert meta["filament_used_grams"] == round(19.2 + 20.0 + 18.8, 2)  # 58.0
        # Multi-plate file: no single plate index should be claimed at the
        # file level — the archive represents all plates, not a specific one.
        assert parser.plate_number is None

    def test_single_plate_file_preserves_plate_index_and_objects(self, tmp_path):
        """The single-plate path must still set ``_plate_index`` and pick
        up printable objects — these only make sense when the archive
        represents exactly one plate.
        """

        slice_info_xml = """<?xml version="1.0" encoding="UTF-8"?>
        <config>
            <plate>
                <metadata key="index" value="2" />
                <metadata key="prediction" value="3600" />
                <metadata key="weight" value="50.5" />
                <metadata key="curr_bed_type" value="textured_pei" />
                <object identify_id="1" name="Part_A" skipped="false" />
                <object identify_id="2" name="Part_B" skipped="true" />
            </plate>
        </config>
        """
        parser = ThreeMFParser(_write_3mf(tmp_path, {"Metadata/slice_info.config": slice_info_xml}))
        meta = parser.parse()
        assert meta["print_time_seconds"] == 3600
        assert meta["filament_used_grams"] == 50.5
        # Single-plate exports surface the plate index via ``plate_number``
        # (``_plate_index`` is an internal key cleared at the end of parse).
        assert parser.plate_number == 2
        assert meta["bed_type"] == "textured_pei"
        assert meta["printable_objects"] == {1: "Part_A"}

    @pytest.mark.parametrize(
        "objects", ["", '<object identify_id="1" name="Gear" skipped="true"/>'], ids=["empty", "skipped"]
    )
    def test_plate_without_printable_objects(self, tmp_path, objects):
        path = tmp_path / "empty.3mf"
        with zipfile.ZipFile(path, "w") as zf:
            zf.writestr(
                "Metadata/slice_info.config",
                f'<config><plate><metadata key="index" value="2"/>{objects}</plate></config>',
            )
        parser = ThreeMFParser(path)
        result = parser.parse()
        assert parser.plate_number == 2
        assert "printable_objects" not in result

    def test_multi_plate_ignores_per_plate_objects(self, tmp_path):
        """Multi-plate exports must NOT carry a single plate's objects at
        the file level — the ``/plates`` endpoint surfaces them per-plate.
        Conflating them would attach plate-1's parts to the whole archive.
        """

        slice_info_xml = """<?xml version="1.0" encoding="UTF-8"?>
        <config>
            <plate>
                <metadata key="index" value="1" />
                <metadata key="prediction" value="1000" />
                <metadata key="weight" value="10.0" />
                <object identify_id="1" name="Part_A" skipped="false" />
            </plate>
            <plate>
                <metadata key="index" value="2" />
                <metadata key="prediction" value="1500" />
                <metadata key="weight" value="15.0" />
                <object identify_id="2" name="Part_B" skipped="false" />
            </plate>
        </config>
        """
        parser = ThreeMFParser(_write_3mf(tmp_path, {"Metadata/slice_info.config": slice_info_xml}))
        meta = parser.parse()
        assert meta["print_time_seconds"] == 2500
        assert meta["filament_used_grams"] == 25.0
        # No archive-level object list when there's more than one plate.
        assert "printable_objects" not in meta
        assert parser.plate_number is None

    def test_missing_or_malformed_values_are_skipped(self, tmp_path):
        """A plate with a malformed prediction/weight string must skip
        that field, not poison the sum or raise — defensive parsing was
        already present per-field; the sum loop must preserve it.
        """

        slice_info_xml = """<?xml version="1.0" encoding="UTF-8"?>
        <config>
            <plate>
                <metadata key="prediction" value="100" />
                <metadata key="weight" value="not-a-number" />
            </plate>
            <plate>
                <metadata key="prediction" value="200" />
                <metadata key="weight" value="5.0" />
            </plate>
        </config>
        """
        meta = ThreeMFParser(_write_3mf(tmp_path, {"Metadata/slice_info.config": slice_info_xml})).parse()
        assert meta["print_time_seconds"] == 300
        # Only the second plate's weight contributed.
        assert meta["filament_used_grams"] == 5.0


class TestThreeMFParserSupportMaterial:
    """#1881: `_extract_filament_info` used to filter out support materials
    (any slot where `filament_is_support == "1"`). That hid PVA / BVOH from
    the archive card of unsliced source 3MFs — a PLA-model + PVA-support
    project looked single-material until the print completed. This class
    covers the follow-up: support materials must be included in
    `filament_type` / `filament_color`.
    """

    def test_support_filament_included_on_source_3mf(self, tmp_path):
        # Reporter's exact config: PLA model + PVA support. Both must show
        # on the archive card badge, in slot order.

        settings = {
            "filament_type": ["PLA", "PVA"],
            "filament_colour": ["#FFFFFF", "#00AA00"],
            "filament_is_support": ["0", "1"],
        }
        path = _write_3mf(tmp_path, {"Metadata/project_settings.config": json.dumps(settings)})
        meta = ThreeMFParser(path).parse()
        assert meta["filament_type"] == "PLA, PVA"
        assert meta["filament_color"] == "#FFFFFF,#00AA00"

    def test_single_support_material_still_populated(self, tmp_path):
        # Degenerate case: only material configured happens to be marked
        # support. Old fallback picked the first entry; new logic keeps
        # the same shape.

        settings = {
            "filament_type": ["PVA"],
            "filament_colour": ["#FFFFFF"],
            "filament_is_support": ["1"],
        }
        path = _write_3mf(tmp_path, {"Metadata/project_settings.config": json.dumps(settings)})
        meta = ThreeMFParser(path).parse()
        assert meta["filament_type"] == "PVA"
        assert meta["filament_color"] == "#FFFFFF"

    def test_duplicate_material_types_deduped(self, tmp_path):
        # Two AMS slots both PLA of different colours: type list dedupes
        # but colour list keeps both (multi-colour print).

        settings = {
            "filament_type": ["PLA", "PLA"],
            "filament_colour": ["#FFFFFF", "#000000"],
            "filament_is_support": ["0", "0"],
        }
        path = _write_3mf(tmp_path, {"Metadata/project_settings.config": json.dumps(settings)})
        meta = ThreeMFParser(path).parse()
        assert meta["filament_type"] == "PLA"
        assert meta["filament_color"] == "#FFFFFF,#000000"


class TestThreeMFLayerHeightFromPlateGcode:
    """The plate's G-code outranks project_settings.config on layer height.

    Reported against a print sliced at 0.08 that archived as 0.2: the card
    reads ``project_settings.config``, which is the *project's* record and can
    still describe another plate or an earlier process, while the plate G-code
    is the file the printer actually runs. The value sits in the CONFIG_BLOCK
    14-25KB into the G-code, past the 4KB header window this parser used to
    read, so the disagreement had no way to surface.
    """

    @staticmethod
    def _plate_gcode(layer_height: str, total_layers: int) -> str:
        # Mirrors a real Bambu plate: header block first, then the alphabetical
        # config block, which is what pushes layer_height past 4KB.
        filler = "".join(f"; config_filler_{i} = {i}\n" for i in range(1200))
        return (
            "; HEADER_BLOCK_START\n"
            f"; total layer number: {total_layers}\n"
            "; HEADER_BLOCK_END\n"
            "; CONFIG_BLOCK_START\n"
            f"{filler}"
            "; independent_support_layer_height = 0\n"
            f"; layer_height = {layer_height}\n"
            "; CONFIG_BLOCK_END\n"
            "G1 X0 Y0\n"
        )

    def _write(self, path, *, config_layer_height, plates):
        with zipfile.ZipFile(path, "w") as zf:
            zf.writestr("3D/3dmodel.model", "<model/>")
            zf.writestr(
                "Metadata/project_settings.config",
                json.dumps({"layer_height": config_layer_height}),
            )
            for index, (layer_height, total_layers) in plates.items():
                zf.writestr(
                    f"Metadata/plate_{index}.gcode",
                    self._plate_gcode(layer_height, total_layers),
                )
        return path

    def test_gcode_wins_over_project_settings(self, tmp_path):
        path = self._write(tmp_path / "sliced.3mf", config_layer_height="0.2", plates={1: ("0.08", 59)})

        parsed = ThreeMFParser(path).parse()

        assert parsed["layer_height"] == 0.08
        assert parsed["total_layers"] == 59

    def test_reads_the_plate_that_was_printed(self, tmp_path):
        path = self._write(
            tmp_path / "multi.3mf",
            config_layer_height="0.2",
            plates={1: ("0.2", 30), 2: ("0.08", 148)},
        )

        parsed = ThreeMFParser(path, plate_number=2).parse()

        assert parsed["layer_height"] == 0.08
        assert parsed["total_layers"] == 148

    def test_falls_back_to_the_lowest_plate_when_none_was_named(self, tmp_path):
        path = self._write(
            tmp_path / "unnamed.3mf",
            config_layer_height="0.2",
            plates={2: ("0.08", 148), 1: ("0.2", 30)},
        )

        parsed = ThreeMFParser(path).parse()

        assert parsed["layer_height"] == 0.2
        assert parsed["total_layers"] == 30

    def test_source_3mf_without_gcode_keeps_the_project_value(self, tmp_path):
        path = self._write(tmp_path / "source.3mf", config_layer_height="0.28", plates={})

        assert ThreeMFParser(path).parse()["layer_height"] == 0.28
