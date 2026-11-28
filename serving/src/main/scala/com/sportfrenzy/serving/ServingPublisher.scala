package com.sportfrenzy.serving

import java.nio.charset.StandardCharsets
import org.apache.hadoop.fs.{FileSystem, Path}
import org.apache.spark.sql.SparkSession

object ServingPublisher {
  final case class Options(base: String, batchRun: String, extendedRun: String,
                           snapshot: String, namespace: String, action: String, seasonTag: String, views: Seq[String],
                           leaderboardLimit: Int, maxPartitions: Int) {
    def sources: ServingViews.Sources = ServingViews.Sources(base, batchRun, extendedRun)
    def root: String = s"$base/serving/runs/$snapshot"
  }

  def parse(args: Array[String]): Options = {
    require(args.length % 2 == 0, "All options must be --name value pairs")
    val accepted = Set("--hdfs-base", "--batch-run", "--extended-run", "--snapshot",
      "--namespace", "--action", "--season", "--views", "--leaderboard-size", "--max-partitions")
    val pairs = args.grouped(2).toSeq.map { entry =>
      require(accepted.contains(entry(0)), s"Unknown option ${entry(0)}")
      entry(0) -> entry(1)
    }
    require(pairs.map(_._1).distinct.size == pairs.size, "Duplicate options")
    val m = pairs.toMap
    def required(k: String): String = m.getOrElse(k,
      throw new IllegalArgumentException(s"Missing required $k"))
    val base = required("--hdfs-base").stripSuffix("/")
    require(base.startsWith("/") || base.startsWith("hdfs://"), "HDFS base must be absolute")
    val batchRun = required("--batch-run")
    val extendedRun = required("--extended-run")
    val snapshot = required("--snapshot")
    Seq(batchRun, extendedRun, snapshot).foreach { id =>
      require(id.matches("[A-Za-z][A-Za-z0-9_]{0,63}"), s"Unsafe run ID: $id")
    }
    val namespace = m.getOrElse("--namespace", "sf")
    require(namespace.matches("[a-z][a-z0-9_]{0,30}"), "Unsafe HBase namespace")
    val action = m.getOrElse("--action", "publish")
    require(Set("publish", "verify", "activate").contains(action), "action: publish|verify|activate")
    val seasonTag = m.getOrElse("--season", "all")
    require(seasonTag == "all" || seasonTag.matches("[0-9]{4}"), "season: all or YYYY")
    val requested = m.getOrElse("--views", "all")
    val views = requested match {
      case "all" => ServingViews.names
      case "core" => ServingViews.core
      case "plays" => Seq("game_plays")
      case other => other.split(",").toSeq
    }
    require(views.nonEmpty && views.distinct.size == views.size &&
      views.forall(ServingViews.names.contains), s"Invalid view selection: $requested")
    val leaderboardLimit = m.getOrElse("--leaderboard-size", "100").toInt
    val maxPartitions = m.getOrElse("--max-partitions", "12").toInt
    require(leaderboardLimit >= 1 && leaderboardLimit <= 1000, "leaderboard-size: 1-1000")
    require(maxPartitions >= 1 && maxPartitions <= 128, "max-partitions: 1-128")
    Options(base, batchRun, extendedRun, snapshot, namespace, action, seasonTag,
      views, leaderboardLimit, maxPartitions)
  }

  private def fs(spark: SparkSession, path: String): FileSystem =
    new Path(path).getFileSystem(spark.sparkContext.hadoopConfiguration)

  private def readText(spark: SparkSession, filename: String): String = {
    val p = new Path(filename)
    val filesystem = fs(spark, filename)
    require(filesystem.exists(p), s"Required marker is missing: $filename")
    val stream = filesystem.open(p)
    try scala.io.Source.fromInputStream(stream, "UTF-8").mkString
    finally stream.close()
  }

  private def parseText(contents: String): Map[String, String] =
    contents.split("\\n").filter(_.contains("=")).map { line =>
      val p = line.indexOf('=')
      line.substring(0, p) -> line.substring(p + 1)
    }.toMap

  private def writeText(spark: SparkSession, filename: String, data: String): Unit = {
    val p = new Path(filename)
    val filesystem = fs(spark, filename)
    filesystem.mkdirs(p.getParent)
    require(!filesystem.exists(p), s"Marker already exists: $filename")
    val out = filesystem.create(p, false)
    try out.write(data.getBytes(StandardCharsets.UTF_8))
    finally out.close()
  }

  private def marker(opts: Options, name: String): String =
    s"${opts.root}/_VIEW_${name}.txt"

  private def checkSources(spark: SparkSession, opts: Options): Unit = {
    val base = parseText(readText(spark,
      s"${opts.base}/gold/runs/${opts.batchRun}/_BATCH_READY"))
    val extension = parseText(readText(spark,
      s"${opts.base}/gold/runs/${opts.extendedRun}/_EXTENDED_READY"))
    require(base.get("status").contains("ready") && base.get("season").contains(opts.seasonTag),
      "Base run must be a ready batch matching --season")
    require(extension.get("status").contains("ready") &&
      extension.get("season").contains(opts.seasonTag) &&
      extension.get("mode").contains("all") &&
      extension.get("base_run_id").contains(opts.batchRun),
      "Extended run must be ready, mode=all, and match --season and the selected base run")
  }

