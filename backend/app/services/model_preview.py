"""Local, demand-driven plate previews. The original 3MF is always read-only."""

from __future__ import annotations

import asyncio
import contextlib
import gzip
import hashlib
import json
import logging
import os
import re
import subprocess
import sys
import tempfile
import zipfile
import zlib
from collections import OrderedDict, defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Lock
from typing import Literal
from xml.etree.ElementTree import Element

from backend.app.services.plate_thumbnail import PlateSelection, load_plate_parts
from backend.app.utils.threemf_tools import MODEL_SETTINGS_PATH, read_model_settings

logger = logging.getLogger(__name__)
_MIB = 1024**2
_MAX_ARCHIVE_BYTES = 1024 * _MIB
_MAX_MODEL_BYTES = 256 * _MIB
_MAX_CONFIG_BYTES = 4 * _MIB
_MAX_PNG_BYTES = 8 * _MIB
_MAX_OUTPUT_BYTES = 6 * _MIB
_MAX_CACHE_BYTES = 64 * _MIB
_MAX_CACHE_ENTRIES = 256
_MAX_PENDING = 4
_PROJECT = "Metadata/project_settings.config"
_ROOT = "3D/3dmodel.model"
_PLATE_ENTRY = re.compile(r"Metadata/plate_([1-9]\d{0,5})\.(png|gcode|json)$")
_TOP_ENTRY = re.compile(r"Metadata/top_([1-9]\d{0,5})\.png$")
_BAD_FILE = (zipfile.BadZipFile, KeyError, ValueError, SyntaxError, zlib.error, EOFError, NotImplementedError)
# A single queue for all cache misses. The executor is lazy and only waits for
# the short-lived worker process, so no trimesh heap stays resident in the API.
_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="plate-preview")
_pending: dict[Path, asyncio.Future[bytes | None]] = {}


def _check_zip(zf: zipfile.ZipFile) -> None:
    entries = zf.infolist()
    if len(entries) > 8192 or len(set(zf.namelist())) != len(entries):
        raise ValueError("Excessive or duplicate 3MF entries")
    for member in entries:
        if member.filename in (MODEL_SETTINGS_PATH, _PROJECT) and member.file_size > _MAX_CONFIG_BYTES:
            raise ValueError("Oversized settings")
        if member.flag_bits & 1 or member.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            raise ValueError("Encrypted or unsupported 3MF")


def _metadata(elem: Element) -> dict[str, str]:
    return {m.get("key", ""): m.get("value", "") for m in elem.findall("metadata")}


def _plate_index(plate: Element) -> int:
    metadata = _metadata(plate)
    return int(metadata.get("plater_id") or metadata.get("plate_id") or "0")


def _catalog(zf: zipfile.ZipFile, settings: Element | None) -> dict[int, set[str]]:
    result: dict[int, set[str]] = defaultdict(set)
    for name in zf.namelist():
        if match := _PLATE_ENTRY.fullmatch(name):
            kinds = result[int(match[1])]
            if match[2] != "json":
                kinds.add("angle" if match[2] == "png" else "gcode")
        elif match := _TOP_ENTRY.fullmatch(name):
            result[int(match[1])].add("top")
    if settings is not None:
        for plate in settings.findall("plate"):
            index = _plate_index(plate)
            if index > 0:
                result.setdefault(index, set())
    if not result and _ROOT in zf.namelist():
        result[1] = set()  # Standard 3MF without vendor plate metadata
    return dict(result)


def _settings(zf: zipfile.ZipFile) -> Element | None:
    return read_model_settings(zf) if MODEL_SETTINGS_PATH in zf.namelist() else None


# Bound both the number of files and the data retained per file. ZIP reads
# happen outside the lock so an unrelated lookup never waits on a slow disk.
_Revision = tuple[str, int, int, int, int, int]
_catalogs: OrderedDict[_Revision, dict[int, set[str]]] = OrderedDict()
_catalog_lock = Lock()
_MAX_CATALOGS = 128


def _revision(path: Path) -> _Revision:
    stat = path.stat()
    return str(path), stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns


def peek_preview_plates(path: Path) -> dict[int, set[str]]:
    """Read the directory and small settings once per unchanged archive."""
    try:
        revision = _revision(path)
        if revision[3] > _MAX_ARCHIVE_BYTES:
            return {}
        with _catalog_lock:
            if cached := _catalogs.get(revision):
                _catalogs.move_to_end(revision)
                return {index: kinds.copy() for index, kinds in cached.items()}
        with zipfile.ZipFile(path) as zf:
            _check_zip(zf)
            try:
                plates = _catalog(zf, _settings(zf))
            except _BAD_FILE:
                return _catalog(zf, None)
        if revision != _revision(path):
            return {}
        if 0 < len(plates) <= 64:
            with _catalog_lock:
                _catalogs[revision] = {index: kinds.copy() for index, kinds in plates.items()}
                if len(_catalogs) > _MAX_CATALOGS:
                    _catalogs.popitem(last=False)
        return plates
    except (*_BAD_FILE, OSError):
        return {}


