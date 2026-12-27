import json

import pytest

from scripts.ci_compute import combine, docs_only


def test_docs_allowlist():
    assert docs_only([b"docs/workshop.md", b"docs/authentication/entra-id.md"])
    for path in (
        b"backend/main.py",
        b"docs/example.sh",
        b".github/workflows/ci.yml",
        b"docs/doc.md\nscript",
        b"README.md",
    ):
        assert not docs_only([b"docs/notes.md", path])
    assert not docs_only([])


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


def test_only_trust_a_matching_merge_and_fail_closed(monkeypatch):
    import subprocess

    from scripts.ci_compute import docs_merge

    def git(args):
        if args[1] == "rev-parse":
            return b"base\nhead\n"
        assert "--no-renames" in args and "-z" in args
        return b"docs/workshop.md\x00"

    monkeypatch.setattr(subprocess, "check_output", git)
    assert docs_merge("base", "head")
    assert not docs_merge("other", "head")

    def unavailable(args):
        raise subprocess.CalledProcessError(1, args)

    monkeypatch.setattr(subprocess, "check_output", unavailable)
    assert not docs_merge("base", "head")
