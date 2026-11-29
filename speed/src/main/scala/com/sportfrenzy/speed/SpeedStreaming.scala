package com.sportfrenzy.speed

import java.io.File
import java.time.Instant
import java.time.format.DateTimeParseException

import com.fasterxml.jackson.core.JsonProcessingException
import com.fasterxml.jackson.databind.{JsonNode, ObjectMapper}

import org.apache.hadoop.hbase.{HBaseConfiguration, TableName}
import org.apache.hadoop.hbase.client._
import org.apache.hadoop.hbase.util.Bytes
import org.apache.hadoop.fs.Path

import org.apache.spark.SparkFiles
import org.apache.spark.sql.{DataFrame, Row, SparkSession}
import org.apache.spark.sql.streaming.Trigger

object SpeedStreaming {

  private val family = Bytes.toBytes("d")
  private val jsonCol = Bytes.toBytes("json")
  private val revisionCol = Bytes.toBytes("revision")

  private val prefix = "sf:bellahe_"

  private def env(name: String): String =
    sys.env.getOrElse(name,
      throw new IllegalArgumentException(s"Missing $name"))

  private def connection(): Connection = {
    val conf = HBaseConfiguration.create()

    val localized =
      new File(SparkFiles.get("hbase-site.xml"))

    if (localized.isFile) {
      conf.addResource(new Path(localized.toURI))
    }

    ConnectionFactory.createConnection(conf)
  }

  private def ensureTables(names: Seq[String]): Unit = {
    val conn = connection()
    val admin = conn.getAdmin

    try {
      names.foreach { name =>
        val table = TableName.valueOf(prefix + name)

        if (!admin.tableExists(table)) {
          val descriptor =
            TableDescriptorBuilder.newBuilder(table)
              .setColumnFamily(
                ColumnFamilyDescriptorBuilder
                  .newBuilder(family)
                  .setMaxVersions(1)
                  .build()
              )
              .build()

          admin.createTable(descriptor)
        }

        println(s"SPEED TABLE READY: $table")
      }
    } finally {
      admin.close()
      conn.close()
    }
  }

  private def text(node: JsonNode, key: String): String = {
    val value = node.path(key)
    if (value.isTextual) value.asText() else ""
  }

  private def revision(node: JsonNode): String = {
    val observed =
      Instant.parse(text(node, "observedAt")).toEpochMilli

    val sourceTime = text(node, "sourceUpdatedAt")

    val effective =
      if (sourceTime.isEmpty) observed
      else Instant.parse(sourceTime).toEpochMilli

    require(observed >= 0 && effective >= 0,
      "Invalid revision time")

    val id = text(node, "messageId")

    // A deterministic ordering survives retries.
    f"$effective%019d|$observed%019d|$id"
  }

  private def upsert(
      table: Table,
      key: String,
      payload: String,
      version: String,
      immutable: Boolean
  ): Unit = {

    val row = Bytes.toBytes(key)
    var attempt = 0
    var finished = false

    while (!finished && attempt < 20) {

      attempt += 1

      val existing = table.get(
        new Get(row).addColumn(family, revisionCol)
      )

      val old = existing.getValue(family, revisionCol)

      if (old != null &&
          (immutable ||
           Bytes.toString(old).compareTo(version) >= 0)) {

        finished = true

      } else {

        val put = new Put(row)

        put.addColumn(
          family, jsonCol, Bytes.toBytes(payload)
        )

        put.addColumn(
          family, revisionCol, Bytes.toBytes(version)
        )

        val condition =
          table.checkAndMutate(row, family)
            .qualifier(revisionCol)

        finished =
          if (old == null)
            condition.ifNotExists().thenPut(put)
          else
            condition.ifEquals(old).thenPut(put)
      }
    }

    require(finished,
      s"Conditional HBase update exhausted retries: $key")
  }

  private case class Mutation(
      table: String,
      key: String,
      json: String,
      version: String,
      immutable: Boolean
  )

  private def decode(
      mapper: ObjectMapper,
      raw: String,
      topic: String,
      routing: Map[String, String],
      smoke: Boolean
  ): Mutation = {

    val node = mapper.readTree(raw)

    require(node != null && node.isObject,
      "Expected JSON object")

    val kind = text(node, "kind")
    val source = text(node, "source")
    val entity = text(node, "entityId")
    val id = text(node, "messageId")

    require(text(node, "schemaVersion") == "1.0",
      "Unsupported schema")

    require(id.matches("[a-f0-9]{64}"),
      "Invalid message ID")

    require(entity.nonEmpty && entity.length <= 256,
      "Invalid entity ID")

    require(node.path("data").isObject,
      "Invalid data")

    require(node.path("isReplay").isBoolean,
      "Invalid replay flag")

    require(Set("score", "event", "play").contains(kind),
      "Invalid kind")

    val replay = node.path("isReplay").asBoolean()

    val allowed = Set(
      "sportstats",
      "ticketmaster",
      "mlb_stats_api",
      "retrosheet_replay"
    )

    require(allowed.contains(source) ||
      (smoke && source == "demo"),
      "Unsupported source")

    val version = revision(node)

    if (smoke) {

      require(source == "demo",
        "Smoke mode accepts demo observations only")

      Mutation("speed_smoke", entity,
        raw, version, false)

    } else if (replay) {

      require(routing(topic) == "replay",
        "Replay on incorrect topic")

      val session = text(node, "sessionId")

      require(session.matches("[A-Za-z0-9_-]{1,128}"),
        "Invalid replay session")

      Mutation(
        "replay_events",
        s"$session|$entity|$id",
        raw, version, true
      )

    } else {

      require(
        (kind == "score" && routing(topic) == "score") ||
        (kind == "event" && routing(topic) == "event"),
        "Incorrect topic or message kind"
      )

      val table =
        if (kind == "score") "live_game_state"
        else "live_event_state"

      Mutation(table, entity, raw, version, false)
    }
  }

