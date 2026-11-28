#!/usr/bin/env bash

set -euo pipefail

SPEED_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT_DIR="$(dirname "$SPEED_DIR")"

# Load cluster configuration
set -a

if [[ -f "$ROOT_DIR/.env" ]]; then
    source "$ROOT_DIR/.env"
fi

if [[ -f "$SPEED_DIR/api/.env" ]]; then
    source "$SPEED_DIR/api/.env"
fi

set +a

# Validate configuration
: "${SSH_KEY:?SSH_KEY is not configured}"
: "${CLUSTER_USER:?CLUSTER_USER is not configured}"
: "${CLUSTER_HOST:?CLUSTER_HOST is not configured}"

if [[ ! -f "$SSH_KEY" ]]; then
    echo "SSH key file does not exist."
    exit 1
fi

echo "Connecting to cluster..."
echo "HBase tunnel: 18080 -> 18081"

exec ssh -i "$SSH_KEY" \
    -N \
    -o ExitOnForwardFailure=yes \
    -o ServerAliveInterval=60 \
    -o ServerAliveCountMax=3 \
    -L 127.0.0.1:18080:127.0.0.1:18081 \
    "$CLUSTER_USER@$CLUSTER_HOST"
