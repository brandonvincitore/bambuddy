import zipfile
from pathlib import Path


def write_filament_3mf(
    file_path: Path,
    *,
    plates: list[tuple[int, list[dict]]] | None = None,
    flat_filaments: list[dict] | None = None,
) -> None:
    """Build a minimal 3MF zip. Either ``plates`` (list of
    ``(plate_index, filaments)``) or ``flat_filaments`` (no plate wrapper)
    drives the slice_info.config shape."""

    def _filament_xml(filaments: list[dict]) -> str:
        return "".join(
            f'<filament id="{f["id"]}" type="{f["type"]}" color="{f["color"]}" '
            f'used_g="{f["used_g"]}" tray_info_idx="{f.get("tray_info_idx", "")}"/>'
            for f in filaments
        )

    if plates is not None:
        body = "".join(f'<plate><metadata key="index" value="{idx}"/>{_filament_xml(fs)}</plate>' for idx, fs in plates)
    else:
        body = _filament_xml(flat_filaments or [])
    config = f'<?xml version="1.0" encoding="utf-8"?><config>{body}</config>'
    with zipfile.ZipFile(file_path, "w") as zf:
        zf.writestr("Metadata/slice_info.config", config)
