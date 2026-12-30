"""On-demand model extraction, plate fidelity and worker/cache isolation."""

import asyncio
import gzip
import io
import json
import os
import threading
import zipfile
from pathlib import Path
from types import SimpleNamespace

import pytest

from backend.app.services import model_preview as preview
from backend.tests.unit.services.test_plate_thumbnail import _PIXEL_PNG, _bambu_layout_3mf, _grid

trimesh = pytest.importorskip("trimesh")


def _plate(index, *pairs):
    assignments = "".join(
        f'<model_instance><metadata key="object_id" value="{obj}"/><metadata key="instance_id" value="{instance}"/></model_instance>'
        for obj, instance in pairs
    )
    return f'<plate><metadata key="plater_id" value="{index}"/>{assignments}</plate>'


def _file(tmp_path, *, sliced=(1,), settings=None, model=None, images=()):
    path = tmp_path / "job.gcode.3mf"
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        if model:
            with zipfile.ZipFile(io.BytesIO(model)) as source:
                for name in source.namelist():
                    if name.endswith(".model"):
                        zf.writestr(name, source.read(name))
        if settings:
            zf.writestr("Metadata/model_settings.config", f"<config>{settings}</config>")
        for index in sliced:
            zf.writestr(f"Metadata/plate_{index}.gcode", "ignored")
        for name in images:
            zf.writestr(f"Metadata/{name}.png", _PIXEL_PNG)
        zf.writestr("Metadata/project_settings.config", json.dumps({"filament_colour": ["#FF0000", "#00FF00"]}))
    return path


def _scene(data):
    glb = gzip.decompress(data)
    assert glb[:4] == b"glTF"
    return trimesh.load(io.BytesIO(glb), file_type="glb", process=False, force="scene")


async def test_real_worker_exports_only_assigned_instances_and_caches(tmp_path, monkeypatch):
    # An object occurs once on plate 1 and twice on plate 2. A model filter
    # keyed by object ID alone would draw all three copies on either plate.
    model = _bambu_layout_3mf(
        [("1", _grid(1)[0])],
        extra_items="".join(f'<item objectid="100" transform="{t}"/>' for t in _grid(3)[1:]),
    )
    settings = _plate(1, (100, 0)) + _plate(2, (100, 1), (100, 2))
    path = _file(tmp_path, sliced=(1, 2), settings=settings, model=model)
    original = path.read_bytes()
    cache_dir = tmp_path / "cache"
    data = await preview.get_model_preview(path, 2, cache_dir)
    scene = _scene(data)
    assert scene.bounds.tolist() == [[15, -5, 0], [45, 5, 10]]
    assert len(next(iter(scene.geometry.values())).faces) == 24
    assert path.read_bytes() == original
    assert preview._convert(path, None) is None
    assert preview._convert(path, 3) is None
    assert _scene(preview._convert(path, 1)).bounds.tolist() == [[-5, -5, 0], [5, 5, 10]]

    monkeypatch.setattr(preview, "_prepare", lambda *_args: pytest.fail("cache hit started another job"))
    assert await preview.get_model_preview(path, 2, cache_dir) == data


def test_filaments_including_part_overrides_are_preserved(tmp_path):
    settings = _plate(1, (100, 0), (101, 0))
    settings += '<object id="100"><metadata key="extruder" value="2"/></object>'
    settings += '<object id="101"><metadata key="extruder" value="2"/><part id="1"><metadata key="extruder" value="1"/></part></object>'
    path = _file(tmp_path, settings=settings, model=_bambu_layout_3mf([("1", t) for t in _grid(2)]))
    scene = _scene(preview._convert(path, None))
    assert sorted(tuple(m.visual.material.baseColorFactor) for m in scene.geometry.values()) == [
        (0, 255, 0, 255),
        (255, 0, 0, 255),
    ]


