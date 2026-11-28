#!/usr/bin/env bash
set -euo pipefail
CONFIG_FILE="${SPORTFRENZY_CLUSTER_ENV:-$HOME/sportfrenzy/config/cluster.env}"
[[ ! -f "$CONFIG_FILE" ]] || source "$CONFIG_FILE"
: "${HDFS_BASE:?Set HDFS_BASE or source cluster.env}"
RUN_ID="${1:?Usage: verify_extended_batch.sh EXTENDED_RUN_ID}"
MARKER="$HDFS_BASE/gold/runs/$RUN_ID/_EXTENDED_READY"
hdfs dfs -test -e "$MARKER" || { echo "No ready marker: $MARKER" >&2; exit 1; }
hdfs dfs -cat "$MARKER"
for name in row_counts_profiles row_counts_plays; do
  if hdfs dfs -test -e "$HDFS_BASE/quality/runs/$RUN_ID/$name"; then
    echo "---- $name ----"
    hdfs dfs -cat "$HDFS_BASE/quality/runs/$RUN_ID/$name/part-*"
  fi
done
hdfs dfs -ls "$HDFS_BASE/silver/runs/$RUN_ID/"
hdfs dfs -ls "$HDFS_BASE/gold/runs/$RUN_ID/"
echo "EXTENDED BATCH VERIFIED: $RUN_ID"