
run_streaming() {
    (
        set -euo pipefail

        cd "$HOME/sportfrenzy"
        source config/cluster.env

        SQL_JAR=/usr/lib/spark/connector/lib/spark-sql-kafka-0-10_2.12-3.5.8-amzn-0.jar

        TOKEN_JAR=/usr/lib/spark/connector/lib/spark-token-provider-kafka-0-10_2.12-3.5.8-amzn-0.jar

        MODULE="$1"
        MODE="$2"
        TRIGGER="$3"

        case "$MODULE" in
            speed)
                CLASS=com.sportfrenzy.speed.SpeedStreaming
                JAR=jars/sportfrenzy-speed-0.1.0-all.jar
                ;;
            feedback)
                CLASS=com.sportfrenzy.speed.FeedbackStreaming
                JAR=jars/sportfrenzy-speed-feedback-v1.jar
                ;;
            *)
                echo "Unsupported streaming module"
                exit 1
                ;;
        esac

        test -f "$JAR"
        mkdir -p logs

        spark-submit \
          --master yarn \
          --deploy-mode client \
          --conf spark.sql.shuffle.partitions=4 \
          --conf spark.dynamicAllocation.maxExecutors=2 \
          --conf spark.dynamicAllocation.initialExecutors=1 \
          --files /etc/hbase/conf/hbase-site.xml \
          --jars "$SQL_JAR,$TOKEN_JAR" \
          --class "$CLASS" \
          "$JAR" \
          "$MODE" "$TRIGGER" \
          2>&1 | tee -a "logs/${MODULE}_${MODE}_${TRIGGER}.log"
    )
}

run_speed() {
    run_streaming speed "$@"
}

run_feedback() {
    run_streaming feedback "$@"
}

