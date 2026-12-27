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


def run_check(args, command, path, info):
    queued = time.monotonic()
    log = path.with_suffix(".log")
    with log.open("xb") as output, (STATE / "heavy.lock").open("a") as lock:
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
            peak = 0
            # A surviving child keeps the slot if the supervisor is interrupted.
            with subprocess.Popen(
                command,
                cwd=ROOT,
                stdin=subprocess.DEVNULL,
                stdout=output,
                stderr=subprocess.STDOUT,
                env=env,
                pass_fds=(lock.fileno(),),
            ) as child:
                info["pid"] = child.pid
                snapshot(path, info)
                while child.poll() is None:
                    try:
                        root = psutil.Process(child.pid)
                        peak = max(peak, sum(proc.memory_info().rss for proc in [root, *root.children(recursive=True)]))
                    except (psutil.NoSuchProcess, psutil.AccessDenied):
                        pass
                    time.sleep(0.25)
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
            if args.action == "final" and revision() != info["input"]:
                info.update(status="changed", exit=1)
        except (OSError, RuntimeError, subprocess.CalledProcessError) as exc:
            output.write(f"{type(exc).__name__}: check could not run or checkout changed\n".encode())
            info.update(status="error", exit=1)
        except KeyboardInterrupt:
            info.update(status="interrupted", exit=130)
        finally:
            snapshot(path, info)
    return info["exit"]


def typecheck():
    """Keep TypeScript's existing incremental files local to one checkout."""
    frontend = ROOT / "frontend"
    modules = frontend / "node_modules"
    cache = modules / ".tmp"
    if not (modules / "typescript/package.json").is_file():
        raise ValueError("Install frontend dependencies first")
    if modules.is_symlink() or cache.is_symlink() or any(p.is_symlink() for p in cache.glob("*.tsbuildinfo")):
        raise ValueError("Use a private frontend installation and incremental cache for this checkout")
    return ["npm", "--prefix", "frontend", "run", "typecheck"]


def batch(paths, workers=2):
    files = []
    base = (ROOT / "frontend").resolve()
    for name in dict.fromkeys(paths):
        path = (ROOT / name).resolve()
        if (
            not path.is_relative_to(base / "src")
            or not path.is_file()
            or not re.search(r"\.(test|spec)\.[jt]sx?$", path.name)
        ):
            raise ValueError(f"Expected a frontend test path relative to the repo root: {name}")
        files.append(str(path.relative_to(base)))
    return ["npm", "--prefix", "frontend", "test", "--", "--run", f"--maxWorkers={workers}", *dict.fromkeys(files)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", choices=["hit", "miss", "unknown"], default="unknown")
    parser.add_argument("--detach", action="store_true")
    parser.add_argument("--workers", type=int, default=2)
    parser.add_argument("--reason", choices=["initial", "repro", "fix", "capacity"], default="initial")
    parser.add_argument("action", choices=["run", "frontend", "types", "final", "status", "capacity"])
    parser.add_argument("items", nargs=argparse.REMAINDER)
    args = parser.parse_args()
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
        info = json.loads(path.read_text())
        print(json.dumps(info, indent=2))
        print("Log", path.with_suffix(".log"))
        return info.get("exit", 2)
    if args.workers < 1:
        parser.error("Workers must be positive")
    command = args.items
    if args.action == "types":
        if command:
            parser.error("The types check takes no extra arguments")
        try:
            command = typecheck()
        except ValueError as exc:
            parser.error(str(exc))
    if args.action == "frontend" and command:
        try:
            command = batch(command, args.workers)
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
    }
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
    print("Run", path.stem, "log", path.with_suffix(".log"), flush=True)
    snapshot(path, info)
    if args.detach:
        if os.fork():
            return 0
        os.setsid()
        signal.signal(signal.SIGHUP, signal.SIG_IGN)
        with Path(os.devnull).open("r+b") as null:
            for fd in (0, 1, 2):
                os.dup2(null.fileno(), fd)
    result = run_check(args, command, path, info)
    print(json.dumps(info))
    return result


if __name__ == "__main__":
    raise SystemExit(main())