def _choose(plates: dict[int, set[str]], plate_id: int | None) -> int | None:
    if plate_id is not None:
        return plate_id if plate_id in plates else None
    # A single sliced plate can still carry PNGs of the entire project.
    choices = [i for i, kinds in plates.items() if "gcode" in kinds] or list(plates)
    return choices[0] if len(choices) == 1 else None


def _plate_image(path: Path, plate_id: int | None, view: Literal["angle", "top"]) -> bytes | None:
    try:
        if path.stat().st_size > _MAX_ARCHIVE_BYTES:
            return None
        with zipfile.ZipFile(path) as zf:
            _check_zip(zf)
            if plate_id is None:
                plate_id = _choose(_catalog(zf, _settings(zf)), None)
            if not plate_id:
                return None
            name = f"Metadata/{'top' if view == 'top' else 'plate'}_{plate_id}.png"
            if zf.getinfo(name).file_size > _MAX_PNG_BYTES:
                return None
            data = zf.read(name)
            return data if data.startswith(b"\x89PNG\r\n\x1a\n") else None
    except (*_BAD_FILE, OSError):
        return None


async def get_plate_image(path: Path, plate_id: int | None, view: Literal["angle", "top"]) -> bytes | None:
    """Return only an existing PNG of the requested plate and view."""
    return await asyncio.to_thread(_plate_image, path, plate_id, view)


def _selection(settings: Element | None, index: int, multiple: bool) -> PlateSelection | None:
    instances: set[tuple[str, int]] = set()
    seen: set[tuple[str, int]] = set()
    excluded: set[tuple[str, str]] = set()
    if settings is not None:
        for plate in settings.findall("plate"):
            current = _plate_index(plate)
            for item in plate.findall("model_instance"):
                meta = _metadata(item)
                # Different instances of the same object can sit on different
                # plates. Match build order within each object, not globally.
                key = (meta["object_id"], int(meta.get("instance_id", "0")))
                if key in seen or current < 1:
                    return None
                seen.add(key)
                if current == index:
                    instances.add(key)
        for obj in settings.findall("object"):
            for part in obj.findall("part"):
                if part.get("subtype", "normal_part") != "normal_part":
                    excluded.add((obj.get("id", ""), part.get("id", "")))
    if not instances and (multiple or seen):
        # Never draw every object as a substitute for a missing plate.
        return None
    return PlateSelection(instances or None, excluded, face_budget=80_000, max_faces=120_000)


def _colors(zf: zipfile.ZipFile, settings: Element | None) -> dict[tuple[str, str], str]:
    """Use the plate's configured object and part filaments. No per-face painting."""
    result: dict[tuple[str, str], str] = {}
    if _PROJECT not in zf.namelist():
        return result
    try:
        palette = json.loads(zf.read(_PROJECT)).get("filament_colour", [])
    except (ValueError, AttributeError):
        return result
    if not isinstance(palette, list):
        return result

    def add(obj_id: str, part_id: str, slot: str) -> None:
        if slot.isdecimal() and 1 <= int(slot) <= min(len(palette), 64):
            color = palette[int(slot) - 1]
            if isinstance(color, str) and re.fullmatch(r"#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?", color):
                result[obj_id, part_id] = color[:7]

    add("", "", "1")
    if settings is not None:
        for obj in settings.findall("object"):
            obj_id = obj.get("id", "")
            add(obj_id, "", _metadata(obj).get("extruder", ""))
            for part in obj.findall("part"):
                add(obj_id, part.get("id", ""), _metadata(part).get("extruder", ""))
    return result


def _convert(path: Path, plate_id: int | None) -> bytes | None:
    """Generate a Z-up, millimeter GLB with a single draw call per filament."""
    if path.stat().st_size > _MAX_ARCHIVE_BYTES:
        return None
    with zipfile.ZipFile(path) as zf:
        _check_zip(zf)
        models = [i for i in zf.infolist() if i.filename.lower().endswith(".model")]
        if _ROOT not in zf.namelist() or sum(i.file_size for i in models) > _MAX_MODEL_BYTES:
            return None
        settings = _settings(zf)
        plates = _catalog(zf, settings)
        index = _choose(plates, plate_id)
        if index is None or (selection := _selection(settings, index, len(plates) > 1)) is None:
            return None
        import numpy as np
        import trimesh
        from trimesh.exchange.gltf import export_glb
        from trimesh.visual.material import PBRMaterial
        from trimesh.visual.texture import TextureVisuals

        from backend.app.services.stl_thumbnail import _repair_winding

        parts = load_plate_parts(zf, trimesh, _repair_winding, selection)
        if not parts:
            return None
        colors = _colors(zf, settings)

    grouped = defaultdict(list)
    for obj_id, part_id, vertices, faces in parts:
        if not len(faces) or not np.isfinite(vertices).all():
            return None
        color = colors.get((obj_id, part_id)) or colors.get((obj_id, "")) or colors.get(("", ""), "#9babb5")
        grouped[color].append((vertices, faces))

    scene = trimesh.Scene()
    for color, meshes in grouped.items():
        all_vertices, all_faces = [], []
        offset = 0
        for vertices, faces in meshes:
            all_vertices.append(vertices)
            all_faces.append(faces + offset)
            offset += len(vertices)
        mesh = trimesh.Trimesh(vertices=np.vstack(all_vertices), faces=np.vstack(all_faces), process=False)
        rgb = np.asarray(list(bytes.fromhex(color[1:]))) / 255.0
        linear = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
        material = PBRMaterial(baseColorFactor=[*linear, 1.0], metallicFactor=0.0, roughnessFactor=0.8)
        mesh.visual = TextureVisuals(material=material)
        scene.add_geometry(mesh)
    glb = export_glb(scene, include_normals=False)
    if len(glb) > _MAX_OUTPUT_BYTES:
        return None
    return gzip.compress(glb, compresslevel=3, mtime=0)


