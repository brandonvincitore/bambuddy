# Reusing a frontend build across reviews

Use Python 3.11 or later, Git, tar and the project's Node version on a trusted
POSIX host. All commands run from the repository root.

1. In a new checkout, run `python scripts/frontend_snapshot.py --install`.
   The first run prepares dependencies with npm ci. Subsequent runs use
   the same package manifests, lockfile, project npm settings, OS, CPU
   architecture, libc, npm and Node versions to find a local seed.
   Each checkout gets an independent copy. Linux uses copy-on-write when
   available. Existing installations are left alone.
2. Run `npm --prefix frontend run typecheck` again in that checkout after
   edits. TypeScript keeps incremental data under its own node_modules.
   Avoid linking the whole directory across checkouts. Reinstall with npm ci
   after a dependency change.
3. For reviews of a committed frontend, use
   `output=$(python scripts/frontend_snapshot.py)`. For Workshop, use
   `output=$(VITE_BAMBUDDY_WORKSHOP=1 python scripts/frontend_snapshot.py)`.
   Pass that output directory to each review harness. Give each reviewer
   a separate profile, local state, simulated data and capture directory.

The build exports the exact tracked frontend tree into a temporary directory.
Commit local changes before using it or use the normal scratch workflow.
Ignored dotenv files and personal npm configuration are excluded. Pass the
intended public VITE_ variables explicitly. They are part of the build key
and can be embedded in JavaScript. Never put credentials there.

A successful Vite build and browser baseline check produce a private
artifact with read-only files. Each reuse checks the full file inventory and
hashes. Keep release and CI checks in place. Treat a damaged cache as a
failed check. After consumers exit, remove obsolete build-* or deps-*
directories under `${XDG_CACHE_HOME:-$HOME/.cache}/bambuddy/frontend-v1`
to recover disk space. Only share this local cache between trusted checkouts.
