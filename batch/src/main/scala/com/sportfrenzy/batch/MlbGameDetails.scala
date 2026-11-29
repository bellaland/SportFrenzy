package com.sportfrenzy.batch

import org.apache.hadoop.fs.Path
import org.apache.spark.sql.{Column, DataFrame, SparkSession}
import org.apache.spark.sql.functions._

object MlbGameDetails {

  val Season = 2026
  val ExpectedGames = 2469L

  // MLB numerical IDs to our canonical historical team codes.
  val TeamCodes = Map(
    108 -> "ANA",
    109 -> "ARI",
    110 -> "BAL",
    111 -> "BOS",
    112 -> "CHN",
    113 -> "CIN",
    114 -> "CLE",
    115 -> "COL",
    116 -> "DET",
    117 -> "HOU",
    118 -> "KCA",
    119 -> "LAN",
    120 -> "WAS",
    121 -> "NYN",
    133 -> "ATH",
    134 -> "PIT",
    135 -> "SDN",
    136 -> "SEA",
    137 -> "SFN",
    138 -> "SLN",
    139 -> "TBA",
    140 -> "TEX",
    141 -> "TOR",
    142 -> "MIN",
    143 -> "PHI",
    144 -> "ATL",
    145 -> "CHA",
    146 -> "MIA",
    147 -> "NYA",
    158 -> "MIL"
  )

  // Explicit projection of fields required for game
  // and team enrichment. The complete original JSON
  // remains preserved in HDFS Bronze.
  private val battingSchema = """
    STRUCT<
      runs: INT,
      hits: INT,
      homeRuns: INT,
      atBats: INT,
      baseOnBalls: INT,
      strikeOuts: INT
    >
  """

  private val teamBoxSchema = s"""
    STRUCT<
      teamStats: STRUCT<
        batting: $battingSchema
      >
    >
  """

  private val lineTeamSchema = """
    STRUCT<
      runs: INT,
      hits: INT,
      errors: INT
    >
  """

  private val schema = s"""
    gamePk LONG,

    gameData STRUCT<
      game: STRUCT<type: STRING>,
      datetime: STRUCT<
        officialDate: STRING,
        dayNight: STRING
      >,
      status: STRUCT<
        abstractGameState: STRING
      >,
      teams: STRUCT<
        home: STRUCT<id: INT, name: STRING>,
        away: STRUCT<id: INT, name: STRING>
      >,
      gameInfo: STRUCT<
        attendance: INT,
        gameDurationMinutes: INT
      >
    >,

    liveData STRUCT<
      linescore: STRUCT<
        currentInning: INT,
        teams: STRUCT<
          home: $lineTeamSchema,
          away: $lineTeamSchema
        >
      >,
      boxscore: STRUCT<
        teams: STRUCT<
          home: $teamBoxSchema,
          away: $teamBoxSchema
        >
      >
    >
  """

  def read(
      spark: SparkSession,
      base: String
  ): DataFrame = {

    val directory =
      s"$base/bronze/mlb_stats_api/season=2026/game_details"

    val marker = new Path(s"$directory/_BRONZE_READY")

    val fs = marker.getFileSystem(
      spark.sparkContext.hadoopConfiguration
    )

    require(
      fs.exists(marker),
      s"Missing Bronze readiness marker: $marker"
    )

    val raw = spark.read
      .schema(schema)
      .option("mode", "FAILFAST")
      .json(s"$directory/part-*.ndjson.gz")
      .cache()

    require(
      raw.count() == ExpectedGames,
      s"Expected $ExpectedGames MLB detail records"
    )

    require(
      raw.select("gamePk").distinct().count()
        == ExpectedGames,
      "Duplicate MLB game IDs"
    )

    require(
      raw.filter(
        col("gamePk").isNull ||
        col("gameData.status.abstractGameState").isNull ||
        col("gameData.status.abstractGameState") =!= "Final"
      ).limit(1).count() == 0L,
      "Invalid or unfinished MLB detail record"
    )

    raw
  }

  private def assertValid(
      df: DataFrame,
      condition: Column,
      label: String
  ): Unit = {
    require(
      df.filter(
        !coalesce(condition, lit(false))
      ).limit(1).count() == 0L,
      label
    )
  }

  private def assertUnique(
      df: DataFrame,
      keys: Seq[String],
      label: String
  ): Unit = {
    require(
      df.groupBy(keys.map(col): _*)
        .count()
        .filter(col("count") > 1L)
        .limit(1)
        .count() == 0L,
      s"Duplicate key in $label"
    )
  }