def _worker(path: Path, plate_id: int | None) -> None:
    # Isolate native mesh operations and reclaim the entire heap on exit.
    if sys.platform == "linux":
        import resource

        os.nice(12)
        limit = 2 * 1024 * _MIB
        soft, hard = resource.getrlimit(resource.RLIMIT_AS)
        if soft == resource.RLIM_INFINITY or soft > limit:
            resource.setrlimit(resource.RLIMIT_AS, (limit, hard))
    try:
        data = _convert(path, plate_id)
    except (*_BAD_FILE, MemoryError, OverflowError, RecursionError):
        return
    if data:
        sys.stdout.buffer.write(data)


def _cache_path(path: Path, plate_id: int | None, cache_dir: Path) -> Path:
    revision = (*_revision(path), plate_id)
    key = hashlib.sha256(repr(revision).encode()).hexdigest()
    return cache_dir / f"preview-v1-{key}.glb.gz"


def _read_cache(target: Path) -> bytes | None:
    try:
        if target.stat().st_size > _MAX_OUTPUT_BYTES:
            return None
        data = target.read_bytes()  # b"" is a cached missing mesh
        return data if not data or data.startswith(b"\x1f\x8b") else None
    except FileNotFoundError:
        return None


def _store(target: Path, data: bytes) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as tmp:
            temporary = Path(tmp.name)
            tmp.write(data)
        temporary.replace(target)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    entries = [(p.stat().st_mtime_ns, p) for p in target.parent.glob("preview-v*.glb.gz")]
    size = 0
    for index, (_, p) in enumerate(sorted(entries, reverse=True)):
        size += p.stat().st_size
        if index >= _MAX_CACHE_ENTRIES or size > _MAX_CACHE_BYTES:
            p.unlink(missing_ok=True)


def _prepare(path: Path, plate_id: int | None, target: Path) -> bytes | None:
    if (cached := _read_cache(target)) is not None:
        return cached or None
    try:
        proc = subprocess.run(
            [sys.executable, "-m", "backend.app.services.model_preview", str(path), str(plate_id or 0)],
            cwd=Path(__file__).resolve().parents[3],
            env={**os.environ, "OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "1", "MKL_NUM_THREADS": "1"},
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            check=True,
            timeout=60,
        )
    except (subprocess.TimeoutExpired, subprocess.CalledProcessError) as exc:
        raise RuntimeError("Model preview worker failed") from exc
    if _cache_path(path, plate_id, target.parent) != target:
        return None  # File replaced while queued or converting.
    data = proc.stdout
    if data and not data.startswith(b"\x1f\x8b"):
        raise RuntimeError("Invalid model preview output")
    try:
        _store(target, data)
    except OSError:
        logger.warning("Unable to persist 3D preview", exc_info=True)
    return data or None


async def get_model_preview(path: Path, plate_id: int | None, cache_dir: Path) -> bytes | None:
    """Serve cached geometry immediately, coalescing concurrent builds for the same plate."""
    path = path.absolute()
    if plate_id is not None and plate_id <= 0:
        return None
    target = await asyncio.to_thread(_cache_path, path, plate_id, cache_dir)
    cached = await asyncio.to_thread(_read_cache, target)
    if cached is not None:
        return cached or None
    future = _pending.get(target)
    if future is None:
        if len(_pending) >= _MAX_PENDING:
            raise RuntimeError("Model preview queue full")
        future = asyncio.get_running_loop().run_in_executor(_executor, _prepare, path, plate_id, target)
        _pending[target] = future

        def finished(done: asyncio.Future) -> None:
            _pending.pop(target, None)
            with contextlib.suppress(asyncio.CancelledError):
                done.exception()  # Last waiter may have closed the viewer.

        future.add_done_callback(finished)
    return await asyncio.shield(future)


if __name__ == "__main__":
    _worker(Path(sys.argv[1]), int(sys.argv[2]) or None)
