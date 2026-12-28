"""Unit tests for G-code injection into 3MF files (#422)."""

import hashlib
import zipfile
from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory

import pytest

from backend.app.utils.threemf_tools import (
    _inject_start_at_marker,
    _parse_3mf_gcode_header,
    _substitute_placeholders,
    inject_gcode_into_3mf,
)


@pytest.fixture
def archive_dir(tmp_path):
    with TemporaryDirectory(dir=tmp_path) as directory:
        yield Path(directory)


@pytest.fixture
def inject():
    """Clean up generated archives even when a test assertion fails."""
    with ExitStack() as cleanup:

        def run(*args):
            result = inject_gcode_into_3mf(*args)
            if result is not None:
                cleanup.callback(result.unlink, missing_ok=True)
            return result

        yield run


def _make_test_3mf(archive_dir: Path, gcode_content: str = "G28\nG1 X0 Y0\nM400\n", plate_id: int = 1) -> Path:
    """Create a minimal 3MF file with embedded G-code for testing."""
    source = archive_dir / "source.3mf"

    with zipfile.ZipFile(source, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(f"Metadata/plate_{plate_id}.gcode", gcode_content)
        zf.writestr("Metadata/slice_info.config", "<config></config>")
        zf.writestr("3D/3dmodel.model", "<model></model>")

    return source


class TestInjectGcodeInto3mf:
    """Tests for inject_gcode_into_3mf()."""

    def test_inject_start_gcode(self, archive_dir, inject):
        """Start G-code is prepended before the original content."""
        source = _make_test_3mf(archive_dir, "G28\nM400\n")
        result = inject(source, 1, "M117 Start\nG92 E0", None)
        assert result is not None

        with zipfile.ZipFile(result, "r") as zf:
            gcode = zf.read("Metadata/plate_1.gcode").decode("utf-8")

        assert gcode.startswith("M117 Start\nG92 E0\n")
        assert "G28\nM400\n" in gcode

    def test_inject_end_gcode(self, archive_dir, inject):
        """End G-code is appended after the original content."""
        source = _make_test_3mf(archive_dir, "G28\nM400")
        result = inject(source, 1, None, "M104 S0\nG28 X")
        assert result is not None

        with zipfile.ZipFile(result, "r") as zf:
            gcode = zf.read("Metadata/plate_1.gcode").decode("utf-8")

        assert gcode.endswith("M104 S0\nG28 X\n")
        assert gcode.startswith("G28\nM400")

    def test_inject_both_start_and_end(self, archive_dir, inject):
        """Both start and end G-code are injected."""
        source = _make_test_3mf(archive_dir, "G28\n")
        result = inject(source, 1, "; START", "; END")
        assert result is not None

        with zipfile.ZipFile(result, "r") as zf:
            gcode = zf.read("Metadata/plate_1.gcode").decode("utf-8")

        assert gcode.startswith("; START\n")
        assert gcode.endswith("; END\n")
        assert "G28" in gcode

    def test_no_injection_returns_none(self, archive_dir, inject):
        """Returns None when both start and end are None."""
        source = _make_test_3mf(archive_dir)
        result = inject(source, 1, None, None)
        assert result is None

    def test_empty_strings_returns_none(self, archive_dir, inject):
        """Returns None when both start and end are empty strings."""
        source = _make_test_3mf(archive_dir)
        result = inject(source, 1, "", "")
        assert result is None

    def test_plate_id_selection(self, archive_dir, inject):
        """Injects into the correct plate's G-code file."""
        source = archive_dir / "source.3mf"

        with zipfile.ZipFile(source, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("Metadata/plate_1.gcode", "PLATE1\n")
            zf.writestr("Metadata/plate_2.gcode", "PLATE2\n")

        result = inject(source, 2, "; INJECTED", None)
        assert result is not None

        with zipfile.ZipFile(result, "r") as zf:
            plate1 = zf.read("Metadata/plate_1.gcode").decode("utf-8")
            plate2 = zf.read("Metadata/plate_2.gcode").decode("utf-8")

        # Only plate 2 should be modified
        assert plate1 == "PLATE1\n"
        assert plate2.startswith("; INJECTED\n")

    def test_preserves_other_files(self, archive_dir, inject):
        """Non-gcode files in the 3MF are preserved unchanged."""
        source = _make_test_3mf(archive_dir)
        result = inject(source, 1, "; START", None)
        assert result is not None

        with zipfile.ZipFile(result, "r") as zf:
            names = zf.namelist()
            assert "Metadata/slice_info.config" in names
            assert "3D/3dmodel.model" in names
            config = zf.read("Metadata/slice_info.config").decode("utf-8")
            assert config == "<config></config>"

    def test_no_gcode_file_returns_none(self, archive_dir, inject):
        """Returns None when the 3MF has no gcode files."""
        source = archive_dir / "source.3mf"

        with zipfile.ZipFile(source, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("3D/3dmodel.model", "<model></model>")

        result = inject(source, 1, "; START", None)
        assert result is None

    def test_invalid_file_returns_none(self, archive_dir, inject):
        """Returns None for a non-ZIP file."""
        source = archive_dir / "source.3mf"
        source.write_bytes(b"not a zip file")

        result = inject(source, 1, "; START", None)
        assert result is None

    def test_fallback_to_first_gcode(self, archive_dir, inject):
        """Falls back to first gcode file when plate-specific not found."""
        source = archive_dir / "source.3mf"

        with zipfile.ZipFile(source, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("Metadata/plate_1.gcode", "ORIGINAL\n")

        # Request plate 5 which doesn't exist — should fall back to plate_1
        result = inject(source, 5, "; INJECTED", None)
        assert result is not None

        with zipfile.ZipFile(result, "r") as zf:
            gcode = zf.read("Metadata/plate_1.gcode").decode("utf-8")

        assert gcode.startswith("; INJECTED\n")

    def test_original_file_unchanged(self, archive_dir, inject):
        """The source 3MF is never modified."""
        source = _make_test_3mf(archive_dir, "ORIGINAL\n")
        result = inject(source, 1, "; START", "; END")
        assert result is not None

        # Verify original is untouched
        with zipfile.ZipFile(source, "r") as zf:
            original = zf.read("Metadata/plate_1.gcode").decode("utf-8")
        assert original == "ORIGINAL\n"


# Realistic Bambu / Orca header + startup block — the start-gcode marker is the
# anchor point #422 reviewers (DevScarabyte, pleite) reported as the correct
# injection point. Snippets injected before this should land *after* the bed
# heat / homing / nozzle prime sequence, not before it.
_BAMBU_GCODE_TEMPLATE = """\
; HEADER_BLOCK_START
; BambuStudio 02.06.00.51
; total layer number: 80
; total filament length [mm] : 12155.34
; total filament weight [g] : 36.55
; max_z_height: 16.00
; HEADER_BLOCK_END
; MACHINE_START_GCODE_BEGIN
M104 S220 ; preheat
G28 ; home
M109 S220 ; wait for nozzle
G92 E0 ; reset extruder
; MACHINE_START_GCODE_END
G1 X10 Y10 Z0.2
G1 X100 Y100 E5
M104 S0
"""


class TestMd5SidecarRecompute:
    """The plate `.gcode.md5` sidecar must match the injected gcode (P1S rejects
    a stale hash with HMS 0500-4003)."""

    def _make_3mf_with_md5(self, archive_dir: Path, gcode: str, plate_id: int = 1) -> Path:
        """A 3MF that carries a (deliberately wrong) md5 sidecar, like a real
        sliced .gcode.3mf does."""
        source = archive_dir / "source.3mf"
        with zipfile.ZipFile(source, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.writestr(f"Metadata/plate_{plate_id}.gcode", gcode)
            zf.writestr(f"Metadata/plate_{plate_id}.gcode.md5", "STALEHASHVALUE")
            zf.writestr("Metadata/slice_info.config", "<config></config>")
        return source

    def test_md5_recomputed_to_match_injected_gcode(self, archive_dir, inject):
        source = self._make_3mf_with_md5(archive_dir, "G28\nM400\n")
        result = inject(source, 1, None, "M104 S0")
        assert result is not None
        with zipfile.ZipFile(result, "r") as zf:
            gcode = zf.read("Metadata/plate_1.gcode")
            sidecar = zf.read("Metadata/plate_1.gcode.md5")
        expected = hashlib.md5(gcode, usedforsecurity=False).hexdigest().upper().encode("ascii")
        assert sidecar == expected

    def test_sidecar_is_uppercase_hex_no_newline(self, archive_dir, inject):
        """Match Bambu's on-disk format exactly: uppercase, no trailing newline."""
        source = self._make_3mf_with_md5(archive_dir, "G28\n")
        result = inject(source, 1, "; START", None)
        assert result is not None
        with zipfile.ZipFile(result, "r") as zf:
            sidecar = zf.read("Metadata/plate_1.gcode.md5")
        assert sidecar == sidecar.upper()
        assert not sidecar.endswith(b"\n")
        assert len(sidecar) == 32

    def test_no_md5_member_is_not_created(self, archive_dir, inject):
        """A 3MF without an md5 sidecar shouldn't gain one (firmware isn't
        validating it, and inventing a member could surprise older files)."""
        source = _make_test_3mf(archive_dir, "G28\n")  # no .md5 member
        result = inject(source, 1, "; START", None)
        assert result is not None
        with zipfile.ZipFile(result, "r") as zf:
            names = zf.namelist()
        assert "Metadata/plate_1.gcode.md5" not in names

    def test_other_member_compression_preserved(self, archive_dir, inject):
        """Non-target members keep their original compression (P1S preview
        parser chokes on re-DEFLATEd STORE'd PNGs)."""
        source = archive_dir / "source.3mf"
        with zipfile.ZipFile(source, "w") as zf:
            zf.writestr(zipfile.ZipInfo("Metadata/plate_1.gcode"), "G28\n")
            # A STORE'd member (compress_type=0), like an embedded preview PNG.
            stored = zipfile.ZipInfo("Metadata/plate_1.png")
            stored.compress_type = zipfile.ZIP_STORED
            zf.writestr(stored, b"\x89PNG\r\n\x1a\n" + b"\x00" * 64)
        result = inject(source, 1, None, "; END")
        assert result is not None
        with zipfile.ZipFile(result, "r") as zf:
            assert zf.getinfo("Metadata/plate_1.png").compress_type == zipfile.ZIP_STORED


class TestStartAnchoredInjection:
    """Tests for #422 follow-up: start g-code injected at MACHINE_START_GCODE_END."""

    def test_start_lands_after_printer_startup(self, archive_dir, inject):
        """Start snippet sits immediately before MACHINE_START_GCODE_END, not at file head."""
        source = _make_test_3mf(archive_dir, _BAMBU_GCODE_TEMPLATE)
        result = inject(source, 1, "; SWAPMOD-START", None)
        assert result is not None

        with zipfile.ZipFile(result, "r") as zf:
            gcode = zf.read("Metadata/plate_1.gcode").decode("utf-8")

        # Original file head is preserved — snippet does NOT prepend.
        assert gcode.startswith("; HEADER_BLOCK_START\n")
        # Snippet sits right above the marker.
        marker_idx = gcode.index("; MACHINE_START_GCODE_END")
        snippet_idx = gcode.index("; SWAPMOD-START")
        assert snippet_idx < marker_idx
        # Nothing else between snippet and marker except the trailing newline.
        between = gcode[snippet_idx:marker_idx]
        assert between == "; SWAPMOD-START\n"
        # Printer's own startup commands still come BEFORE the snippet.
        startup_idx = gcode.index("M109 S220")
        assert startup_idx < snippet_idx

    def test_plain_snippet_without_header_or_marker_is_prepended(self, archive_dir, inject):
        """Older slicers without a header or MACHINE_START_GCODE_END still allow plain snippets."""
        source = _make_test_3mf(archive_dir, "G28\nM400\n")
        result = inject(source, 1, "; LEGACY-START", None)
        assert result is not None

        with zipfile.ZipFile(result, "r") as zf:
            gcode = zf.read("Metadata/plate_1.gcode").decode("utf-8")

        assert gcode.startswith("; LEGACY-START\n")
        assert "G28" in gcode

    def test_end_falls_back_to_eof_without_block_marker(self, archive_dir, inject):
        """Files without ; EXECUTABLE_BLOCK_END (older / non-Bambu slicers) keep the
        append-to-EOF fallback for end snippets."""
        source = _make_test_3mf(archive_dir, _BAMBU_GCODE_TEMPLATE)  # template has no EXECUTABLE_BLOCK_END
        result = inject(source, 1, None, "; SWAPMOD-END")
        assert result is not None

        with zipfile.ZipFile(result, "r") as zf:
            gcode = zf.read("Metadata/plate_1.gcode").decode("utf-8")

        assert gcode.endswith("; SWAPMOD-END\n")

    def test_end_lands_before_executable_block_end(self, archive_dir, inject):
        """With ; EXECUTABLE_BLOCK_END present, the end snippet sits INSIDE the
        executable block (just before the marker). Bambu firmware (P1S) does not
        run g-code placed after that marker, so appending to EOF would silently
        drop auto-eject / plate-clear moves."""
        gcode_src = (
            "; HEADER_BLOCK_START\n; max_z_height: 16.00\n; HEADER_BLOCK_END\n"
            "; MACHINE_START_GCODE_END\n"
            "G1 X10 Y10 Z0.2\n"
            "M104 S0 ; printer machine-end\n"
            "; EXECUTABLE_BLOCK_END\n"
        )
        source = _make_test_3mf(archive_dir, gcode_src)
        result = inject(source, 1, None, "; EJECT-SWEEP")
        assert result is not None

        with zipfile.ZipFile(result, "r") as zf:
            gcode = zf.read("Metadata/plate_1.gcode").decode("utf-8")

        snippet_idx = gcode.index("; EJECT-SWEEP")
        marker_idx = gcode.index("; EXECUTABLE_BLOCK_END")
        # Snippet is inside the block, before the end marker.
        assert snippet_idx < marker_idx
        # The printer's own machine-end still precedes our snippet.
        assert gcode.index("M104 S0 ; printer machine-end") < snippet_idx
        # Nothing executable remains after the marker.
        assert gcode[marker_idx:].strip() == "; EXECUTABLE_BLOCK_END"


class TestPlaceholderSubstitution:
    """Tests for #422 follow-up: {placeholder} substitution from 3MF header values."""

    def test_max_z_height_substituted_in_end_snippet(self, archive_dir, inject):
        """`G1 Z{max_layer_z}` resolves to the model's actual top-layer Z (DevScarabyte safety bug)."""
        source = _make_test_3mf(archive_dir, _BAMBU_GCODE_TEMPLATE)
        # Prusa-style alias: max_layer_z → max_z_height in the Bambu header
        result = inject(source, 1, None, "G1 Z{max_layer_z} F600")
        assert result is not None

        with zipfile.ZipFile(result, "r") as zf:
            gcode = zf.read("Metadata/plate_1.gcode").decode("utf-8")

        # max_z_height in the template is 16.00 — the dangerous Z1 fallback is gone.
        assert "G1 Z16.00 F600" in gcode
        assert "{max_layer_z}" not in gcode

    def test_direct_header_key_lookup(self, archive_dir, inject):
        """Snippets can reference normalised header keys directly without going through aliases."""
        source = _make_test_3mf(archive_dir, _BAMBU_GCODE_TEMPLATE)
        result = inject(source, 1, None, "; layers={total_layer_number} weight={total_filament_weight}")
        assert result is not None

        with zipfile.ZipFile(result, "r") as zf:
            gcode = zf.read("Metadata/plate_1.gcode").decode("utf-8")

        assert "; layers=80 weight=36.55" in gcode

    def test_unknown_placeholder_left_intact(self, archive_dir, inject):
        """A typo or unsupported placeholder is preserved verbatim instead of becoming empty."""
        source = _make_test_3mf(archive_dir, _BAMBU_GCODE_TEMPLATE)
        result = inject(source, 1, None, "; nope={does_not_exist}")
        assert result is not None

        with zipfile.ZipFile(result, "r") as zf:
            gcode = zf.read("Metadata/plate_1.gcode").decode("utf-8")

        assert "; nope={does_not_exist}" in gcode


class TestHeaderParser:
    """Direct tests for `_parse_3mf_gcode_header`."""

    def test_parses_bambu_header_block(self):
        header = _parse_3mf_gcode_header(_BAMBU_GCODE_TEMPLATE)
        assert header["max_z_height"] == "16.00"
        assert header["total_layer_number"] == "80"
        # Units suffix is stripped from the key.
        assert header["total_filament_length"] == "12155.34"
        assert header["total_filament_weight"] == "36.55"

    def test_ignores_lines_outside_header_block(self):
        content = "; HEADER_BLOCK_START\n; key: in\n; HEADER_BLOCK_END\n; key: out\n"
        header = _parse_3mf_gcode_header(content)
        assert header == {"key": "in"}

    def test_returns_empty_when_no_header(self):
        assert _parse_3mf_gcode_header("G28\nG1 X0\n") == {}


class TestPlaceholderHelper:
    """Direct tests for `_substitute_placeholders`."""

    def test_substitutes_known_keys(self):
        assert _substitute_placeholders("Z={a} F={b}", {"a": "10", "b": "600"}) == "Z=10 F=600"

    def test_alias_resolves_to_underlying_key(self):
        assert _substitute_placeholders("Z={max_layer_z}", {"max_z_height": "16.00"}) == "Z=16.00"

    def test_unknown_left_verbatim(self):
        assert _substitute_placeholders("{nope}", {}) == "{nope}"


class TestStartMarkerHelper:
    """Direct tests for `_inject_start_at_marker`."""

    def test_inserts_before_marker_line(self):
        content = "first\nsecond\n; MACHINE_START_GCODE_END\ntail\n"
        result = _inject_start_at_marker(content, "INJECTED")
        assert result == "first\nsecond\nINJECTED\n; MACHINE_START_GCODE_END\ntail\n"

    def test_marker_at_start_of_file(self):
        content = "; MACHINE_START_GCODE_END\nrest\n"
        result = _inject_start_at_marker(content, "INJECTED")
        assert result == "INJECTED\n; MACHINE_START_GCODE_END\nrest\n"

    def test_missing_marker_falls_back_to_prepend(self):
        content = "G28\nG1 X0\n"
        result = _inject_start_at_marker(content, "INJECTED")
        assert result == "INJECTED\nG28\nG1 X0\n"
