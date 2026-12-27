#!/bin/bash
set -euo pipefail

echo "==> Backend preflight"
./test_backend.sh --preflight
echo "==> Frontend"
./test_frontend.sh
echo "==> Backend"
./test_backend.sh --full
echo "==> Docker"
docker_cmd=(docker)
if ! docker info >/dev/null 2>&1; then docker_cmd=(sudo docker); fi
handoff=$(mktemp -d)
export BAMBUDDY_IMAGE_HANDOFF="bambuddy-test:scan-${handoff##*.}"
trap '"${docker_cmd[@]}" image rm "$BAMBUDDY_IMAGE_HANDOFF" >/dev/null 2>&1 || true; rmdir "$handoff"' EXIT
./test_docker.sh
image=$("${docker_cmd[@]}" image inspect --format '{{.Id}}' "$BAMBUDDY_IMAGE_HANDOFF")
echo "==> Security"
BAMBUDDY_TESTED_IMAGE_ID="$image" ./test_security.sh --full
