#!/usr/bin/env python3
"""Queue heavy checks across this user's checkouts on a POSIX host."""

import argparse
import fcntl
import hashlib
import json
import os
import platform
import re
import resource
import shutil
import signal
import subprocess
import time
import uuid
from collections import deque
from contextlib import suppress
from pathlib import Path

import psutil

ROOT = Path(__file__).resolve().parents[1]
STATE = Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local/state") / "bambuddy" / "checks"


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT, text=True).strip()


def revision():
    # Dirty runs are diagnostic only. Hash the working diff without storing
    # its contents in the run metadata.
    with subprocess.Popen(
        ["git", "diff", "--no-ext-diff", "--binary", "HEAD"], cwd=ROOT, stdout=subprocess.PIPE
    ) as process:
        digest = hashlib.file_digest(process.stdout, "sha256").hexdigest()
        if process.wait():
            raise RuntimeError("Could not identify working changes")
    return {
        "diff": digest,
        "commit": git("rev-parse", "HEAD"),
        "tree": git("rev-parse", "HEAD^{tree}"),
        "dirty": bool(git("status", "--porcelain", "--untracked-files=normal")),
    }


def capacity():
    print(
        json.dumps(
            {
                **revision(),
                "node": subprocess.check_output(["node", "-v"], text=True).strip() if shutil.which("node") else None,
                "python": platform.python_version(),
                "cpu_count": os.cpu_count(),
                "available_mib": psutil.virtual_memory().available // 2**20,
                "free_disk_mib": shutil.disk_usage(ROOT).free // 2**20,
                "load": os.getloadavg(),
                "locks": {
                    name: git("rev-parse", "HEAD:" + name)
                    for name in ("frontend/package-lock.json", "requirements.lock")
                },
            },
            indent=2,
        )
    )


def pressure():
    totals = {}
    for name in ("cpu", "memory", "io"):
        try:
            line = Path(f"/proc/pressure/{name}").read_text().splitlines()[0]
            totals[name] = int(line.split("total=")[1])
        except (OSError, IndexError, ValueError):
            pass
    return totals


def snapshot(path, data):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(data, sort_keys=True) + "\n")
    temp.replace(path)


ANSI = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
FAILURE = re.compile(
    r"^(?:FAIL(?:ED)?\b|fatal:|error\b|E\s{2,}|× |Traceback |Command exceeded |Checkout changed )"
    r"|\b\w*(?:Error|Exception):|: error TS\d+|:\d+:\d+: [A-Z]+\d{3}\b",
    re.I,
)
RESULT = re.compile(r"\b\d+ (?:passed|failed|skipped)\b|^Receipt |^All checks passed")


def log_excerpt(log, failed):
    """Read bounded lines without copying a large log into the manifest or stdout."""
    recent = deque(maxlen=3)
    first = None
    with log.open("rb") as stream:
        number = 0
        while chunk := stream.readline(4096):
            number += 1
            line = ANSI.sub("", chunk.decode(errors="replace")).strip()
            truncated = len(line) > 240 or len(chunk) == 4096 and not chunk.endswith(b"\n")
            while len(chunk) == 4096 and not chunk.endswith(b"\n"):
                chunk = stream.readline(4096)
            if not line:
                continue
            line = line[:240] + ("…" if truncated else "")
            if failed and first is None and FAILURE.search(line):
                first = number
                recent.clear()
            if failed or RESULT.search(line):
                recent.append(line)
            if first is not None and len(recent) == recent.maxlen:
                break
    return {"first_error_line": first, "excerpt": list(recent)}


def summary(info):
    """Opt-in handoff. Keep raw output private for ordinary status requests."""
    fields = ("id", "kind", "status", "exit", "queue_s", "wall_s", "log")
    result = {key: info[key] for key in fields if key in info}
    result.update(commit=info["input"]["commit"], dirty=info["input"]["dirty"])
    if "exit" in info:
        try:
            result.update(log_excerpt(Path(info["log"]), info["exit"] != 0))
        except OSError as exc:
            result["log_error"] = str(exc)
    return result


def wait_for_result(log, seconds):
    """Wait on this run's completion, without claiming the shared job slot."""

    def expired(_signum, _frame):
        raise TimeoutError

    with log.open("rb") as stream:
        previous = signal.signal(signal.SIGALRM, expired)
        try:
            signal.alarm(seconds)
            with suppress(TimeoutError):
                fcntl.flock(stream, fcntl.LOCK_SH)
        finally:
            signal.alarm(0)
            signal.signal(signal.SIGALRM, previous)


