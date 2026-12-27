# Running checks across worktrees

Use the backend Python environment (Python 3.11+, psutil and Pillow) on a POSIX
host. Run these commands from the repository root. The queue is optional and
cooperates across checkouts under one OS account with a common local state
directory. It does not throttle unrelated processes.

## While editing

- Start with the changed files and their callers. Pass known Vitest files
  together to `frontend`. Use `related` to find tests through static imports
  when unsure. Shared modules may select many files and dynamic dependencies
  can be missed. Keep file isolation enabled. Use `lint` for specific source
  files. The normal `npm --prefix frontend run lint` still checks the full tree.
- Seed an empty checkout with `python scripts/frontend_snapshot.py --install`.
  Keep the writable installation, TypeScript, Vite and ESLint caches private
  to that checkout between edits. Run `npm --prefix frontend ci` after a
  dependency or runtime change. Use [verified previews](frontend-snapshots.md)
  for repeated reviews of a committed frontend and scratch builds for edits.
- Use the queue for expensive jobs. Run small independent probes directly.
  Start with two workers when sharing a host. Compare throughput, queue
  time and memory pressure before raising this limit.

```sh
python scripts/compute.py frontend frontend/src/__tests__/pages/WorkspacePrintColor.test.ts frontend/src/__tests__/pages/WorkspaceReadings.test.ts
python scripts/compute.py related frontend/src/components/workspace/printColor.ts
python scripts/compute.py lint frontend/src/components/workspace/printColor.ts
python scripts/compute.py types
```

## Long checks

`./test_backend.sh --preflight` checks the local interpreter, test dependencies,
worker setting and an in-memory SQLite round trip. The combined suite runs
this before frontend checks. PostgreSQL readiness is checked against each
disposable container when it starts.

```sh
python scripts/compute.py --workers 2 --json --detach run ./test_backend.sh
python scripts/compute.py --json status RUN_ID
python scripts/compute.py --summary --wait 60 status RUN_ID
```

Save the submitted ID and log path. Use `status` for a progress request
and `--wait` when blocked on the result. It wakes on completion or returns
after the given seconds without stopping the job. A queued or running job
has no `exit` field and status returns 2. A finished job returns its recorded
exit code, which can also be 2. A missing result is inconclusive. Check the
saved PID and any Docker job before retrying after a supervisor failure.
Logs can contain sensitive data. Remove them after review.

For a local stream or recovery test, run
`python scripts/compute.py --json --detach --timeout 900 run COMMAND ARG...`.
Set the deadline above the entire scenario including recovery. It starts
after the queue. On expiry the runner terminates the local process group,
records `timed_out` and returns 124. External services need separate cleanup.
Keep the full observation period, avoid competing load, and verify the
interval count and recovery assertions in the log as well as the exit code.

Docker runs print a unique Compose project and private run directory. Use
`docker compose -p PROJECT -f docker-compose.test.yml ps -a` or
`docker logs -f CONTAINER_ID` to reconnect while a suite is running.
The suite logs, container IDs, checkout revision and exit statuses live
under `${XDG_STATE_HOME:-$HOME/.local/state}/bambuddy/docker`. Cleanup is
limited to that project. The integration service has no fixed host port.
The default `./test_docker.sh` runs integration tests with the backend and
checks the live service separately. Use `--live-only` for the narrower build
and probe check and `--compare-integration` only to measure a repeat run.

## Failure and handoff

`--summary` works on checks and saved results. It emits a single JSON record
with the revision, job ID, status, available timings, exit code and full log
path. After completion it includes up to three short lines. On failure it
looks for the first recognizable diagnostic and reports its line number.
If none matches, `first_error_line` is null and the excerpt shows the last
lines. This is a hint for finding the cause. Read the original log when
needed. For sensitive jobs, use `--json` to exclude log text. Review any
excerpt before sharing it.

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
participants. Use one coordinator to verify the receipt, inspect the first
capture, collect results and clean up. Keep this evidence out of blind
participant prompts.

### Workspace style regression

For the Home workspace flow, use a clean committed checkout. Install
Playwright in the development environment once. The browser is optional
for other checks and for verifying saved receipts.

```sh
python -m pip install playwright==1.65.2
python -m playwright install chromium --only-shell
python scripts/compute.py --summary run python scripts/check_study.py --workspace
```

One Chromium pass loads the verified standard frontend snapshot with a
simulated read-only H2D. The harness intercepts browser requests locally,
blocks service workers and simulates WebSockets. It opens Customize, switches
from Focus to Studio, checks dismissal and focus restoration, reloads to
check persistence, then restores Focus and verifies the reset after reload.
Desktop and phone have independent storage. The phone profile uses 390 × 844
CSS pixels at scale 2. Desktop uses 1280 × 800 at scale 1.

The receipt and eight viewport screenshots live under
`${XDG_STATE_HOME:-$HOME/.local/state}/bambuddy/studies`. Reuse the saved
receipt for this scenario on the same clean revision. The validator checks
both profiles, required actions, state digests, observed styles, overflow,
physical screenshot sizes and file hashes. Pass the printed receipt path
to recheck the evidence without a new browser session.

```sh
python scripts/check_study.py --workspace /path/to/receipt.json
```

### Other study scenarios

Use a dry run that exercises the actual task and devices under study. Have
the harness record the served commit, a digest of the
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
against the clean target revision. Repeat `--require` for every interaction.
This checks the reported evidence, including blank or cropped frames. The
harness is responsible for observing the actual fixture and its reset.

### Start an authorized cohort

For a command-line coordinator, append `--launch COMMAND ARG...` last to
the receipt check. The command runs once from the repository root after
validation on a clean, unchanged revision. It receives the absolute receipt
path in `BAMBUDDY_STUDY_RECEIPT`. The checker propagates the command's exit
status. Only supply a command you intend to run. Receipt contents never
select the executable.

For agent tools, check the receipt immediately before requesting participants.
On a failed check, resolve the fixture problem and run a new dry run. Keep
independent sessions and required product reviews. The scripted pass does
not count toward the participant total.

## Final verification

Nominate one owner for the integrated clean revision and run
`python scripts/compute.py --detach final`. This queues the existing
`./test_all.sh` and rejects a concurrent second final run for the same
commit. Reuse a recorded pass only on identical sources, dependencies,
environment and flags. Dirty runs are diagnostic. The diff digest omits
untracked contents. Changes to shared setup, dependency inputs or unknown
callers warrant the complete suite. Check the final status before pushing.

Main pushes and manual CI runs export timings. All four host shards must succeed.
Review the proposed-test-durations artifact, compare ID coverage and
summed shard times, and replace `backend/tests/.test_durations` with the
exported JSON only after review. Both matrices use the same relative IDs.
