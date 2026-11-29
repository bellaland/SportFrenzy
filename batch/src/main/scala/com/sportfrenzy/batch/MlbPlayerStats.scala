package com.sportfrenzy.batch

import org.apache.spark.sql.{DataFrame, SparkSession, Column}
import org.apache.spark.sql.functions._
import org.apache.hadoop.fs.Path

object MlbPlayerStats {

  case class Output(
      directory: DataFrame,
      battingSeason: DataFrame,
      pitchingSeason: DataFrame,
      battingGame: DataFrame,
      pitchingGame: DataFrame,
      fieldingGame: DataFrame
  )

  private def unique(
      df: DataFrame,
      keys: Seq[String],
      label: String
  ): Unit = {

    require(
      df.groupBy(keys.map(col): _*)
        .count()
        .filter(col("count") > 1L)
        .limit(1).count() == 0L,
      s"Duplicate keys in $label"
    )
  }

  private def valid(
      df: DataFrame,
      condition: Column,
      label: String
  ): Unit = {

    require(
      df.filter(!coalesce(condition, lit(false)))
        .limit(1).count() == 0L,
      label
    )
  }

  private val battingSchema = """
    STRUCT<
      gamesPlayed: INT,
      plateAppearances: INT,
      atBats: INT,
      hits: INT,
      runs: INT,
      homeRuns: INT,
      rbi: INT,
      baseOnBalls: INT,
      strikeOuts: INT,
      doubles: INT,
      triples: INT
    >
  """

  private val pitchingSchema = """
    STRUCT<
      gamesPlayed: INT,
      gamesPitched: INT,
      gamesStarted: INT,
      wins: INT,
      losses: INT,
      saves: INT,
      outs: INT,
      inningsPitched: STRING,
      earnedRuns: INT,
      runs: INT,
      strikeOuts: INT,
      baseOnBalls: INT,
      hits: INT,
      homeRuns: INT
    >
  """

  private val fieldingSchema = """
    STRUCT<
      gamesStarted: INT,
      putOuts: INT,
      assists: INT,
      errors: INT,
      doublePlays: INT,
      chances: INT
    >
  """

  private val identitySchema = """
    mlb_player_id LONG,
    player_id STRING,
    retro_player_id STRING,
    first_name STRING,
    last_name STRING,
    full_name STRING,
    mapping_status STRING
  """

  private val playerBoxSchema = s"""
    STRUCT<
      person: STRUCT<
        id: LONG,
        fullName: STRING
      >,
      position: STRUCT<
        code: STRING
      >,
      stats: STRUCT<
        batting: $battingSchema,
        pitching: $pitchingSchema,
        fielding: $fieldingSchema
      >
    >
  """

  private val teamBoxSchema = s"""
    STRUCT<
      players: MAP<STRING, $playerBoxSchema>
    >
  """

  private val gameSchema = s"""
    gamePk LONG,
    gameData STRUCT<
      game: STRUCT<type: STRING>,
      teams: STRUCT<
        home: STRUCT<id: INT>,
        away: STRUCT<id: INT>
      >
    >,
    liveData STRUCT<
      boxscore: STRUCT<
        teams: STRUCT<
          home: $teamBoxSchema,
          away: $teamBoxSchema
        >
      >
    >
  """

  private def seasonSchema(stats: String): String = s"""
    season STRING,
    player STRUCT<
      id: LONG,
      fullName: STRING
    >,
    stat $stats
  """

  // Baseball innings notation: 12.2 means 38 outs.
  // Use the official outs field whenever available.
  private def pitchingOuts(prefix: String): Column = {

    val ip = col(s"$prefix.inningsPitched")

    val parsed = when(
      ip.rlike("^[0-9]+\\.[012]$"),
      split(ip, "\\.").getItem(0).cast("int") * 3 +
      split(ip, "\\.").getItem(1).cast("int")
    )

    coalesce(
      col(s"$prefix.outs"),
      parsed.cast("int")
    )
  }

