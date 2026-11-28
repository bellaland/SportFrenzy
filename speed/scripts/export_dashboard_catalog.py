#!/usr/bin/env python3
import argparse
import json
from pathlib import Path
from pyspark.sql import SparkSession, functions as F


def emit(df, dst):
    with dst.open('w', encoding='utf-8') as output:
        for row in df.toLocalIterator():
            output.write(json.dumps(row.asDict(recursive=True), default=str, ensure_ascii=False) + '\n')
    print('EXPORTED', dst, dst.stat().st_size, 'bytes')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--hdfs-base', required=True)
    ap.add_argument('--batch-run', default='history_all_001')
    ap.add_argument('--extended-run', default='extended_all_001')
    ap.add_argument('--out-dir', required=True)
    opts = ap.parse_args()
    out = Path(opts.out_dir).expanduser()
    out.mkdir(parents=True, exist_ok=True)
    spark = SparkSession.builder.appName('SportFrenzy_DashboardCatalog').getOrCreate()
    spark.sparkContext.setLogLevel('WARN')
    batch = f"{opts.hdfs_base.rstrip('/')}/gold/runs/{opts.batch_run}"
    extended = f"{opts.hdfs_base.rstrip('/')}/gold/runs/{opts.extended_run}"
    try:
        games = spark.read.parquet(f'{batch}/mv_game')
        players = spark.read.parquet(f'{extended}/mv_player_directory')
        retro_teams = spark.read.parquet(f'{batch}/mv_team_season')
        lahman_teams = spark.read.parquet(f'{batch}/mv_lahman_team_season')

        game_columns = ['game_id', 'game_date', 'season', 'home_team_code', 'away_team_code',
                        'home_team_name', 'away_team_name', 'home_runs', 'away_runs', 'attendance']
        emit(games.select(*[F.col(c).cast('string') if c == 'game_date' else F.col(c)
                            for c in game_columns]).orderBy(F.col('game_date').desc(), 'game_id'), out / 'games.ndjson')
        emit(players.select('player_id', 'retro_player_id', 'first_name', 'last_name')
             .withColumn('name', F.concat_ws(' ', 'first_name', 'last_name'))
             .orderBy('last_name', 'first_name'), out / 'players.ndjson')
        teams = (retro_teams.select(F.lit('retro').alias('team_id_system'),
                                   F.col('team_code').alias('lookup_team_id'), 'team_code', 'team_name',
                                   'season', F.lit(None).cast('string').alias('franchise_id'))
                 .unionByName(lahman_teams.select(F.lit('lahman').alias('team_id_system'),
                      F.col('lahman_team_id').alias('lookup_team_id'),
                      F.col('retro_team_code').alias('team_code'), 'team_name', 'season', 'franchise_id')))
        emit(teams.orderBy(F.col('season').desc(), 'team_name'), out / 'teams.ndjson')
        seasons = (games.groupBy('season').agg(F.count('*').alias('games'),
                      F.avg('attendance').alias('averageAttendance'))
                   .orderBy('season').collect())
        overview = {
            'source': 'spark_gold', 'batchRun': opts.batch_run, 'extendedRun': opts.extended_run,
            'totalGames': games.count(), 'totalPlayers': players.count(),
            'teamSeasonRows': teams.count(),
            'seasonCount': len(seasons),
            'firstSeason': seasons[0]['season'] if seasons else None,
            'lastSeason': seasons[-1]['season'] if seasons else None,
            'seasons': [r.asDict() for r in seasons],
        }
        (out / 'overview.json').write_text(json.dumps(overview, default=str, indent=2) + '\n', encoding='utf-8')
        print('EXPORTED', out / 'overview.json')
    finally:
        spark.stop()


if __name__ == '__main__':
    main()
