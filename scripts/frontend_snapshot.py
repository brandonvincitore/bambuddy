#!/usr/bin/env python3
"""Build a verified, local preview of the committed frontend once per exact input."""

import argparse
import fcntl
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CACHE = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache") / "bambuddy" / "frontend-v1"
MANIFESTS = ("package.json", "package-lock.json", ".npmrc")


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT, text=True).strip()


def key(*values):
    return hashlib.sha256(json.dumps(values, sort_keys=True).encode()).hexdigest()


def inventory(root):
    result = {}
    for path in root.rglob("*"):
        if path.is_symlink():
            raise ValueError("Unexpected linked output")
        if path.is_file():
            with path.open("rb") as file:
                result[str(path.relative_to(root))] = hashlib.file_digest(file, "sha256").hexdigest()
    if "index.html" not in result or not any(k.startswith("assets/") and k.endswith(".js") for k in result):
        raise ValueError("Incomplete preview")
    return result


def clone_modules(source, destination):
    if destination.exists() or destination.is_symlink():
        raise SystemExit(f"Existing installation left intact at {destination}")
    if sys.platform.startswith("linux"):
        subprocess.run(["cp", "-a", "--reflink=auto", str(source), str(destination)], check=True)
    else:
        shutil.copytree(source, destination, symlinks=True)


def dependencies(tree, runtime, env):
    install = CACHE / ("deps-" + key(runtime, *(git("rev-parse", f"{tree}:{name}") for name in MANIFESTS)))
    if not install.exists():
        with tempfile.TemporaryDirectory(dir=CACHE) as tmp:
            source = Path(tmp)
            for name in MANIFESTS:
                (source / name).write_bytes(subprocess.check_output(["git", "show", f"{tree}:{name}"], cwd=ROOT))
            subprocess.run(
                ["npm", "ci", "--prefer-offline", "--no-audit", "--no-fund", "--include=dev"],
                cwd=source,
                env=env,
                check=True,
                stdout=sys.stderr,
            )
            (source / "node_modules").rename(install)
    return install


def build(tree, runtime, env, flags):
    artifact = CACHE / ("build-" + key(tree, runtime, flags))
    if artifact.exists():
        expected = json.loads((artifact / "inventory.json").read_text())
        if expected != inventory(artifact / "static"):
            raise ValueError(f"Preview integrity check failed at {artifact}")
        print("Reusing verified preview", file=sys.stderr)
        return artifact / "static"

    modules = dependencies(tree, runtime, env)
    with tempfile.TemporaryDirectory(dir=CACHE) as tmp:
        source = Path(tmp) / "frontend"
        source.mkdir()
        # Snapshot tracked inputs, never local .env files or a live checkout.
        with subprocess.Popen(["git", "archive", tree], cwd=ROOT, stdout=subprocess.PIPE) as archive:
            subprocess.run(["tar", "-xf", "-", "-C", str(source)], stdin=archive.stdout, check=True)
            if archive.wait():
                raise RuntimeError("Could not export frontend")
        clone_modules(modules, source / "node_modules")
        staging = Path(tmp) / "result"
        output = staging / "static"
        staging.mkdir()
        subprocess.run(
            ["node", "node_modules/vite/bin/vite.js", "build", "--outDir", str(output)],
            cwd=source,
            env={**env, **flags, "NODE_ENV": "production"},
            check=True,
            stdout=sys.stderr,
        )
        subprocess.run(
            ["node", "scripts/check-browser-baseline.mjs", str(output / "assets")],
            cwd=source,
            env=env,
            check=True,
            stdout=sys.stderr,
        )
        (staging / "inventory.json").write_text(json.dumps(inventory(output), sort_keys=True))
        for file in output.rglob("*"):
            if file.is_file():
                file.chmod(0o444)
        staging.rename(artifact)
    return artifact / "static"


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--install", action="store_true", help="Seed a new checkout's absent node_modules only")
    cli.add_argument("--expect-commit", help="Require this full commit ID and pin the exported tree to it")
    args = cli.parse_args()
    commit = git("rev-parse", "HEAD")
    if args.expect_commit and args.expect_commit != commit:
        cli.error("The requested commit differs from HEAD")
    tree = git("rev-parse", f"{commit}:frontend")
    scope = ["frontend/" + n for n in MANIFESTS] if args.install else ["frontend"]
    if git("status", "--porcelain", "--", *scope):
        cli.error("Uncommitted inputs. Use an ordinary scratch build or commit the changes first")
    flags = {k: v for k, v in os.environ.items() if k.startswith("VITE_")}
    env = {name: os.environ[name] for name in ("PATH", "HOME", "TMPDIR") if name in os.environ}
    env.update({"NPM_CONFIG_USERCONFIG": os.devnull, "NPM_CONFIG_GLOBALCONFIG": os.devnull + ".npmrc"})
    runtime = [
        platform.system(),
        platform.machine(),
        platform.libc_ver(),
        *(subprocess.check_output([exe, "--version"], env=env, text=True).strip() for exe in ("node", "npm")),
    ]
    CACHE.mkdir(mode=0o700, parents=True, exist_ok=True)
    if CACHE.stat().st_mode & 0o077:
        cli.error("Use a private cache directory")
    with (CACHE / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if args.install:
            destination = ROOT / "frontend/node_modules"
            if destination.exists() or destination.is_symlink():
                cli.error("Existing installation left intact")
            with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
                copy = Path(tmp) / "node_modules"
                clone_modules(dependencies(tree, runtime, env), copy)
                copy.rename(destination)
            print(destination)
        else:
            print(build(tree, runtime, env, flags))


if __name__ == "__main__":
    main()
