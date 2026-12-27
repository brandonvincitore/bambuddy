"""Exercise check selection and early failures without a Docker daemon or live database."""

import os
import shutil
import subprocess
from pathlib import Path

import pytest

from scripts import check_backend

ROOT = Path(__file__).resolve().parents[2]


def stub(path, body):
    path.write_text("#!/bin/sh\n" + body + "\n")
    path.chmod(0o700)


def run(directory, *command, **env):
    return subprocess.run(
        command,
        cwd=directory,
        env=dict(os.environ, PATH=f"{directory}:{os.defpath}", XDG_STATE_HOME=str(directory), **env),
        text=True,
        capture_output=True,
        timeout=10,
    )


def test_preflight_uses_disposable_database_and_warns_on_oversubscription(tmp_path, monkeypatch, capsys):
    other = tmp_path / "configured.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite+aiosqlite:///{other}")
    monkeypatch.setattr(os, "sched_getaffinity", lambda _: {0}, raising=False)
    check_backend.check(2)
    assert not other.exists()
    output = capsys.readouterr()
    assert "preflight passed" in output.out
    assert "BAMBUDDY_TEST_WORKERS" in output.err


def test_preflight_identifies_missing_dependency(monkeypatch):
    def missing_xdist(name):
        if name == "xdist":
            raise ModuleNotFoundError("xdist unavailable")

    monkeypatch.setattr(check_backend, "import_module", missing_xdist)
    with pytest.raises(SystemExit, match="Could not import xdist.*xdist unavailable"):
        check_backend.check(2)


@pytest.mark.parametrize(
    ("workers", "exit_code", "message"), [("0", 2, "positive integer"), ("2", 1, "Missing venv/bin/python3")]
)
def test_combined_run_fails_before_frontend(tmp_path, workers, exit_code, message):
    for script in ("test_all.sh", "test_backend.sh"):
        shutil.copy(ROOT / script, tmp_path)
    stub(tmp_path / "test_frontend.sh", "touch frontend-started; exit 99")
    result = run(tmp_path, "./test_all.sh", BAMBUDDY_TEST_WORKERS=workers)
    assert result.returncode == exit_code and message in result.stderr
    assert not (tmp_path / "frontend-started").exists()


def test_combined_run_preserves_all_stages_and_tested_image(tmp_path):
    shutil.copy(ROOT / "test_all.sh", tmp_path)
    for stage in ("backend", "frontend", "docker", "security"):
        stub(tmp_path / f"test_{stage}.sh", f'echo "{stage} $* $BAMBUDDY_TESTED_IMAGE_ID" >> stages')
    stub(tmp_path / "docker", 'if [ "$1 $2" = "image inspect" ]; then echo test-image; fi')
    result = run(tmp_path, "./test_all.sh", BAMBUDDY_TESTED_IMAGE_ID="")
    assert result.returncode == 0, result.stderr
    assert [line.strip() for line in (tmp_path / "stages").read_text().splitlines()] == [
        "backend --preflight",
        "frontend",
        "backend --full",
        "docker",
        "security --full test-image",
    ]


@pytest.mark.parametrize(
    ("first", "running", "expected", "calls"),
    [(0, "true", 0, 1), (1, "true", 0, 2), (2, "false", 2, 1), (127, "true", 127, 1)],
)
def test_database_retries_only_transient_failures(tmp_path, first, running, expected, calls):
    stub(tmp_path / "sleep", "exit 0")
    stub(
        tmp_path / "docker",
        """
        if [ "$1" = inspect ]; then echo "$RUNNING"; exit 0; fi
        [ "$1" = exec ] && [ "$2" = db ] && [ "$3" = pg_isready ] || exit 99
        echo probe >> calls
        if [ ! -e started ]; then touch started; exit "$FIRST"; fi
        """,
    )
    result = run(tmp_path, "sh", ROOT / "scripts/wait_for_postgres.sh", "db", FIRST=str(first), RUNNING=running)
    assert result.returncode == expected, result.stderr
    assert (tmp_path / "calls").read_text().splitlines() == ["probe"] * calls
    if running == "false":
        assert "unavailable" in result.stderr


@pytest.mark.parametrize(
    ("args", "full", "comparison"),
    [((), 1, 0), (("--compare-integration",), 1, 1), (("--integration-only",), 0, 1), (("--live-only",), 0, 0)],
)
def test_docker_integration_selection(tmp_path, args, full, comparison):
    shutil.copy(ROOT / "test_docker.sh", tmp_path)
    (tmp_path / "scripts").mkdir()
    stub(tmp_path / "scripts/build-test-image.sh", "exit 0")
    (tmp_path / "scripts/check_live_container.py").touch()
    stub(tmp_path / "git", "echo revision")
    stub(
        tmp_path / "docker",
        """
        echo "$*" >> calls
        case "$*" in
            *"inspect --format"*) echo image ;;
            *"run -d --no-deps"*|*"ps -q"*) echo container ;;
            "wait "*) echo 0 ;;
        esac
        """,
    )
    result = run(tmp_path, "./test_docker.sh", *args, BAMBUDDY_TEST_WORKERS="2")
    assert result.returncode == 0, result.stderr
    calls = (tmp_path / "calls").read_text()
    assert calls.count("run -d --no-deps backend-test") == full
    assert calls.count("pytest backend/tests/integration/") == comparison
    assert calls.count("exec -T integration python -") == 1
