#!/bin/bash
#
# Docker Test Suite for BamBuddy
# Runs build verification, unit tests, and integration tests in Docker
#

set -euo pipefail
cd "$(dirname "$0")"
RUN_BUILD=true
RUN_BACKEND=true
RUN_FRONTEND=true
RUN_INTEGRATION=true
FRESH_BUILD=false
COMPARE=false

while [[ $# -gt 0 ]]; do
    case $1 in
        --build-only)
            RUN_BACKEND=false
            RUN_FRONTEND=false
            RUN_INTEGRATION=false
            shift
            ;;
        --backend-only)
            RUN_BUILD=false
            RUN_FRONTEND=false
            RUN_INTEGRATION=false
            shift
            ;;
        --frontend-only)
            RUN_BUILD=false
            RUN_BACKEND=false
            RUN_INTEGRATION=false
            shift
            ;;
        --integration-only)
            RUN_BUILD=false
            RUN_BACKEND=false
            RUN_FRONTEND=false
            shift
            ;;
        --live-only)
            RUN_BACKEND=false
            RUN_FRONTEND=false
            shift
            ;;
        --compare-integration)
            COMPARE=true
            shift
            ;;
        --skip-build)
            RUN_BUILD=false
            shift
            ;;
        --skip-integration)
            RUN_INTEGRATION=false
            shift
            ;;
        --fresh)
            FRESH_BUILD=true
            shift
            ;;
        -h|--help)
            echo "Usage: $0 [OPTIONS]"
            echo ""
            echo "Options:"
            echo "  --build-only        Only run build test"
            echo "  --backend-only      Only run backend tests"
            echo "  --frontend-only     Only run frontend tests"
            echo "  --integration-only  Run standalone integration tests and live probes"
            echo "  --live-only         Run the production build, smoke tests and live probes"
            echo "  --compare-integration  Also repeat the integration subset for comparison"
            echo "  --skip-build        Skip build test"
            echo "  --skip-integration  Skip integration tests"
            echo "  --fresh             Force fresh build (no cache)"
            echo "  -h, --help          Show this help"
            exit 0
            ;;
        *)
            echo "Unknown option: $1"
            exit 1
            ;;
    esac
done

workers=${BAMBUDDY_TEST_WORKERS:-4}
[[ $workers =~ ^[1-9][0-9]*$ ]] || { echo "Invalid BAMBUDDY_TEST_WORKERS" >&2; exit 2; }
cache=()
if $FRESH_BUILD; then cache=(--no-cache); fi
docker_cmd=(docker)
if ! docker info >/dev/null 2>&1; then
    docker_cmd=(sudo docker)
fi
umask 077
root="${XDG_STATE_HOME:-$HOME/.local/state}/bambuddy/docker"
mkdir -p "$root"
run=$(mktemp -d "$root/test-XXXXXXXX")
project="bb-${run##*/}"
project=${project,,}
export BAMBUDDY_TEST_IMAGE="bambuddy-test:$project"
if ((${#docker_cmd[@]} > 1)); then
    docker_cmd=(sudo --preserve-env=BAMBUDDY_TEST_IMAGE,BAMBUDDY_TEST_WORKERS,BAMBUDDY_VITEST_WORKERS docker)
fi
compose=("${docker_cmd[@]}" compose -p "$project" -f docker-compose.test.yml)
echo "Docker project $project. Logs and IDs in $run"
printf '%s\n' "$project" > "$run/project"
git rev-parse HEAD > "$run/revision"
cleanup() {
    result=$?
    trap - EXIT
    if ((result)); then "${compose[@]}" logs --tail 80 integration 2>/dev/null || true; fi
    "${compose[@]}" down -v --rmi local --remove-orphans || result=1
    if [[ -s "$run/image" ]]; then
        "${docker_cmd[@]}" image rm "$BAMBUDDY_TEST_IMAGE" >/dev/null || true
    fi
    printf '%s\n' "$result" > "$run/exit"
    exit "$result"
}
trap cleanup EXIT

run_suite() {
    local service=$1 id status
    "${compose[@]}" build "${cache[@]}" "$service"
    id=$("${compose[@]}" run -d --no-deps "$service") || return 1
    [[ -n $id ]] || return 1
    echo "$id" > "$run/$service.id"
    "${docker_cmd[@]}" logs -f "$id" 2>&1 | tee "$run/$service.log"
    status=$("${docker_cmd[@]}" wait "$id") || return 1
    echo "$status" > "$run/$service.exit"
    "${docker_cmd[@]}" rm -v "$id" >/dev/null || return 1
    return "$status"
}

if $RUN_BUILD || $RUN_INTEGRATION; then
    scripts/build-test-image.sh "$BAMBUDDY_TEST_IMAGE" "${cache[@]}"
    "${docker_cmd[@]}" image inspect --format '{{.Id}}' "$BAMBUDDY_TEST_IMAGE" > "$run/image"
    image=$(cat "$run/image")
    if [[ ${BAMBUDDY_IMAGE_HANDOFF:-} =~ ^bambuddy-test:scan-[[:alnum:]]+$ ]]; then
        # The parent owns this extra tag until the scanner finishes.
        "${docker_cmd[@]}" tag "$image" "$BAMBUDDY_IMAGE_HANDOFF"
    fi
fi
if $RUN_BUILD; then
    "${docker_cmd[@]}" run --rm "$image" python -c 'import backend.app.main'
    "${docker_cmd[@]}" run --rm "$image" test -s /app/static/index.html
fi
if $RUN_BACKEND; then run_suite backend-test; fi
if $RUN_FRONTEND; then run_suite frontend-test; fi
if $RUN_INTEGRATION; then
    "${compose[@]}" up -d --wait --wait-timeout 100 --no-build integration
    id=$("${compose[@]}" ps -q integration)
    echo "$id" > "$run/integration.id"
    [[ $("${docker_cmd[@]}" inspect --format '{{.Image}}' "$id") == "$image" ]]
    "${compose[@]}" exec -T integration python - < scripts/check_live_container.py | tee "$run/live.log"
    if $COMPARE || { ! $RUN_BACKEND && ! $RUN_BUILD; }; then
        if ! $RUN_BACKEND; then "${compose[@]}" build "${cache[@]}" backend-test; fi
        "${compose[@]}" run --rm backend-test pytest backend/tests/integration/ --tb=short \
            --timeout=60 --timeout-method=thread -p no:cacheprovider -n "$workers" | tee "$run/comparison.log"
    fi
fi