  private def assertSameKeys(
      expected: DataFrame,
      actual: DataFrame,
      keys: Seq[String],
      label: String
  ): Unit = {

    val a = expected.select(keys.map(col): _*)
      .distinct()

    val b = actual.select(keys.map(col): _*)
      .distinct()

    require(
      a.join(b, keys, "left_anti")
        .limit(1).count() == 0L,
      s"Missing detail keys in $label"
    )

    require(
      b.join(a, keys, "left_anti")
        .limit(1).count() == 0L,
      s"Unexpected detail keys in $label"
    )
  }

  def gameDetails(raw: DataFrame): DataFrame = {

    val result = raw.select(
      concat(
        lit("mlb_"),
        col("gamePk").cast("string")
      ).as("game_id"),

      to_date(
        col("gameData.datetime.officialDate")
      ).as("__mlb_date"),

      col("gameData.gameInfo.attendance")
        .as("__mlb_attendance"),

      col("liveData.linescore.currentInning")
        .as("__mlb_innings"),

      col("liveData.linescore.teams.home.runs")
        .as("__mlb_home_runs"),

      col("liveData.linescore.teams.away.runs")
        .as("__mlb_away_runs"),

      col("gameData.gameInfo.gameDurationMinutes")
        .as("__mlb_duration_minutes")
    )

    assertUnique(
      result,
      Seq("game_id"),
      "MLB game details"
    )

    assertValid(
      result,
      year(col("__mlb_date")) === Season &&
        col("__mlb_attendance") >= 0 &&
        col("__mlb_home_runs") >= 0 &&
        col("__mlb_away_runs") >= 0,
      "Invalid MLB date, attendance or final score"
    )

    result
  }

  def teamDetails(raw: DataFrame): DataFrame = {

    def selectSide(
        sourceSide: String,
        canonicalSide: String
    ): DataFrame = {

      val batting =
        s"liveData.boxscore.teams.$sourceSide.teamStats.batting"

      val line =
        s"liveData.linescore.teams.$sourceSide"

      raw.select(
        concat(
          lit("mlb_"),
          col("gamePk").cast("string")
        ).as("game_id"),

        lit(canonicalSide).as("side"),

        element_at(
          typedLit(TeamCodes),
          col(s"gameData.teams.$sourceSide.id")
        ).as("__mlb_team_code"),

        col(s"$line.runs")
          .as("__mlb_runs"),

        coalesce(
          col(s"$batting.hits"),
          col(s"$line.hits")
        ).as("__mlb_hits"),

        col(s"$batting.homeRuns")
          .as("__mlb_home_runs"),

        col(s"$batting.atBats")
          .as("__mlb_at_bats"),

        col(s"$batting.baseOnBalls")
          .as("__mlb_walks"),

        col(s"$batting.strikeOuts")
          .as("__mlb_strikeouts"),

        col(s"$line.errors")
          .as("__mlb_errors")
      )
    }

    val result = selectSide("home", "h")
      .unionByName(selectSide("away", "v"))

    require(
      result.count() == ExpectedGames * 2L,
      "Expected exactly two team rows per MLB game"
    )

    assertUnique(
      result,
      Seq("game_id", "side"),
      "MLB team details"
    )

    assertValid(
      result,
      col("__mlb_team_code").isNotNull &&
        col("__mlb_runs") >= 0,
      "Unmapped MLB team or invalid score"
    )

    result
  }

  def enrichGames(
      baseGames: DataFrame,
      raw: DataFrame
  ): DataFrame = {

    val details = gameDetails(raw)

    val expected = baseGames.filter(
      col("season") === Season &&
        col("game_id").startsWith("mlb_")
    )

    assertSameKeys(
      expected,
      details,
      Seq("game_id"),
      "2026 games"
    )

    val checked = expected.join(
      details,
      Seq("game_id"),
      "inner"
    )

    assertValid(
      checked,
      col("game_date") === col("__mlb_date") &&
        col("home_runs") === col("__mlb_home_runs") &&
        col("away_runs") === col("__mlb_away_runs"),
      "MLB details disagree with historical game results"
    )

    val joined = baseGames.join(
      details,
      Seq("game_id"),
      "left"
    )

    joined
      .withColumn(
        "attendance",
        coalesce(
          col("__mlb_attendance"),
          col("attendance")
        )
      )
      .withColumn(
        "attendance_raw",
        coalesce(
          col("__mlb_attendance").cast("string"),
          col("attendance_raw")
        )
      )
      .withColumn(
        "attendance_quality",
        when(
          col("__mlb_attendance") > 0,
          lit("positive")
        ).when(
          col("__mlb_attendance") === 0,
          lit("zero")
        ).otherwise(
          col("attendance_quality")
        )
      )
      .withColumn(
        "innings",
        coalesce(
          when(
            col("__mlb_innings") > 0,
            col("__mlb_innings")
          ),
          col("innings")
        )
      )
      .select(baseGames.columns.map(col): _*)
  }

