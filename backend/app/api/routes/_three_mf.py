"""3MF metadata used by the archive and library routes."""

import json
import logging
import re
import zipfile
from collections.abc import Awaitable, Callable, Iterator
from pathlib import Path
from xml.etree.ElementTree import Element as XmlElement

import defusedxml.ElementTree as ET
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.config import settings
from backend.app.services.filament_requirements import annotate_rack_groups
from backend.app.utils.mixed_filaments import (
    extract_mixed_filaments_from_3mf,
    has_layer_height_profile,
    mark_used_through_mixes,
)
from backend.app.utils.threemf_tools import (
    expand_to_project_slots,
    extract_nozzle_mapping_from_3mf,
    extract_project_filaments_from_3mf,
    read_model_settings,
    slice_filament_is_used,
)

_PLATE_PREFIX = "Metadata/plate_"
_PLATE_JSON = re.compile(r"^Metadata/plate_(\d+)\.json$")
_PLATE_PNG = re.compile(r"^Metadata/plate_(\d+)\.png$")


def discover_plates(namelist: list[str]) -> tuple[list[int], list[str]]:
    gcode_files = [name for name in namelist if name.startswith(_PLATE_PREFIX) and name.endswith(".gcode")]
    if gcode_files:
        indices = []
        for name in gcode_files:
            try:
                indices.append(int(name[len(_PLATE_PREFIX) : -len(".gcode")]))
            except ValueError:
                continue
        return sorted(indices), gcode_files

    # Unsliced projects can have only plate JSON and/or PNG previews.
    fallback_indices: set[int] = set()
    for name in namelist:
        match = None
        if name.endswith(".json"):
            match = _PLATE_JSON.match(name)
        elif name.endswith(".png"):
            match = _PLATE_PNG.match(name)
        if match:
            try:
                fallback_indices.add(int(match.group(1)))
            except ValueError:
                continue
    return sorted(fallback_indices), gcode_files


def read_plate_objects(
    zf: zipfile.ZipFile, namelist: list[str]
) -> tuple[dict[int, str], dict[int, list[str]], dict[str, str]]:
    # Plate names are stored with plater_id and plater_name keys
    plate_names: dict[int, str] = {}
    plate_object_ids: dict[int, list[str]] = {}
    object_names_by_id: dict[str, str] = {}
    if "Metadata/model_settings.config" in namelist:
        try:
            model_root = read_model_settings(zf)
            # Build object ID -> name map
            for obj_elem in model_root.findall(".//object"):
                obj_id = obj_elem.get("id")
                if not obj_id:
                    continue
                name_meta = obj_elem.find("metadata[@key='name']")
                obj_name = name_meta.get("value") if name_meta is not None else None
                if obj_name:
                    object_names_by_id[obj_id] = obj_name

            for plate_elem in model_root.findall(".//plate"):
                plater_id = None
                plater_name = None
                for meta in plate_elem.findall("metadata"):
                    key = meta.get("key")
                    value = meta.get("value")
                    if key == "plater_id" and value:
                        try:
                            plater_id = int(value)
                        except ValueError:
                            pass  # Skip plate with non-numeric plater_id
                    elif key == "plater_name" and value:
                        plater_name = value.strip()
                if plater_id is not None and plater_name:
                    plate_names[plater_id] = plater_name

                if plater_id is not None:
                    for instance_elem in plate_elem.findall("model_instance"):
                        for inst_meta in instance_elem.findall("metadata"):
                            if inst_meta.get("key") == "object_id":
                                obj_id = inst_meta.get("value")
                                if not obj_id:
                                    continue
                                plate_object_ids.setdefault(plater_id, [])
                                if obj_id not in plate_object_ids[plater_id]:
                                    plate_object_ids[plater_id].append(obj_id)
        except Exception:
            pass  # model_settings.config parsing is optional
    return plate_names, plate_object_ids, object_names_by_id


def _used_filaments(elements: list[XmlElement]) -> Iterator[dict]:
    for elem in elements:
        try:
            used_grams = float(elem.get("used_g", "0"))
        except (ValueError, TypeError):
            used_grams = 0

        filament_id = elem.get("id")
        if not filament_id or not slice_filament_is_used(elem, used_grams):
            continue

        used_meters = elem.get("used_m", "0")
        yield {
            "slot_id": int(filament_id),
            "type": elem.get("type", ""),
            "color": elem.get("color", ""),
            # Names the slicer's assigned product line (GFA01, ...).
            "tray_info_idx": elem.get("tray_info_idx", ""),
            "used_grams": round(used_grams, 1),
            "used_meters": float(used_meters) if used_meters else 0,
        }


