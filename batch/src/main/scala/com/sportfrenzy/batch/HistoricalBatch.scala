package com.sportfrenzy.batch

import java.nio.charset.StandardCharsets
import org.apache.hadoop.fs.Path
import org.apache.spark.sql.{Column, DataFrame, SparkSession}
import org.apache.spark.sql.functions._

object HistoricalBatch {
  final case class Options(
      base: String,
      runId: String,
      season: Option[Int],
      inventoryOnly: Boolean,
      database: Option[String])

  def parseArgs(args: Array[String]): Options = {
    val supported = Set("--hdfs-base", "--run-id", "--season", "--database")
    var inventoryOnly = false
    val kv = scala.collection.mutable.Map.empty[String, String]
    var i = 0
    while (i < args.length) {
      val k = args(i)
      if (k == "--inventory-only") {
        inventoryOnly = true
        i += 1
      } else {
        require(supported.contains(k), s"Unknown option: $k")
        require(i + 1 < args.length, s"Missing value for $k")
        require(!kv.contains(k), s"Duplicate option: $k")
        kv(k) = args(i + 1)
        i += 2
      }
    }
    val base = kv.getOrElse("--hdfs-base",
      throw new IllegalArgumentException("Required: --hdfs-base <HDFS_BASE>"))
    require(base.startsWith("/") || base.startsWith("hdfs://"),
      s"Use an absolute HDFS path, not $base")
    val runId = kv.getOrElse("--run-id", if (inventoryOnly) "inventory" else
      throw new IllegalArgumentException("Required: --run-id <unique_id>"))
    require(runId.matches("[A-Za-z][A-Za-z0-9_]{0,63}"),
      "run-id must be 1-64 letters/digits/underscores and start with a letter")
    val seasonStr = kv.getOrElse("--season", "2025")
    val season = if (seasonStr == "all") None else {
      require(seasonStr.matches("[0-9]{4}"), "--season must be YYYY or all")
      Some(seasonStr.toInt)
    }
    val db = kv.get("--database")
    db.foreach(s => require(s.matches("[A-Za-z][A-Za-z0-9_]{0,63}"),
      "database must be a safe SQL identifier"))
    Options(base.stripSuffix("/"), runId, season, inventoryOnly, db)
  }

  private def nonBlank(name: String): Column =
    col(name).isNotNull && length(trim(col(name))) > 0

  private def checkedUnique(df: DataFrame, keys: Seq[String], label: String): Unit = {
    val duplicates = df.groupBy(keys.map(col): _*)
      .count().filter(col("count") > 1L)
    require(duplicates.limit(1).count() == 0L,
      s"DUPLICATE KEY in $label (${keys.mkString(",")})")
  }

  private def readCsv(spark: SparkSession, spec: BronzeSchemas.SourceSpec,
                      base: String): DataFrame = {
    spark.read.format("csv")
      .option("header", "true")
      .option("enforceSchema", "false")
      .option("mode", "FAILFAST")
      .schema(spec.schema)
      .load(spec.path(base))
  }

  private def save(df: DataFrame, path: String, partitionBySeason: Boolean = true): Unit = {
    val writer = df.write.mode("errorifexists").format("parquet")
    if (partitionBySeason) writer.partitionBy("season").save(path)
    else writer.save(path)
    println(s"WROTE: $path")
  }

  private def ensureFreshRun(spark: SparkSession, opts: Options): Unit = {
    val paths = Seq("silver", "gold", "quality")
      .map(layer => new Path(s"${opts.base}/$layer/runs/${opts.runId}"))
    paths.foreach { p =>
      val fs = p.getFileSystem(spark.sparkContext.hadoopConfiguration)
      require(!fs.exists(p), s"Run ID already has output: $p; choose a new --run-id")
    }
  }

  private def registerCatalog(spark: SparkSession, opts: Options,
                              silver: Seq[String], gold: Seq[String]): Unit = {
    opts.database.foreach { db =>
      spark.sql(s"CREATE DATABASE IF NOT EXISTS `$db`")
      for ((layer, names) <- Seq("silver" -> silver, "gold" -> gold);
           name <- names) {
        val table = s"${name}_${opts.runId}".toLowerCase
        val location = s"${opts.base}/$layer/runs/${opts.runId}/$name"
        spark.sql(s"CREATE TABLE IF NOT EXISTS `$db`.`$table` USING PARQUET LOCATION '$location'")
        println(s"CATALOG: $db.$table")
      }
    }
  }

