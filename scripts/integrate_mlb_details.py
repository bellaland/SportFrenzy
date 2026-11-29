from pathlib import Path

p = Path(
    "batch/src/main/scala/com/sportfrenzy/batch/"
    "HistoricalBatch.scala"
)

original = p.read_text()
s = original


def replace_once(old, new):
    global s

    assert s.count(old) == 1, (
        "Expected exactly one occurrence:\n" + old
    )

    s = s.replace(old, new, 1)


# 1. Load detailed 2026 records only when
#    the selected scope includes MLB 2026.
if "val mlbDetails2026 =" not in s:

    replace_once(
        "      val mlb2026 = readMlb2026(spark, opts)",
        """      val mlb2026 = readMlb2026(spark, opts)

      val mlbDetails2026 = mlb2026.map { _ =>
        MlbGameDetails.read(spark, opts.base)
      }"""
    )

    print("UPDATED: MLB detail source")


# 2. Enrich the existing game facts.
if "val baseFactGame =" not in s:

    replace_once(
        """      val factGame = mlb2026.map { games =>
        val mlbFacts = games.select(
          retroGames.columns.map(col): _*
        )

        retroGames.unionByName(mlbFacts)
      }.getOrElse(retroGames).cache()""",

        """      val baseFactGame = mlb2026.map { games =>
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
      }.getOrElse(baseFactGame).cache()"""
    )

    print("UPDATED: Attendance and game facts")


# 3. Enrich team-game facts before Gold aggregation.
if "val baseFactTeamGame =" not in s:

    replace_once(
        """      val factTeamGame = mlb2026.map { games =>
        retroTeamGame.unionByName(
          mlbTeamGameRows(games)
        )
      }.getOrElse(retroTeamGame).cache()""",

        """      val baseFactTeamGame = mlb2026.map { games =>
        retroTeamGame.unionByName(
          mlbTeamGameRows(games)
        )
      }.getOrElse(retroTeamGame)

      val factTeamGame = mlbDetails2026.map { details =>
        MlbGameDetails.enrichTeamGames(
          baseFactTeamGame,
          details
        )
      }.getOrElse(baseFactTeamGame).cache()"""
    )

    print("UPDATED: Team boxscore statistics")


# Verify the intended integration exists.
assert "MlbGameDetails.read(" in s
assert "MlbGameDetails.enrichGames(" in s
assert "MlbGameDetails.enrichTeamGames(" in s

backup = p.with_suffix(".scala.before-details.bak")

if not backup.exists():
    backup.write_text(original)

p.write_text(s)

print("SUCCESS: HistoricalBatch integration updated")
