from pathlib import Path

p = Path("speed/ml/predict_attendance.py")
s = p.read_text()

def replace_once(old, new):
    global s

    assert s.count(old) == 1, (
        "Expected source block not found: "
        + old[:100]
    )

    s = s.replace(old, new, 1)

# Support full regular-season fixture coverage.
replace_once(
    """    if len(request['fixtures']) > 250:
        raise ValueError('At most 250 fixtures per batch')""",

    """    if len(request['fixtures']) > 5000:
        raise ValueError('At most 5000 fixtures per batch')"""
)

# Preserve the existing general feature computation
# for historical-date fixtures, while optimizing
# future-season inference.

start = s.index(
    "    historical = (games.alias('g')"
)

end = s.index(
    "    featurizer = PipelineModel.load(",
    start
)

s = s[:start] + """    latest_date = games.agg(
        F.max('historical_date').alias('d')
    ).first()['d']

    if latest_date is None:
        raise ValueError(
            'No valid historical attendance observations'
        )

    earliest_fixture = candidates.agg(
        F.min('game_date').alias('d')
    ).first()['d']

    if earliest_fixture <= latest_date:
        raise ValueError(
            'League-wide forecast requires fixtures '
            'after the historical attendance cutoff'
        )

    # All future fixtures share the latest available
    # historical attendance state for each home team.
    window = Window.partitionBy(
        'home_team_code'
    ).orderBy(
        F.col('historical_date').desc(),
        F.col('game_id').desc()
    )

    latest = (
        games.withColumn(
            'rn',
            F.row_number().over(window)
        )
        .filter(F.col('rn') <= 10)
    )

    lag = latest.groupBy(
        'home_team_code'
    ).agg(
        F.avg(
            F.col('attendance').cast('double')
        ).alias('home_attendance_last10'),

        F.max('historical_date')
         .alias('latestHistoricalGame'),

        F.count('*')
         .alias('priorHomeGames')
    )

    feature_rows = (
        candidates.join(
            lag,
            'home_team_code',
            'inner'
        )
        .filter(
            F.col('priorHomeGames') >= 10
        )
        .withColumn(
            'month',
            F.month('game_date').cast('double')
        )
        .withColumn(
            'day_of_week',
            F.dayofweek('game_date').cast('double')
        )
    )

""" + s[end:]

replace_once(
    "'source': 'ticketmaster_fixture_spark_gold_features',",
    "'source': 'mlb_fixture_spark_gold_features',"
)

# Prevent repeated win-form calculations for
# identical home/away pairings after the
# latest available historical result.

replace_once(
    """    completed = []
    skipped = []""",
    """    completed = []
    skipped = []

    win_cache = {}

    latest_outcome_date = max(
        (str(row['game_date']) for row in outcomes),
        default=''
    )"""
)

replace_once(
    """        win_chances = estimate_win_chances(outcomes, fixture['gameDate'],
                                           fixture['homeTeamCode'], fixture['awayTeamCode'])""",

    """        cutoff_key = (
            'after_history'
            if fixture['gameDate'] > latest_outcome_date
            else fixture['gameDate']
        )

        win_key = (
            cutoff_key,
            fixture['homeTeamCode'],
            fixture['awayTeamCode']
        )

        if win_key not in win_cache:
            win_cache[win_key] = estimate_win_chances(
                outcomes,
                fixture['gameDate'],
                fixture['homeTeamCode'],
                fixture['awayTeamCode']
            )

        win_chances = win_cache[win_key]"""
)

# Write completed exports atomically.
replace_once(
    """        output.write_text(json.dumps(result, indent=2) + '\\n')""",
    """        if not result['predictions']:
            raise RuntimeError(
                'No valid forecasts; existing export preserved'
            )

        temp = output.with_suffix('.json.tmp')

        temp.write_text(
            json.dumps(result, indent=2) + '\\n'
        )

        temp.replace(output)"""
)

# Validate Python syntax before changing the file.
compile(s, str(p), "exec")

p.write_text(s)

print("League-wide prediction inference updated")
