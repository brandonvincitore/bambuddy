# Running checks across worktrees

Use the backend Python environment (Python 3.11+, psutil and Pillow) on a POSIX
host. Run these commands from the repository root. The queue is optional and
cooperates across checkouts under one OS account with a common local state
directory. It does not throttle unrelated processes.

## While editing

- Gather affected files and their callers. Pass related Vitest files together.
  The runner validates and deduplicates paths and forwards the worker limit.
  Leave file isolation enabled.
- Use one writable dependency installation per checkout. Run npm ci after a
  lockfile or runtime change. Keep TypeScript's incremental files, Vite's
  working files and ESLint's cache in that installation between edits.
  The types command rejects symlinks to shared incremental state.
- Use the queue for expensive jobs. Run small independent probes directly.
  Start with two workers when sharing a host. Compare throughput, queue
  time and memory pressure before raising this limit.

```sh
python scripts/compute.py frontend frontend/src/__tests__/pages/WorkspacePrintColor.test.ts frontend/src/__tests__/pages/WorkspaceReadings.test.ts
python scripts/compute.py types
python scripts/compute.py --workers 2 --detach run ./test_backend.sh
python scripts/compute.py status RUN_ID
```

The runner prints an ID and a local log path. Follow that log with
`tail -f`. Closing this observer leaves a detached job running. Submission
of a detached job only confirms it was queued. Check the final status.
A missing exit code is inconclusive. If a host or supervisor died, verify
the saved PID and any Docker job before retrying. Retain evidence through
review and remove old logs after it. Logs can contain sensitive test data.

Docker runs print a unique Compose project and private run directory. Use
`docker compose -p PROJECT -f docker-compose.test.yml ps -a` or
`docker logs -f CONTAINER_ID` to reconnect while a suite is running.
The suite logs, container IDs, checkout revision and exit statuses live
under `${XDG_STATE_HOME:-$HOME/.local/state}/bambuddy/docker`. Cleanup is
limited to that project. The integration service has no fixed host port.

## Failure and handoff

Save the first failure, exact selection, flags and revision. Reproduce the
single test, repeat its file, then restore the original concurrency or order
if needed. A narrow pass leaves the original gate failed. Fix the cause,
rerun the affected checks, then verify the combined revision. For example,
use `python scripts/compute.py --reason repro run python -m pytest -q --tb=short NODE_ID`.
Keep generated assets out of searches unless investigating a build.

Before moving work, run `python scripts/compute.py capacity` on each
authorized host. Compare the clean tree, lock IDs, runtime versions,
available memory and disk, load and required devices. Send only the verified
source revision or approved fixture. Assign the job to a single host and
record the run ID. Check the original status before a local retry. Moving
work cannot replenish an account's usage allowance.

Use the run ID, commit, result, key metric, first failure and evidence path
as the handoff. Use completion notifications and status first. Read only
new events or a specific excerpt for an unresolved question. Preserve full
evidence separately. The queue stores local JSON under the sibling
`checks` directory. CPU seconds cover reaped child processes. Sampled
process-tree RSS can count shared pages twice or miss very short peaks.
Host pressure deltas include other tasks. Remote services and the Docker
daemon are outside the measured tree. Worker limits depend on the invoked
tool. Use `--cache hit` or `--cache miss` only for an observed cache outcome.

## Agent rounds and studies

Set a decision, maximum rounds, required sample size and a verification
reserve before launching work. Stop when the decision is resolved and
required coverage is met. Checkpoint the tested revision, unresolved failures
and next action between rounds. Stop launching work on a hard usage limit.
Resume when capacity returns. Keep independent participants, clean profiles
and blind prompts where the study requires them.

Run a deterministic dry run against a simulated device before inviting
participants. Have the harness record the served commit, a digest of the
fixture before and after reset, the required interactions and a screenshot
relative to the receipt. Use physical pixel dimensions including display
scale. For example, the harness could produce this JSON.

```json
{
  "revision": "<served commit SHA>",
  "simulated": true,
  "initial_state": "<fixture digest>",
  "reset_state": "<fixture digest>",
  "actions": {"open": true, "dismiss": true},
  "viewport_px": [1280, 800],
  "capture": "viewport.png"
}
```

Run `python scripts/check_study.py receipt.json --require open --require dismiss`
against the clean target revision. Review the first capture for correctness.
This validates recorded evidence and catches blank or cropped frames. The
harness still needs to exercise the scenario and report its actual state.

## Final verification

Nominate one owner for the integrated clean revision and run
`python scripts/compute.py --detach final`. This queues the existing
`./test_all.sh` and rejects a concurrent second final run for the same
commit. Reuse a recorded pass only on identical sources, dependencies,
environment and flags. Dirty runs are diagnostic. The diff digest omits
untracked contents. Changes to shared setup, dependency inputs or unknown
callers warrant the complete suite. Check the final status before pushing.

Main pushes and manual CI runs export timings. All six host shards must succeed.
Host and Docker jobs distribute whole files by their summed recorded times
before pytest collection. New files receive the median known file weight.
If changing pytest discovery patterns, update `split_files` in
`scripts/ci_compute.py` and compare the combined shard IDs with an unsharded
`pytest --collect-only -q` from `backend/`.
Review the proposed-test-durations artifact, compare ID coverage and
summed shard times, and replace `backend/tests/.test_durations` with the
exported JSON only after review. Both matrices use the same relative IDs.
