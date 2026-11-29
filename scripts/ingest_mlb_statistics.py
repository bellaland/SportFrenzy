import json
import time
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.parse import urlencode

BASE = "https://statsapi.mlb.com/api/v1"
OUT = Path("data/raw/mlb/2026/statistics")

OUT.mkdir(parents=True, exist_ok=True)

def fetch(endpoint, params):
    url = f"{BASE}/{endpoint}?{urlencode(params)}"

    request = Request(
        url,
        headers={
            "Accept": "application/json",
            "User-Agent": "SportFrenzy/1.0"
        }
    )

    with urlopen(request, timeout=60) as response:
        return json.load(response)

def save(name, rows):
    target = OUT / name
    temp = target.with_suffix(".tmp")

    with temp.open("w", encoding="utf-8") as f:
        for row in rows:
            f.write(json.dumps(row) + "\n")

    temp.replace(target)

    print(name, ":", len(rows), "records")

manifest = {
    "season": 2026,
    "gameType": "R",
    "datasets": {}
}

# ============================================================
# Player batting and pitching season statistics
# ============================================================

for group in ("hitting", "pitching"):
    records = {}
    offset = 0
    limit = 500

    for page in range(20):
        payload = fetch(
            "stats",
            {
                "stats": "season",
                "group": group,
                "sportIds": 1,
                "season": 2026,
                "gameType": "R",
                "playerPool": "ALL",
                "limit": limit,
                "offset": offset
            }
        )

        blocks = payload.get("stats", [])

        splits = [
            split
            for block in blocks
            for split in block.get("splits", [])
        ]

        if not splits:
            break

        before = len(records)

        for split in splits:
            player = split.get("player") or {}
            player_id = player.get("id")

            if player_id is None:
                continue

            record = {
                "source": "mlb_stats_api",
                "season": 2026,
                "group": group,
                **split
            }

            if (
                player_id in records
                and records[player_id] != record
            ):
                raise RuntimeError(
                    f"Multiple season records for "
                    f"player {player_id}; inspect splits"
                )

            records[player_id] = record

        print(
            group,
            "offset:", offset,
            "returned:", len(splits),
            "unique players:", len(records)
        )

        if len(records) == before:
            raise RuntimeError(
                "Pagination did not advance"
            )

        totals = [
            b.get("totalSplits")
            for b in blocks
            if isinstance(
                b.get("totalSplits"), int
            )
        ]

        offset += len(splits)

        if totals and offset >= max(totals):
            break

        time.sleep(0.5)

    else:
        raise RuntimeError(
            "Player pagination exceeded safety limit"
        )

    if not records:
        raise RuntimeError(
            f"No {group} records returned"
        )

    save(
        f"player_{group}.ndjson",
        list(records.values())
    )

    manifest["datasets"][
        f"player_{group}"
    ] = len(records)

# ============================================================
# Team batting and pitching statistics
# ============================================================

for group in ("hitting", "pitching"):
    payload = fetch(
        "teams/stats",
        {
            "stats": "season",
            "group": group,
            "sportIds": 1,
            "season": 2026,
            "gameType": "R"
        }
    )

    rows = [
        {
            "source": "mlb_stats_api",
            "season": 2026,
            "group": group,
            **split
        }
        for block in payload.get("stats", [])
        for split in block.get("splits", [])
    ]

    ids = {
        row.get("team", {}).get("id")
        for row in rows
    } - {None}

    print(group, "team coverage:", len(ids))

    if len(ids) != 30 or len(rows) != 30:
        raise RuntimeError(
            f"Unexpected team {group} coverage"
        )

    save(
        f"team_{group}.ndjson",
        rows
    )

    manifest["datasets"][
        f"team_{group}"
    ] = len(rows)

    time.sleep(0.5)

(OUT / "manifest.json").write_text(
    json.dumps(manifest, indent=2) + "\n"
)

print(json.dumps(manifest, indent=2))
