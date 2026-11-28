#!/usr/bin/env bash
set -euo pipefail
: "${HDFS_BASE:?Source config/cluster.env first}"
BATCH_RUN="${1:-history_all_001}"
EXTENDED_RUN="${2:-extended_all_001}"
echo "HDFS_BASE=$HDFS_BASE"
echo "HBase version:"
hbase version | head -8
SITE="${HBASE_SITE:-/etc/hbase/conf/hbase-site.xml}"
[[ -s "$SITE" ]] || { echo "Missing HBase configuration at $SITE" >&2; exit 1; }
echo "HBase config present: $SITE"
echo "Source snapshot markers:"
hdfs dfs -cat "$HDFS_BASE/gold/runs/$BATCH_RUN/_BATCH_READY"
hdfs dfs -cat "$HDFS_BASE/gold/runs/$EXTENDED_RUN/_EXTENDED_READY"
echo "HBase status (shell):"
printf "status 'simple'\n" | hbase shell -n