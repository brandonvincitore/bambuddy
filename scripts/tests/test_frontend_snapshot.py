import json

import pytest

from scripts import frontend_snapshot as snap


def test_preview_identity_separates_source_runtime_and_build_flags():
    baseline = snap.key("a", ["node22"], {})
    assert baseline != snap.key("b", ["node22"], {})
    assert baseline != snap.key("a", ["node24"], {})
    assert baseline != snap.key("a", ["node22"], {"VITE_BAMBUDDY_WORKSHOP": "1"})


def test_reuse_checks_all_outputs_before_returning(tmp_path, monkeypatch):
    monkeypatch.setattr(snap, "CACHE", tmp_path)
    artifact = tmp_path / ("build-" + snap.key("tree", [], {}))
    target = artifact / "static"
    (target / "assets").mkdir(parents=True)
    (target / "index.html").write_text("index")
    asset = target / "assets/index.js"
    asset.write_text("1")
    (artifact / "inventory.json").write_text(json.dumps(snap.inventory(target)))
    assert snap.build("tree", [], {}, {}) == target
    asset.write_text("2")
    with pytest.raises(ValueError, match="integrity"):
        snap.build("tree", [], {}, {})
    asset.unlink()
    with pytest.raises(ValueError, match="Incomplete"):
        snap.build("tree", [], {}, {})
    asset.symlink_to(target / "index.html")
    with pytest.raises(ValueError, match="linked"):
        snap.build("tree", [], {}, {})


def test_install_is_private_and_never_replaces_existing_modules(tmp_path):
    source = tmp_path / "seed"
    source.mkdir()
    (source / "file").write_text("seed")
    destination = tmp_path / "checkout"
    snap.clone_modules(source, destination)
    (destination / "file").write_text("local")
    assert (source / "file").read_text() == "seed"
    with pytest.raises(SystemExit, match="left intact"):
        snap.clone_modules(source, destination)
    assert (destination / "file").read_text() == "local"