@pytest.mark.parametrize(
    "settings",
    [
        None,
        _plate(1) + _plate(2, (100, 0)),
        _plate(1, (100, 0)) + _plate(2, (100, 0)),
        _plate(1, (100, 0), (101, 0)) + _plate(2),
    ],
)
def test_invalid_assignments_never_show_whole_build(tmp_path, settings):
    path = _file(tmp_path, sliced=(1, 2), settings=settings, model=_bambu_layout_3mf([("1", _grid(1)[0])]))
    assert preview._convert(path, 1) is None


def test_preview_finds_both_plate_id_spellings_without_gcode(tmp_path):
    settings = '<plate><metadata key="plater_id" value="1"/></plate><plate><metadata key="plate_id" value="2"/></plate>'
    path = _file(tmp_path, sliced=(), settings=settings)
    assert preview.peek_preview_plates(path) == {1: set(), 2: set()}


async def test_exact_views_and_sole_sliced_plate_among_other_images(tmp_path, monkeypatch):
    path = _file(
        tmp_path,
        sliced=(2,),
        images=("plate_1", "plate_2", "top_2", "pick_3"),
        settings=_plate(2, (100, 0)) + _plate(3),
        model=_bambu_layout_3mf([("1", _grid(1)[0])]),
    )
    assert preview._convert(path, None)
    orig = zipfile.ZipFile.read

    def metadata_only(zf, name, *args, **kwargs):
        assert not name.endswith((".model", ".gcode"))
        return orig(zf, name, *args, **kwargs)

    monkeypatch.setattr(zipfile.ZipFile, "read", metadata_only)
    assert preview.peek_preview_plates(path) == {1: {"angle"}, 2: {"angle", "top", "gcode"}, 3: set()}
    assert await preview.get_plate_image(path, None, "top") == _PIXEL_PNG
    assert await preview.get_plate_image(path, 1, "top") is None
    assert await preview.get_plate_image(path, 3, "angle") is None
    assert await preview.get_plate_image(path, 4, "top") is None


async def test_no_geometry_and_ambiguous_plate_image(tmp_path):
    path = _file(tmp_path, sliced=(1, 2), images=("plate_1",))
    assert preview._convert(path, 1) is None
    assert await preview.get_plate_image(path, None, "angle") is None
    assert await preview.get_plate_image(path, 2, "angle") is None
    assert await preview.get_plate_image(path, 1, "angle") == _PIXEL_PNG


async def test_invalid_or_excessive_members(tmp_path, monkeypatch):
    path = _file(tmp_path, model=_bambu_layout_3mf([("1", _grid(1)[0])]), images=("top_1",))
    monkeypatch.setattr(preview, "_MAX_MODEL_BYTES", 10)
    monkeypatch.setattr(preview, "_MAX_PNG_BYTES", 10)
    assert preview._convert(path, 1) is None
    assert await preview.get_plate_image(path, 1, "top") is None
    path.write_bytes(b"not a zip")
    assert await preview.get_model_preview(path, 1, tmp_path / "cache") is None
    assert preview.peek_preview_plates(path) == {}
    assert await preview.get_plate_image(path, 1, "top") is None


async def test_cache_coalesces_requests_survives_close_and_expires_on_change(tmp_path, monkeypatch):
    path = _file(tmp_path)
    cache = tmp_path / "cache"
    calls = []
    started, release = threading.Event(), threading.Event()

    def run(*args, **kwargs):
        calls.append(args)
        started.set()
        assert release.wait(5)
        return SimpleNamespace(stdout=b"")

    monkeypatch.setattr(preview.subprocess, "run", run)
    first = asyncio.create_task(preview.get_model_preview(path, 1, cache))
    assert await asyncio.to_thread(started.wait, 3)
    second = asyncio.create_task(preview.get_model_preview(path, 1, cache))
    first.cancel()
    release.set()
    with pytest.raises(asyncio.CancelledError):
        await first
    assert await second is None
    assert await preview.get_model_preview(path, 1, cache) is None
    assert len(calls) == 1  # Negative results persist too.
    os.utime(path, (1, 1))
    assert await preview.get_model_preview(path, 1, cache) is None
    assert await preview.get_model_preview(path, 2, cache) is None
    assert len(calls) == 3


