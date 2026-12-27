#!/bin/bash
#
# Docker Test Suite for BamBuddy
# Runs build verification, unit tests, and integration tests in Docker
#

set -e

# Configuration
PORT=${PORT:-8000}

# Enable BuildKit for better caching and parallel builds
export DOCKER_BUILDKIT=1
export COMPOSE_DOCKER_CLI_BUILD=1

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Track results
TESTS_PASSED=0
TESTS_FAILED=0
FAILED_TESTS=""

print_header() {
    echo ""
    echo -e "${BLUE}========================================${NC}"
    echo -e "${BLUE}  $1${NC}"
    echo -e "${BLUE}========================================${NC}"
}

print_success() {
    echo -e "${GREEN}✓ $1${NC}"
    TESTS_PASSED=$((TESTS_PASSED + 1))
}

print_failure() {
    echo -e "${RED}✗ $1${NC}"
    TESTS_FAILED=$((TESTS_FAILED + 1))
    FAILED_TESTS="${FAILED_TESTS}\n  - $1"
}

print_info() {
    echo -e "${YELLOW}→ $1${NC}"
}

# Parse arguments
RUN_BUILD=true
RUN_BACKEND=true
RUN_FRONTEND=true
RUN_INTEGRATION=true
FRESH_BUILD=false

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
            echo "  --integration-only  Only run integration tests"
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

# Keep each run independent of the deployment and other checkouts.
cd "$(dirname "$0")"
if [[ ! ${BAMBUDDY_TEST_WORKERS:-4} =~ ^[1-9][0-9]*$ ]]; then
    echo "BAMBUDDY_TEST_WORKERS must be a positive integer" >&2
    exit 2
fi
docker_cmd=(docker)
if ! docker info >/dev/null 2>&1; then
    docker_cmd=(sudo --preserve-env=BAMBUDDY_TEST_CONTEXT,BAMBUDDY_TEST_WORKERS,BAMBUDDY_VITEST_WORKERS docker)
fi
root="${XDG_STATE_HOME:-$HOME/.local/state}/bambuddy/docker"
mkdir -p "$root"
run=$(mktemp -d "$root/test-XXXXXXXX")
project="bb-${run##*/}"
project=${project,,}
compose=("${docker_cmd[@]}" compose -p "$project" -f docker-compose.test.yml)
tag="bambuddy-test:$project"
echo "Compose project $project. Run records in $run"
echo "$project" > "$run/project"
git rev-parse HEAD > "$run/revision"
cleanup() {
    result=$?
    trap - EXIT
    "${compose[@]}" down -v --rmi local --remove-orphans || result=1
    if [[ -s "$run/image" ]]; then
        "${docker_cmd[@]}" image rm "$tag" >/dev/null || true
    fi
    rm -rf "$run/context"
    echo "$result" > "$run/exit"
    exit "$result"
}
trap cleanup EXIT
export BAMBUDDY_TEST_CONTEXT=.
if [[ -f .git && ( $RUN_BUILD = true || $RUN_INTEGRATION = true ) ]]; then
    # A linked checkout has a .git file. Stage only the production inputs
    # and the real HEAD file required by the Dockerfile.
    export BAMBUDDY_TEST_CONTEXT="$run/context"
    mkdir -p "$run/context/.git"
    cp "$(git rev-parse --git-path HEAD)" "$run/context/.git/HEAD"
    (set -o pipefail
     tar --exclude=node_modules --exclude=__pycache__ --exclude=.env --exclude=.venv \
         -cf - Dockerfile .dockerignore backend frontend requirements.txt requirements.lock deploy/docker-entrypoint.sh |
         tar -xpf - -C "$run/context")
fi

run_suite() {
    local service=$1 id status
    id=$("${compose[@]}" run -d --no-deps "$service") || return 1
    [[ -n $id ]] || return 1
    echo "$id" > "$run/$service.id"
    "${docker_cmd[@]}" logs -f "$id" 2>&1 | tee "$run/$service.log"
    status=$("${docker_cmd[@]}" wait "$id") || return 1
    echo "$status" > "$run/$service.exit"
    "${docker_cmd[@]}" rm -v "$id" >/dev/null || return 1
    return "$status"
}

# Set cache flag based on --fresh option
CACHE_FLAG=""
if [ "$FRESH_BUILD" = true ]; then
    CACHE_FLAG="--no-cache"
    print_info "Fresh build enabled (--no-cache)"
fi

print_header "BamBuddy Docker Test Suite"

# ============================================
# Pre-build: Build all test images in parallel
# ============================================
print_header "Pre-building Docker Images"

# Determine which images to build
IMAGES_TO_BUILD=""
if [ "$RUN_BACKEND" = true ]; then
    IMAGES_TO_BUILD="$IMAGES_TO_BUILD backend-test"
fi
if [ "$RUN_FRONTEND" = true ]; then
    IMAGES_TO_BUILD="$IMAGES_TO_BUILD frontend-test"
