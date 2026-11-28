package com.sportfrenzy.serving

import java.io.File
import java.nio.charset.StandardCharsets
import org.apache.hadoop.conf.Configuration
import org.apache.hadoop.fs.Path
import org.apache.hadoop.hbase.{HBaseConfiguration, NamespaceDescriptor, TableName}
import org.apache.hadoop.hbase.client._
import org.apache.hadoop.hbase.util.Bytes
import org.apache.spark.SparkFiles
import org.apache.spark.sql.DataFrame
import org.apache.spark.sql.functions._

object HBaseStore {
  val family: Array[Byte] = Bytes.toBytes("d")
  val jsonQualifier: Array[Byte] = Bytes.toBytes("json")
  val activeQualifier: Array[Byte] = Bytes.toBytes("snapshot")

  def config(): Configuration = {
    val conf = HBaseConfiguration.create()
    val localized = new File(SparkFiles.get("hbase-site.xml"))
    if (localized.isFile) conf.addResource(new Path(localized.toURI))
    conf
  }

  def table(namespace: String, view: String, snapshot: String): TableName =
    TableName.valueOf(namespace, s"${view}__${snapshot}")

  def ensureTables(namespace: String, snapshot: String, names: Seq[String]): Unit = {
    val connection = ConnectionFactory.createConnection(config())
    val admin = connection.getAdmin
    try {
      try admin.getNamespaceDescriptor(namespace)
      catch {
        case _: org.apache.hadoop.hbase.NamespaceNotFoundException =>
          admin.createNamespace(NamespaceDescriptor.create(namespace).build())
      }
      val catalog = TableName.valueOf(namespace, "catalog")
      val target = names.map(name => table(namespace, name, snapshot)) :+ catalog
      target.foreach { name =>
        if (!admin.tableExists(name)) {
          val descriptor = TableDescriptorBuilder.newBuilder(name)
            .setColumnFamily(ColumnFamilyDescriptorBuilder.newBuilder(family)
              .setMaxVersions(1).build())
            .build()
          if (name.getQualifierAsString.startsWith("game_plays__")) {
            val splitKeys = "123456789abcdef".map(c => Bytes.toBytes(s"$c|")).toArray
            admin.createTable(descriptor, splitKeys)
          } else admin.createTable(descriptor)
          println(s"CREATED: ${name.getNameAsString}")
        }
      }
    } finally {
      admin.close()
      connection.close()
    }
  }

  def writeRows(df: DataFrame, namespace: String, view: String, snapshot: String,
                maxPartitions: Int): Unit = {
    val payloadCols = df.columns.filterNot(_ == "row_key").map(col)
    val formatted = df.select(col("row_key"),
      to_json(struct(payloadCols: _*), Map("ignoreNullFields" -> "false")).as("payload_json"))
    val bounded = if (formatted.rdd.getNumPartitions > maxPartitions)
      formatted.coalesce(maxPartitions) else formatted
    val t = table(namespace, view, snapshot).getNameAsString
    bounded.rdd.foreachPartition { iter =>
      val connection = ConnectionFactory.createConnection(config())
      val mutator = connection.getBufferedMutator(new BufferedMutatorParams(TableName.valueOf(t))
        .writeBufferSize(4L * 1024L * 1024L))
      try {
        iter.foreach { row =>
          val key = row.getString(0)
          val json = row.getString(1)
          val put = new Put(Bytes.toBytes(key))
          put.addColumn(family, jsonQualifier, json.getBytes(StandardCharsets.UTF_8))
          mutator.mutate(put)
        }
        mutator.flush()
      } finally {
        mutator.close()
        connection.close()
      }
    }
  }

  def sampleExists(namespace: String, view: String, snapshot: String, key: String): Boolean = {
    val connection = ConnectionFactory.createConnection(config())
    val t = connection.getTable(table(namespace, view, snapshot))
    try {
      val result = t.get(new Get(Bytes.toBytes(key)).addColumn(family, jsonQualifier))
      result != null && !result.isEmpty
    } finally {
      t.close()
      connection.close()
    }
  }

  def activate(namespace: String, snapshot: String, batchRun: String,
               extendedRun: String): Unit = {
    val connection = ConnectionFactory.createConnection(config())
    val t = connection.getTable(TableName.valueOf(namespace, "catalog"))
    try {
      val put = new Put(Bytes.toBytes("active"))
      val details = Map("snapshot" -> snapshot, "batch_run" -> batchRun,
        "extended_run" -> extendedRun,
        "updated_at" -> java.time.Instant.now().toString)
      details.foreach { case (qualifier, value) =>
        put.addColumn(family, Bytes.toBytes(qualifier), Bytes.toBytes(value))
      }
      t.put(put)
    } finally {
      t.close()
      connection.close()
    }
  }
}