def read_slice_plate_metadata(zf: zipfile.ZipFile, namelist: list[str], plate_names: dict[int, str]) -> dict[int, dict]:
    plate_metadata: dict[int, dict] = {}
    if "Metadata/slice_info.config" in namelist:
        content = zf.read("Metadata/slice_info.config").decode()
        root = ET.fromstring(content)

        for plate_elem in root.findall(".//plate"):
            plate_info: dict = {
                "prediction": None,
                "weight": None,
                "name": None,
                "objects": [],
                "bed_type": None,
            }

            # Get plate index from metadata
            plate_index = None
            for meta in plate_elem.findall("metadata"):
                key = meta.get("key")
                value = meta.get("value")
                if key == "index" and value:
                    try:
                        plate_index = int(value)
                    except ValueError:
                        pass  # Skip plate with non-numeric index
                elif key == "prediction" and value:
                    try:
                        plate_info["prediction"] = int(value)
                    except ValueError:
                        pass  # Skip non-numeric print time prediction
                elif key == "weight" and value:
                    try:
                        plate_info["weight"] = float(value)
                    except ValueError:
                        pass  # Skip non-numeric filament weight
                elif key == "curr_bed_type" and value:
                    # Per-plate bed type so the PrintModal can show the
                    # right plate alongside each option (#1281).
                    plate_info["bed_type"] = value.strip()

            plate_info["filaments"] = sorted(
                _used_filaments(plate_elem.findall("filament")), key=lambda f: f["slot_id"]
            )

            # Collect all object names on this plate
            for obj_elem in plate_elem.findall("object"):
                obj_name = obj_elem.get("name")
                if obj_name and obj_name not in plate_info["objects"]:
                    plate_info["objects"].append(obj_name)

            # Set plate name: prefer custom name from model_settings.config,
            # fall back to first object name if no custom name was set
            if plate_index is not None:
                plate_info["name"] = plate_names.get(plate_index)
                if not plate_info["name"] and plate_info["objects"]:
                    plate_info["name"] = plate_info["objects"][0]
                plate_metadata[plate_index] = plate_info
    return plate_metadata


def read_plate_json_objects(zf: zipfile.ZipFile, namelist: list[str]) -> dict[int, list[str]]:
    plate_json_objects: dict[int, list[str]] = {}
    for name in namelist:
        match = _PLATE_JSON.match(name)
        if not match:
            continue
        try:
            plate_index = int(match.group(1))
        except ValueError:
            continue
        try:
            payload = json.loads(zf.read(name).decode())
            bbox_objects = payload.get("bbox_objects", [])
            names: list[str] = []
            for obj in bbox_objects:
                obj_name = obj.get("name") if isinstance(obj, dict) else None
                if obj_name and obj_name not in names:
                    names.append(obj_name)
            if names:
                plate_json_objects[plate_index] = names
        except Exception:
            continue
    return plate_json_objects


async def try_preview_slice_filaments(
    db: AsyncSession,
    *,
    kind: str,
    source_id: int,
    plate_id: int,
    file_path: Path,
    request_id: str | None = None,
) -> list[dict] | None:
    """Run a preview slice via the user's configured sidecar so the filament
    list endpoint can return real per-plate filaments for unsliced project
    files. Returns ``None`` on any failure — the caller falls back to the
    painted-face heuristic. ``request_id`` flows through to the sidecar
    for live progress on the SliceModal's inline spinner + toast.
    """
    from backend.app.api.routes.settings import get_setting
    from backend.app.services.slice_preview import get_preview_filaments
    from backend.app.services.slicer_api import get_stall_timeout_seconds

    preferred = (await get_setting(db, "preferred_slicer")) or "bambu_studio"
    if preferred == "orcaslicer":
        configured = await get_setting(db, "orcaslicer_api_url")
        api_url = (configured or settings.slicer_api_url).strip()
    elif preferred == "bambu_studio":
        configured = await get_setting(db, "bambu_studio_api_url")
        api_url = (configured or settings.bambu_studio_api_url).strip()
    else:
        return None
    if not api_url:
        return None

    try:
        file_bytes = file_path.read_bytes()
    except OSError:
        return None
    return await get_preview_filaments(
        kind=kind,
        source_id=source_id,
        plate_id=plate_id,
        file_bytes=file_bytes,
        file_name=file_path.name,
        api_url=api_url,
        request_id=request_id,
        timeout_seconds=await get_stall_timeout_seconds(db),
    )


