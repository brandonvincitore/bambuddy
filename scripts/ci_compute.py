"""Merge complete timing records from the CI test matrix."""

import json
import math
import sys
from pathlib import Path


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
    if sys.argv[1] == "merge":
        data = combine(Path(sys.argv[2]))
        Path(sys.argv[3]).write_text(json.dumps(data, sort_keys=True, indent=4))
    else:
        raise SystemExit("Expected merge")
