package com.sportfrenzy.batch

import java.nio.charset.StandardCharsets
import org.apache.hadoop.fs.Path
import org.apache.spark.sql.{Column, DataFrame, SparkSession}
import org.apache.spark.sql.expressions.Window
import org.apache.spark.sql.functions._

object ExtendedBatch {
  case class Config(base: String, baseRun: String, runId: String,
                    season: Option[Int], mode: String, database: Option[String]) {
    def tag: String = season.map(_.toString).getOrElse("all")
  }

  def options(args: Array[String]): Config = {
    val accepted = Set("--hdfs-base", "--base-run-id", "--run-id", "--season", "--mode", "--database")
    require(args.length % 2 == 0, "Use --option value pairs")
    val kv = args.grouped(2).map { p =>
      require(accepted(p(0)), s"Unknown option ${p(0)}")
      p(0) -> p(1)
    }.toMap
    def required(name: String) = kv.getOrElse(name,
      throw new IllegalArgumentException(s"Required argument: $name"))
    val base = required("--hdfs-base").stripSuffix("/")
    require(base.startsWith("/") || base.startsWith("hdfs://"), "HDFS base must be absolute")
    val baseRun = required("--base-run-id")
    val run = required("--run-id")
    for (id <- Seq(baseRun, run))
      require(id.matches("[A-Za-z][A-Za-z0-9_]{0,63}"), s"Invalid run ID $id")
    require(baseRun != run, "Extended run ID must differ from base run ID")
    val seasonStr = kv.getOrElse("--season", "all")
    require(seasonStr == "all" || seasonStr.matches("[0-9]{4}"), "season must be YYYY or all")
    val mode = kv.getOrElse("--mode", "all")
    require(Set("all", "profiles", "plays").contains(mode), "mode: all, profiles, plays")
    val db = kv.get("--database")
    db.foreach(x => require(x.matches("[A-Za-z][A-Za-z0-9_]{0,63}"), "Invalid database name"))
    Config(base, baseRun, run, if (seasonStr == "all") None else Some(seasonStr.toInt), mode, db)
  }

  private def txt(name: String): Column = {
    val x = trim(col(name))
    when(x.isNull || length(x) === 0, lit(null).cast("string")).otherwise(x)
  }
  private def integer(name: String): Column = txt(name).cast("int")
  private def longValue(name: String): Column = txt(name).cast("long")
  private def nonblank(name: String): Column = col(name).isNotNull && length(trim(col(name))) > 0
  private def sourceSeason(date: String): Column = substring(col(date), 1, 4).cast("int")
  private def read(spark: SparkSession, conf: Config, source: String, file: String): DataFrame = {
    val spec = BronzeSchemas.get(source, file)
    spark.read.format("csv").option("header", "true")
      .option("enforceSchema", "false").option("mode", "FAILFAST")
      .schema(spec.schema).load(spec.path(conf.base))
  }
  private def scope(df: DataFrame, conf: Config, year: Column): DataFrame =
    conf.season.map(s => df.filter(year === lit(s))).getOrElse(df)

  private def write(df: DataFrame, path: String, seasonal: Boolean = true): Long = {
    val count = df.count()
    val writer = df.write.mode("errorifexists").format("parquet")
    if (seasonal && count > 0L) {
      writer.partitionBy("season").save(path)
    } else {
      df.coalesce(1).write.mode("errorifexists").format("parquet").save(path)
    }
    println(s"WROTE $path : $count rows")
    count
  }
  private def dupes(df: DataFrame, keys: Seq[String]): DataFrame =
    df.groupBy(keys.map(col): _*).count().filter(col("count") > 1)