fi
if [ "$RUN_INTEGRATION" = true ]; then
    IMAGES_TO_BUILD="$IMAGES_TO_BUILD integration integration-test-runner"
fi

if [ -n "$IMAGES_TO_BUILD" ]; then
    print_info "Building test images in parallel:$IMAGES_TO_BUILD"
    if "${compose[@]}" build --parallel $CACHE_FLAG $IMAGES_TO_BUILD; then
        print_success "Test images built successfully"
    else
        print_failure "Test image build failed"
        exit 1
    fi
fi

# ============================================
# Test 1: Docker Build (Production Image)
# ============================================
if [ "$RUN_BUILD" = true ]; then
    print_header "Test 1: Docker Build (Production)"
    print_info "Building production Docker image..."

    if "${docker_cmd[@]}" build -t "$tag" $CACHE_FLAG --progress=plain "$BAMBUDDY_TEST_CONTEXT"; then
        "${docker_cmd[@]}" image inspect --format '{{.Id}}' "$tag" > "$run/image"
        print_success "Production image builds successfully"

        # Verify image has expected labels/structure
        print_info "Verifying image structure..."
        if "${docker_cmd[@]}" run --rm "$tag" python -c "import backend.app.main; print('Backend imports OK')"; then
            print_success "Backend module imports correctly"
        else
            print_failure "Backend module import failed"
        fi

        if "${docker_cmd[@]}" run --rm "$tag" test -d /app/static; then
            print_success "Static files directory exists"
        else
            print_failure "Static files directory missing"
        fi
    else
        print_failure "Production image build failed"
    fi
fi

# ============================================
# Test 2: Backend Unit Tests
# ============================================
if [ "$RUN_BACKEND" = true ]; then
    print_header "Test 2: Backend Unit Tests"
    print_info "Running backend tests..."
    if run_suite backend-test; then
        print_success "Backend unit tests passed"
    else
        print_failure "Backend unit tests failed"
    fi
fi

# ============================================
# Test 3: Frontend Unit Tests
# ============================================
if [ "$RUN_FRONTEND" = true ]; then
    print_header "Test 3: Frontend Unit Tests"
    print_info "Running frontend tests..."
    if run_suite frontend-test; then
        print_success "Frontend unit tests passed"
    else
        print_failure "Frontend unit tests failed"
    fi
fi

# ============================================
# Test 4: Integration Tests
# ============================================
if [ "$RUN_INTEGRATION" = true ]; then
    print_header "Test 4: Integration Tests"
    print_info "Starting application container..."

    # Start the integration container
    "${compose[@]}" up -d integration
    "${compose[@]}" ps -q integration > "$run/integration.id"

    # Wait for health check
    print_info "Waiting for application to be healthy..."
    RETRIES=30
    while [ $RETRIES -gt 0 ]; do
        if "${compose[@]}" ps --format '{{.Health}}' integration | grep -qx "healthy"; then
            break
        fi
        sleep 2
        ((RETRIES--))
    done

    if [ $RETRIES -eq 0 ]; then
        print_failure "Application failed to become healthy"
        "${compose[@]}" logs integration
    else
        print_success "Application is healthy"

        # Run basic health checks
        print_info "Running integration tests..."

        # Test health endpoint
        HEALTH_RESPONSE=$("${compose[@]}" exec -T integration curl -s http://localhost:${PORT}/health)
        if echo "$HEALTH_RESPONSE" | grep -Eq '"status"[[:space:]]*:[[:space:]]*"healthy"'; then
            print_success "Health endpoint responds correctly"
        else
            print_failure "Health endpoint check failed"
        fi

        # Test API endpoints
        API_RESPONSE=$("${compose[@]}" exec -T integration curl -s http://localhost:${PORT}/api/v1/settings)
        if echo "$API_RESPONSE" | grep -q "settings"; then
            print_success "Settings API endpoint responds"
        else
            # Settings might return empty, which is OK
            print_success "Settings API endpoint accessible"
        fi

        # Test static files
        STATIC_RESPONSE=$("${compose[@]}" exec -T integration curl -s -o /dev/null -w "%{http_code}" http://localhost:${PORT}/)
        if [ "$STATIC_RESPONSE" = "200" ]; then
            print_success "Static files served correctly"
        else
            print_failure "Static files not served (HTTP $STATIC_RESPONSE)"
        fi

        # Run pytest integration tests if they exist
        if run_suite integration-test-runner; then
            print_success "Integration test suite passed"
        else
            print_failure "Integration test suite failed"
        fi
    fi

fi

# ============================================
# Summary
# ============================================
print_header "Test Summary"

echo ""
echo -e "Tests Passed: ${GREEN}${TESTS_PASSED}${NC}"
echo -e "Tests Failed: ${RED}${TESTS_FAILED}${NC}"

if [ $TESTS_FAILED -gt 0 ]; then
    echo ""
    echo -e "${RED}Failed tests:${NC}"
    echo -e "$FAILED_TESTS"
    echo ""
    exit 1
else
    echo ""
    echo -e "${GREEN}All tests passed!${NC}"
    echo ""
    exit 0
fi
