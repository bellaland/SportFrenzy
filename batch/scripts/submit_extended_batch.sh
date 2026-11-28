#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
CONFIG_FILE="${SPORTFRENZY_CLUSTER_ENV:-$HOME/sportfrenzy/config/cluster.env}"
if [[ -f "$CONFIG_FILE" ]]; then
  source "$CONFIG_FILE"
fi
: "${HDFS_BASE:?Set HDFS_BASE or source cluster.env}"
BASE_RUN="${1:?Usage: submit_extended_batch.sh BASE_RUN EXT_RUN [all|YYYY] [all|profiles|plays]}"
RUN_ID="${2:?Specify a NEW extended run ID}"
SEASON="${3:-all}"
MODE="${4:-all}"
JAR="${BATCH_JAR:-$HOME/sportfrenzy/jars/sportfrenzy-batch-0.1.0.jar}"
[[ -f "$JAR" ]] || { echo "Missing JAR: $JAR" >&2; exit 1; }
hdfs dfs -test -e "$HDFS_BASE/gold/runs/$BASE_RUN/_BATCH_READY" || {
  echo "Base snapshot is not ready: $BASE_RUN" >&2; exit 1;
}
if hdfs dfs -test -e "$HDFS_BASE/gold/runs/$RUN_ID"; then
  echo "Output already exists for run $RUN_ID; choose a new ID" >&2; exit 1
fi
spark-submit --master yarn --deploy-mode client \
  --conf "spark.dynamicAllocation.preallocateExecutors=false" \
  --conf "spark.dynamicAllocation.initialExecutors=${SPARK_INITIAL_EXECUTORS:-2}" \
  --conf "spark.dynamicAllocation.maxExecutors=${SPARK_MAX_EXECUTORS:-8}" \
  --class com.sportfrenzy.batch.ExtendedBatch "$JAR" \
  --hdfs-base "$HDFS_BASE" --base-run-id "$BASE_RUN" \
  --run-id "$RUN_ID" --season "$SEASON" --mode "$MODE"