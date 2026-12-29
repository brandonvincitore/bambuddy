import json

import pytest

from scripts.ci_compute import combine, split_files


def test_split_balances_whole_files_and_includes_untimed_tests(tmp_path):
    # Deliberately create files in a different order from the timing records.
    for name in ("unit/new_test.py", "test_medium.py", "test_big.py", "test_small.py", "conftest.py"):
        path = tmp_path / name
        path.parent.mkdir(exist_ok=True)
        path.touch()
    timings = {
        "test_big.py::test_a": 7,
        "test_big.py::test_b": 5,
        "test_medium.py::test_c": 5,
        "test_small.py::test_d": 2,
        "test_deleted.py::test_e": 999,
    }
    (tmp_path / ".test_durations").write_text(json.dumps(timings))
    assert split_files(tmp_path, 2) == [
        [tmp_path / "test_big.py"],
        [tmp_path / "test_medium.py", tmp_path / "test_small.py", tmp_path / "unit/new_test.py"],
    ]


def test_split_breaks_ties_by_path_and_never_returns_empty_shards(tmp_path):
    (tmp_path / ".test_durations").write_text("{}")
    for name in ("test_c.py", "test_b.py", "test_a.py"):
        (tmp_path / name).touch()
    assert split_files(tmp_path, 2) == [
        [tmp_path / "test_a.py", tmp_path / "test_c.py"],
        [tmp_path / "test_b.py"],
    ]
    for count in (0, 4):
        with pytest.raises(ValueError):
            split_files(tmp_path, count)


@pytest.mark.parametrize("count", [4, 6])
def test_duration_refresh_requires_complete_nonoverlapping_files(tmp_path, count):
    for i in range(1, count):
        (tmp_path / f"shard-{i}.json").write_text(json.dumps({f"unit/test_x.py::test_{i}": i}))
    with pytest.raises(ValueError, match="shard files"):
        combine(tmp_path, count)
    last = tmp_path / f"shard-{count}.json"
    for data in (
        {},
        {"unit/test_x.py::test_1": 4},
        {"tests/unit/test_x.py::test_4": 1},
        {"unit/test_x.py::test_4": -1},
        {"unit/test_x.py::test_4": float("nan")},
    ):
        last.write_text(json.dumps(data))
        with pytest.raises(ValueError):
            combine(tmp_path, count)
    last.write_text(json.dumps({"integration/test_y.py::test_y": 1.5}))
    assert len(combine(tmp_path, count)) == count
    (tmp_path / "shard-99.json").write_text("{}")
    with pytest.raises(ValueError, match="shard files"):
        combine(tmp_path, count)
