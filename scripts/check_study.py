"""Verify a study harness's local preflight receipt before requesting participants."""

import argparse
import hashlib
import json
import os
import subprocess
import tempfile
from pathlib import Path

from PIL import Image

if __package__:
    from . import workspace_study
else:
    import workspace_study

ROOT = Path(__file__).resolve().parents[1]


def check_actions(receipt, revision, required):
    if not isinstance(receipt, dict) or receipt.get("revision") != revision:
        raise ValueError("The served revision does not match the checkout")
    before = receipt.get("initial_state")
    if not isinstance(before, str) or not before or before != receipt.get("reset_state"):
        raise ValueError("Reset did not reproduce the starting fixture")
    actions = receipt.get("actions")
    if not required or not isinstance(actions, dict) or any(actions.get(name) is not True for name in required):
        raise ValueError("Required interaction missing or unsuccessful")


def check_capture(receipt, directory, expected=None):
    capture = (directory / receipt["capture"]).resolve()
    if not capture.is_relative_to(directory.resolve()):
        raise ValueError("Capture outside the receipt directory")
    if expected is not None:
        if receipt.get("viewport_px") != expected:
            raise ValueError("Wrong device dimensions")
        with capture.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != receipt.get("sha256"):
                raise ValueError(f"Capture changed since preflight: {capture.name}")
    with Image.open(capture) as image:
        if list(image.size) != receipt.get("viewport_px"):
            raise ValueError("Capture dimensions differ from the expected device pixels")
        if image.mode == "RGBA" and image.getchannel("A").getbbox() is None:
            raise ValueError("Transparent capture")
        if all(lo == hi for lo, hi in image.convert("RGB").getextrema()):
            raise ValueError("Blank capture")


def validate(receipt, revision, required, directory, *, workspace=False):
    if not isinstance(receipt, dict) or receipt.get("revision") != revision:
        raise ValueError("The served revision does not match the checkout")
    if receipt.get("simulated") is not True:
        raise ValueError("Expected a simulated fixture")
    if not workspace and receipt.get("scenario") != "workspace-style":
        check_actions(receipt, revision, required)
        check_capture(receipt, directory)
        return
    if receipt.get("scenario") != "workspace-style":
        raise ValueError("Expected a workspace style receipt")
    for profile, (width, height, scale) in workspace_study.PROFILES.items():
        result = receipt["profiles"][profile]
        check_actions(result, revision, [*workspace_study.ACTIONS, *required])
        states = result["states"]
        for name, (style, opened) in workspace_study.STATES.items():
            state = states[name]
            if (
                state["style"] != style
                or state["stored"] != style
                or state["dialog"] is not opened
                or state["overflow"] is not False
                or state["capture"] != f"{profile}-{name}.png"
            ):
                raise ValueError(f"Invalid {profile} workspace state at {name}")
            check_capture(state, directory, [width * scale, height * scale])
        if (
            workspace_study.state_digest(states["home"]) != result["initial_state"]
            or workspace_study.state_digest(states["reset"]) != result["reset_state"]
        ):
            raise ValueError(f"Recorded {profile} state does not match its digest")


def checkout(*, clean):
    if clean and subprocess.check_output(["git", "status", "--porcelain"], cwd=ROOT):
        raise ValueError("Use a clean checkout for a browser pass or cohort launch")
    return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt", type=Path, nargs="?", help="Existing local receipt to check")
    parser.add_argument("--workspace", action="store_true", help="Run the workspace pass or verify its saved receipt")
    parser.add_argument("--require", action="append", default=[], help="Required interaction name. Repeat as needed")
    parser.add_argument(
        "--launch", nargs=argparse.REMAINDER, help="Run this coordinator and its arguments after validation"
    )
    args = parser.parse_args(argv)
    if not args.receipt and not args.workspace:
        parser.error("Supply a receipt or run --workspace")
    if args.launch is not None and not args.launch:
        parser.error("Supply the coordinator command after --launch")
    try:
        path = args.receipt
        revision = checkout(clean=not path or bool(args.launch))
        if path:
            path = path.resolve()
            receipt = json.loads(path.read_text())
        else:
            state = Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local/state") / "bambuddy/studies"
            state.mkdir(mode=0o700, parents=True, exist_ok=True)
            path = Path(tempfile.mkdtemp(dir=state, prefix="workspace-")) / "receipt.json"
            receipt = workspace_study.run(path.parent, revision)
        validate(receipt, revision, args.require, path.parent, workspace=args.workspace)
        if (not args.receipt or args.launch) and checkout(clean=True) != revision:
            raise ValueError("Checkout changed during preflight")
        if not args.receipt:
            path.write_text(json.dumps(receipt, indent=2) + "\n")
        print(f"Preflight passed on {revision}\nReceipt {path}", flush=True)
        if args.launch:
            # Only the caller supplies the command. Never execute instructions in a receipt.
            env = dict(os.environ, BAMBUDDY_STUDY_RECEIPT=str(path))
            return subprocess.run(args.launch, cwd=ROOT, env=env).returncode
    except (OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError) as exc:
        parser.error(str(exc))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
