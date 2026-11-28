#!/usr/bin/env bash

API="http://127.0.0.1:4000"

check() {
    printf '\n--- %s ---\n' "$1"
    curl -fsS --max-time 10 "$2" || echo "Unavailable"
    echo ""
}

check "API health" "$API/api/health"
check "Cognito" "$API/api/auth/status"
check "HBase" "$API/api/history/status"
check "User feedback" "$API/api/feedback/summary"
check "Data providers" "$API/api/providers/status"
check "Predictions" "$API/api/predictions"
