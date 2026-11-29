package com.sportfrenzy.batch

import org.apache.spark.sql.{DataFrame, SparkSession}
import org.apache.spark.sql.expressions.Window
import org.apache.spark.sql.functions._

object MlbOrderedPlays {

  private val schema = """
    gamePk LONG,
    liveData STRUCT<
      plays: STRUCT<
        allPlays: ARRAY<STRUCT<
          atBatIndex: INT,
          about: STRUCT<
            inning: INT,
            halfInning: STRING,
            isComplete: BOOLEAN
          >,
          result: STRUCT<
            description: STRING,
            awayScore: INT,
            homeScore: INT
          >,
          count: STRUCT<
            outs: INT
          >,
          matchup: STRUCT<
            batter: STRUCT<id: LONG, fullName: STRING>,
            pitcher: STRUCT<id: LONG, fullName: STRING>
          >
        >>
      >
    >
  """

  def load(
      spark: SparkSession,
      base: String,
      baseGames: DataFrame
  ): (DataFrame, DataFrame) = {

    val directory =
      s"$base/bronze/mlb_stats_api/season=2026/game_details"

    val raw = spark.read
      .schema(schema)
      .option("mode", "FAILFAST")
      .json(s"$directory/part-*.ndjson.gz")

    val games = baseGames
      .filter(
        col("season") === 2026 &&
        col("game_id").startsWith("mlb_")
      )
      .select(
        col("game_id"),
        col("season"),
        col("away_team_code"),
        col("home_team_code"),
        col("away_runs"),
        col("home_runs")
      )

    val exploded = raw.select(
      concat(
        lit("mlb_"),
        col("gamePk").cast("string")
      ).as("game_id"),
      posexplode(
        col("liveData.plays.allPlays")
      ).as(Seq("position", "play"))
    )

    val rows = exploded.select(
      col("game_id"),
      col("position"),
      col("play.atBatIndex").as("source_index"),
      col("play.about.inning").as("inning"),
      lower(col("play.about.halfInning"))
        .as("half_inning"),
      col("play.about.isComplete")
        .as("is_complete"),
      col("play.result.description")
        .as("source_event"),
      col("play.result.awayScore")
        .as("away_score_after"),
      col("play.result.homeScore")
        .as("home_score_after"),
      col("play.count.outs").as("outs_after"),
      col("play.matchup.batter.id")
        .as("mlb_batter_id"),
      col("play.matchup.pitcher.id")
        .as("mlb_pitcher_id"),
      col("play.matchup.batter.fullName")
        .as("batter_name"),
      col("play.matchup.pitcher.fullName")
        .as("pitcher_name")
    ).cache()

    require(
      rows.count() == 187264L,
      "Unexpected MLB play record count"
    )

    require(
      rows.select("game_id").distinct().count()
        == 2469L,
      "Unexpected MLB replay game count"
    )

    require(
      rows.select("game_id").distinct()
        .join(
          games.select("game_id"),
          Seq("game_id"),
          "left_anti"
        ).limit(1).count() == 0L,
      "MLB plays contain unknown game IDs"
    )

    val w = Window
      .partitionBy("game_id")
      .orderBy("position")

    val ordered = rows
      .join(games, Seq("game_id"), "inner")
      .withColumn(
        "play_ordinal",
        (col("position") + 1).cast("long")
      )
      .withColumn(
        "away_score_before",
        when(col("position") === 0, lit(0))
          .otherwise(lag("away_score_after", 1).over(w))
      )
      .withColumn(
        "home_score_before",
        when(col("position") === 0, lit(0))
          .otherwise(lag("home_score_after", 1).over(w))
      )
      .withColumn(
        "previous_inning",
        lag("inning", 1).over(w)
      )
      .withColumn(
        "previous_half",
        lag("half_inning", 1).over(w)
      )
      .withColumn(
        "previous_outs",
        lag("outs_after", 1).over(w)
      )
      .withColumn(
        "same_half",
        col("inning") === col("previous_inning") &&
        col("half_inning") === col("previous_half")
      )
      .withColumn(
        "outs_before",
        when(
          col("position") === 0 ||
          !coalesce(col("same_half"), lit(false)),
          lit(0)
        ).otherwise(col("previous_outs"))
      )
      .withColumn(
        "away_delta",
        col("away_score_after") -
        col("away_score_before")
      )
      .withColumn(
        "home_delta",
        col("home_score_after") -
        col("home_score_before")
      )
      .withColumn(
        "runs_on_play",
        when(
          col("half_inning") === "top",
          col("away_delta")
        ).otherwise(col("home_delta"))
      )
      .withColumn(
        "batting_team_code",
        when(
          col("half_inning") === "top",
          col("away_team_code")
        ).otherwise(col("home_team_code"))
      )
      .withColumn(
        "pitching_team_code",
        when(
          col("half_inning") === "top",
          col("home_team_code")
        ).otherwise(col("away_team_code"))
      )

    val validPlay =
      col("inning") > 0 &&
      col("half_inning").isin("top", "bottom") &&
      col("source_index") === col("position") &&
      col("is_complete") === true &&
      col("away_score_before") >= 0 &&
      col("home_score_before") >= 0 &&
      col("away_delta") >= 0 &&
      col("home_delta") >= 0 &&
      col("outs_before").between(0, 3) &&
      col("outs_after").between(0, 3) &&
      col("outs_after") >= col("outs_before") &&
      (
        (
          col("half_inning") === "top" &&
          col("home_delta") === 0
        ) ||
        (
          col("half_inning") === "bottom" &&
          col("away_delta") === 0
        )
      )

    val issues = ordered
      .filter(!coalesce(validPlay, lit(false)))
      .select(
        "game_id",
        "play_ordinal",
        "inning",
        "half_inning",
        "source_index",
        "is_complete",
        "source_event",
        "away_score_before",
        "home_score_before",
        "away_score_after",
        "home_score_after",
        "outs_before",
        "outs_after"
      )
      .cache()

    // Do not publish an incomplete sequence as a
    // complete replay. Exclude the entire affected
    // game from the playable view.
    val invalidGames =
      issues.select("game_id").distinct()

    val playable = ordered.join(
      invalidGames,
      Seq("game_id"),
      "left_anti"
    )

    val reverse = Window.partitionBy("game_id")
      .orderBy(col("position").desc)

    val scoreConflicts = playable
      .withColumn("last_rank", row_number().over(reverse))
      .filter(col("last_rank") === 1)
      .filter(
        !coalesce(
          col("away_score_after") === col("away_runs") &&
          col("home_score_after") === col("home_runs"),
          lit(false)
        )
      )
      .select("game_id")

    require(
      scoreConflicts.limit(1).count() == 0L,
      "MLB replay final score mismatch"
    )

    val fact = playable.select(
      col("season"),
      col("game_id"),
      col("play_ordinal"),

      // MLB records do not have Retrosheet CSV offsets.
      lit(null).cast("long")
        .as("source_byte_offset"),

      col("inning"),
      col("half_inning"),
      col("source_event"),
      col("batting_team_code"),
      col("pitching_team_code"),

      // Filled after verified player identity mapping.
      lit(null).cast("string").as("retro_batter_id"),
      lit(null).cast("string").as("retro_pitcher_id"),

      col("away_score_before"),
      col("home_score_before"),
      col("runs_on_play"),
      col("outs_before"),
      col("outs_after"),
      col("mlb_batter_id"),
      col("mlb_pitcher_id"),
      col("batter_name"),
      col("pitcher_name")
    )

    println("MLB SOURCE PLAYS: " + rows.count())

    println(
      "MLB PLAYABLE GAMES: " +
      fact.select("game_id").distinct().count()
    )

    println(
      "MLB PLAYABLE RECORDS: " +
      fact.count()
    )

    println(
      "MLB REPLAY QUALITY ISSUES: " +
      issues.count()
    )

    (fact, issues)
  }

  // Read-only validation.
  def main(args: Array[String]): Unit = {
    require(
      args.length == 2,
      "Usage: MlbOrderedPlays HDFS_BASE BASE_RUN"
    )

    val spark = SparkSession.builder()
      .appName("SportFrenzyMLBReplayValidation")
      .getOrCreate()

    try {
      val base = args(0).stripSuffix("/")
      val run = args(1)

      val games = spark.read.parquet(
        s"$base/silver/runs/$run/fact_game"
      )

      val (plays, issues) = load(
        spark,
        base,
        games
      )

      plays.orderBy(
        "game_id",
        "play_ordinal"
      ).show(10, false)

      issues.show(30, false)

      println("SUCCESS: MLB replay validation completed")

    } finally {
      spark.stop()
    }
  }
}