def test_cache_bounds_negative_entries_and_total_bytes(tmp_path, monkeypatch):
    monkeypatch.setattr(preview, "_MAX_CACHE_ENTRIES", 2)
    monkeypatch.setattr(preview, "_MAX_CACHE_BYTES", 8)
    other = tmp_path / "unrelated"
    other.write_text("keep")
    for i in range(3):
        preview._store(tmp_path / f"preview-v1-{i}.glb.gz", b"")
    assert len(list(tmp_path.glob("*.gz"))) == 2
    for i in range(3, 6):
        preview._store(tmp_path / f"preview-v1-{i}.glb.gz", b"12345")
    assert len(list(tmp_path.glob("*.gz"))) == 1
    assert other.read_text() == "keep"


async def test_cached_previews_bypass_busy_worker_and_backlog_is_bounded(tmp_path, monkeypatch):
    path = _file(tmp_path)
    cache = tmp_path / "cache"
    cached = gzip.compress(b"example")
    preview._store(preview._cache_path(path, 1, cache), cached)
    started, release = threading.Event(), threading.Event()

    def run(*args, **kwargs):
        started.set()
        assert release.wait(5)
        return SimpleNamespace(stdout=b"")

    monkeypatch.setattr(preview.subprocess, "run", run)
    monkeypatch.setattr(preview, "_MAX_PENDING", 1)
    build = asyncio.create_task(preview.get_model_preview(path, 2, cache))
    try:
        assert await asyncio.to_thread(started.wait, 3)
        assert await preview.get_model_preview(path, 1, cache) == cached
        with pytest.raises(RuntimeError, match="queue full"):
            await preview.get_model_preview(path, 3, cache)
    finally:
        release.set()
        await build


async def test_file_replaced_during_build_is_not_served_or_cached(tmp_path, monkeypatch):
    path = _file(tmp_path)
    cache = tmp_path / "cache"

    def run(*args, **kwargs):
        path.write_bytes(b"a new revision")
        return SimpleNamespace(stdout=gzip.compress(b"outdated"))

    monkeypatch.setattr(preview.subprocess, "run", run)
    assert await preview.get_model_preview(path, 1, cache) is None
    assert not cache.exists()


def test_catalog_hit_returns_independent_sets_and_rechecks_revision(tmp_path, monkeypatch):
    path = _file(tmp_path)
    original = preview._catalog
    calls = []

    def count(*args):
        calls.append(1)
        return original(*args)

    monkeypatch.setattr(preview, "_catalog", count)
    preview.peek_preview_plates(path)[1].clear()
    assert preview.peek_preview_plates(path) == {1: {"gcode"}}
    assert len(calls) == 1
    replacement = tmp_path / "new"
    replacement.mkdir()
    stamp = path.stat().st_mtime_ns
    new = _file(replacement, sliced=(2,))
    os.utime(new, ns=(stamp, stamp))
    new.replace(path)
    assert preview.peek_preview_plates(path) == {2: {"gcode"}}
    _file(tmp_path, sliced=(3, 4))
    assert set(preview.peek_preview_plates(path)) == {3, 4}
    path.unlink()
    assert preview.peek_preview_plates(path) == {}


def test_catalog_eviction_and_retry(tmp_path, monkeypatch):
    from collections import OrderedDict

    monkeypatch.setattr(preview, "_catalogs", OrderedDict())
    monkeypatch.setattr(preview, "_MAX_CATALOGS", 1)
    path = _file(tmp_path)
    with monkeypatch.context() as stub:

        def fail(*args):
            raise OSError

        stub.setattr(preview, "_settings", fail)
        assert preview.peek_preview_plates(path) == {}
    assert preview.peek_preview_plates(path) == {1: {"gcode"}}
    other = tmp_path / "other"
    other.mkdir()
    assert preview.peek_preview_plates(_file(other))
    assert len(preview._catalogs) == 1
    assert preview._revision(path) not in preview._catalogs