  def enrichTeamGames(
      baseTeamGames: DataFrame,
      raw: DataFrame
  ): DataFrame = {

    val details = teamDetails(raw)

    val expected = baseTeamGames.filter(
      col("season") === Season &&
        col("game_id").startsWith("mlb_")
    )

    val keys = Seq("game_id", "side")

    assertSameKeys(
      expected,
      details,
      keys,
      "2026 team games"
    )

    val checked = expected.join(
      details,
      keys,
      "inner"
    )

    assertValid(
      checked,
      col("team_code") === col("__mlb_team_code") &&
        col("runs_from_teamstats") === col("__mlb_runs"),
      "MLB team identity or score mismatch"
    )

    val fields = Seq(
      "hits" -> "__mlb_hits",
      "home_runs_hit" -> "__mlb_home_runs",
      "at_bats" -> "__mlb_at_bats",
      "walks" -> "__mlb_walks",
      "strikeouts" -> "__mlb_strikeouts",
      "errors" -> "__mlb_errors"
    )

    val joined = baseTeamGames.join(
      details,
      keys,
      "left"
    )

    fields.foldLeft(joined) {
      case (df, (target, source)) =>
        df.withColumn(
          target,
          coalesce(
            col(source),
            col(target)
          )
        )
    }.select(baseTeamGames.columns.map(col): _*)
  }

  // Read-only validation entry point.
  // Does not publish Silver or Gold outputs.
  def main(args: Array[String]): Unit = {

    require(
      args.length == 2,
      "Usage: MlbGameDetails HDFS_BASE BASE_RUN"
    )

    val base = args(0).stripSuffix("/")
    val run = args(1)

    val spark = SparkSession.builder()
      .appName("SportFrenzyMLB2026DetailValidation")
      .getOrCreate()

    try {
      spark.conf.set(
        "spark.sql.session.timeZone",
        "UTC"
      )

      val raw = read(spark, base)

      val baseGames = spark.read.parquet(
        s"$base/silver/runs/$run/fact_game"
      )

      val baseTeams = spark.read.parquet(
        s"$base/silver/runs/$run/fact_team_game"
      )

      val games = enrichGames(
        baseGames,
        raw
      ).cache()

      val teams = enrichTeamGames(
        baseTeams,
        raw
      ).cache()

      require(
        games.count() == baseGames.count(),
        "Game enrichment changed total row count"
      )

      require(
        teams.count() == baseTeams.count(),
        "Team enrichment changed total row count"
      )

      println("2026 GAME COVERAGE")

      games.filter(
        col("season") === Season
      ).agg(
        count(lit(1)).as("games"),
        count("attendance").as("attendance_reported"),
        sum(
          when(col("attendance") > 0, 1)
            .otherwise(0)
        ).as("positive_attendance"),
        sum(
          when(col("attendance") === 0, 1)
            .otherwise(0)
        ).as("zero_attendance"),
        min("attendance").as("min_attendance"),
        max("attendance").as("max_attendance"),
        avg(
          when(col("attendance") > 0, col("attendance"))
        ).as("average_positive_attendance"),
        count("innings").as("innings_reported")
      ).show(false)

      println("2026 TEAM STATISTICS COVERAGE")

      teams.filter(
        col("season") === Season
      ).agg(
        count(lit(1)).as("team_game_rows"),
        countDistinct("team_code").as("teams"),
        count("hits").as("hits_reported"),
        count("home_runs_hit").as("home_runs_reported"),
        count("at_bats").as("at_bats_reported"),
        count("walks").as("walks_reported"),
        count("strikeouts").as("strikeouts_reported"),
        count("errors").as("errors_reported")
      ).show(false)

      println("TOTAL GAMES: " + games.count())
      println("TOTAL TEAM GAME ROWS: " + teams.count())

      println(
        "SUCCESS: MLB 2026 game and team enrichment validated"
      )

    } finally {
      spark.stop()
    }
  }
}
