package com.sportfrenzy.serving

import org.apache.spark.sql.{Column, DataFrame, SparkSession}
import org.apache.spark.sql.expressions.Window
import org.apache.spark.sql.functions._

object ServingViews {
  val names: Seq[String] = Seq(
    "game_by_id", "games_by_date", "team_season", "head_to_head",
    "player_profile", "player_stats", "leaderboard", "game_plays"
  )
  val core: Seq[String] = names.filterNot(_ == "game_plays")

  final case class Sources(base: String, batchRun: String, extendedRun: String) {
    def batchGold(name: String): String = s"$base/gold/runs/$batchRun/$name"
    def extendedGold(name: String): String = s"$base/gold/runs/$extendedRun/$name"
    def extendedSilver(name: String): String = s"$base/silver/runs/$extendedRun/$name"
  }

  private def keyed(source: DataFrame, parts: Seq[Column]): DataFrame = {
    val names = parts.indices.map(i => s"__rk_part_$i")
    val withParts = parts.zipWithIndex.foldLeft(source) { case (df, (p, i)) =>
      df.withColumn(names(i), p.cast("string"))
    }
    val bad = names.map { name =>
      val c = col(name)
      c.isNull || (length(c) === 0) || (instr(c, "|") > 0)
    }.reduce(_ || _)
    require(withParts.filter(bad).limit(1).count() == 0L,
      "Found null, blank, or delimiter-containing serving row-key component")
    withParts.withColumn("row_key", concat_ws("|", names.map(col): _*))
      .drop(names: _*)
  }

  private def playerStats(spark: SparkSession, s: Sources): DataFrame = {
    val bat = spark.read.parquet(s.extendedGold("mv_player_batting_season"))
      .select(col("player_id"), col("season"),
        col("stint_games_sum").as("batting_stint_games_sum"),
        col("at_bats").as("batting_at_bats"),
        col("hits").as("batting_hits"),
        col("home_runs").as("batting_home_runs"),
        col("rbi").as("batting_rbi"),
        col("walks").as("batting_walks"),
        col("strikeouts").as("batting_strikeouts"),
        col("batting_avg"))
    val pit = spark.read.parquet(s.extendedGold("mv_player_pitching_season"))
      .select(col("player_id"), col("season"),
        col("stint_games_sum").as("pitching_stint_games_sum"),
        col("wins").as("pitching_wins"),
        col("losses").as("pitching_losses"),
        col("saves").as("pitching_saves"),
        col("innings_outs").as("pitching_innings_outs"),
        col("earned_runs").as("pitching_earned_runs"),
        col("strikeouts").as("pitching_strikeouts"),
        col("walks").as("pitching_walks"),
        col("era").as("pitching_era"))
    bat.join(pit, Seq("player_id", "season"), "full_outer")
  }

  private def leaderboard(spark: SparkSession, s: Sources, limit: Int): DataFrame = {
    val bat = spark.read.parquet(s.extendedGold("mv_player_batting_season"))
    val pit = spark.read.parquet(s.extendedGold("mv_player_pitching_season"))
    def metric(df: DataFrame, field: String, label: String): DataFrame =
      df.select(col("player_id"), col("season"), lit(label).as("metric"),
        col(field).cast("double").as("value"))
    val scores = metric(bat, "hits", "hits")
      .unionByName(metric(bat, "home_runs", "home_runs"))
      .unionByName(metric(pit, "strikeouts", "pitching_strikeouts"))
      .filter(col("value").isNotNull && col("value") > 0)
    val w = Window.partitionBy("season", "metric")
      .orderBy(col("value").desc, col("player_id").asc)
    scores.withColumn("rank", row_number().over(w))
      .filter(col("rank") <= limit)
  }

  def make(spark: SparkSession, s: Sources, name: String, leaderboardLimit: Int): DataFrame = {
    require(names.contains(name), s"Unrecognized view: $name")
    name match {
      case "game_by_id" =>
        val df = spark.read.parquet(s.batchGold("mv_game"))
        keyed(df, Seq(col("game_id")))
      case "games_by_date" =>
        val df = spark.read.parquet(s.batchGold("mv_game"))
        keyed(df, Seq(date_format(col("game_date"), "yyyyMMdd"), col("game_id")))
      case "team_season" =>
        val retro = spark.read.parquet(s.batchGold("mv_team_season"))
          .withColumn("team_id_system", lit("retro"))
          .withColumn("lookup_team_id", col("team_code"))
        val lahman = spark.read.parquet(s.batchGold("mv_lahman_team_season"))
          .withColumn("team_id_system", lit("lahman"))
          .withColumn("lookup_team_id", col("lahman_team_id"))
        val r = retro.select(col("team_id_system"), col("lookup_team_id"), col("season"),
          col("team_name"), col("team_code"), col("lahman_team_id"),
          col("games"), col("wins"), col("losses"), col("runs_scored"),
          col("runs_allowed"), col("hits"), col("home_runs_hit"),
          col("mapping_status"), lit(null).cast("string").as("franchise_id"))
        val l = lahman.select(col("team_id_system"), col("lookup_team_id"), col("season"),
          col("team_name"), col("retro_team_code").as("team_code"), col("lahman_team_id"),
          col("games"), col("wins"), col("losses"), col("runs_scored"),
          col("runs_allowed"), col("hits"), col("home_runs_hit"),
          lit("lahman_source").as("mapping_status"), col("franchise_id"))
        val df = r.unionByName(l)
        keyed(df, Seq(col("team_id_system"), col("lookup_team_id"), col("season")))
      case "head_to_head" =>
        val df = spark.read.parquet(s.batchGold("mv_head_to_head"))
        keyed(df, Seq(col("team_a"), col("team_b"), col("season")))
      case "player_profile" =>
        val df = spark.read.parquet(s.extendedGold("mv_player_directory"))
        keyed(df, Seq(col("player_id")))
      case "player_stats" =>
        keyed(playerStats(spark, s), Seq(col("player_id"), col("season")))
      case "leaderboard" =>
        keyed(leaderboard(spark, s, leaderboardLimit),
          Seq(col("season"), col("metric"), lpad(col("rank").cast("string"), 5, "0"), col("player_id")))
      case "game_plays" =>
        val df = spark.read.parquet(s.extendedSilver("fact_play"))
        val salt = substring(sha2(col("game_id"), 256), 1, 1)
        keyed(df, Seq(salt, col("game_id"), lpad(col("play_ordinal").cast("string"), 10, "0")))
    }
  }
}