  private def maybeReady(spark: SparkSession, opts: Options): Unit = {
    val files = fs(spark, opts.root)
    val complete = ServingViews.names.forall { name =>
      files.exists(new Path(marker(opts, name)))
    }
    val path = new Path(s"${opts.root}/_SERVING_READY")
    if (complete && !files.exists(path)) {
      writeText(spark, path.toString,
        s"snapshot=${opts.snapshot}\nbatch_run=${opts.batchRun}\n" +
          s"extended_run=${opts.extendedRun}\nnamespace=${opts.namespace}\n" +
          s"season=${opts.seasonTag}\nviews=8\nstatus=ready\n")
      println(s"SERVING READY: $path")
    } else if (!complete) {
      val missing = ServingViews.names.filterNot { n =>
        files.exists(new Path(marker(opts, n)))
      }
      println(s"SNAPSHOT PARTIAL: missing ${missing.mkString(",")}")
    }
  }

  private def publish(spark: SparkSession, opts: Options): Unit = {
    val files = fs(spark, opts.root)
    require(!files.exists(new Path(s"${opts.root}/_SERVING_READY")),
      "Snapshot is already ready; create a new snapshot ID")
    opts.views.foreach { name =>
      require(!files.exists(new Path(marker(opts, name))),
        s"View $name already published for snapshot ${opts.snapshot}")
    }
    HBaseStore.ensureTables(opts.namespace, opts.snapshot, opts.views)
    opts.views.foreach { name =>
      println(s"PREPARING VIEW: $name")
      val df = ServingViews.make(spark, opts.sources, name, opts.leaderboardLimit)
      val rowCount = df.count()
      require(rowCount > 0L, s"Refusing to publish unexpectedly empty view: $name")
      val firstKey = df.select("row_key").limit(1).collect().head.getString(0)
      if (name != "game_plays") {
        val dupes = df.groupBy("row_key").count().filter("count > 1")
        require(dupes.limit(1).count() == 0L, s"Duplicate serving key in $name")
      }
      HBaseStore.writeRows(df, opts.namespace, name, opts.snapshot, opts.maxPartitions)
      require(HBaseStore.sampleExists(opts.namespace, name, opts.snapshot, firstKey),
        s"HBase sample Get failed after publishing $name")
      writeText(spark, marker(opts, name),
        s"view=$name\ntable=${HBaseStore.table(opts.namespace, name, opts.snapshot)}\n" +
          s"rows=$rowCount\nsample_key=$firstKey\nstatus=ready\n")
      println(s"PUBLISHED: $name rows=$rowCount sample=$firstKey")
    }
    maybeReady(spark, opts)
  }

  private def verify(spark: SparkSession, opts: Options): Unit = {
    val ready = parseText(readText(spark, s"${opts.root}/_SERVING_READY"))
    require(ready.get("status").contains("ready") &&
      ready.get("batch_run").contains(opts.batchRun) &&
      ready.get("extended_run").contains(opts.extendedRun) &&
      ready.get("namespace").contains(opts.namespace) &&
      ready.get("season").contains(opts.seasonTag),
      "Serving snapshot marker does not match the selected source runs/namespace")
    ServingViews.names.foreach { name =>
      val manifest = parseText(readText(spark, marker(opts, name)))
      require(manifest.get("view").contains(name) &&
        manifest.get("status").contains("ready"), s"Invalid manifest: $name")
      require(manifest.get("table").contains(
        HBaseStore.table(opts.namespace, name, opts.snapshot).getNameAsString),
        s"Wrong physical table for $name")
      require(manifest.getOrElse("rows", "0").toLong > 0L,
        s"View $name has no published source rows")
      val sampleKey = manifest.getOrElse("sample_key", "")
      require(sampleKey.nonEmpty &&
        HBaseStore.sampleExists(opts.namespace, name, opts.snapshot, sampleKey),
        s"Sample Get failed for $name")
      println(s"VERIFIED: $name rows=${manifest("rows")} HBase-sample=OK")
    }
    println(s"SERVING SNAPSHOT VERIFIED: ${opts.snapshot}")
  }

  def main(args: Array[String]): Unit = {
    val opts = parse(args)
    val spark = SparkSession.builder()
      .appName(s"SportFrenzyServing_${opts.action}_${opts.snapshot}")
      .getOrCreate()
    try {
      spark.conf.set("spark.sql.session.timeZone", "UTC")
      checkSources(spark, opts)
      opts.action match {
        case "publish" => publish(spark, opts)
        case "verify" => verify(spark, opts)
        case "activate" =>
          verify(spark, opts)
          HBaseStore.activate(opts.namespace, opts.snapshot, opts.batchRun, opts.extendedRun)
          println(s"ACTIVE SERVING SNAPSHOT: ${opts.snapshot} (namespace ${opts.namespace})")
      }
    } finally spark.stop()
  }
}
