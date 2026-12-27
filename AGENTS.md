# TOOL CALL WINS

## Start with the target

- Check applicable guidance in ancestor directories and the target subtree.
  Search known project paths first. Prune Git data, dependencies, virtual
  environments and generated output unless they are the target. Avoid walking
  sibling worktrees or temporary directories to find a known tool.
- Read short, independent excerpts together with filenames, for example
  `head -n 30 test_all.sh test_frontend.sh`. Check the exit status and any
  missing inputs before relying on the result.
- When approval is needed, surface the command and reason promptly, with
  secrets redacted.
  Prepare an isolated fixture and continue independent, authorized work while
  waiting. Keep required approvals and device safety checks in place.
- Reuse the chosen linked environment ID within the task. Refresh on a host
  change, link failure or need for current status. Confirm the target before
  writes. Probe prerequisites first and bound retries of transient reads.
  Preserve the first useful error and exit status. Reconcile uncertain print
  or deployment outcomes before any retry.

## Run checks

- Follow [the check workflow](docs/compute-checks.md). Start with affected
  tests and callers. Batch known Vitest files with `scripts/compute.py frontend`
  or use `related` for source files. Use `lint` for specific files and `types`
  for incremental TypeScript. Keep caches private to the checkout. Run the
  required full checks once on the combined revision.
- For long local checks, use `--json --detach`, save the run ID and log,
  and use `status` for a progress request. Join once with `--wait` when
  blocked. Verify the final exit code and scenario assertions. Preserve
  monitoring durations, sample counts and recovery checks.
- For check results, use `python scripts/compute.py --summary status RUN_ID`
  when excerpts are safe to share. Hand off the revision, exit code, key
  result or first error, evidence path and outstanding checks. Keep the
  complete log local. Read a specific excerpt if the summary is ambiguous.
- With authorized delegation, split independent work and request results,
  test status and unresolved decisions. Follow the tool's completion signal
  and finish independent work before waiting. For studies, set a deadline
  and fetch each result once. Report missing participants.
- Before launching a study cohort, run the matching simulated scenario and
  validate its receipt with `scripts/check_study.py`. Inspect the first
  capture. Stop the launch if validation fails or the target changes. Use
  `--workspace` for the Home style regression. Other tasks need their own
  required actions. Keep the dry run separate from blind participants and
  preserve the agreed sample size and required reviews.
- For T3 history, keep a cursor and short result per thread and view. Reuse
  completed results while their run and update time remain unchanged. Index
  each page once with `t3_thread_read` from `afterPosition=-1`, then pass
  `nextPosition` as `afterPosition`. Refresh unfinished items by ID, check
  for a new run, and use `itemId` and `textOffset=nextTextOffset` for a
  needed excerpt.

## Reuse verified work

- Use [frontend snapshots](docs/frontend-snapshots.md) to seed an empty
  checkout or review identical committed inputs. Build dirty edits separately.
  The default Docker suite already covers integration. Reserve
  `--compare-integration` for explicit comparisons.
- For the same unchanged 3MF and plate, reuse `get_model_preview` output
  across presentation checks. Retain cold and invalidation cases.
- Within a review, reuse a static HTML capture only when document bytes,
  assets, viewport, scale and theme all match. Render dynamic or uncertain
  inputs afresh and retain required final viewport checks.