  def load(
      spark: SparkSession,
      base: String,
      existingPlayers: DataFrame
  ): Output = {

    val root =
      s"$base/bronze/mlb_stats_api/season=2026"

    for (directory <- Seq(
      "identity", "statistics", "game_details"
    )) {

      val marker = new Path(
        s"$root/$directory/_BRONZE_READY"
      )

      require(
        marker.getFileSystem(
          spark.sparkContext.hadoopConfiguration
        ).exists(marker),
        s"Missing Bronze marker: $marker"
      )
    }

    val identities = spark.read
      .schema(identitySchema)
      .option("mode", "FAILFAST")
      .json(s"$root/identity/player_identity.ndjson")
      .cache()

    require(
      identities.count() == 1487L,
      "Unexpected MLB identity count"
    )

    unique(
      identities,
      Seq("mlb_player_id"),
      "MLB identities"
    )

    unique(
      identities,
      Seq("player_id"),
      "Canonical player identities"
    )

    valid(
      identities,
      col("mlb_player_id").isNotNull &&
      col("player_id").isNotNull &&
      length(trim(col("player_id"))) > 0,
      "Invalid player identity"
    )

    val unmatched = identities.filter(
      col("mapping_status") =!= "matched"
    )

    require(
      unmatched.count() == 261L,
      "Unexpected number of new/unmapped profiles"
    )

    val newPlayers = unmatched.select(
      col("player_id"),
      col("retro_player_id"),
      col("first_name"),
      col("last_name"),
      lit(null).cast("date").as("debut"),
      lit(null).cast("string").as("bats"),
      lit(null).cast("string").as("throws"),
      lit(null).cast("int").as("birth_year")
    )

    require(
      newPlayers.join(
        existingPlayers.select("player_id"),
        Seq("player_id"),
        "inner"
      ).limit(1).count() == 0L,
      "New MLB identity collides with existing player"
    )

    val directory = existingPlayers
      .unionByName(newPlayers)
      .cache()

    unique(directory, Seq("player_id"), "Player directory")

    require(
      identities.join(
        directory.select("player_id"),
        Seq("player_id"),
        "left_anti"
      ).limit(1).count() == 0L,
      "Identity missing from unified player directory"
    )

    val mapping = identities.select(
      "mlb_player_id",
      "player_id",
      "retro_player_id"
    )

    val names = directory.select(
      "player_id", "first_name", "last_name"
    )

    def official(
        name: String,
        stats: String,
        expected: Long
    ): DataFrame = {

      val raw = spark.read
        .schema(seasonSchema(stats))
        .option("mode", "FAILFAST")
        .json(s"$root/statistics/$name.ndjson")
        .withColumn(
          "season",
          col("season").cast("int")
        )
        .withColumn(
          "mlb_player_id",
          col("player.id")
        )

      require(
        raw.count() == expected,
        s"Unexpected record count: $name"
      )

      valid(
        raw,
        col("season") === 2026 &&
        col("mlb_player_id").isNotNull &&
        col("stat").isNotNull,
        s"Invalid season record: $name"
      )

      unique(
        raw,
        Seq("mlb_player_id"),
        name
      )

      val joined = raw.join(
        mapping,
        Seq("mlb_player_id"),
        "left"
      )

      valid(
        joined,
        col("player_id").isNotNull,
        s"Unmapped player in $name"
      )

      joined
    }

    // Official totals, not fabricated team stints.
    val battingSeason = official(
      "player_hitting",
      battingSchema,
      751L
    ).select(
      col("player_id"),
      col("season"),
      col("stat.gamesPlayed").cast("long")
        .as("stint_games_sum"),
      col("stat.atBats").cast("long").as("at_bats"),
      col("stat.hits").cast("long").as("hits"),
      col("stat.homeRuns").cast("long").as("home_runs"),
      col("stat.rbi").cast("long").as("rbi"),
      col("stat.baseOnBalls").cast("long").as("walks"),
      col("stat.strikeOuts").cast("long").as("strikeouts")
    ).withColumn(
      "batting_avg",
      when(
        col("at_bats") > 0,
        col("hits").cast("double") / col("at_bats")
      )
    ).join(names, Seq("player_id"), "left")

    val pitchingSeason = official(
      "player_pitching",
      pitchingSchema,
      868L
    ).select(
      col("player_id"),
      col("season"),
      col("stat.gamesPlayed").cast("long")
        .as("stint_games_sum"),
      col("stat.wins").cast("long").as("wins"),
      col("stat.losses").cast("long").as("losses"),
      col("stat.saves").cast("long").as("saves"),
      pitchingOuts("stat").cast("long").as("innings_outs"),
      col("stat.earnedRuns").cast("long").as("earned_runs"),
      col("stat.strikeOuts").cast("long").as("strikeouts"),
      col("stat.baseOnBalls").cast("long").as("walks")
    ).withColumn(
      "era",
      when(
        col("innings_outs") > 0,
        lit(27.0) * col("earned_runs") / col("innings_outs")
      )
    ).join(names, Seq("player_id"), "left")

    valid(
      battingSeason,
      col("at_bats") >= 0 &&
      col("hits") >= 0 &&
      col("hits") <= col("at_bats"),
      "Invalid official batting totals"
    )

    valid(
      pitchingSeason,
      col("innings_outs") >= 0 &&
      col("earned_runs") >= 0,
      "Invalid official pitching totals"
    )

    // Game-level player boxscores.
    val raw = spark.read
      .schema(gameSchema)
      .option("mode", "FAILFAST")
      .json(s"$root/game_details/part-*.ndjson.gz")

    require(
      raw.count() == 2469L,
      "Unexpected boxscore game count"
    )

    unique(raw, Seq("gamePk"), "MLB boxscore games")

    def sideRows(side: String): DataFrame = {

      raw.select(
        concat(
          lit("mlb_"),
          col("gamePk").cast("string")
        ).as("game_id"),

        lit(2026).as("season"),

        col("gameData.game.type")
          .as("source_game_type"),

        element_at(
          typedLit(MlbGameDetails.TeamCodes),
          col(s"gameData.teams.$side.id")
        ).as("retro_team_code"),

        explode(
          map_values(
            col(s"liveData.boxscore.teams.$side.players")
          )
        ).as("box")
      ).withColumn(
        "mlb_player_id",
        col("box.person.id")
      )
    }

    val box = sideRows("home")
      .unionByName(sideRows("away"))
      .join(mapping, Seq("mlb_player_id"), "left")
      .join(names, Seq("player_id"), "left")
      .cache()

    valid(
      box,
      col("player_id").isNotNull &&
      col("retro_team_code").isNotNull,
      "Unmapped player or team in boxscore"
    )

    unique(
      box,
      Seq("game_id", "player_id", "retro_team_code"),
      "MLB player game boxscores"
    )

    val keys = Seq(
      col("season"),
      col("game_id"),
      col("player_id"),
      col("retro_player_id"),
      col("retro_team_code"),
      col("first_name"),
      col("last_name"),
      col("mlb_player_id"),
      col("source_game_type")
    )

    val batting = box.filter(
      col("box.stats.batting.atBats").isNotNull
    ).select(
      (keys ++ Seq(
        lit("value").as("stat_type"),
        col("box.stats.batting.plateAppearances")
          .as("plate_appearances"),
        col("box.stats.batting.atBats").as("at_bats"),
        col("box.stats.batting.hits").as("hits"),
        col("box.stats.batting.runs").as("runs"),
        col("box.stats.batting.homeRuns").as("home_runs"),
        col("box.stats.batting.rbi").as("rbi"),
        col("box.stats.batting.baseOnBalls").as("walks"),
        col("box.stats.batting.strikeOuts").as("strikeouts")
      )): _*
    )

    val pitching = box.filter(
      col("box.stats.pitching.inningsPitched").isNotNull ||
      col("box.stats.pitching.outs").isNotNull
    ).select(
      (keys ++ Seq(
        lit("value").as("stat_type"),
        pitchingOuts("box.stats.pitching").as("innings_outs"),
        col("box.stats.pitching.earnedRuns").as("earned_runs"),
        col("box.stats.pitching.runs").as("runs_allowed"),
        col("box.stats.pitching.strikeOuts").as("strikeouts"),
        col("box.stats.pitching.baseOnBalls").as("walks"),
        col("box.stats.pitching.hits").as("hits_allowed"),
        col("box.stats.pitching.homeRuns").as("home_runs_allowed")
      )): _*
    )

    val fielding = box.filter(
      col("box.stats.fielding.putOuts").isNotNull ||
      col("box.stats.fielding.assists").isNotNull ||
      col("box.stats.fielding.errors").isNotNull
    ).select(
      (keys ++ Seq(
        lit("value").as("stat_type"),
        col("box.stats.fielding.putOuts").as("putouts"),
        col("box.stats.fielding.assists").as("assists"),
        col("box.stats.fielding.errors").as("errors"),
        col("box.stats.fielding.doublePlays").as("double_plays")
      )): _*
    )

    println("MLB PLAYER DIRECTORY: " + directory.count())
    println("MLB BATTING SEASONS: " + battingSeason.count())
    println("MLB PITCHING SEASONS: " + pitchingSeason.count())
    println("MLB GAME BATTING ROWS: " + batting.count())
    println("MLB GAME PITCHING ROWS: " + pitching.count())
    println("MLB GAME FIELDING ROWS: " + fielding.count())

    Output(
      directory,
      battingSeason,
      pitchingSeason,
      batting,
      pitching,
      fielding
    )
  }

  // Read-only validation before running ExtendedBatch.
  def main(args: Array[String]): Unit = {

    require(
      args.length == 2,
      "Usage: MlbPlayerStats HDFS_BASE EXTENDED_BASE_RUN"
    )

    val spark = SparkSession.builder()
      .appName("SportFrenzyMLBPlayerValidation")
      .getOrCreate()

    try {
      val base = args(0).stripSuffix("/")

      val players = spark.read.parquet(
        s"$base/silver/runs/${args(1)}/dim_player"
      )

      val result = load(spark, base, players)

      require(
        result.directory.count() == 24531L,
        "Unexpected unified player directory size"
      )

      result.battingSeason.show(5, false)
      result.pitchingSeason.show(5, false)

      println("SUCCESS: MLB player statistics validated")

    } finally spark.stop()
  }
}
