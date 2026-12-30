"""Balance backend test files before pytest collection and merge timing records."""

import json
import math
import os
import sys
from collections import Counter
from pathlib import Path
from statistics import median


def split_files(root: Path, count: int) -> list[list[Path]]:
    # Match backend/tests/pytest.ini (pytest's default python_files patterns).
    # Discover from the checkout so new files run even without timing records.
    files = sorted(set(root.rglob("test_*.py")) | set(root.rglob("*_test.py")))
    if not 1 <= count <= len(files):
        raise ValueError("Each shard needs at least one test file")

    weights = Counter()
    for node, duration in json.loads((root / ".test_durations").read_text()).items():
        weights[root / node.split("::", 1)[0]] += duration
    fallback = median([weights[path] for path in files if weights[path] > 0] or [1])

    # Assign the longest files first. Sorted paths break ties identically on
    # the runner and in Docker, independent of directory enumeration order.
    shards = [[] for _ in range(count)]
    totals = [0.0] * count
    for path in sorted(files, key=lambda path: weights[path] or fallback, reverse=True):
        index = min(range(count), key=totals.__getitem__)
        shards[index].append(path)
        totals[index] += weights[path] or fallback
    return [sorted(shard) for shard in shards]


def combine(directory: Path, count: int):
    combined = {}
    totals = []
    if count < 1 or len(list(directory.glob("shard-*.json"))) != count:
        raise ValueError(f"Expected {count} shard files")
    for shard in range(1, count + 1):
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
    if sys.argv[1] == "test":
        root, shard, count = Path(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
        if not 1 <= shard <= count:
            raise SystemExit("Invalid shard number")
        files = split_files(root, count)[shard - 1]
        # Keep node IDs relative to tests/ even for a shard in one subdirectory.
        os.execv(sys.executable, [sys.executable, "-m", "pytest", "-c", root / "pytest.ini", *sys.argv[5:], *files])
    elif sys.argv[1] == "merge":
        data = combine(Path(sys.argv[2]), int(sys.argv[4]))
        Path(sys.argv[3]).write_text(json.dumps(data, sort_keys=True, indent=4))
    else:
        raise SystemExit("Expected test or merge")
