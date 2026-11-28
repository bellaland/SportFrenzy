#!/usr/bin/env python3

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path

from win_probability import estimate_win_chances

from pyspark.ml import PipelineModel
from pyspark.ml.regression import GBTRegressionModel
from pyspark.sql import SparkSession, Window, functions as F


def forecast(spark, args):
    fixtures_path = Path(args.fixtures).expanduser()
    request = json.loads(fixtures_path.read_text())
    if not isinstance(request, dict) or not isinstance(request.get('fixtures'), list):
        raise ValueError('Forecast fixtures JSON must contain a fixtures array')
    if request.get('reviewed') is not True:
        raise ValueError('Review fixtures, verify home/away assignments, and set reviewed=true before inference')
    if not request['fixtures']:
        raise ValueError('No reviewed upcoming MLB fixtures available; do not publish empty forecasts')
    ids = [str(x.get('eventId', '')) for x in request['fixtures']]
    if any(not x for x in ids) or len(set(ids)) != len(ids):
        raise ValueError('Each fixture must have a nonempty unique eventId')
    if any(not x.get('homeTeamCode') or not x.get('awayTeamCode') or not x.get('gameDate')
           for x in request['fixtures']):
        raise ValueError('Fixtures must specify gameDate, homeTeamCode, awayTeamCode')
    if len(request['fixtures']) > 250:
        raise ValueError('At most 250 fixtures per batch')

    base = args.hdfs_base.rstrip('/')
    reference = f'{base}/gold/runs/{args.batch_run}/mv_game'
    model = args.model_path.rstrip('/')
    games = (spark.read.parquet(reference)
             .select('game_id', 'game_date', 'home_team_code', 'attendance')
             .withColumn('historical_date', F.to_date('game_date'))
             .filter(F.col('attendance').cast('double') > 0)
             .filter(F.col('historical_date').isNotNull()))
    candidates = spark.createDataFrame([{
        'event_id': str(x['eventId']),
        'game_date_iso': str(x['gameDate']),
        'home_team_code': str(x['homeTeamCode']),
        'away_team_code': str(x['awayTeamCode'])
    } for x in request['fixtures']])
    candidates = candidates.withColumn('game_date', F.to_date('game_date_iso'))
    if candidates.filter(F.col('game_date').isNull()).limit(1).count():
        raise ValueError('Invalid fixture date')
    if candidates.filter(F.col('home_team_code') == F.col('away_team_code')).limit(1).count():
        raise ValueError('Home team cannot equal away team')

    historical = (games.alias('g').join(candidates.alias('f'),
        (F.col('g.home_team_code') == F.col('f.home_team_code')) &
        (F.col('g.historical_date') < F.col('f.game_date')), 'inner')
        .select(F.col('f.event_id'), F.col('g.game_id'), F.col('g.historical_date'),
                F.col('g.attendance').cast('double').alias('att')))
    window = Window.partitionBy('event_id').orderBy(F.col('historical_date').desc(), F.col('game_id').desc())
    latest = historical.withColumn('rn', F.row_number().over(window)).filter(F.col('rn') <= 10)
    lag = (latest.groupBy('event_id').agg(F.avg('att').alias('home_attendance_last10'),
                                          F.max('historical_date').alias('latestHistoricalGame'),
                                          F.count('*').alias('priorHomeGames')))
    feature_rows = (candidates.join(lag, 'event_id', 'inner')
                    .filter(F.col('priorHomeGames') >= 10)
                    .withColumn('month', F.month('game_date').cast('double'))
                    .withColumn('day_of_week', F.dayofweek('game_date').cast('double')))

    featurizer = PipelineModel.load(f'{model}/features')
    regressor = GBTRegressionModel.load(f'{model}/gradient_boosted_trees')
    predictions = regressor.transform(featurizer.transform(feature_rows)).select(
        'event_id', 'prediction', 'home_attendance_last10', 'latestHistoricalGame', 'priorHomeGames').collect()
    by_id = {r['event_id']: r for r in predictions}
    # Recent outcomes for a transparent historical-form win-probability baseline.
    # Never use future or same-day scores; the helper applies fixture-date cutoffs.
    results = (spark.read.parquet(reference)
               .select('game_id', 'game_date', 'home_team_code', 'away_team_code',
                       'home_runs', 'away_runs', 'season')
               .filter((F.col('season') >= 2023) &
                       F.col('home_runs').isNotNull() & F.col('away_runs').isNotNull() &
                       (F.col('home_runs') != F.col('away_runs')))
               .collect())
    outcomes = [row.asDict() for row in results]
    completed = []
    skipped = []
    for fixture in request['fixtures']:
        event_id = str(fixture['eventId'])
        row = by_id.get(event_id)
        if row is None or row['prediction'] is None or row['prediction'] <= 0:
            skipped.append({'eventId': event_id, 'reason': 'Fewer than 10 eligible previous home games or invalid model output'})
            continue
        win_chances = estimate_win_chances(outcomes, fixture['gameDate'],
                                           fixture['homeTeamCode'], fixture['awayTeamCode'])
        item = {
            'eventId': event_id,
            'eventName': fixture.get('eventName'),
            'gameDate': fixture['gameDate'],
            'homeTeamCode': fixture['homeTeamCode'],
            'awayTeamCode': fixture['awayTeamCode'],
            'homeTeam': fixture.get('homeTeam'),
            'awayTeam': fixture.get('awayTeam'),
            'venue': fixture.get('venue'),
            'source': 'ticketmaster_fixture_spark_gold_features',
            'model': 'gradient_boosted_trees',
            'predictedAttendance': int(round(row['prediction'])),
            'prior10HomeAttendance': round(row['home_attendance_last10'], 1),
            'priorHomeGames': int(row['priorHomeGames']),
            'latestHistoricalGame': str(row['latestHistoricalGame']),
        }
        if win_chances:
            item.update(win_chances)
        completed.append(item)
    return {
        'generatedAt': datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z'),
        'status': 'model_inference',
        'model': 'gradient_boosted_trees',
        'modelPath': model,
        'historicalSource': reference,
        'fixtureSource': request.get('source', 'reviewed_fixture_list'),
        'predictions': completed,
        'skipped': skipped,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--hdfs-base', required=True)
    parser.add_argument('--batch-run', default='history_all_001')
    parser.add_argument('--model-path', required=True, help='Saved model root containing features/ and gradient_boosted_trees/')
    parser.add_argument('--fixtures', required=True, help='Reviewed local fixtures JSON from scripts/prepare_forecast_fixtures.mjs')
    parser.add_argument('--out', required=True, help='Local output forecast_predictions.json on cluster driver')
    args = parser.parse_args()
    spark = SparkSession.builder.appName('SportFrenzy_UpcomingAttendanceInference').getOrCreate()
    spark.sparkContext.setLogLevel('WARN')
    try:
        result = forecast(spark, args)
        output = Path(args.out).expanduser()
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(json.dumps(result, indent=2) + '\n')
        print('REAL MODEL PREDICTIONS:', len(result['predictions']), 'SKIPPED:', len(result['skipped']))
        print('SAVED:', output)
    finally:
        spark.stop()


if __name__ == '__main__':
    main()