def _filaments_for_plate(root: XmlElement, plate_id: int | None, missing_index: str) -> list[XmlElement]:
    if plate_id is None:
        return root.findall(".//filament")
    for plate in root.findall(".//plate"):
        index = plate.find("metadata[@key='index']")
        if index is None:
            continue
        try:
            if int(index.get("value", missing_index)) == plate_id:
                return plate.findall("filament")
        except ValueError:
            continue
    return []


async def read_filament_requirements(
    db: AsyncSession,
    *,
    kind: str,
    source_id: int,
    plate_id: int | None,
    file_path: Path,
    request_id: str | None,
    full_slots: bool,
    preview_slice: Callable[..., Awaitable[list[dict] | None]],
    logger: logging.Logger,
) -> tuple[list[dict], list[dict], bool]:
    # A value-less index historically matches plate 0 only for archives.
    missing_index = "0" if kind == "archive" else ""
    log_source = "archive" if kind == "archive" else "library file"
    filaments = []
    # Mixed slots are listed apart: they are printed from the filaments
    # above and never mapped to a tray (#3901).
    mixed_filaments: list[dict] = []
    variable_layer_height = False

    try:
        with zipfile.ZipFile(file_path, "r") as zf:
            mixed_filaments = extract_mixed_filaments_from_3mf(zf, plate_id=plate_id)
            variable_layer_height = has_layer_height_profile(zf)

            if "Metadata/slice_info.config" in zf.namelist():
                root = ET.fromstring(zf.read("Metadata/slice_info.config").decode())
                elements = _filaments_for_plate(root, plate_id, missing_index)
                # The slice modal uses this flag to enable each consumed slot.
                # Extending from an iterator retains entries read before an error.
                filaments.extend({**f, "used_in_plate": True} for f in _used_filaments(elements))

            # Re-slicing a source that already carries slice_info (#2712).
            # The slice modal's list is positional. A source using only slot 4
            # must still present four slots or the pick lands on slot 1. The print path keeps the
            # used-only list it depends on.
            if full_slots and filaments:
                filaments = expand_to_project_slots(zf, filaments)

            # Unsliced projects require the full config slot list with a
            # used_in_plate flag derived from the preview slice; the
            # CLI needs every slot pre-filled to avoid silent default
            # substitution.
            if not filaments:
                project_filaments = extract_project_filaments_from_3mf(zf)
                used_slot_ids: set[int] = set()
                if project_filaments and plate_id is not None:
                    # The slots the slice job keeps when the file names them:
                    # it copies the lowest of these over every other slot, so
                    # the modal must offer exactly these. A preview slice on
                    # the file's own settings can disagree, and then the slot
                    # the job printed with was the one the modal greyed out
                    # (#3797). The preview only answers files that don't say.
                    from backend.app.services.slicer_3mf_convert import plate_used_slots

                    used_slot_ids = plate_used_slots(file_path.read_bytes(), plate_id) or set()
                    if not used_slot_ids:
                        preview = await preview_slice(
                            db,
                            kind=kind,
                            source_id=source_id,
                            plate_id=plate_id,
                            file_path=file_path,
                            request_id=request_id,
                        )
                        if preview is not None:
                            used_slot_ids = {f["slot_id"] for f in preview}
                # A plate that prints a mix uses its physical components too (#3919).
                mixed_filaments = mark_used_through_mixes(zf, project_filaments, used_slot_ids, mixed_filaments)
                filaments = project_filaments

            filaments.sort(key=lambda x: x["slot_id"])

            # Enrich with nozzle mapping for dual-nozzle printers
            nozzle_mapping = extract_nozzle_mapping_from_3mf(zf, plate_id=plate_id)
            if nozzle_mapping:
                for filament in filaments:
                    filament["nozzle_id"] = nozzle_mapping.get(filament["slot_id"])

            # Nozzle-rack machines (#1784): the print dialog offers a rack
            # position per filament group, which needs the group table as well
            # as the carriage above.
            annotate_rack_groups(filaments, file_path, plate_id)

    except Exception as e:
        logger.warning("Failed to parse filament requirements from %s %s: %s", log_source, source_id, e)
    return filaments, mixed_filaments, variable_layer_height
