import json
import os
import sys
import urllib.request
import urllib.error

BASE = os.environ.get(
    "SITE_URL",
    "https://d29wzh2bx7g80.cloudfront.net"
).rstrip("/")

passed = 0
failed = 0

def get(path):
    with urllib.request.urlopen(
        BASE + path, timeout=45
    ) as response:
        return json.load(response)

def check(name, path, condition):
    global passed, failed
    try:
        result = get(path)
        assert condition(result), "Unexpected response"
        print(f"PASS: {name}")
        passed += 1
    except Exception as error:
        print(f"FAIL: {name}: {error}")
        failed += 1

check(
    "Backend health",
    "/api/health",
    lambda x: x["status"] == "ok"
)

check(
    "Historical serving connection",
    "/api/history/status",
    lambda x: x["connected"] and x["snapshot"]
)

check(
    "Persistent speed layer",
    "/api/speed/status",
    lambda x: x["enabled"] and x["connected"]
)

check(
    "Upcoming MLB events",
    "/api/events",
    lambda x: len(x["data"]) > 0
)

check(
    "Unique upcoming event identities",
    "/api/events",
    lambda x: len({
        r["data"]["eventId"] for r in x["data"]
    }) == len(x["data"])
)

check(
    "Historical games from 2026",
    "/api/history/games?date=2026-09-26&limit=10",
    lambda x: len(x["data"]) > 0
)

check(
    "Historical game detail",
    "/api/history/games/mlb_822678",
    lambda x: x["detailed"] and bool(x["data"])
)

check(
    "Historical play-by-play",
    "/api/history/games/mlb_822678/plays?limit=100",
    lambda x: len(x["data"]) > 0
)

check(
    "Team directory",
    "/api/history/teams?season=2026&limit=10",
    lambda x: len(x["data"]) > 0
)

check(
    "Player directory",
    "/api/history/players?limit=10",
    lambda x: len(x["data"]) > 0
)

check(
    "Attendance predictions",
    "/api/predictions",
    lambda x: x["ready"] and len(x["data"]) > 0
    and all(
        p["predictedAttendance"] >= 0
        for p in x["data"]
    )
)

check(
    "Winning probability consistency",
    "/api/predictions",
    lambda x: bool(x["data"]) and all(
        0 <= p["homeWinProbability"] <= 1
        and 0 <= p["awayWinProbability"] <= 1
        and abs(
            p["homeWinProbability"] +
            p["awayWinProbability"] - 1
        ) < 0.002
        for p in x["data"]
    )
)

check(
    "Cognito configuration",
    "/api/auth/status",
    lambda x: x["configured"]
)

try:
    get("/api/auth/me")
    print("FAIL: Anonymous account access")
    failed += 1
except urllib.error.HTTPError as error:
    if error.code in (401, 403):
        print("PASS: Anonymous account access rejected")
        passed += 1
    else:
        print(f"FAIL: Authentication HTTP {error.code}")
        failed += 1
except Exception as error:
    print(f"FAIL: Authentication: {error}")
    failed += 1

print("\n===== FINAL RESULTS =====")
print(f"Passed: {passed}")
print(f"Failed: {failed}")

sys.exit(1 if failed else 0)
