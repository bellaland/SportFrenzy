#!/usr/bin/env bash

cd "$HOME/sportfrenzy" || exit 1

exec 9>run/provider.lock
flock -n 9 || exit 1

child=""

stop_service() {
    if [ -n "$child" ]; then
        kill -TERM "$child" 2>/dev/null || true
        wait "$child" 2>/dev/null || true
    fi
    exit 0
}

trap stop_service TERM INT

while true; do
    echo "$(date -Is) Starting provider"

    bash config/run-provider.sh &
    child=$!

    wait "$child"
    status=$?
    child=""

    echo "$(date -Is) Provider exited: $status"
    echo "Restarting in 60 seconds"

    sleep 60
done
