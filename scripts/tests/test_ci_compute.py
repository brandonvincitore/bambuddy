import json

import pytest

from scripts.ci_compute import combine


def test_duration_refresh_requires_four_complete_nonoverlapping_files(tmp_path):
    for i in range(1, 4):
        (tmp_path / f"shard-{i}.json").write_text(json.dumps({f"unit/test_x.py::test_{i}": i}))
    with pytest.raises(FileNotFoundError):
        combine(tmp_path)
    last = tmp_path / "shard-4.json"
    for data in (
        {},
        {"unit/test_x.py::test_1": 4},
        {"tests/unit/test_x.py::test_4": 1},
        {"unit/test_x.py::test_4": -1},
        {"unit/test_x.py::test_4": float("nan")},
    ):
        last.write_text(json.dumps(data))
        with pytest.raises(ValueError):
            combine(tmp_path)
    last.write_text(json.dumps({"integration/test_y.py::test_y": 1.5}))
    assert len(combine(tmp_path)) == 4
