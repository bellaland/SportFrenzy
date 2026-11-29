#!/usr/bin/env bash
set -eo pipefail

cd "$HOME/sportfrenzy"

source config/cluster.env

export PATH="$HOME/sportfrenzy/runtime/node/bin:$PATH"

export ENABLE_MLB_SCHEDULE=true
export MLB_SCHEDULE_SEASON=2027
export EVENT_POLL_MS=1800000
export SCORE_POLL_MS=3600000
export SPORTSTATS_DAILY_BUDGET=35
export MLB_LEAGUE_CODE=l2k4

: "${KAFKA_BROKERS:?Kafka brokers not configured}"

exec node runtime/provider/src/poll.js
