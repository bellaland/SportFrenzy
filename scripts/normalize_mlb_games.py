import argparse
import json
from pathlib import Path
from collections import Counter

# MLB team ID -> existing Retrosheet-compatible code.
# This mapping is intended for modern MLB seasons.

TEAM_CODES = {
    108: "ANA",
    109: "ARI",
    110: "BAL",
    111: "BOS",
    112: "CHN",
    113: "CIN",
    114: "CLE",
    115: "COL",
    116: "DET",
    117: "HOU",
    118: "KCA",
    119: "LAN",
    120: "WAS",
    121: "NYN",
    133: "ATH",
    134: "PIT",
    135: "SDN",
    136: "SEA",
    137: "SFN",
    138: "SLN",
    139: "TBA",
    140: "TEX",
    141: "TOR",
    142: "MIN",
    143: "PHI",
    144: "ATL",
    145: "CHA",
    146: "MIA",
    147: "NYA",
    158: "MIL"
}

parser = argparse.ArgumentParser()

parser.add_argument("--input", required=True)
parser.add_argument("--output", required=True)

args = parser.parse_args()

rows = []
seen = set()

with open(args.input, encoding="utf-8") as f:
    for line in f:
        if not line.strip():
            continue

        game = json.loads(line)

        game_pk = game["gamePk"]

        if game_pk in seen:
            raise ValueError(
                f"Duplicate MLB game: {game_pk}"
            )

        seen.add(game_pk)

        home = game["teams"]["home"]
        away = game["teams"]["away"]

        home_id = home["team"]["id"]
        away_id = away["team"]["id"]

        if home_id not in TEAM_CODES:
            raise ValueError(
                f"Unmapped home team: {home_id}"
            )

        if away_id not in TEAM_CODES:
            raise ValueError(
                f"Unmapped away team: {away_id}"
            )

        if home_id == away_id:
            raise ValueError(
                f"Invalid matchup: {game_pk}"
            )

        home_score = home.get("score")
        away_score = away.get("score")

        if (
            not isinstance(home_score, int)
            or not isinstance(away_score, int)
            or home_score < 0
            or away_score < 0
        ):
            raise ValueError(
                f"Invalid score: {game_pk}"
            )

        date = game["officialDate"]

        row = {
            "game_id": f"mlb_{game_pk}",
            "source": "mlb_stats_api",
            "source_game_id": game_pk,

            "game_date": date,
            "season": int(game["season"]),
            "game_type": game.get("gameType"),

            "home_team_code": TEAM_CODES[home_id],
            "away_team_code": TEAM_CODES[away_id],

            "home_team_name": home["team"]["name"],
            "away_team_name": away["team"]["name"],

            "home_runs": home_score,
            "away_runs": away_score,

            "completed_result": True,

            "venue_name": (
                game.get("venue") or {}
            ).get("name"),

            "attendance": None,

            "innings": None,

            "scheduled_innings": game.get(
                "scheduledInnings"
            ),

            "play_by_play_available": False,

            "retrieved_at": game.get(
                "retrieved_at"
            )
        }

        rows.append(row)

if not rows:
    raise RuntimeError(
        "No completed games to normalize"
    )

rows.sort(
    key=lambda row: (
        row["game_date"],
        row["game_id"]
    )
)

target = Path(args.output)

target.parent.mkdir(
    parents=True,
    exist_ok=True
)

with target.open("w", encoding="utf-8") as f:
    for row in rows:
        f.write(json.dumps(row) + "\n")

print("Normalized games:", len(rows))

print(
    "Distinct teams:",
    len({
        row[key]
        for row in rows
        for key in (
            "home_team_code",
            "away_team_code"
        )
    })
)

print(
    "Game types:",
    dict(Counter(
        row["game_type"] for row in rows
    ))
)

print("First date:", rows[0]["game_date"])
print("Last date:", rows[-1]["game_date"])
print("Output:", target)
