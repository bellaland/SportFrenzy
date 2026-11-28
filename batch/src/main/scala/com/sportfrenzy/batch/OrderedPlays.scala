package com.sportfrenzy.batch

import com.univocity.parsers.csv.{CsvParser, CsvParserSettings}
import org.apache.hadoop.io.{LongWritable, Text}
import org.apache.hadoop.mapreduce.lib.input.TextInputFormat
import org.apache.spark.sql.{DataFrame, Row, SparkSession}
import org.apache.spark.sql.types.{LongType, StringType, StructField, StructType}

object OrderedPlays {
  def load(spark: SparkSession, base: String): DataFrame = {
    val spec = BronzeSchemas.get("retrosheet", "plays.csv")
    val conf = spark.sparkContext.hadoopConfiguration
    val source = spark.sparkContext
      .newAPIHadoopFile[LongWritable, Text, TextInputFormat](
        spec.path(base), classOf[TextInputFormat],
        classOf[LongWritable], classOf[Text], conf)

    val width = spec.columns.length
    val rows = source.mapPartitions { partition =>
      val settings = new CsvParserSettings()
      settings.setMaxColumns(width + 10)
      settings.setMaxCharsPerColumn(200000)
      settings.setHeaderExtractionEnabled(false)
      settings.setNullValue(null)
      settings.setEmptyValue("")
      val parser = new CsvParser(settings)
      partition.map { case (offsetWritable, textWritable) =>
        val offset = offsetWritable.get()
        val line = textWritable.toString
        var error: String = null
        var values: Array[String] = null
        try {
          values = parser.parseLine(line)
          if (values == null || values.length != width)
            error = s"field_count_${if (values == null) 0 else values.length}_expected_$width"
        } catch {
          case e: Exception => error = s"csv_parse_${e.getClass.getSimpleName}"
        }
        if (error != null) values = Array.fill[String](width)(null)
        // Input offset 0 is exactly the CSV header; drop it below.
        Row.fromSeq(Seq[Any](offset, error, if (error == null) null else line.take(500)) ++ values.toSeq)
      }
    }
    val schema = StructType(
      Seq(
        StructField("source_byte_offset", LongType, nullable = false),
        StructField("parse_error", StringType, nullable = true),
        StructField("raw_excerpt", StringType, nullable = true)
      ) ++ spec.columns.map(c => StructField(c, StringType, nullable = true))
    )
    spark.createDataFrame(rows, schema).filter("source_byte_offset > 0")
  }
}