  private def ensureNewRun(spark: SparkSession, conf: Config): Unit = {
    val fs = new Path(conf.base).getFileSystem(spark.sparkContext.hadoopConfiguration)
    val baseMarker = new Path(s"${conf.base}/gold/runs/${conf.baseRun}/_BATCH_READY")
    require(fs.exists(baseMarker), s"Verified base snapshot missing: $baseMarker")
    val in = fs.open(baseMarker)
    val manifest = try scala.io.Source.fromInputStream(in, "UTF-8").mkString finally in.close()
    require(manifest.contains(s"season=${conf.tag}\n"),
      s"Base season does not match extension season ${conf.tag}: $manifest")
    Seq("silver", "gold", "quality").foreach { layer =>
      val path = new Path(s"${conf.base}/$layer/runs/${conf.runId}")
      require(!fs.exists(path), s"Output already exists: $path (use a new run ID)")
    }
  }
  private def register(spark: SparkSession, conf: Config, silver: Seq[String],
                       gold: Seq[String]): Unit = conf.database.foreach { db =>
    spark.sql(s"CREATE DATABASE IF NOT EXISTS `$db`")
    for ((layer, names) <- Seq("silver" -> silver, "gold" -> gold); n <- names) {
      val table = s"${n}_${conf.runId}".toLowerCase
      val path = s"${conf.base}/$layer/runs/${conf.runId}/$n"
      spark.sql(s"CREATE TABLE IF NOT EXISTS `$db`.`$table` USING PARQUET LOCATION '$path'")
    }
  }
  private def markReady(spark: SparkSession, conf: Config): Unit = {
    val path = new Path(s"${conf.base}/gold/runs/${conf.runId}/_EXTENDED_READY")
    val fs = path.getFileSystem(spark.sparkContext.hadoopConfiguration)
    val out = fs.create(path, false)
    try {
      out.write(s"run_id=${conf.runId}\nbase_run_id=${conf.baseRun}\n".concat(
        s"season=${conf.tag}\nmode=${conf.mode}\nstatus=ready\n").getBytes(StandardCharsets.UTF_8))
    } finally out.close()
  }
  private def submitOutputs(spark: SparkSession, conf: Config, stage: String,
                            silver: Seq[(String,DataFrame)], gold: Seq[(String,DataFrame)],
                            quality: Seq[(String,DataFrame)]): Unit = {
    val counts = scala.collection.mutable.ArrayBuffer.empty[(String,String,Long)]
    for ((n, df) <- silver) {
      val rows = write(df, s"${conf.base}/silver/runs/${conf.runId}/$n", df.columns.contains("season"))
      counts += (("silver", n, rows))
    }
    for ((n, df) <- gold) {
      val rows = write(df, s"${conf.base}/gold/runs/${conf.runId}/$n", df.columns.contains("season"))
      counts += (("gold", n, rows))
    }
    for ((n, df) <- quality) {
      val rows = write(df, s"${conf.base}/quality/runs/${conf.runId}/$n", seasonal = false)
      counts += (("quality", n, rows))
    }
    import spark.implicits._
    counts.toSeq.toDF("layer", "table", "rows").coalesce(1).write.mode("errorifexists")
      .json(s"${conf.base}/quality/runs/${conf.runId}/row_counts_$stage")
  }

