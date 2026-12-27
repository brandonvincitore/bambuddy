#!/usr/bin/env bash
# Dockerfile needs .git/HEAD even in a linked checkout where .git is a file.
set -euo pipefail
cd "$(dirname "$0")/.."
tag=$1
shift
docker_cmd=(docker)
if ! docker info >/dev/null 2>&1; then docker_cmd=(sudo docker); fi
context=.
if [[ -f .git ]]; then
    context=$(mktemp -d)
    trap 'rm -rf "$context"' EXIT
    mkdir "$context/.git"
    cp "$(git rev-parse --git-path HEAD)" "$context/.git/HEAD"
    chmod 644 "$context/.git/HEAD"
    tar --exclude=node_modules --exclude=__pycache__ --exclude=.env --exclude=.venv \
        -cf - Dockerfile .dockerignore backend frontend requirements.txt requirements.lock deploy/docker-entrypoint.sh |
        tar -xpf - -C "$context"
fi
"${docker_cmd[@]}" build -t "$tag" "$@" "$context"
