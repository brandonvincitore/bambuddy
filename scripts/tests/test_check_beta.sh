#!/usr/bin/env bash
# Exercise both rehearsal modes against a recording Docker stub.
set -euo pipefail
cd "$(dirname "$0")/../.."
bin=$(mktemp -d)
trap 'rm -rf "$bin"' EXIT
cat > "$bin/docker" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
case "$1 $2" in
    'buildx inspect') exit 1 ;;
    'buildx create') grep -q 'max-parallelism = 2' ;;
    'buildx build')
        context=${!#}
        test -s "$context/.git/HEAD"
        test -s "$context/frontend/package-lock.json"
        test -s "$context/deploy/docker-entrypoint.sh"
        [[ "$*" == *"--pull --output=type=cacheonly"* ]]
        [[ "$*" != *--push* && "$*" != *--no-cache* && "$*" != *--load* ]]
        echo "$*" >> "$LOG"
        ;;
    *) exit 1 ;;
esac
STUB
chmod +x "$bin/docker"
export LOG="$bin/commands" PATH="$bin:$PATH"
scripts/check-beta.sh
scripts/check-beta.sh --both
test "$(wc -l < "$LOG")" -eq 2
test "$(grep -c -- '--platform linux/amd64,linux/arm64' "$LOG")" -eq 1