  private def profiles(spark: SparkSession, conf: Config, baseTeams: DataFrame): Unit = {
    val people = read(spark, conf, "lahman", "People.csv")
    val franchises = read(spark, conf, "lahman", "TeamsFranchises.csv")
    val batting = read(spark, conf, "lahman", "Batting.csv")
    val pitching = read(spark, conf, "lahman", "Pitching.csv")
    val retroPlayers = read(spark, conf, "retrosheet", "allplayers.csv")
    val retroBatting = read(spark, conf, "retrosheet", "batting.csv")
    val retroPitching = read(spark, conf, "retrosheet", "pitching.csv")
    val retroFielding = read(spark, conf, "retrosheet", "fielding.csv")
    val ejections = read(spark, conf, "retrosheet", "ejections.csv")
    val discrepancies = read(spark, conf, "retrosheet", "discreps.csv")

    val dimPlayer = people.select(
        txt("playerID").as("player_id"), txt("retroID").as("retro_player_id"),
        txt("nameFirst").as("first_name"), txt("nameLast").as("last_name"),
        to_date(txt("debut"), "yyyy-MM-dd").as("debut"),
        txt("bats").as("bats"), txt("throws").as("throws"),
        integer("birthYear").as("birth_year"))
      .filter(nonblank("player_id"))
    val dimFranchise = franchises.select(txt("franchID").as("franchise_id"),
        txt("franchName").as("franchise_name"),txt("active").as("active_flag"))
      .filter(nonblank("franchise_id"))

    val batStints = scope(batting, conf, integer("yearID")).select(
        txt("playerID").as("player_id"), integer("yearID").as("season"),
        integer("stint").as("stint"), txt("teamID").as("lahman_team_id"),
        txt("lgID").as("league_id"), integer("G").as("games"),
        integer("AB").as("at_bats"),integer("H").as("hits"),
        integer("R").as("runs"),integer("HR").as("home_runs"),
        integer("RBI").as("rbi"),integer("BB").as("walks"),
        integer("SO").as("strikeouts"),integer("2B").as("doubles"),
        integer("3B").as("triples"))
      .filter(nonblank("player_id") && col("season").isNotNull)
    val pitchStints = scope(pitching, conf, integer("yearID")).select(
        txt("playerID").as("player_id"), integer("yearID").as("season"),
        integer("stint").as("stint"), txt("teamID").as("lahman_team_id"),
        txt("lgID").as("league_id"),integer("G").as("games"),
        integer("GS").as("games_started"),integer("W").as("wins"),
        integer("L").as("losses"),integer("SV").as("saves"),
        integer("IPouts").as("innings_outs"),integer("ER").as("earned_runs"),
        integer("SO").as("strikeouts"),integer("BB").as("walks"),
        integer("H").as("hits_allowed"),integer("HR").as("home_runs_allowed"))
      .filter(nonblank("player_id") && col("season").isNotNull)

    val retroPlayerSeason = scope(retroPlayers, conf, integer("season")).select(
        txt("id").as("retro_player_id"), integer("season").as("season"),
        txt("team").as("retro_team_code"),txt("first").as("first_name"),
        txt("last").as("last_name"),integer("g").as("games"),
        to_date(txt("first_g"), "yyyyMMdd").as("first_game_date"),
        to_date(txt("last_g"), "yyyyMMdd").as("last_game_date"))
      .filter(nonblank("retro_player_id") && col("season").isNotNull)

    val retroBat = scope(retroBatting, conf, sourceSeason("date")).select(
      txt("gid").as("game_id"), txt("id").as("retro_player_id"),
      txt("team").as("retro_team_code"), sourceSeason("date").as("season"),
      integer("b_lp").as("lineup_position"), integer("b_seq").as("batting_sequence"),
      txt("stattype").as("stat_type"),integer("b_pa").as("plate_appearances"),
      integer("b_ab").as("at_bats"),integer("b_h").as("hits"),
      integer("b_r").as("runs"),integer("b_hr").as("home_runs"),
      integer("b_rbi").as("rbi"),integer("b_w").as("walks"),
      integer("b_k").as("strikeouts"))
    val retroPitch = scope(retroPitching, conf, sourceSeason("date")).select(
      txt("gid").as("game_id"),txt("id").as("retro_player_id"),
      txt("team").as("retro_team_code"),sourceSeason("date").as("season"),
      integer("p_seq").as("pitching_sequence"), txt("stattype").as("stat_type"),
      integer("p_ipouts").as("innings_outs"), integer("p_er").as("earned_runs"),
      integer("p_r").as("runs_allowed"),integer("p_k").as("strikeouts"),
      integer("p_w").as("walks"), integer("p_h").as("hits_allowed"),
      integer("p_hr").as("home_runs_allowed"))
    val retroField = scope(retroFielding, conf, sourceSeason("date")).select(
      txt("gid").as("game_id"),txt("id").as("retro_player_id"),
      txt("team").as("retro_team_code"),sourceSeason("date").as("season"),
      integer("d_seq").as("fielding_sequence"),integer("d_pos").as("field_position"),
      txt("stattype").as("stat_type"), integer("d_ifouts").as("innings_outs"),
      integer("d_po").as("putouts"),integer("d_a").as("assists"),
      integer("d_e").as("errors"),integer("d_dp").as("double_plays"))
    val isCanonical: Column = lower(col("stat_type")) === "value"
    val factBat = retroBat.filter(isCanonical && nonblank("game_id") && nonblank("retro_player_id"))
    val factPitch = retroPitch.filter(isCanonical && nonblank("game_id") && nonblank("retro_player_id"))
    val factField = retroField.filter(isCanonical && nonblank("game_id") && nonblank("retro_player_id"))

    val factEjections = scope(ejections, conf, year(to_date(txt("DATE"), "MM/dd/yyyy")))
      .select(txt("GAMEID").as("source_game_id"),
        to_date(txt("DATE"), "MM/dd/yyyy").as("event_date"),
        year(to_date(txt("DATE"), "MM/dd/yyyy")).as("season"),
        txt("EJECTEE").as("retro_person_id"),txt("EJECTEENAME").as("person_name"),
        txt("TEAM").as("team_code"),txt("JOB").as("role"),
        txt("UMPIRE").as("umpire_id"),integer("INNING").as("inning"),
        txt("REASON").as("reason"))
    val factDiscrepancies = scope(discrepancies, conf, integer("Year"))
      .select(txt("ID").as("discrepancy_id"),txt("Player").as("retro_player_id"),
        integer("Year").as("season"),txt("Team").as("team_code"),
        txt("Type").as("type"),txt("Game").as("source_game_id"),
        txt("Retro").as("retro_value"),txt("Official").as("official_value"),
        txt("Code").as("code"),txt("Notes").as("notes"),
        txt("Accepted").as("accepted"))

    val nameMap = dimPlayer.select("player_id", "first_name", "last_name")
    val mvPlayerBatting = batStints.groupBy("player_id", "season")
      .agg(sum("games").as("stint_games_sum"), sum("at_bats").as("at_bats"),
        sum("hits").as("hits"),sum("home_runs").as("home_runs"),
        sum("rbi").as("rbi"),sum("walks").as("walks"),
        sum("strikeouts").as("strikeouts"))
      .withColumn("batting_avg", when(col("at_bats") > 0,
        col("hits").cast("double") / col("at_bats")))
      .join(nameMap, Seq("player_id"), "left")
    val mvPlayerPitching = pitchStints.groupBy("player_id", "season")
      .agg(sum("games").as("stint_games_sum"),sum("wins").as("wins"),
        sum("losses").as("losses"),sum("saves").as("saves"),
        sum("innings_outs").as("innings_outs"),
        sum("earned_runs").as("earned_runs"),
        sum("strikeouts").as("strikeouts"),sum("walks").as("walks"))
      .withColumn("era", when(col("innings_outs") > 0,
        lit(27.0) * col("earned_runs") / col("innings_outs")))
      .join(nameMap, Seq("player_id"), "left")

    // A one-to-one retro player ID is required before enriching Retrosheet facts.
    require(dupes(dimPlayer, Seq("player_id")).limit(1).count() == 0L,
      "Duplicate Lahman player IDs")
    require(dupes(dimFranchise, Seq("franchise_id")).limit(1).count() == 0L,
      "Duplicate franchise IDs")
    require(dupes(batStints, Seq("player_id", "season", "lahman_team_id", "stint"))
      .limit(1).count() == 0L, "Duplicate Lahman batting stint key")
    require(dupes(pitchStints, Seq("player_id", "season", "lahman_team_id", "stint"))
      .limit(1).count() == 0L, "Duplicate Lahman pitching stint key")
    val retroCounts = dimPlayer.filter(nonblank("retro_player_id"))
      .groupBy("retro_player_id").agg(count(lit(1)).as("id_count"))
    val uniqueRetroNames = dimPlayer.join(retroCounts.filter(col("id_count") === 1),
        Seq("retro_player_id"), "inner")
      .select("retro_player_id", "player_id", "first_name", "last_name")
    val mvRetroBatting = factBat.groupBy("season", "game_id", "retro_player_id", "retro_team_code")
      .agg(sum("at_bats").as("at_bats"),sum("hits").as("hits"),
        sum("home_runs").as("home_runs"),sum("rbi").as("rbi"),
        sum("walks").as("walks"),sum("strikeouts").as("strikeouts"))
      .join(uniqueRetroNames, Seq("retro_player_id"), "left")
    val mvRetroPitching = factPitch.groupBy("season", "game_id", "retro_player_id", "retro_team_code")
      .agg(sum("innings_outs").as("innings_outs"),sum("earned_runs").as("earned_runs"),
        sum("strikeouts").as("strikeouts"),sum("walks").as("walks"))
      .join(uniqueRetroNames, Seq("retro_player_id"), "left")
    val mvRetroFielding = factField.groupBy("season", "game_id", "retro_player_id", "retro_team_code")
      .agg(sum("putouts").as("putouts"),sum("assists").as("assists"),
        sum("errors").as("errors"))
      .join(uniqueRetroNames, Seq("retro_player_id"), "left")
    val mvFranchise = baseTeams.groupBy("franchise_id")
      .agg(count(lit(1)).as("team_seasons"),min("season").as("first_season"),
        max("season").as("last_season"))
      .join(dimFranchise, Seq("franchise_id"), "left")
    val mvRetroPlayerSeason = retroPlayerSeason.groupBy("season", "retro_player_id")
      .agg(sum("games").as("team_scoped_games_sum"),
        countDistinct("retro_team_code").as("teams_represented"))
      .join(uniqueRetroNames, Seq("retro_player_id"), "left")
    val mvEjections = factEjections.groupBy("season", "team_code")
      .agg(count(lit(1)).as("ejections"))
    val mvDiscrepancies = factDiscrepancies.groupBy("season", "type")
      .agg(count(lit(1)).as("discrepancy_records"))

    val silver = Seq(
      "dim_player" -> dimPlayer, "dim_franchise" -> dimFranchise,
      "dim_retro_player_season" -> retroPlayerSeason,
      "fact_batting_season_stint" -> batStints,
      "fact_pitching_season_stint" -> pitchStints,
      "fact_player_game_batting" -> factBat,
      "fact_player_game_pitching" -> factPitch,
      "fact_player_game_fielding" -> factField,
      "fact_player_game_batting_alternatives" -> retroBat.filter(!isCanonical),
      "fact_player_game_pitching_alternatives" -> retroPitch.filter(!isCanonical),
      "fact_player_game_fielding_alternatives" -> retroField.filter(!isCanonical),
      "fact_ejection" -> factEjections,
      "fact_discrepancy" -> factDiscrepancies)
    val gold = Seq(
      "mv_player_directory" -> dimPlayer,
      "mv_player_batting_season" -> mvPlayerBatting,
      "mv_player_pitching_season" -> mvPlayerPitching,
      "mv_player_game_batting" -> mvRetroBatting,
      "mv_player_game_pitching" -> mvRetroPitching,
      "mv_player_game_fielding" -> mvRetroFielding,
      "mv_franchise" -> mvFranchise,
      "mv_retro_player_season" -> mvRetroPlayerSeason,
      "mv_ejections_by_season" -> mvEjections,
      "mv_discrepancies_by_season" -> mvDiscrepancies)
    val quality = Seq(
      "duplicate_lahman_batting_stints" -> dupes(batStints, Seq("player_id", "season", "lahman_team_id", "stint")),
      "duplicate_lahman_pitching_stints" -> dupes(pitchStints, Seq("player_id", "season", "lahman_team_id", "stint")),
      "duplicate_retro_batting_candidates" -> dupes(factBat, Seq("game_id", "retro_player_id", "batting_sequence")),
      "duplicate_retro_pitching_candidates" -> dupes(factPitch, Seq("game_id", "retro_player_id", "pitching_sequence")),
      "duplicate_retro_fielding_candidates" -> dupes(factField, Seq("game_id", "retro_player_id", "fielding_sequence", "field_position")),
      "ambiguous_player_id_map" -> retroCounts.filter(col("id_count") > 1),
      "invalid_ejection_dates" -> factEjections.filter(col("event_date").isNull))
    val mlb2026 =
      if (conf.season.forall(_ == 2026) &&
          baseTeams.filter(col("season") === 2026)
            .limit(1).count() > 0L) {
        Some(
          MlbPlayerStats.load(
            spark,
            conf.base,
            dimPlayer
          )
        )
      } else None

    val unifiedSilver = mlb2026.map { mlb =>

      silver.map {
        case ("dim_player", _) =>
          "dim_player" -> mlb.directory

        case ("fact_player_game_batting", df) =>
          "fact_player_game_batting" ->
            df.unionByName(
              mlb.battingGame,
              allowMissingColumns = true
            )

        case ("fact_player_game_pitching", df) =>
          "fact_player_game_pitching" ->
            df.unionByName(
              mlb.pitchingGame,
              allowMissingColumns = true
            )

        case ("fact_player_game_fielding", df) =>
          "fact_player_game_fielding" ->
            df.unionByName(
              mlb.fieldingGame,
              allowMissingColumns = true
            )

        case other => other

      } ++ Seq(
        "fact_mlb_player_batting_season" ->
          mlb.battingSeason,

        "fact_mlb_player_pitching_season" ->
          mlb.pitchingSeason
      )

    }.getOrElse(silver)

    val unifiedGold = mlb2026.map { mlb =>

      gold.map {

        case ("mv_player_directory", _) =>
          "mv_player_directory" -> mlb.directory

        case ("mv_player_batting_season", df) =>
          "mv_player_batting_season" ->
            df.unionByName(mlb.battingSeason)

        case ("mv_player_pitching_season", df) =>
          "mv_player_pitching_season" ->
            df.unionByName(mlb.pitchingSeason)

        case ("mv_player_game_batting", df) =>
          "mv_player_game_batting" ->
            df.unionByName(
              mlb.battingGame.select(
                df.columns.map(col): _*
              )
            )

        case ("mv_player_game_pitching", df) =>
          "mv_player_game_pitching" ->
            df.unionByName(
              mlb.pitchingGame.select(
                df.columns.map(col): _*
              )
            )

        case ("mv_player_game_fielding", df) =>
          "mv_player_game_fielding" ->
            df.unionByName(
              mlb.fieldingGame.select(
                df.columns.map(col): _*
              )
            )

        case other => other
      }

    }.getOrElse(gold)

    unifiedGold.foreach {
      case (name, df)
          if name == "mv_player_batting_season" ||
             name == "mv_player_pitching_season" =>

        require(
          dupes(df, Seq("player_id", "season"))
            .limit(1).count() == 0L,
          s"Duplicate unified season statistics: $name"
        )

      case _ =>
    }

    submitOutputs(
      spark,
      conf,
      "profiles",
      unifiedSilver,
      unifiedGold,
      quality
    )
  }

