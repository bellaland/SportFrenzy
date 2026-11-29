from pathlib import Path

p = Path(
    "batch/src/main/scala/com/sportfrenzy/batch/"
    "HistoricalBatch.scala"
)

s = p.read_text()

def replace_once(old, new, label):
    global s

    if s.count(old) != 1:
        raise RuntimeError(
            f"Cannot safely update {label}"
        )

    s = s.replace(old, new, 1)


# ============================================================
# 1. MLB Stats API source reader
# ============================================================

helper = r"""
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

"""

replace_once(
    "  def main(args: Array[String]): Unit = {",
    helper + "  def main(args: Array[String]): Unit = {",
    "MLB source readers"
)


# ============================================================
# 2. Read new Bronze records
# ============================================================

replace_once(
    """      val teamsRaw = readCsv(spark, BronzeSchemas.get("lahman", "Teams.csv"), opts.base)""",
    """      val teamsRaw = readCsv(spark, BronzeSchemas.get("lahman", "Teams.csv"), opts.base)

      val mlb2026 = readMlb2026(spark, opts)""",
    "additional Bronze source"
)


# ============================================================
# 3. Merge historical game facts
# ============================================================

replace_once(
    """      val factGame = gamesParsed.filter(goodGame).cache()""",
    """      val retroGames = gamesParsed.filter(goodGame)
        .withColumn("source", lit("retrosheet"))
        .withColumn(
          "source_game_type",
          col("game_type")
        )

      val factGame = mlb2026.map { games =>
        val mlbFacts = games.select(
          retroGames.columns.map(col): _*
        )

        retroGames.unionByName(mlbFacts)
      }.getOrElse(retroGames).cache()""",
    "unified game facts"
)


# ============================================================
# 4. Merge team-game facts
# ============================================================

replace_once(
    """      val factTeamGame = canonicalStats.join(factGame.select("game_id", "season"),
        Seq("game_id"), "inner").cache()""",
    """      val retroTeamGame = canonicalStats.join(
        factGame.select("game_id", "season"),
        Seq("game_id"),
        "inner"
      )

      val factTeamGame = mlb2026.map { games =>
        retroTeamGame.unionByName(
          mlbTeamGameRows(games)
        )
      }.getOrElse(retroTeamGame).cache()""",
    "unified team-game facts"
)


# ============================================================
# 5. Add 2026 team identity mappings
# ============================================================

replace_once(
    """      val dimTeamSeason = teamsScoped.select(""",
    """      val retroDimTeamSeason = teamsScoped.select(""",
    "historical team dimension"
)

replace_once(
    """      ).filter(col("season").isNotNull && nonBlank("lahman_team_id")).cache()
      checkedUnique(dimTeamSeason, Seq("season", "lahman_team_id"), "dim_team_season")""",
    """      ).filter(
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
      )""",
    "2026 team dimension"
)


# ============================================================
# 6. Validate merged 2026 facts
# ============================================================

replace_once(
    """      checkedUnique(mvGame, Seq("game_id"), "mv_game")""",
    """      checkedUnique(mvGame, Seq("game_id"), "mv_game")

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
      }""",
    "merged 2026 quality checks"
)

p.write_text(s)

print("Updated:", p)
print("2026 historical batch integration installed.")
