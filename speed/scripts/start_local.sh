#!/usr/bin/env bash

set -euo pipefail

SPEED_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

API_PID=""
CLIENT_PID=""
TUNNEL_PID=""

cleanup() {
    echo "Stopping local SportFrenzy services..."
    for pid in "$CLIENT_PID" "$API_PID" "$TUNNEL_PID"; do
        if [[ -n "$pid" ]]; then
            kill "$pid" 2>/dev/null || true
        fi
    done
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Check configuration and dependencies
for dir in api client; do
    if [[ ! -f "$SPEED_DIR/$dir/.env" ]]; then
        echo "Missing $dir/.env"
        exit 1
    fi

    if [[ ! -d "$SPEED_DIR/$dir/node_modules" ]]; then
        echo "Installing $dir dependencies..."
        (cd "$SPEED_DIR/$dir" && npm install)
    fi
done

# Avoid duplicate local services
for port in 4000 5173; do
    if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
        echo "Port $port is already occupied."
        echo "Stop the existing API or frontend first."
        exit 1
    fi
done

# Check HBase tunnel
echo "Checking HBase connectivity..."

if curl -fsS --max-time 5 \
    http://127.0.0.1:18080/version/cluster >/dev/null; then

    echo "Existing HBase tunnel is working."

elif lsof -nP -iTCP:18080 -sTCP:LISTEN >/dev/null 2>&1; then

    echo "Port 18080 is occupied, but HBase is unreachable."
    echo "Check the existing tunnel and remote gateway."

else

    echo "Starting HBase tunnel..."

    bash "$SPEED_DIR/scripts/start_tunnel.sh" &
    TUNNEL_PID=$!

    for attempt in {1..10}; do
        if curl -fsS --max-time 2 \
            http://127.0.0.1:18080/version/cluster >/dev/null; then
            break
        fi
        sleep 1
    done
fi

if curl -fsS --max-time 5 \
    http://127.0.0.1:18080/version/cluster >/dev/null; then
    echo "HBase gateway connected."
else
    echo "Warning: historical details may be unavailable."
fi

# Start backend
echo "Starting SportFrenzy API..."

(
    cd "$SPEED_DIR/api"
    exec node --env-file=.env src/server.js
) &
API_PID=$!

# Start frontend
echo "Starting SportFrenzy frontend..."

(
    cd "$SPEED_DIR/client"
    exec node node_modules/vite/bin/vite.js \
        --host 127.0.0.1 \
        --port 5173 \
        --strictPort
) &
CLIENT_PID=$!

echo ""
echo "========================================"
echo "SportFrenzy MLB"
echo "Website: http://localhost:5173"
echo "API:     http://127.0.0.1:4000"
echo "Press Ctrl+C to stop local services."
echo "========================================"

while kill -0 "$API_PID" 2>/dev/null &&
      kill -0 "$CLIENT_PID" 2>/dev/null; do
    sleep 2
done

echo "A local service stopped."
exit 1
