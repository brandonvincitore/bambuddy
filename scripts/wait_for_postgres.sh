#!/bin/sh
# Only retry a server that is starting up. A missing container or a broken
# command won't recover by waiting another minute.
container=${1:?Supply the test container name}
attempts=0
while [ "$attempts" -lt 60 ]; do
    attempts=$((attempts + 1))
    if docker exec "$container" pg_isready -q -t 1 -U postgres -h 127.0.0.1; then
        exit 0
    else
        result=$?
    fi
    case "$result" in
        1|2)
            if [ "$(docker inspect --format '{{.State.Running}}' "$container")" != true ]; then
                echo "PostgreSQL container $container is unavailable (pg_isready exit $result)." >&2
                exit "$result"
            fi
            ;;
        *) exit "$result" ;;
    esac
    if [ "$attempts" -lt 60 ]; then sleep 1; fi
done
echo "PostgreSQL did not become ready in $container (pg_isready exit $result)." >&2
exit "$result"
