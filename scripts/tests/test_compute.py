"""Small real subprocesses exercise the queue without running the release suite."""

import fcntl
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
    missing = invoke(tmp_path, "--json", "status", "a" * 32)
    assert missing.returncode == 2 and "Unknown run" in missing.stderr


def test_missing_program_reports_the_failed_prerequisite(tmp_path):
    command = str(tmp_path / "missing-program")
    result = invoke(tmp_path, "--json", "run", command)
    record = json.loads(result.stdout)
    assert result.returncode == record["exit"] == 1 and record["status"] == "error"
    assert command in Path(record["log"]).read_text()


def test_summary_finds_first_failure_and_keeps_long_output_local(tmp_path):
    result = invoke(
        tmp_path,
        "--summary",
        "run",
        sys.executable,
        "-c",
        r"print('setup ' * 100000); print('\x1b[31mFAILED example\x1b[0m'); print('detail'); "
        "print('b' * 100000); print('FAILED later'); raise SystemExit(7)",
    )
    record = json.loads(result.stdout)
    assert result.returncode == record["exit"] == 7
    assert record["first_error_line"] == 2
    assert record["excerpt"] == ["FAILED example", "detail", "b" * 240 + "…"]
    assert record["commit"] and record["wall_s"] > 0
    assert len(result.stdout) < 1400
    log = Path(record["log"])
    assert log.stat().st_size > 700000 and log.read_text().endswith("FAILED later\n")
    assert json.loads(invoke(tmp_path, "--summary", "status", record["id"]).stdout) == record
    full = invoke(tmp_path, "--json", "status", record["id"])
    assert "FAILED example" not in full.stdout
    log.unlink()
    missing = invoke(tmp_path, "--summary", "status", record["id"])
    assert missing.returncode == 7 and "log_error" in json.loads(missing.stdout)


def test_summary_limits_success_and_distinguishes_incomplete_and_unknown_failures(tmp_path):
    log = tmp_path / "log"
    log.write_bytes(b"internal details\n42 passed in 1s\nother details\n")
    assert compute.log_excerpt(log, False) == {"first_error_line": None, "excerpt": ["42 passed in 1s"]}
    log.write_bytes(b"header\n1\n2\n\xff\n")
    assert compute.log_excerpt(log, True) == {"first_error_line": None, "excerpt": ["1", "2", "�"]}
    pending = {"status": "running", "input": {"commit": "rev", "dirty": False}, "log": str(log)}
    assert "excerpt" not in compute.summary(pending)
    assert "exit" not in compute.summary(pending)


def test_detached_status_and_bounded_join_keep_the_original_exit_code(tmp_path):
    gate = tmp_path / "gate"
    with gate.open("w") as lock:
        # Hold the job in a known state without relying on process startup time.
        fcntl.flock(lock, fcntl.LOCK_EX)
        job = invoke(
            tmp_path,
            "--json",
            "--detach",
            "--timeout",
            "12",
            "run",
            sys.executable,
            "-c",
            "import sys,fcntl; f=open(sys.argv[1]); fcntl.flock(f,fcntl.LOCK_SH); print('finished'); sys.exit(7)",
            str(gate),
        )
        assert job.returncode == 0, job.stderr
        queued = json.loads(job.stdout)
        assert queued["status"] == "queued" and "exit" not in queued
        run_id = queued["id"]
        for options in ([], ["--wait", "1"]):
            pending = invoke(tmp_path, "--json", *options, "status", run_id)
            assert pending.returncode == 2
            record = json.loads(pending.stdout)
            assert record["status"] in ("queued", "running") and "exit" not in record
    result = invoke(tmp_path, "--json", "--wait", "8", "status", run_id)
    done = json.loads(result.stdout)
    assert result.returncode == done["exit"] == 7
    assert done["status"] == "failed"
    assert Path(done["log"]).read_text().strip() == "finished"


def test_deadline_stops_the_process_group_and_releases_the_queue(tmp_path):
    job = invoke(
        tmp_path,
        "--json",
        "--timeout",
        "1",
        "run",
        sys.executable,
        "-c",
        "import signal, subprocess, sys; signal.signal(signal.SIGTERM, signal.SIG_IGN); "
        "p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)']); "
        "print(p.pid,flush=True); p.wait()",
    )
    record = json.loads(job.stdout)
    assert record["status"] == "timed_out"
    assert record["exit"] == job.returncode == 124
    pid = int(Path(record["log"]).read_text().splitlines()[0])
    assert not compute.psutil.pid_exists(pid) or compute.psutil.Process(pid).status() == compute.psutil.STATUS_ZOMBIE
    assert invoke(tmp_path, "--json", "status", record["id"]).returncode == 124
    assert invoke(tmp_path, "run", sys.executable, "-c", "pass").returncode == 0


@pytest.mark.parametrize(
    "args", [("--wait", "0", "status"), ("--wait", "1", "run"), ("--timeout", "-1", "run"), ("--timeout", "1", "final")]
)
def test_deadlines_are_opt_in_and_scoped(tmp_path, args):
    assert invoke(tmp_path, *args).returncode == 2
    assert not list(tmp_path.rglob("*.json"))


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
    with pytest.raises(ValueError):
        compute.batch([])


def test_related_and_lint_select_only_requested_sources(monkeypatch, tmp_path):
    monkeypatch.setattr(compute, "ROOT", tmp_path)
    frontend = tmp_path / "frontend"
    src = frontend / "src"
    src.mkdir(parents=True)
    name = "frontend/src/view.tsx"
    (tmp_path / name).touch()
    eslint = frontend / "node_modules/eslint"
    eslint.mkdir(parents=True)
    (eslint / "package.json").touch()
    with pytest.raises(ValueError):
        compute.batch([name])
    assert compute.batch([name, name], workers=3, related=True)[-4:] == [
        "related",
        "--run",
        "--maxWorkers=3",
        "src/view.tsx",
    ]
    command = compute.lint([name, name])
    assert command.count("src/view.tsx") == 1 and "." not in command
    (tmp_path / "outside.ts").touch()
    (src / "linked.ts").symlink_to(tmp_path / "outside.ts")
    for paths in ([], ["frontend/src/linked.ts"], ["frontend/src/missing.ts"], ["../outside.ts"]):
        with pytest.raises(ValueError):
            compute.lint(paths)
    (frontend / "node_modules/.cache").symlink_to(tmp_path, target_is_directory=True)
    with pytest.raises(ValueError, match="private"):
        compute.lint([name])


def test_final_refuses_an_uncommitted_or_duplicate_gate(monkeypatch, tmp_path):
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
    with (tmp_path / "run.log").open("xb") as log:
        assert compute.run_check(SimpleNamespace(), ["missing"], tmp_path / "run.json", result, log) == 1
    assert "Checkout changed while queued" in (tmp_path / "run.log").read_text()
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