  private def processPartition(
      rows: Iterator[Row],
      names: Seq[String],
      routing: Map[String, String],
      smoke: Boolean
  ): Unit = {

    if (!rows.hasNext) return

    val mapper = new ObjectMapper()
    val conn = connection()

    val tables = names.map { name =>
      name -> conn.getTable(
        TableName.valueOf(prefix + name)
      )
    }.toMap

    val rejected =
      if (smoke) "speed_smoke_rejected"
      else "speed_rejected"

    try {

      rows.foreach { row =>

        val topic = row.getAs[String]("topic")
        val partition = row.getAs[Int]("partition")
        val offset = row.getAs[Long]("offset")
        val raw = row.getAs[String]("payload")

        def reject(): Unit = {
          val key = s"$topic|$partition|$offset"

          val metadata = mapper.createObjectNode()

          metadata.put("topic", topic)
          metadata.put("partition", partition)
          metadata.put("offset", offset)
          metadata.put("reason", "invalid_envelope")

          // Never include private raw payloads.
          val put = new Put(Bytes.toBytes(key))

          put.addColumn(
            family, jsonCol,
            Bytes.toBytes(metadata.toString)
          )

          tables(rejected).put(put)
        }

        val mutation =
          try {
            require(raw != null, "Missing payload")
            Some(decode(
              mapper, raw, topic, routing, smoke
            ))
          } catch {
            case _: IllegalArgumentException =>
              reject()
              None

            case _: JsonProcessingException =>
              reject()
              None

            case _: DateTimeParseException =>
              reject()
              None
          }

        mutation.foreach { m =>
          upsert(
            tables(m.table),
            m.key,
            m.json,
            m.version,
            m.immutable
          )
        }
      }

    } finally {
      tables.values.foreach(_.close())
      conn.close()
    }
  }

  def main(args: Array[String]): Unit = {

    require(
      args.length == 2 &&
      Set("smoke", "live").contains(args(0)) &&
      Set("once", "continuous").contains(args(1)),
      "Usage: SpeedStreaming smoke|live once|continuous"
    )

    val smoke = args(0) == "smoke"
    val once = args(1) == "once"

    val spark = SparkSession.builder()
      .appName(s"SportFrenzySpeed_${args(0)}")
      .getOrCreate()

    spark.sparkContext.setLogLevel("WARN")

    try {

      val routing =
        if (smoke) {
          Map("bellahe.sportfrenzy.smoke" -> "smoke")
        } else {
          Map(
            env("KAFKA_SCORE_TOPIC") -> "score",
            env("KAFKA_EVENT_TOPIC") -> "event",
            env("KAFKA_REPLAY_TOPIC") -> "replay"
          )
        }

      val tables =
        if (smoke)
          Seq("speed_smoke", "speed_smoke_rejected")
        else
          Seq(
            "live_game_state",
            "live_event_state",
            "replay_events",
            "speed_rejected"
          )

      ensureTables(tables)

      val checkpoint =
        env("SPEED_CHECKPOINT_BASE") +
          (if (smoke) "/smoke-hbase-v1"
           else "/live-v1")

      val group =
        if (smoke) "bellahe-sportfrenzy-smoke"
        else "bellahe-sportfrenzy-speed-v1"

      val stream = spark.readStream
        .format("kafka")
        .option("kafka.bootstrap.servers",
          env("KAFKA_BROKERS"))
        .option("subscribe",
          routing.keys.toSeq.sorted.mkString(","))
        .option("kafka.security.protocol", "SASL_SSL")
        .option("kafka.sasl.mechanism", "AWS_MSK_IAM")
        .option(
          "kafka.sasl.jaas.config",
          "software.amazon.msk.auth.iam.IAMLoginModule required;"
        )
        .option(
          "kafka.sasl.client.callback.handler.class",
          "software.amazon.msk.auth.iam.IAMClientCallbackHandler"
        )
        .option("kafka.group.id", group)
        .option("startingOffsets", "earliest")
        .option("failOnDataLoss", "true")
        .option("maxOffsetsPerTrigger", "2000")
        .load()
        .selectExpr(
          "CAST(value AS STRING) AS payload",
          "topic",
          "partition",
          "offset"
        )

      val trigger =
        if (once) Trigger.AvailableNow()
        else Trigger.ProcessingTime("15 seconds")

      val query = stream.writeStream
        .option("checkpointLocation", checkpoint)
        .trigger(trigger)
        .foreachBatch {
          (batch: DataFrame, batchId: Long) =>

            batch.coalesce(2).rdd.foreachPartition {
              rows =>
                processPartition(
                  rows, tables, routing, smoke
                )
            }

            println(
              s"SPEED MICRO-BATCH COMMITTED: $batchId"
            )
        }
        .start()

      println(
        s"SPEED STREAM STARTED: ${query.id}"
      )

      query.awaitTermination()

    } finally {
      spark.stop()
    }
  }
}
