import argparse
import json
import time
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError

parser = argparse.ArgumentParser()

parser.add_argument(
    "--limit",
    type=int,
    default=5
)

parser.add_argument(
    "--delay",
    type=float,
    default=1.0
)

args = parser.parse_args()

ROOT = Path("data/raw/mlb/2026")
OUT = ROOT / "game_details"

OUT.mkdir(parents=True, exist_ok=True)

games = [
    json.loads(line)
    for line in (
        ROOT / "completed_games.ndjson"
    ).read_text().splitlines()
    if line.strip()
]

games.sort(
    key=lambda g: (
        g.get("officialDate", ""),
        g["gamePk"]
    ),
    reverse=True
)

selected = [
    game for game in games
    if not (
        OUT / f'{game["gamePk"]}.json'
    ).exists()
]

if args.limit > 0:
    selected = selected[:args.limit]

success = 0
failed = []

for game in selected:
    game_pk = game["gamePk"]
    target = OUT / f"{game_pk}.json"

    url = (
        "https://statsapi.mlb.com/api/v1.1/"
        f"game/{game_pk}/feed/live"
    )

    try:
        request = Request(
            url,
            headers={
                "Accept": "application/json",
                "User-Agent": "SportFrenzy/1.0"
            }
        )

        with urlopen(
            request,
            timeout=60
        ) as response:
            payload = json.load(response)

        if payload.get("gamePk") != game_pk:
            raise ValueError("Game ID mismatch")

        live = payload.get("liveData") or {}

        plays = (
            live.get("plays", {})
                .get("allPlays", [])
        )

        if not plays:
            raise ValueError("No plays returned")

        temp = target.with_suffix(".tmp")

        temp.write_text(
            json.dumps(
                payload,
                separators=(",", ":")
            )
        )

        temp.replace(target)

        success += 1

        print(
            f"{success}/{len(selected)}",
            game_pk,
            game.get("officialDate"),
            "plays:", len(plays),
            flush=True
        )

    except HTTPError as error:
        failed.append({
            "gamePk": game_pk,
            "error": str(error)
        })

        print("HTTP error:", error)

        # Respect server throttling or access restrictions.
        if error.code in (401, 403, 429):
            print("Stopping provider requests")
            break

    except (
        URLError,
        TimeoutError,
        ValueError
    ) as error:
        failed.append({
            "gamePk": game_pk,
            "error": str(error)
        })

        print("Failed:", game_pk, error)

    time.sleep(max(1.0, args.delay))

report = {
    "total_completed_games": len(games),
    "downloaded_files": len(
        list(OUT.glob("*.json"))
    ),
    "new_downloads": success,
    "failures": failed
}

(ROOT / "game_details_manifest.json").write_text(
    json.dumps(report, indent=2)
)

print(json.dumps(report, indent=2))
