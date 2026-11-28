"""Transparent, data-derived *baseline* win-chance estimates for future MLB games.

This is not a trained/calibrated outcome classifier. It compares recent team form
and historical MLB home-field advantage, with smoothing to limit overconfidence.
Only outcomes strictly before the game date are eligible.
"""
from datetime import date
from math import exp, log


def estimate_win_chances(games, fixture_date, home_code, away_code, max_recent=162, min_games=20):
    """Return a baseline home/away probability pair or None if history is insufficient.

    `games` contains mapping objects with game_date, codes and final scores.
    Both teams use their most recent max_recent MLB games (home or away).
    """
    if home_code == away_code or not home_code or not away_code:
        return None
    date.fromisoformat(fixture_date)
    eligible = []
    for g in games:
        if str(g['game_date']) >= fixture_date or str(g['game_date']) < '2023-01-01':
            continue
        hs, aws = g.get('home_runs'), g.get('away_runs')
        if hs is None or aws is None or hs == aws:
            continue
        eligible.append(g)
    eligible.sort(key=lambda g: (str(g['game_date']), str(g.get('game_id', ''))), reverse=True)

    def record(code):
        matches = [g for g in eligible if g['home_team_code'] == code or g['away_team_code'] == code][:max_recent]
        if len(matches) < min_games:
            return None
        wins = sum((g['home_runs'] > g['away_runs']) if g['home_team_code'] == code
                   else (g['away_runs'] > g['home_runs']) for g in matches)
        return {'wins': int(wins), 'games': len(matches)}

    home = record(home_code)
    away = record(away_code)
    if not home or not away or not eligible:
        return None
    home_field_wins = sum(g['home_runs'] > g['away_runs'] for g in eligible)
    league_home_pct = (home_field_wins + 50) / (len(eligible) + 100)
    # Neutral 10-10 prior: shrink small samples toward 50%.
    p_home = (home['wins'] + 10) / (home['games'] + 20)
    p_away = (away['wins'] + 10) / (away['games'] + 20)
    logit = lambda p: log(p / (1 - p))
    margin = logit(p_home) - logit(p_away) + logit(league_home_pct)
    chance = 1 / (1 + exp(-margin))
    # Only numeric model-produced estimates; round so the pair sums to 1.
    chance = round(chance, 4)
    return {
        'homeWinProbability': chance,
        'awayWinProbability': round(1 - chance, 4),
        'winProbabilityMethod': 'historical_form_baseline',
        'homeRecentGames': home['games'],
        'awayRecentGames': away['games'],
        'latestOutcomeDate': str(eligible[0]['game_date']),
    }