  private def playFacts(spark: SparkSession, conf: Config, baseGames: DataFrame): Unit = {
    val parsed = OrderedPlays.load(spark, conf.base)
      .withColumn("season", sourceSeason("date"))
    val scoped = scope(parsed, conf, col("season"))
    val parseErrors = parsed.filter(col("parse_error").isNotNull)
      .select("source_byte_offset", "parse_error", "raw_excerpt")
    val good = scoped.filter(col("parse_error").isNull && nonblank("gid") &&
      col("season").isNotNull && integer("inning").isNotNull)
    val bad = scoped.filter(col("parse_error").isNull &&
        (!nonblank("gid") || col("season").isNull || integer("inning").isNull))
      .select(col("source_byte_offset"),col("gid"),col("date"),col("inning"))

    val half = lower(trim(col("top_bot")))
    val halfInning = when(half.isin("top", "t", "v", "0", "visitor"), lit("top"))
      .when(half.isin("bottom", "bot", "b", "h", "1", "home"), lit("bottom"))
      .otherwise(lit(null).cast("string"))
    val ready = good.select(
      col("source_byte_offset"),txt("gid").as("game_id"),col("season"),
      integer("inning").as("inning"),halfInning.as("half_inning"),
      txt("event").as("source_event"),txt("batteam").as("batting_team_code"),
      txt("pitteam").as("pitching_team_code"),txt("batter").as("retro_batter_id"),
      txt("pitcher").as("retro_pitcher_id"),integer("score_v").as("away_score_before"),
      integer("score_h").as("home_score_before"), integer("runs").as("runs_on_play"),
      integer("outs_pre").as("outs_before"),integer("outs_post").as("outs_after"))
    val orderedWindow = Window.partitionBy("game_id").orderBy(col("source_byte_offset"))
    val retroFactPlay = ready.withColumn("play_ordinal", row_number().over(orderedWindow).cast("long"))
      .select("season", "game_id", "play_ordinal", "source_byte_offset", "inning",
        "half_inning", "source_event", "batting_team_code", "pitching_team_code",
        "retro_batter_id", "retro_pitcher_id", "away_score_before",
        "home_score_before", "runs_on_play", "outs_before", "outs_after")
    val mlbPlayData =
      if (conf.season.forall(_ == 2026) &&
          baseGames.filter(col("season") === 2026)
            .limit(1).count() > 0L) {

        Some(
          MlbOrderedPlays.load(
            spark,
            conf.base,
            baseGames
          )
        )
      } else None

    val factPlay = mlbPlayData.map {
      case (plays, _) =>
        retroFactPlay.unionByName(
          plays,
          allowMissingColumns = true
        )
    }.getOrElse(retroFactPlay)

    mlbPlayData.foreach {
      case (_, issues) =>
        write(
          issues,
          s"${conf.base}/quality/runs/${conf.runId}/mlb_replay_issues",
          seasonal = false
        )
    }

    val playDest = s"${conf.base}/silver/runs/${conf.runId}/fact_play"
    val playCount = write(factPlay, playDest)
    val persisted = spark.read.parquet(playDest)
    val baseIDs = baseGames.select(col("game_id").as("known_game_id"),
      col("home_runs"),col("away_runs"))
    val playUnknownGames = persisted.select("season", "game_id").distinct()
      .join(baseIDs.select("known_game_id"), col("game_id") === col("known_game_id"), "left_anti")
    val playScore = persisted.groupBy("season", "game_id")
      .agg(count(lit(1)).as("events"),
        sum(when(col("half_inning") === "top",coalesce(col("runs_on_play"),lit(0)))
          .otherwise(lit(0))).as("visitor_runs_from_plays"),
        sum(when(col("half_inning") === "bottom",coalesce(col("runs_on_play"),lit(0)))
          .otherwise(lit(0))).as("home_runs_from_plays"),
        sum(when(col("half_inning").isNull,lit(1)).otherwise(lit(0)))
          .as("unknown_half_events"))
    val scoreConflicts = playScore.alias("p").join(baseIDs.alias("g"),
        col("p.game_id") === col("g.known_game_id"), "inner")
      .filter((col("p.visitor_runs_from_plays") =!= col("g.away_runs")) ||
        (col("p.home_runs_from_plays") =!= col("g.home_runs")) ||
        (col("p.unknown_half_events") > 0))
      .select(col("p.*"),col("g.home_runs"),col("g.away_runs"))
    val mvScoringByInning = persisted.groupBy("season", "game_id", "inning", "half_inning")
      .agg(count(lit(1)).as("events"),
        sum(coalesce(col("runs_on_play"),lit(0))).as("runs"))
    val mvGamePlaySummary = playScore
    submitOutputs(spark, conf, "plays", Seq.empty,
      Seq("mv_scoring_by_inning" -> mvScoringByInning,
        "mv_game_play_summary" -> mvGamePlaySummary),
      Seq("play_parse_errors" -> parseErrors,
        "play_invalid_keys" -> bad,
        "play_unknown_games" -> playUnknownGames,
        "play_score_conflicts" -> scoreConflicts))
    require(parseErrors.limit(1).count() == 0L, "Play CSV contains malformed rows; inspect play_parse_errors")
    require(bad.limit(1).count() == 0L, "Play CSV contains invalid keys; inspect play_invalid_keys")
    require(playCount > 0L, "No play rows were generated")
  }