  private def markReady(spark: SparkSession, opts: Options): Unit = {
    val path = new Path(s"${opts.base}/gold/runs/${opts.runId}/_BATCH_READY")
    val fs = path.getFileSystem(spark.sparkContext.hadoopConfiguration)
    val out = fs.create(path, false)
    try {
      val tag = opts.season.map(_.toString).getOrElse("all")
      out.write(s"run_id=${opts.runId}\nseason=$tag\nstatus=ready\n".getBytes(StandardCharsets.UTF_8))
    } finally out.close()
  }


  // MLB Stats API team identifiers mapped to the existing
  // historical team-code namespace.
  private val mlbTeamCodes: Map[Int, String] = Map(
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

  private def readMlb2026(
      spark: SparkSession,
      opts: Options
  ): Option[DataFrame] = {

    if (opts.season.exists(_ != 2026)) {
      return None
    }

    val location = new Path(
      s"${opts.base}/bronze/mlb_stats_api/" +
      "season=2026/completed_games.ndjson"
    )

    val fs = location.getFileSystem(
      spark.sparkContext.hadoopConfiguration
    )

    if (!fs.exists(location)) {
      println(
        "MLB 2026 Bronze source not present; " +
        "using existing historical sources"
      )

      return None
    }

    val teamCode = udf(
      (id: Int) => mlbTeamCodes.getOrElse(id, null)
    )

    val raw = spark.read
      .option("mode", "FAILFAST")
      .json(location.toString)

    val games = raw.select(
      concat(
        lit("mlb_"),
        col("gamePk").cast("string")
      ).as("game_id"),

      to_date(
        col("officialDate"),
        "yyyy-MM-dd"
      ).as("game_date"),

      col("season").cast("int").as("season"),

      teamCode(
        col("teams.home.team.id").cast("int")
      ).as("home_team_code"),

      teamCode(
        col("teams.away.team.id").cast("int")
      ).as("away_team_code"),

      col("teams.home.team.name")
        .as("home_team_name"),

      col("teams.away.team.name")
        .as("away_team_name"),

      concat(
        lit("mlb_"),
        col("venue.id").cast("string")
      ).as("venue_code"),

      lit(null).cast("int")
        .as("game_number"),

      when(
        col("gameType") === "R",
        "regular"
      ).otherwise("postseason")
        .as("game_type"),

      col("gameType").as("source_game_type"),

      col("teams.home.score")
        .cast("int").as("home_runs"),

      col("teams.away.score")
        .cast("int").as("away_runs"),

      lit(null).cast("string")
        .as("attendance_raw"),

      lit(null).cast("int")
        .as("attendance"),

      lit(null).cast("string")
        .as("day_night"),

      lit(null).cast("int")
        .as("innings"),

      lit("missing").as("attendance_quality"),

      col("status.abstractGameState")
        .as("source_status"),

      col("status.detailedState")
        .as("source_status_detail"),

      lit(true).as("completed_result"),

      lit("mlb_stats_api").as("source")
    ).cache()

    val invalid = games.filter(
      !nonBlank("game_id") ||
      col("game_date").isNull ||
      col("season").isNull ||
      col("season") =!= 2026 ||
      !nonBlank("home_team_code") ||
      !nonBlank("away_team_code") ||
      !nonBlank("home_team_name") ||
      !nonBlank("away_team_name") ||
      col("home_team_code") === col("away_team_code") ||
      col("home_runs").isNull ||
      col("away_runs").isNull ||
      col("home_runs") < 0 ||
      col("away_runs") < 0 ||
      col("source_status").isNull ||
      col("source_status") =!= "Final" ||
      col("source_status_detail").isNull ||
      col("source_status_detail").isin(
        "Cancelled", "Postponed"
      ) ||
      col("source_game_type").isNull ||
      !col("source_game_type").isin(
        "R", "F", "D", "L", "W"
      )
    )

    require(
      invalid.limit(1).count() == 0L,
      "Invalid MLB 2026 game records"
    )

    checkedUnique(
      games,
      Seq("game_id"),
      "MLB 2026 games"
    )

    val teams = games.select(
      col("home_team_code").as("team_code")
    ).unionByName(
      games.select(
        col("away_team_code").as("team_code")
      )
    ).distinct()

    require(
      teams.count() == 30L,
      "Expected all 30 MLB teams in the 2026 source"
    )

    println(
      s"MLB 2026 validated games: ${games.count()}"
    )

    Some(games)
  }

  // The schedule provides scores, but not full box scores.
  // Derive exactly two team-game rows per completed game.
  private def mlbTeamGameRows(
      games: DataFrame
  ): DataFrame = {

    def side(
        label: String,
        team: String,
        runs: String
    ): DataFrame = games.select(
      col("game_id"),
      col(team).as("team_code"),
      lit(label).as("side"),
      lit("value").as("stat_type"),
      col(runs).as("runs_from_teamstats"),

      lit(null).cast("int").as("hits"),
      lit(null).cast("int").as("home_runs_hit"),
      lit(null).cast("int").as("at_bats"),
      lit(null).cast("int").as("walks"),
      lit(null).cast("int").as("strikeouts"),
      lit(null).cast("int").as("errors"),

      col("season")
    )

    side(
      "h",
      "home_team_code",
      "home_runs"
    ).unionByName(
      side(
        "v",
        "away_team_code",
        "away_runs"
      )
    )
  }

  private def mlbTeamDimension(
      games: DataFrame
  ): DataFrame = {

    val names = games.select(
      col("season"),
      col("home_team_code").as("retro_team_code"),
      col("home_team_name").as("team_name")
    ).unionByName(
      games.select(
        col("season"),
        col("away_team_code").as("retro_team_code"),
        col("away_team_name").as("team_name")
      )
    ).distinct()

    checkedUnique(
      names,
      Seq("season", "retro_team_code"),
      "MLB 2026 team identities"
    )

    // Reuse the mapped team code as a lookup identifier.
    // This is not a claim that Lahman supplied 2026 statistics.
    names.select(
      col("season"),

      col("retro_team_code")
        .as("lahman_team_id"),

      col("retro_team_code"),

      lit(null).cast("string")
        .as("franchise_id"),

      lit(null).cast("string")
        .as("league_id"),

      col("team_name"),

      lit(null).cast("string")
        .as("park_name")
    )
  }

  def main(args: Array[String]): Unit = {
    val opts = parseArgs(args)
    val builder = SparkSession.builder().appName(s"SportsFrenzyBatch_${opts.runId}")
    val spark = (if (opts.database.isDefined) builder.enableHiveSupport() else builder).getOrCreate()
    try {
      spark.conf.set("spark.sql.session.timeZone", "UTC") 
      spark.conf.set("spark.sql.ansi.enabled", "false")
      println(s"HDFS Base: ${opts.base}; season: ${opts.season.getOrElse("all")}")

      BronzeSchemas.verifyHeaders(spark, opts.base)
      if (opts.inventoryOnly) return
      ensureFreshRun(spark, opts)

      val gameRaw = readCsv(spark, BronzeSchemas.get("retrosheet", "gameinfo.csv"), opts.base)
      val statsRaw = readCsv(spark, BronzeSchemas.get("retrosheet", "teamstats.csv"), opts.base)
      val teamsRaw = readCsv(spark, BronzeSchemas.get("lahman", "Teams.csv"), opts.base)

      val mlb2026 = readMlb2026(spark, opts)

      val mlbDetails2026 = mlb2026.map { _ =>
        MlbGameDetails.read(spark, opts.base)
      }

      val gameScoped = opts.season.map(y => gameRaw.filter(col("season").cast("int") === y))
        .getOrElse(gameRaw)
      val statsScoped = opts.season.map(y => statsRaw.filter(substring(col("date"), 1, 4) === y.toString))
        .getOrElse(statsRaw)
      val teamsScoped = opts.season.map(y => teamsRaw.filter(col("yearID").cast("int") === y))
        .getOrElse(teamsRaw)


      val gamesParsed = gameScoped.select(
        trim(col("gid")).as("game_id"),
        to_date(trim(col("date")), "yyyyMMdd").as("game_date"),
        col("season").cast("int").as("season"),
        trim(col("hometeam")).as("home_team_code"),
        trim(col("visteam")).as("away_team_code"),
        trim(col("site")).as("venue_code"),
        col("number").cast("int").as("game_number"),
        trim(col("gametype")).as("game_type"),
        col("hruns").cast("int").as("home_runs"),
        col("vruns").cast("int").as("away_runs"),
        trim(col("attendance")).as("attendance_raw"),
        col("attendance").cast("int").as("attendance"),
        trim(col("daynight")).as("day_night"),
        col("innings").cast("int").as("innings")
      ).withColumn("attendance_quality",
        when(col("attendance_raw").isNull || length(col("attendance_raw")) === 0, "missing")
          .when(col("attendance").isNull || col("attendance") < 0, "invalid")
          .when(col("attendance") === 0, "zero")
          .otherwise("positive")
      ).withColumn("completed_result",
        col("home_runs").isNotNull && col("away_runs").isNotNull)

      val goodGame = nonBlank("game_id") && col("game_date").isNotNull &&
        col("season").isNotNull && nonBlank("home_team_code") &&
        nonBlank("away_team_code") && (col("home_team_code") =!= col("away_team_code")) &&
        (col("home_runs").isNull || col("home_runs") >= 0) &&
        (col("away_runs").isNull || col("away_runs") >= 0)
      val rejectedGames = gamesParsed.filter(!goodGame)
        .withColumn("reason", lit("invalid_key_date_teams_or_score"))
      val retroGames = gamesParsed.filter(goodGame)
        .withColumn("source", lit("retrosheet"))
        .withColumn(
          "source_game_type",
          col("game_type")
        )

      val baseFactGame = mlb2026.map { games =>
        val mlbFacts = games.select(
          retroGames.columns.map(col): _*
        )

        retroGames.unionByName(mlbFacts)
      }.getOrElse(retroGames)

      val factGame = mlbDetails2026.map { details =>
        MlbGameDetails.enrichGames(
          baseFactGame,
          details
        )
      }.getOrElse(baseFactGame).cache()
      require(factGame.limit(1).count() > 0, "No valid game rows in selected season")
      checkedUnique(factGame, Seq("game_id"), "fact_game")


      val statsParsed = statsScoped.select(
        trim(col("gid")).as("game_id"), trim(col("team")).as("team_code"),
        trim(col("vishome")).as("side"), trim(col("stattype")).as("stat_type"),
        col("b_r").cast("int").as("runs_from_teamstats"),
        col("b_h").cast("int").as("hits"),
        col("b_hr").cast("int").as("home_runs_hit"),
        col("b_ab").cast("int").as("at_bats"),
        col("b_w").cast("int").as("walks"),
        col("b_k").cast("int").as("strikeouts"),
        col("d_e").cast("int").as("errors")
      )
      val canonicalStats = statsParsed.filter(col("stat_type") === "value")
      val orphanStats = canonicalStats.select("game_id").distinct()
        .join(factGame.select("game_id"), Seq("game_id"), "left_anti")
      require(orphanStats.limit(1).count() == 0,
        "Some canonical team stats have no valid game; investigate game quarantine")
      val retroTeamGame = canonicalStats.join(
        factGame.select("game_id", "season"),
        Seq("game_id"),
        "inner"
      )

      val baseFactTeamGame = mlb2026.map { games =>
        retroTeamGame.unionByName(
          mlbTeamGameRows(games)
        )
      }.getOrElse(retroTeamGame)

      val factTeamGame = mlbDetails2026.map { details =>
        MlbGameDetails.enrichTeamGames(
          baseFactTeamGame,
          details
        )
      }.getOrElse(baseFactTeamGame).cache()
      checkedUnique(factTeamGame, Seq("game_id", "team_code"), "fact_team_game")
      val badSides = factTeamGame.alias("t").join(factGame.alias("g"),
        col("t.game_id") === col("g.game_id"), "inner")
        .filter(!(((col("t.side") === "h") && (col("t.team_code") === col("g.home_team_code"))) ||
                  ((col("t.side") === "v") && (col("t.team_code") === col("g.away_team_code")))))
      require(badSides.limit(1).count() == 0, "Team code or home/visitor side disagrees with game")
      val gameTeamCounts = factTeamGame.groupBy("game_id").agg(count(lit(1)).as("team_rows"))
      val notTwoTeams = factGame.select("game_id").join(gameTeamCounts, Seq("game_id"), "left")
        .filter(coalesce(col("team_rows"), lit(0L)) =!= 2L)
      require(notTwoTeams.limit(1).count() == 0, "Expected exactly two canonical team rows per game")

      val factTeamAlternatives = statsParsed.filter(col("stat_type") =!= "value")
        .join(factGame.select("game_id", "season"), Seq("game_id"), "inner")


      val retroDimTeamSeason = teamsScoped.select(
        col("yearID").cast("int").as("season"),
        trim(col("teamID")).as("lahman_team_id"),
        trim(col("teamIDretro")).as("retro_team_code"),
        trim(col("franchID")).as("franchise_id"),
        trim(col("lgID")).as("league_id"),
        trim(col("name")).as("team_name"),
        trim(col("park")).as("park_name")
      ).filter(
        col("season").isNotNull &&
        nonBlank("lahman_team_id")
      )

      val dimTeamSeason = mlb2026.map { games =>
        retroDimTeamSeason.unionByName(
          mlbTeamDimension(games)
        )
      }.getOrElse(retroDimTeamSeason).cache()

      checkedUnique(
        dimTeamSeason,
        Seq("season", "lahman_team_id"),
        "dim_team_season"
      )

      val factLahmanTeamSeason = teamsScoped.select(
        col("yearID").cast("int").as("season"),
        trim(col("teamID")).as("lahman_team_id"),
        col("G").cast("int").as("games"),
        col("W").cast("int").as("wins"),
        col("L").cast("int").as("losses"),
        col("R").cast("int").as("runs_scored"),
        col("RA").cast("int").as("runs_allowed"),
        col("H").cast("int").as("hits"),
        col("HR").cast("int").as("home_runs_hit"),
        col("attendance").cast("long").as("season_attendance_source")
      ).filter(col("season").isNotNull && nonBlank("lahman_team_id"))
      checkedUnique(factLahmanTeamSeason, Seq("season", "lahman_team_id"),
        "fact_lahman_team_season")


      val mappingCounts = dimTeamSeason.filter(nonBlank("retro_team_code"))
        .groupBy("season", "retro_team_code")
        .agg(count(lit(1)).as("mapping_count"),
          first("team_name").as("team_name"),
          first("lahman_team_id").as("lahman_team_id"))
      val uniqueMap = mappingCounts.filter(col("mapping_count") === 1)
      val mappingIssues = factTeamGame.select(col("season"),col("team_code").as("retro_team_code"))
        .distinct().join(mappingCounts, Seq("season", "retro_team_code"), "left")
        .filter(col("mapping_count").isNull || col("mapping_count") =!= 1)
        .withColumn("mapping_issue", when(col("mapping_count").isNull, "unmapped")
          .otherwise("ambiguous"))


      val scoreConflicts = factTeamGame.alias("t").join(factGame.alias("g"),
        col("t.game_id") === col("g.game_id"), "inner")
        .withColumn("score_from_gameinfo", when(col("t.side") === "h",col("g.home_runs"))
          .otherwise(col("g.away_runs")))
        .filter(col("t.runs_from_teamstats").isNotNull &&
          col("score_from_gameinfo").isNotNull &&
          (col("t.runs_from_teamstats") =!= col("score_from_gameinfo")))
        .select(col("t.game_id").as("game_id"), col("g.season").as("season"),
          col("t.team_code"), col("t.side"), col("t.runs_from_teamstats"),
          col("score_from_gameinfo"))


      val homeNames = uniqueMap.select(col("season"),
        col("retro_team_code").as("home_team_code"),col("team_name").as("home_team_name"))
      val awayNames = uniqueMap.select(col("season"),
        col("retro_team_code").as("away_team_code"),col("team_name").as("away_team_name"))
      val mvGame = factGame.join(homeNames, Seq("season", "home_team_code"), "left")
        .join(awayNames, Seq("season", "away_team_code"), "left")
      checkedUnique(mvGame, Seq("game_id"), "mv_game")

      mlb2026.foreach { source =>
        val expected = source.count()

        val merged = mvGame.filter(
          col("season") === 2026 &&
          col("source") === "mlb_stats_api"
        )

        require(
          merged.count() == expected,
          "2026 game count changed during integration"
        )

        require(
          merged.filter(
            col("home_team_name").isNull ||
            col("away_team_name").isNull
          ).limit(1).count() == 0L,
          "2026 games have unresolved team names"
        )

        val teamRows = factTeamGame.filter(
          col("season") === 2026
        ).count()

        require(
          teamRows == expected * 2L,
          "Invalid number of 2026 team-game facts"
        )

        println(
          s"2026 INTEGRATION VERIFIED: " +
          s"$expected games, $teamRows team-game rows"
        )
      }


      val joined = factTeamGame.alias("t").join(factGame.alias("g"),
        col("t.game_id") === col("g.game_id"), "inner")
      val isHome = col("t.side") === "h"
      val teamRuns = when(isHome, col("g.home_runs")).otherwise(col("g.away_runs"))
      val oppRuns = when(isHome, col("g.away_runs")).otherwise(col("g.home_runs"))
      val mvTeamGame = joined.select(
        col("t.game_id").as("game_id"), col("g.season").as("season"),
        col("g.game_date"), col("g.game_type"),
        col("t.team_code"), col("t.side"),
        when(isHome,col("g.away_team_code")).otherwise(col("g.home_team_code")).as("opponent_code"),
        teamRuns.as("runs_scored"), oppRuns.as("runs_allowed"),
        col("t.hits"), col("t.home_runs_hit"), col("t.walks"),
        col("t.strikeouts"), col("t.errors")
      ).withColumn("result",
        when(col("runs_scored").isNull || col("runs_allowed").isNull,lit(null:String))
          .when(col("runs_scored") > col("runs_allowed"), "W")
          .when(col("runs_scored") < col("runs_allowed"), "L")
          .otherwise("T"))
      checkedUnique(mvTeamGame, Seq("game_id", "team_code"), "mv_team_game")

      val mvTeamSeasonStats = mvTeamGame.filter(col("game_type") === "regular")
        .groupBy("season", "team_code")
        .agg(count(lit(1)).as("games"),
          sum(when(col("result") === "W",1).otherwise(0)).as("wins"),
          sum(when(col("result") === "L",1).otherwise(0)).as("losses"),
          sum(when(col("result") === "T",1).otherwise(0)).as("ties"),
          sum(col("runs_scored")).as("runs_scored"),
          sum(col("runs_allowed")).as("runs_allowed"),
          sum(col("hits")).as("hits"), sum(col("home_runs_hit")).as("home_runs_hit"))
        .withColumn("winning_pct", when(col("wins") + col("losses") > 0,
          col("wins").cast("double") / (col("wins") + col("losses")))
          .otherwise(lit(null).cast("double")))
      val mvTeamSeason = mvTeamSeasonStats
        .join(uniqueMap.select(col("season"),col("retro_team_code").as("team_code"),
          col("lahman_team_id"),col("team_name")), Seq("season", "team_code"), "left")
        .withColumn("mapping_status", when(col("lahman_team_id").isNull,
          "unresolved_or_ambiguous").otherwise("unique"))
      checkedUnique(mvTeamSeason, Seq("season", "team_code"), "mv_team_season")


      val mvGamesBySeason = factGame.groupBy("season", "game_type")
        .agg(count(lit(1)).as("games"),
          sum(when(col("completed_result"),1).otherwise(0)).as("completed_games"),
          sum(col("home_runs") + col("away_runs")).as("total_runs"))
      val mvGamesByDate = factGame.groupBy("season", "game_date", "game_type")
        .agg(count(lit(1)).as("games"),
          sum(col("home_runs") + col("away_runs")).as("total_runs"),
          sum(when(col("attendance_quality") === "positive",1).otherwise(0))
            .as("games_with_positive_attendance"))


      val pairGames = factGame.filter(col("game_type") === "regular")
        .withColumn("team_a",least(col("home_team_code"),col("away_team_code")))
        .withColumn("team_b",greatest(col("home_team_code"),col("away_team_code")))
        .withColumn("runs_a",when(col("home_team_code") === col("team_a"),
          col("home_runs")).otherwise(col("away_runs")))
        .withColumn("runs_b",when(col("home_team_code") === col("team_a"),
          col("away_runs")).otherwise(col("home_runs")))
      val mvHeadToHead = pairGames.groupBy("season", "team_a", "team_b")
        .agg(count(lit(1)).as("games"),
          sum(when(col("runs_a") > col("runs_b"),1).otherwise(0)).as("team_a_wins"),
          sum(when(col("runs_b") > col("runs_a"),1).otherwise(0)).as("team_b_wins"),
          sum(when(col("runs_a") === col("runs_b"),1).otherwise(0)).as("ties"))

      val mvAttendance = factGame.filter(col("game_type") === "regular")
        .groupBy("season", "home_team_code")
        .agg(count(lit(1)).as("home_games"),
          sum(when(col("attendance_quality") === "missing",1).otherwise(0))
            .as("attendance_missing_games"),
          sum(when(col("attendance_quality") === "zero",1).otherwise(0))
            .as("attendance_zero_games"),
          sum(when(col("attendance_quality") === "positive",1).otherwise(0))
            .as("attendance_reported_games"),
          avg(when(col("attendance") > 0, col("attendance")))
            .as("avg_positive_attendance"))


      val mvLahmanTeamSeason = factLahmanTeamSeason.join(
        dimTeamSeason.select("season", "lahman_team_id", "retro_team_code",
          "team_name", "franchise_id", "league_id"),
        Seq("season", "lahman_team_id"), "inner")

      val silver = Seq(
        "fact_game" -> factGame, "fact_team_game" -> factTeamGame,
        "dim_team_season" -> dimTeamSeason,
        "fact_lahman_team_season" -> factLahmanTeamSeason,
        "fact_team_game_alternatives" -> factTeamAlternatives)
      val gold = Seq(
        "mv_game" -> mvGame, "mv_team_game" -> mvTeamGame,
        "mv_team_season" -> mvTeamSeason,
        "mv_games_by_season" -> mvGamesBySeason,
        "mv_games_by_date" -> mvGamesByDate,
        "mv_head_to_head" -> mvHeadToHead,
        "mv_attendance_by_team_season" -> mvAttendance,
        "mv_lahman_team_season" -> mvLahmanTeamSeason)
      val quality = Seq(
        "rejected_games" -> rejectedGames,
        "team_score_conflicts" -> scoreConflicts,
        "team_mapping_issues" -> mappingIssues)

      silver.foreach { case (name, df) =>
        save(df, s"${opts.base}/silver/runs/${opts.runId}/$name")
      }
      gold.foreach { case (name, df) =>
        save(df, s"${opts.base}/gold/runs/${opts.runId}/$name")
      }
      quality.foreach { case (name, df) =>
        save(df, s"${opts.base}/quality/runs/${opts.runId}/$name",partitionBySeason = false)
      }
      import spark.implicits._
      val counts = (silver ++ gold ++ quality).map { case (name, df) => (name, df.count()) }
      counts.toDF("table", "rows").coalesce(1).write.mode("errorifexists")
        .json(s"${opts.base}/quality/runs/${opts.runId}/row_counts")
      println("Row counts:")
      counts.foreach { case (name, number) => println(s"  $name = $number") }


      registerCatalog(spark, opts, silver.map(_._1), gold.map(_._1))
      markReady(spark, opts)
      println(s"BATCH READY: ${opts.base}/gold/runs/${opts.runId}/_BATCH_READY")
    } finally spark.stop()
  }
}

