import argparse
import json
import time
from pathlib import Path
from collections import Counter
from datetime import datetime, timezone
from urllib.request import Request, urlopen
from urllib.parse import urlencode

BASE = "https://statsapi.mlb.com/api/v1"

def fetch(endpoint, params):
    url = f"{BASE}/{endpoint}?{urlencode(params)}"

    request = Request(
        url,
        headers={
            "Accept": "application/json",
            "User-Agent": "SportFrenzy-Educational-Project/1.0"
        }
    )

    with urlopen(request, timeout=60) as response:
        return json.load(response)

def write_json(path, value):
    temp = path.with_suffix(path.suffix + ".tmp")

    temp.write_text(
        json.dumps(value, indent=2),
        encoding="utf-8"
    )

    temp.replace(path)

def write_ndjson(path, records):
    temp = path.with_suffix(path.suffix + ".tmp")

    with temp.open("w", encoding="utf-8") as f:
        for record in records:
            f.write(
                json.dumps(record, ensure_ascii=False)
                + "\n"
            )

    temp.replace(path)

parser = argparse.ArgumentParser()

parser.add_argument(
    "--season",
    type=int,
    required=True
)

parser.add_argument(
    "--out",
    required=True
)

args = parser.parse_args()

season = args.season
output = Path(args.out)

output.mkdir(
    parents=True,
    exist_ok=True
)

retrieved_at = datetime.now(
    timezone.utc
).isoformat()

# ============================================================
# Download official MLB team identities
# ============================================================

teams = fetch(
    "teams",
    {
        "sportId": 1,
        "season": season
    }
)

write_json(
    output / "teams.json",
    teams
)

print(
    "MLB team records:",
    len(teams.get("teams", []))
)

time.sleep(1)

# ============================================================
# Retrieve regular-season and postseason games
# ============================================================

all_games = {}
game_types = ["R", "F", "D", "L", "W"]

for game_type in game_types:
    print("Downloading game type:", game_type)

    payload = fetch(
        "schedule",
        {
            "sportId": 1,
            "season": season,
            "gameType": game_type,
            "hydrate": "team,venue"
        }
    )

    write_json(
        output / f"schedule_{game_type}.json",
        payload
    )

    count = 0

    for day in payload.get("dates", []):
        for game in day.get("games", []):
            game_pk = game.get("gamePk")

            if game_pk is None:
                continue

            if game.get("gameType") not in game_types:
                continue

            all_games[game_pk] = game
            count += 1

    print("Returned games:", count)

    time.sleep(1)

# ============================================================
# Separate completed games from other observations
# ============================================================

completed = []
other = []

for game_pk, game in all_games.items():
    status = game.get("status") or {}

    home = (
        game.get("teams", {}).get("home") or {}
    )

    away = (
        game.get("teams", {}).get("away") or {}
    )

    home_score = home.get("score")
    away_score = away.get("score")

    home_id = (
        home.get("team", {}).get("id")
    )

    away_id = (
        away.get("team", {}).get("id")
    )

    final = (
        status.get("abstractGameState") == "Final"
        and status.get("detailedState") not in {
            "Cancelled",
            "Postponed"
        }
        and isinstance(home_score, int)
        and isinstance(away_score, int)
        and home_score >= 0
        and away_score >= 0
        and home_id is not None
        and away_id is not None
    )

    record = {
        "source": "mlb_stats_api",
        "retrieved_at": retrieved_at,
        **game
    }

    if final:
        completed.append(record)
    else:
        other.append(record)

completed.sort(
    key=lambda g: (
        g.get("officialDate", ""),
        g["gamePk"]
    )
)

write_ndjson(
    output / "completed_games.ndjson",
    completed
)

write_ndjson(
    output / "other_games.ndjson",
    other
)

types = Counter(
    g.get("gameType") for g in completed
)

team_ids = {
    g["teams"][side]["team"]["id"]
    for g in completed
    for side in ("home", "away")
}

report = {
    "source": "mlb_stats_api",
    "season": season,
    "retrieved_at": retrieved_at,
    "unique_game_ids": len(all_games),
    "completed_games": len(completed),
    "other_games": len(other),
    "completed_game_types": dict(types),
    "represented_teams": len(team_ids),
    "first_completed_date": (
        completed[0].get("officialDate")
        if completed else None
    ),
    "last_completed_date": (
        completed[-1].get("officialDate")
        if completed else None
    )
}

write_json(
    output / "manifest.json",
    report
)

print("\nIngestion report:")
print(json.dumps(report, indent=2))

if not completed:
    print(
        "\nWARNING: no completed games were "
        "retrieved. Do not publish this as a "
        "completed historical season."
    )
