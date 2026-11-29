from pathlib import Path
import subprocess

p = Path(
    "batch/src/main/scala/com/sportfrenzy/batch/"
    "ExtendedBatch.scala"
)

original = p.read_text()
s = original


def replace_once(old, new):
    global s

    assert s.count(old) == 1, (
        "Expected exactly one occurrence:\n" + old
    )

    s = s.replace(old, new, 1)


if "MlbPlayerStats.load(" not in s:

    old = """    submitOutputs(spark, conf, "profiles", silver, gold, quality)"""

    new = """    val mlb2026 =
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
    )"""

    replace_once(old, new)

    # Register the additional official season tables
    # if optional Spark SQL catalog registration is used.
    old = """      register(spark, conf, modeSilver, modeGold)"""

    new = """      val mlbSeasonTables =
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
      )"""

    replace_once(old, new)

    print("UPDATED: ExtendedBatch player integration")

assert "MlbOrderedPlays.load(" in s, (
    "Previous MLB replay integration is missing"
)

backup = p.with_suffix(
    ".scala.before-mlb-player-stats.bak"
)

if not backup.exists():
    backup.write_text(original)

try:
    p.write_text(s)

    subprocess.run(
        ["mvn", "-f", "batch/pom.xml", "clean", "package"],
        check=True
    )

except Exception:
    p.write_text(original)
    print("Build failed. ExtendedBatch restored.")
    raise

print("SUCCESS: Unified 2026 ExtendedBatch compiled")
