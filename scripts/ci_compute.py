"""Small CI helpers. Only a known docs-only PR may take the shorter path."""

import json
import math
import re
import subprocess
import sys
from pathlib import Path


def docs_only(paths):
    return bool(paths) and all(re.fullmatch(rb"docs/(?:[\w-]+/)*[\w.-]+\.md", path) for path in paths)


def docs_merge(base, head):
    try:
        parents = subprocess.check_output(["git", "rev-parse", "HEAD^1", "HEAD^2"]).decode().splitlines()
        if parents != [base, head]:
            return False
        # A rename from code into docs must still report the code deletion.
        diff = subprocess.check_output(["git", "diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD", "--"])
        return docs_only(diff.rstrip(b"\x00").split(b"\x00"))
    except (OSError, subprocess.CalledProcessError):
        return False


def combine(directory):
    combined = {}
    totals = []
    for shard in range(1, 5):
        data = json.loads((directory / f"shard-{shard}.json").read_text())
        if not isinstance(data, dict) or not data or combined.keys() & data.keys():
            raise ValueError(f"Empty, invalid or overlapping shard {shard}")
        for node, duration in data.items():
            if "::" not in node or node.startswith(("backend/", "tests/", "/")):
                raise ValueError("Unexpected pytest root")
            if type(duration) not in (int, float) or not math.isfinite(duration) or duration < 0:
                raise ValueError("Invalid duration")
        combined.update(data)
        totals.append(round(sum(data.values()), 1))
    print(f"{len(combined)} test IDs, summed seconds by shard {totals}", file=sys.stderr)
    return combined


if __name__ == "__main__":
    if sys.argv[1] == "docs":
        print(f"docs_only={str(docs_merge(*sys.argv[2:])).lower()}")
    elif sys.argv[1] == "merge":
        data = combine(Path(sys.argv[2]))
        Path(sys.argv[3]).write_text(json.dumps(data, sort_keys=True, indent=4))
    else:
        raise SystemExit("Expected docs or merge")
