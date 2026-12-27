"""Small real subprocesses exercise the queue without running the release suite."""

import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

from scripts import compute


def invoke(tmp, *args):
    return subprocess.run(
        [sys.executable, str(Path(compute.__file__).resolve()), *args],
        capture_output=True,
        env=dict(os.environ, XDG_STATE_HOME=str(tmp)),
        text=True,
        timeout=20,
    )


def test_status_propagates_failures_and_preserves_full_log(tmp_path):
    check = invoke(tmp_path, "run", sys.executable, "-c", "print('private-output');raise SystemExit(7)")
    assert check.returncode == 7, check.stderr
    record = json.loads(check.stdout.splitlines()[-1])
    assert record["exit"] == 7 and record["status"] == "failed"
    assert "private-output" not in check.stdout
    assert next(tmp_path.rglob("*.log")).read_text().strip() == "private-output"
    assert invoke(tmp_path, "status", record["id"]).returncode == 7
    assert invoke(tmp_path, "status", "../../escape").returncode == 2


def test_queued_process_waits_for_detached_owner(tmp_path):
    result = invoke(tmp_path, "--detach", "run", sys.executable, "-c", "import time; time.sleep(1)")
    assert result.returncode == 0
    manifest = next(tmp_path.rglob("*.json"))
    deadline = time.monotonic() + 8
    while json.loads(manifest.read_text())["status"] == "queued":
        assert time.monotonic() < deadline
        time.sleep(0.02)
    next_run = invoke(tmp_path, "run", sys.executable, "-c", "print(1)")
    assert next_run.returncode == 0, next_run.stderr
    assert json.loads(manifest.read_text())["status"] == "passed"
    assert json.loads(next_run.stdout.splitlines()[-1])["queue_s"] > 0


def test_batch_deduplicates_and_rejects_unknown_inputs():
    test = "frontend/src/__tests__/pages/WorkspacePrintColor.test.ts"
    assert compute.batch([test, test]).count(test.removeprefix("frontend/")) == 1
    with pytest.raises(ValueError):
        compute.batch(["frontend/package.json"])


def test_final_refuses_an_uncommitted_or_duplicate_gate(monkeypatch, tmp_path):
    import fcntl

    monkeypatch.setattr(compute, "STATE", tmp_path)
    monkeypatch.setattr(sys, "argv", ["compute.py", "final"])
    monkeypatch.setattr(compute, "revision", lambda: {"dirty": True})
    with pytest.raises(SystemExit) as dirty:
        compute.main()
    assert dirty.value.code == 2
    monkeypatch.setattr(compute, "revision", lambda: {"dirty": False, "commit": "abc"})
    with (tmp_path / "abc.lock").open("w") as owner:
        fcntl.flock(owner, fcntl.LOCK_EX)
        with pytest.raises(SystemExit) as duplicate:
            compute.main()
        assert duplicate.value.code == 2


def test_queue_rechecks_inputs_and_rejects_stale_work(monkeypatch, tmp_path):
    from types import SimpleNamespace

    monkeypatch.setattr(compute, "STATE", tmp_path)
    monkeypatch.setattr(compute, "revision", lambda: {"commit": "new"})
    result = {"input": {"commit": "old"}}
    assert compute.run_check(SimpleNamespace(), ["missing"], tmp_path / "run.json", result) == 1
    assert result["status"] == "error"


def test_typecheck_reuses_only_private_incremental_files(tmp_path, monkeypatch):
    monkeypatch.setattr(compute, "ROOT", tmp_path)
    modules = tmp_path / "frontend/node_modules"
    (modules / "typescript").mkdir(parents=True)
    (modules / "typescript/package.json").touch()
    assert compute.typecheck()[-1] == "typecheck"
    (modules / ".tmp").symlink_to(tmp_path, target_is_directory=True)
    with pytest.raises(ValueError, match="private"):
        compute.typecheck()
