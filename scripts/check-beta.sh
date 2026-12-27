#!/usr/bin/env bash
# Rehearse the committed production image without publishing or importing it.
# The release scripts always retain --no-cache --pull.
set -euo pipefail
cd "$(dirname "$0")/.."
case "$*" in
    "") platforms=() ;;
    --both) platforms=(--platform linux/amd64,linux/arm64) ;;
    *) echo "Usage: scripts/check-beta.sh [--both]" >&2; exit 2 ;;
esac

inputs=(Dockerfile .dockerignore frontend backend requirements.txt requirements.lock deploy/docker-entrypoint.sh)
if [[ -n $(git status --porcelain --untracked-files=normal -- "${inputs[@]}") ]]; then
    echo 'Commit build inputs first. The rehearsal uses a snapshot of HEAD.' >&2
    exit 1
fi
context=$(mktemp -d)
trap 'rm -rf "$context"' EXIT
revision=$(git rev-parse HEAD)
git archive "$revision" -- "${inputs[@]}" | tar -x -C "$context"
mkdir "$context/.git"
git symbolic-ref -q HEAD > "$context/.git/HEAD" || echo "$revision" > "$context/.git/HEAD"

# Separate the rehearsal cache from release builds and leave the selected
# builder alone. One invocation lets both targets share the native JS layer.
builder=bambuddy-beta-checks
if ! docker buildx inspect "$builder" >/dev/null 2>&1; then
    docker buildx create --name "$builder" --driver docker-container --buildkitd-config /dev/stdin <<'TOML'
[worker.oci]
  max-parallelism = 2
TOML
fi
echo "Checking commit $revision on $builder"
docker buildx build --builder "$builder" --pull --output=type=cacheonly \
    --provenance=false --sbom=false "${platforms[@]}" "$context"