def monitor(child, timeout):
    """Sample resources and enforce an optional deadline on the private process group."""
    deadline = time.monotonic() + timeout if timeout else None
    peak = 0
    try:
        while child.poll() is None:
            with suppress(psutil.NoSuchProcess, psutil.AccessDenied):
                root = psutil.Process(child.pid)
                peak = max(peak, sum(proc.memory_info().rss for proc in [root, *root.children(recursive=True)]))
            delay = 0.25
            if deadline is not None:
                delay = min(delay, deadline - time.monotonic())
                if delay <= 0:
                    return peak, True
            with suppress(subprocess.TimeoutExpired):
                child.wait(timeout=delay)
        return peak, False
    finally:
        if timeout and child.returncode is None:
            # Keep the leader unreaped during the grace period so its group ID
            # cannot be recycled. A shell can exit before its subprocesses.
            with suppress(ProcessLookupError):
                os.killpg(child.pid, signal.SIGTERM)
                time.sleep(1)
                os.killpg(child.pid, signal.SIGKILL)
            child.wait()


def run_check(args, command, path, info, output):
    queued = time.monotonic()
    with (STATE / "heavy.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX)
            started = time.monotonic()
            info["queue_s"] = round(started - queued, 3)
            if revision() != info["input"]:
                raise RuntimeError("Checkout changed while queued")
            info["status"] = "running"
            snapshot(path, info)
            env = dict(
                os.environ,
                BAMBUDDY_TEST_WORKERS=str(args.workers),
                BAMBUDDY_VITEST_WORKERS=str(args.workers),
                MKL_NUM_THREADS="1",
                OPENBLAS_NUM_THREADS="1",
                OMP_NUM_THREADS="1",
            )
            before = pressure()
            cpu = resource.getrusage(resource.RUSAGE_CHILDREN)
            # A surviving child keeps the slot if the supervisor is interrupted.
            with subprocess.Popen(
                command,
                cwd=ROOT,
                stdin=subprocess.DEVNULL,
                stdout=output,
                stderr=subprocess.STDOUT,
                env=env,
                pass_fds=(lock.fileno(),),
                start_new_session=bool(args.timeout),
            ) as child:
                info["pid"] = child.pid
                snapshot(path, info)
                peak, timed_out = monitor(child, args.timeout)
            after = pressure()
            used = resource.getrusage(resource.RUSAGE_CHILDREN)
            info.update(
                wall_s=round(time.monotonic() - started, 3),
                cpu_s=round(used.ru_utime + used.ru_stime - cpu.ru_utime - cpu.ru_stime, 3),
                peak_tree_rss_mib=round(peak / 2**20, 1),
                host_pressure_us={k: after[k] - v for k, v in before.items() if k in after},
                exit=child.returncode,
                status="passed" if child.returncode == 0 else "failed",
            )
            if timed_out:
                output.write(f"Command exceeded {args.timeout} second deadline\n".encode())
                info.update(status="timed_out", exit=124)
            if args.action == "final" and revision() != info["input"]:
                info.update(status="changed", exit=1)
        except (OSError, RuntimeError, subprocess.CalledProcessError) as exc:
            output.write(f"{type(exc).__name__}: {exc}\n".encode())
            info.update(status="error", exit=1)
        except KeyboardInterrupt:
            info.update(status="interrupted", exit=130)
        finally:
            output.flush()
            snapshot(path, info)
            fcntl.flock(output, fcntl.LOCK_UN)
    return info["exit"]


def private_cache(package, *directories):
    """Keep writable tool caches local to the checkout, including their parents."""
    cache = ROOT / "frontend"
    for part in ("node_modules", *directories):
        cache /= part
        if cache.is_symlink():
            raise ValueError("Use a private frontend installation and cache for this checkout")
    if not (ROOT / "frontend/node_modules" / package / "package.json").is_file():
        raise ValueError("Install frontend dependencies first (python scripts/frontend_snapshot.py --install)")
    if cache.is_dir() and any(p.is_symlink() for p in cache.iterdir()):
        raise ValueError("Use a private cache for this checkout")


def typecheck():
    private_cache("typescript", ".tmp")
    return ["npm", "--prefix", "frontend", "run", "typecheck"]


def frontend_files(paths, *, tests_only=False):
    files = []
    base = (ROOT / "frontend").resolve()
    for name in dict.fromkeys(paths):
        path = (ROOT / name).resolve()
        if not path.is_relative_to(base / "src") or not path.is_file() or not re.search(r"\.[cm]?[jt]sx?$", path.name):
            raise ValueError(f"Expected a file in frontend/src: {name}")
        if tests_only and not re.search(r"\.(test|spec)\.[cm]?[jt]sx?$", path.name):
            raise ValueError(f"Expected a frontend test file: {name}")
        files.append(str(path.relative_to(base)))
    if not files:
        raise ValueError("Specify frontend source or test files relative to the repo root")
    return list(dict.fromkeys(files))


def batch(paths, workers=2, *, related=False):
    files = frontend_files(paths, tests_only=not related)
    mode = ["related"] if related else []
    return ["npm", "--prefix", "frontend", "test", "--", *mode, "--run", f"--maxWorkers={workers}", *files]


def lint(paths):
    files = frontend_files(paths)
    private_cache("eslint", ".cache", "eslint")
    return ["npm", "--prefix", "frontend", "run", "lint", "--", "--concurrency", "off", *files]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", choices=["hit", "miss", "unknown"], default="unknown")
    parser.add_argument("--detach", action="store_true")
    parser.add_argument("--json", action="store_true", help="Emit one JSON record including the log path")
    parser.add_argument("--summary", action="store_true", help="Emit compact JSON with up to three lines of log text")
    parser.add_argument("--timeout", type=int, metavar="SECONDS", help="Limit execution time of a run command")
    parser.add_argument(
        "--wait", type=int, metavar="SECONDS", help="Wait up to this long for status, without cancelling"
    )
    parser.add_argument("--workers", type=int, default=2)
    parser.add_argument("--reason", choices=["initial", "repro", "fix", "capacity"], default="initial")
    parser.add_argument(
        "action", choices=["run", "frontend", "related", "lint", "types", "final", "status", "capacity"]
    )
    parser.add_argument("items", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    if args.summary:
        if args.action == "capacity":
            parser.error("--summary requires a check or status")
        args.json = True

    def report(info):
        pretty = args.action == "status" and not args.json
        print(json.dumps(summary(info) if args.summary else info, indent=2 if pretty else None))

    if args.wait is not None and (args.action != "status" or args.wait <= 0):
        parser.error("--wait requires status and a positive number of seconds")
    if args.timeout is not None and (args.action != "run" or args.timeout <= 0):
        parser.error("--timeout requires run and a positive number of seconds")
    if args.action == "capacity":
        capacity()
        return 0
    STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
    if STATE.stat().st_mode & 0o077:
        parser.error(f"Run data must be private to the current user. Check permissions on {STATE}")
    if args.action == "status":
        if len(args.items) != 1 or not re.fullmatch("[a-f0-9]{32}", args.items[0]):
            parser.error("Supply the run ID")
        path = STATE / (args.items[0] + ".json")
        try:
            info = json.loads(path.read_text())
            if args.wait and "exit" not in info:
                wait_for_result(path.with_suffix(".log"), args.wait)
                info = json.loads(path.read_text())
        except FileNotFoundError:
            parser.error(f"Unknown run or missing log for {path.stem}")
        info["log"] = str(path.with_suffix(".log"))
        report(info)
        if not args.json:
            print("Log", info["log"])
        return info.get("exit", 2)
    if args.workers < 1:
        parser.error("Workers must be positive")
    command = args.items
    try:
        if args.action == "types":
            if command:
                parser.error("The types check takes no extra arguments")
            command = typecheck()
        elif args.action in ("frontend", "related"):
            command = batch(command, args.workers, related=args.action == "related")
            private_cache("vitest", ".vite")
        elif args.action == "lint":
            command = lint(command)
    except ValueError as exc:
        parser.error(str(exc))
    inputs = revision()
    if args.action == "final":
        if inputs["dirty"] or command:
            parser.error("Final runs take a clean integrated checkout and no command arguments")
        command = ["./test_all.sh"]
    if not command:
        parser.error("Specify a command or test files")
    path = STATE / (uuid.uuid4().hex + ".json")
    info = {
        "id": path.stem,
        "input": inputs,
        "kind": args.action,
        "workers": args.workers,
        "reason": args.reason,
        "cache": args.cache,
        "host": hashlib.sha256(platform.node().encode()).hexdigest()[:12],
        "status": "queued",
        "submitted": int(time.time()),
        "log": str(path.with_suffix(".log")),
    }
    if args.timeout:
        info["timeout_s"] = args.timeout
    if args.action == "final":
        # Keep this descriptor open in the supervisor until the run ends.
        # A second submitter should follow the original run, never claim a pass.
        owner = (STATE / (inputs["commit"] + ".lock")).open("a+")
        try:
            fcntl.flock(owner, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            owner.seek(0)
            parser.error(f"Final verification already queued or running. Check status {owner.read().strip()}")
        owner.truncate(0)
        owner.write(path.stem)
        owner.flush()
    with path.with_suffix(".log").open("xb") as output:
        # Lock before publishing the queued state, including across fork.
        fcntl.flock(output, fcntl.LOCK_EX)
        snapshot(path, info)
        if not args.json:
            print("Run", path.stem, "log", info["log"], flush=True)
        if args.detach:
            if os.fork():
                if args.json:
                    report(info)
                return 0
            os.setsid()
            signal.signal(signal.SIGHUP, signal.SIG_IGN)
            with Path(os.devnull).open("r+b") as null:
                for fd in (0, 1, 2):
                    os.dup2(null.fileno(), fd)
        result = run_check(args, command, path, info, output)
    report(info)
    return result


if __name__ == "__main__":
    raise SystemExit(main())