  def main(args: Array[String]): Unit = {
    val conf = options(args)
    val builder = SparkSession.builder().appName(s"SportFrenzyExtended_${conf.runId}")
    val spark = (if (conf.database.isDefined) builder.enableHiveSupport() else builder).getOrCreate()
    try {
      spark.conf.set("spark.sql.session.timeZone", "UTC")
      spark.conf.set("spark.sql.ansi.enabled", "false")
      BronzeSchemas.verifyHeaders(spark, conf.base)
      ensureNewRun(spark, conf)
      val baseGames = spark.read.parquet(s"${conf.base}/silver/runs/${conf.baseRun}/fact_game")
      val baseTeams = spark.read.parquet(s"${conf.base}/silver/runs/${conf.baseRun}/dim_team_season")
      if (conf.mode != "plays") profiles(spark, conf, baseTeams)
      if (conf.mode != "profiles") playFacts(spark, conf, baseGames)
      val modeSilver = if (conf.mode == "plays") Seq("fact_play") else Seq(
        "dim_player", "dim_franchise", "dim_retro_player_season", "fact_batting_season_stint",
        "fact_pitching_season_stint", "fact_player_game_batting", "fact_player_game_pitching",
        "fact_player_game_fielding", "fact_player_game_batting_alternatives",
        "fact_player_game_pitching_alternatives", "fact_player_game_fielding_alternatives",
        "fact_ejection", "fact_discrepancy") ++
        (if (conf.mode == "all") Seq("fact_play") else Seq.empty)
      val profilesGold = Seq("mv_player_directory", "mv_player_batting_season",
        "mv_player_pitching_season", "mv_player_game_batting", "mv_player_game_pitching",
        "mv_player_game_fielding", "mv_franchise", "mv_retro_player_season",
        "mv_ejections_by_season", "mv_discrepancies_by_season")
      val playsGold = Seq("mv_scoring_by_inning", "mv_game_play_summary")
      val modeGold = (if (conf.mode == "plays") Seq.empty else profilesGold) ++
        (if (conf.mode == "profiles") Seq.empty else playsGold)
      val mlbSeasonTables =
        if (conf.mode != "plays" &&
            conf.season.forall(_ == 2026) &&
            baseTeams.filter(col("season") === 2026)
              .limit(1).count() > 0L) {
          Seq(
            "fact_mlb_player_batting_season",
            "fact_mlb_player_pitching_season"
          )
        } else Seq.empty

      register(
        spark,
        conf,
        modeSilver ++ mlbSeasonTables,
        modeGold
      )
      markReady(spark, conf)
      println(s"EXTENDED BATCH READY: ${conf.base}/gold/runs/${conf.runId}/_EXTENDED_READY")
    } finally spark.stop()
  }
}
