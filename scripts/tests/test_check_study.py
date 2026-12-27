import hashlib
import json
import sys
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from PIL import Image

from scripts import check_study, workspace_study
from scripts.check_study import validate


def test_preflight_checks_reset_actions_and_capture(tmp_path):
    receipt = {
        "revision": "rev",
        "simulated": True,
        "initial_state": "fixture",
        "reset_state": "fixture",
        "actions": {"open": True},
        "viewport_px": [4, 4],
        "capture": "page.png",
    }
    image = Image.new("RGB", (4, 4))
    image.save(tmp_path / "page.png")
    with pytest.raises(ValueError, match="Blank"):
        validate(receipt, "rev", ["open"], tmp_path)
    image.putpixel((0, 0), (255, 255, 255))
    image.save(tmp_path / "page.png")
    validate(receipt, "rev", ["open"], tmp_path)
    for change in (
        {"revision": "old"},
        {"reset_state": "dirty"},
        {"simulated": False},
        {"viewport_px": [9, 9]},
        {"actions": {"open": False}},
        {"capture": "../other.png"},
    ):
        with pytest.raises(ValueError):
            validate({**receipt, **change}, "rev", ["open"], tmp_path)


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    monkeypatch.setattr(check_study, "checkout", lambda *, clean: "rev")
    monkeypatch.setattr(workspace_study, "PROFILES", {"desktop": (12, 8, 1), "phone": (4, 9, 2)})
    profiles = {}
    for profile, (width, height, scale) in workspace_study.PROFILES.items():
        states = {}
        for name, (style, opened) in workspace_study.STATES.items():
            path = tmp_path / f"{profile}-{name}.png"
            image = Image.new("RGB", (width * scale, height * scale))
            image.putpixel((1, 1), (255, 0, 0))
            image.save(path)
            states[name] = {
                "style": style,
                "stored": style,
                "dialog": opened,
                "panels": ["Filament"],
                "overflow": False,
                "viewport_px": list(image.size),
                "capture": path.name,
                "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            }
        profiles[profile] = {
            "revision": "rev",
            "actions": dict.fromkeys(workspace_study.ACTIONS, True),
            "initial_state": workspace_study.state_digest(states["home"]),
            "reset_state": workspace_study.state_digest(states["reset"]),
            "states": states,
        }
    return {"scenario": "workspace-style", "revision": "rev", "simulated": True, "profiles": profiles}


def test_saved_pass_gates_one_coordinator_and_propagates_result(workspace, tmp_path):
    receipt = tmp_path / "receipt.json"
    receipt.write_text(json.dumps(workspace))
    marker = tmp_path / "launched"
    command = [
        sys.executable,
        "-c",
        "import os,sys; open(sys.argv[1], 'a').write(os.environ['BAMBUDDY_STUDY_RECEIPT']); sys.exit(7)",
        str(marker),
    ]
    assert check_study.main(["--workspace", str(receipt), "--launch", *command]) == 7
    assert marker.read_text() == str(receipt)


@pytest.mark.parametrize(
    "fault",
    ["revision", "profile", "simulated", "reset", "action", "style", "viewport", "capture", "digest", "overflow"],
)
def test_invalid_workspace_never_launches(workspace, tmp_path, monkeypatch, fault):
    phone = workspace["profiles"]["phone"]
    states = phone["states"]
    if fault == "revision":
        phone["revision"] = "old"
    elif fault == "profile":
        del workspace["profiles"]["desktop"]
    elif fault == "simulated":
        workspace["simulated"] = False
    elif fault == "reset":
        phone["reset_state"] = "stale"
    elif fault == "action":
        del phone["actions"]["dismiss"]
    elif fault == "style":
        states["persisted"]["stored"] = "focus"
    elif fault == "viewport":
        states["customize"]["viewport_px"] = [4, 9]
    elif fault == "capture":
        (tmp_path / states["home"]["capture"]).write_bytes(b"edited")
    elif fault == "digest":
        states["reset"]["panels"] = []
    elif fault == "overflow":
        states["customize"]["overflow"] = True
    receipt = tmp_path / "receipt.json"
    receipt.write_text(json.dumps(workspace))
    coordinator = Mock()
    monkeypatch.setattr(check_study.subprocess, "run", coordinator)
    with pytest.raises(SystemExit) as error:
        check_study.main(["--workspace", str(receipt), "--launch", "coordinator"])
    assert error.value.code == 2
    coordinator.assert_not_called()


def test_revision_change_between_validation_and_launch_blocks_cohort(workspace, tmp_path, monkeypatch):
    receipt = tmp_path / "receipt.json"
    receipt.write_text(json.dumps(workspace))
    revisions = iter(["rev", "new"])
    monkeypatch.setattr(check_study, "checkout", lambda *, clean: next(revisions))
    coordinator = Mock()
    monkeypatch.setattr(check_study.subprocess, "run", coordinator)
    with pytest.raises(SystemExit):
        check_study.main([str(receipt), "--launch", "coordinator"])
    coordinator.assert_not_called()


@pytest.mark.parametrize(
    ("method", "url"),
    [
        ("POST", "https://bambuddy.test/api/v1/printers/1/print"),
        ("GET", "https://outside.test/api/v1/printers/"),
        ("GET", "https://bambuddy.test/../private"),
        ("GET", "https://bambuddy.test/api/v1/unknown"),
    ],
)
def test_workspace_fixture_rejects_unexpected_network_requests(method, url, tmp_path):
    root = tmp_path / "static"
    root.mkdir()
    (tmp_path / "private").write_text("fixture")
    route = Mock(request=SimpleNamespace(url=url, method=method))
    errors = []
    workspace_study.serve(route, root, "rev", errors)
    assert errors
    route.abort.assert_called_once()
    route.fulfill.assert_not_called()
    route.continue_.assert_not_called()
