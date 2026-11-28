#!/usr/bin/env bash
set -euo pipefail

: "${HDFS_BASE:?Source config/cluster.env first}"
[[ $# -eq 5 || $# -eq 6 ]] || { echo "Usage: $0 publish|verify|activate SNAPSHOT BATCH_RUN EXTENDED_RUN all|core|plays [all|YYYY]" >&2; exit 2; }
ACTION="$1"
SNAPSHOT="$2"
BATCH_RUN="$3"
EXTENDED_RUN="$4"
VIEWS="$5"
SEASON="${6:-all}"
[[ "$ACTION" == "publish" || "$ACTION" == "verify" || "$ACTION" == "activate" ]] || { echo "Invalid action $ACTION" >&2; exit 2; }
[[ "$VIEWS" == "all" || "$VIEWS" == "core" || "$VIEWS" == "plays" ]] || { echo "Invalid view group $VIEWS" >&2; exit 2; }

SERVING_JAR="${SERVING_JAR:-$HOME/sportfrenzy/jars/sportfrenzy-serving-0.1.0-all.jar}"
HBASE_SITE="${HBASE_SITE:-/etc/hbase/conf/hbase-site.xml}"
SERVING_NAMESPACE="${SERVING_NAMESPACE:-sf}"
SERVING_WRITE_PARTITIONS="${SERVING_WRITE_PARTITIONS:-12}"
SERVING_LEADERBOARD_SIZE="${SERVING_LEADERBOARD_SIZE:-100}"

[[ -s "$SERVING_JAR" ]] || { echo "Missing serving JAR: $SERVING_JAR" >&2; exit 1; }
[[ -s "$HBASE_SITE" ]] || { echo "Missing HBase site configuration: $HBASE_SITE" >&2; exit 1; }
command -v spark-submit >/dev/null || { echo "spark-submit not found" >&2; exit 1; }

spark-submit \
  --master yarn \
  --deploy-mode client \
  --conf spark.dynamicAllocation.maxExecutors=8 \
  --conf spark.dynamicAllocation.initialExecutors=2 \
  --files "$HBASE_SITE" \
  --class com.sportfrenzy.serving.ServingPublisher \
  "$SERVING_JAR" \
  --action "$ACTION" \
  --hdfs-base "$HDFS_BASE" \
  --batch-run "$BATCH_RUN" \
  --extended-run "$EXTENDED_RUN" \
  --snapshot "$SNAPSHOT" \
  --namespace "$SERVING_NAMESPACE" \
  --views "$VIEWS" \
  --season "$SEASON" \
  --leaderboard-size "$SERVING_LEADERBOARD_SIZE" \
  --max-partitions "$SERVING_WRITE_PARTITIONS"
