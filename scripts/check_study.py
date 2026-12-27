"""Verify a study harness's local preflight receipt before requesting participants."""

import argparse
import json
import subprocess
from pathlib import Path

from PIL import Image


def validate(receipt, revision, required, directory):
    if receipt.get("revision") != revision:
        raise ValueError("The served revision does not match the checkout")
    if receipt.get("simulated") is not True:
        raise ValueError("Expected a simulated fixture")
    before = receipt.get("initial_state")
    if not before or before != receipt.get("reset_state"):
        raise ValueError("Reset did not reproduce the starting fixture")
    actions = receipt.get("actions", {})
    if not required or not isinstance(actions, dict) or any(actions.get(name) is not True for name in required):
        raise ValueError("Required interaction missing or unsuccessful")
    capture = (directory / receipt["capture"]).resolve()
    if not capture.is_relative_to(directory.resolve()):
        raise ValueError("Capture outside the receipt directory")
    with Image.open(capture) as image:
        if list(image.size) != receipt.get("viewport_px"):
            raise ValueError("Capture dimensions differ from the expected device pixels")
        if image.mode == "RGBA" and image.getchannel("A").getbbox() is None:
            raise ValueError("Transparent capture")
        if all(lo == hi for lo, hi in image.convert("RGB").getextrema()):
            raise ValueError("Blank capture")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt", type=Path)
    parser.add_argument("--require", action="append", required=True, help="Required interaction name. Repeat as needed")
    args = parser.parse_args()
    rev = subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=Path(__file__).resolve().parents[1], text=True
    ).strip()
    try:
        validate(json.loads(args.receipt.read_text()), rev, args.require, args.receipt.parent)
    except (OSError, ValueError, KeyError, TypeError) as exc:
        parser.error(str(exc))
    print(f"Preflight passed on {rev}")
