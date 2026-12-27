import pytest
from PIL import Image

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
