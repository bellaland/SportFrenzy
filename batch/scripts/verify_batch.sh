#!/usr/bin/env bash
set -euo pipefail

: "${HDFS_BASE:?Source your cluster config/cluster.env before invoking}"
RUN_ID="${1:?Usage: bash verify_batch.sh <run_id>}"
case "$RUN_ID" in *[!a-zA-Z0-9_]*|'') echo 'Unsafe run ID' >&2; exit 2;; esac

READY="$HDFS_BASE/gold/runs/$RUN_ID/_BATCH_READY"
hdfs dfs -test -e "$READY" || { echo "NOT READY: $READY" >&2; exit 1; }
echo 'Batch publish marker:'
hdfs dfs -cat "$READY"

echo 'Quality row counts:'
hdfs dfs -cat "$HDFS_BASE/quality/runs/$RUN_ID/row_counts/part-*"

echo 'Gold output examples:'
hdfs dfs -ls "$HDFS_BASE/gold/runs/$RUN_ID/"

echo 'Silver fact_game partitions:'
hdfs dfs -ls "$HDFS_BASE/silver/runs/$RUN_ID/fact_game/"