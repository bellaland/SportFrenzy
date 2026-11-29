package com.sportfrenzy.speed

import java.io.File
import java.nio.charset.StandardCharsets
import java.time.Instant
import java.util.Base64
import scala.collection.JavaConverters._
import scala.collection.mutable
import com.fasterxml.jackson.databind.{JsonNode, ObjectMapper}
import org.apache.hadoop.fs.Path
import org.apache.hadoop.hbase.{HBaseConfiguration, TableName}
import org.apache.hadoop.hbase.client._
import org.apache.hadoop.hbase.util.Bytes
import org.apache.spark.SparkFiles
import org.apache.spark.sql.{DataFrame, SparkSession}
import org.apache.spark.sql.streaming.Trigger

/** One writer per feedback checkpoint/table. The game index is authoritative;
  * replaying a failed batch repairs the user index and recomputes summaries.
  * Only ciphertext and pseudonymous user keys enter this pipeline. */
object FeedbackStreaming {
  private val family = Bytes.toBytes("d")
  private val json = Bytes.toBytes("json")
  private val mapper = new ObjectMapper()
  private def env(k: String): String = sys.env.getOrElse(k, sys.error(s"Missing $k"))
  private def enc(s: String): String = Base64.getUrlEncoder.withoutPadding()
    .encodeToString(s.getBytes(StandardCharsets.UTF_8))
  private def txt(n: JsonNode, k: String): String = {
    val v = n.path(k); if (v.isTextual) v.asText() else ""
  }
  private def revision(n: JsonNode): String = {
    val ms = Instant.parse(txt(n,"createdAt")).toEpochMilli
    require(ms >= 0, "invalid timestamp")
    f"$ms%019d|${txt(n,"id")}"
  }
  private def validate(raw: String): Option[JsonNode] = {
    try {
      val n = mapper.readTree(raw)
      require(n != null && n.isObject)
      require(txt(n,"schemaVersion") == "feedback-1.0")
      require(txt(n,"entityId").matches("[A-Za-z0-9:._|\\-]{3,256}"))
      require(txt(n,"userKey").matches("[a-f0-9]{64}"))
      require(txt(n,"id").matches("[a-f0-9-]{36}"))
      require(n.path("rating").isIntegralNumber && n.path("rating").canConvertToInt &&
        n.path("rating").asInt() >= 1 && n.path("rating").asInt() <= 5)
      val cipher = txt(n,"encryptedComment")
      require(cipher.length <= 2200 && cipher.matches("[A-Za-z0-9_-]{16}\\.[A-Za-z0-9_-]*\\.[A-Za-z0-9_-]{22}"))
      revision(n)
      // Rebuild an explicit allowlist of fields. Never persist arbitrary extra fields.
      val clean = mapper.createObjectNode()
      Seq("schemaVersion","entityId","userKey","id","createdAt","encryptedComment")
        .foreach(k => clean.put(k, txt(n,k)))
      clean.put("rating", n.path("rating").asInt())
      Some(clean)
    } catch { case scala.util.control.NonFatal(_) => None }
  }
  private def get(t: Table, key: String): Option[JsonNode] = {
    val r = t.get(new Get(Bytes.toBytes(key)).addColumn(family,json))
    Option(r.getValue(family,json)).map(b => mapper.readTree(b))
  }
  private def put(t: Table, key: String, value: JsonNode): Unit = {
    val p = new Put(Bytes.toBytes(key))
    p.addColumn(family,json,mapper.writeValueAsBytes(value))
    t.put(p)
  }
  private def scan(t: Table, prefix: String)(consume: (String, JsonNode) => Unit): Unit = {
    val s = new Scan().setRowPrefixFilter(Bytes.toBytes(prefix)).addColumn(family,json)
    val scanner = t.getScanner(s)
    try scanner.iterator().asScala.foreach { r =>
      val value = r.getValue(family,json)
      if (value != null) consume(Bytes.toString(r.getRow),mapper.readTree(value))
    } finally scanner.close()
  }
  private def summary(t: Table, key: String, count: Long, sum: Long): Unit = {
    val n = mapper.createObjectNode()
    n.put("responses",count); n.put("ratingSum",sum)
    if (count == 0) n.putNull("averageRating")
    else n.put("averageRating", math.round(sum.toDouble / count * 100).toDouble / 100)
    n.put("mode","distributed_feedback")
    put(t,key,n)
  }
  private def process(batch: DataFrame, t: Table, id: Long): Unit = {
    val touched = mutable.Set.empty[String]
    var valid = 0L; var rejected = 0L
    // Bounded micro-batches; the single driver owns all mutations and aggregates.
    batch.toLocalIterator().asScala.foreach { row =>
      validate(row.getAs[String]("payload")) match {
        case None => rejected += 1
        case Some(n) =>
          val game = enc(txt(n,"entityId")); val user = txt(n,"userKey")
          val g = s"g|$game|$user"; val u = s"u|$user|$game"
          val winner = get(t,g) match {
            case Some(old) if revision(old).compareTo(revision(n)) >= 0 => old
            case _ => put(t,g,n); n
          }
          // Even a duplicate or stale message repairs this index after a crash.
          put(t,u,winner)
          touched += game; valid += 1
      }
    }
    touched.foreach { game =>
      var count = 0L; var sum = 0L
      scan(t,s"g|$game|"){ (_,n) => count += 1; sum += n.path("rating").asInt() }
      summary(t,s"s|$game",count,sum)
    }
    if (touched.nonEmpty) {
      var count = 0L; var sum = 0L
      scan(t,"s|"){ (key,n) =>
        if (key != "s|all") { count += n.path("responses").asLong(); sum += n.path("ratingSum").asLong() }
      }
      summary(t,"s|all",count,sum)
    }
    println(s"FEEDBACK BATCH WRITTEN: $id valid=$valid rejected=$rejected games=${touched.size}")
  }
  def main(args: Array[String]): Unit = {
    require(args.length == 2 && Set("smoke","live").contains(args(0)) && Set("once","continuous").contains(args(1)),
      "Usage: FeedbackStreaming smoke|live once|continuous")
    val smoke = args(0) == "smoke"
    val spark = SparkSession.builder().appName(s"SportFrenzyFeedback_${args(0)}").getOrCreate()
    spark.sparkContext.setLogLevel("WARN")
    val conf = HBaseConfiguration.create()
    val local = new File(SparkFiles.get("hbase-site.xml"))
    if(local.isFile) conf.addResource(new Path(local.toURI))
    val conn = ConnectionFactory.createConnection(conf)
    val tableName = TableName.valueOf(if(smoke) "sf:bellahe_feedback_smoke_v1" else "sf:bellahe_feedback_v1")
    try {
      val admin = conn.getAdmin
      try {
        if(!admin.tableExists(tableName)) admin.createTable(TableDescriptorBuilder.newBuilder(tableName)
          .setColumnFamily(ColumnFamilyDescriptorBuilder.newBuilder(family).setMaxVersions(1).build()).build())
      } finally admin.close()
      val t = conn.getTable(tableName)
      try {
        val source = spark.readStream.format("kafka")
          .option("kafka.bootstrap.servers",env("KAFKA_BROKERS"))
          .option("subscribe",if(smoke) "bellahe.sportfrenzy.smoke" else env("KAFKA_FEEDBACK_TOPIC"))
          .option("kafka.security.protocol","SASL_SSL")
          .option("kafka.sasl.mechanism","AWS_MSK_IAM")
          .option("kafka.sasl.jaas.config","software.amazon.msk.auth.iam.IAMLoginModule required;")
          .option("kafka.sasl.client.callback.handler.class","software.amazon.msk.auth.iam.IAMClientCallbackHandler")
          .option("kafka.group.id",if(smoke) "bellahe-sportfrenzy-feedback-smoke" else "bellahe-sportfrenzy-feedback-v1")
          .option("startingOffsets","earliest").option("failOnDataLoss","true")
          .option("maxOffsetsPerTrigger","500").load().selectExpr("CAST(value AS STRING) AS payload")
        val checkpoint = env("SPEED_CHECKPOINT_BASE") + (if(smoke) "/feedback-smoke-v1" else "/feedback-v1")
        val trigger = if(args(1)=="once") Trigger.AvailableNow() else Trigger.ProcessingTime("5 seconds")
        val query = source.writeStream.option("checkpointLocation",checkpoint).trigger(trigger)
          .foreachBatch((batch: DataFrame,id: Long) => process(batch,t,id)).start()
        println(s"FEEDBACK STREAM STARTED: ${query.id} table=$tableName")
        query.awaitTermination()
      } finally t.close()
    } finally { conn.close(); spark.stop() }
  }
}
