#!/usr/bin/env bash
set -euo pipefail
PROJECT_ROOT="$HOME/sportfrenzy"
source "$PROJECT_ROOT/config/cluster.env"
RUN_ID="${1:?Usage: bash submit_batch.sh <run_id> [YYYY|all] [hive_database]}"
SEASON="${2:-2025}"
DATABASE="${3:-}"
JAR="$PROJECT_ROOT/jars/sportfrenzy-batch-0.1.0.jar"

[[ -f "$JAR" ]] || { echo "Missing JAR: $JAR" >&2; exit 1; }
: "${HDFS_BASE:?Missing HDFS_BASE in config/cluster.env}"

args=(--hdfs-base "$HDFS_BASE" --run-id "$RUN_ID" --season "$SEASON")
if [[ -n "$DATABASE" ]]; then
  args+=(--database "$DATABASE")
fi

spark-submit \
  --master yarn \
  --deploy-mode client \
  --conf "spark.sql.shuffle.partitions=${SPARK_SHUFFLE_PARTITIONS:-32}" \
  --class com.sportfrenzy.batch.HistoricalBatch \
  "$JAR" "${args[@]}"