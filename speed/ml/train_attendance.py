#!/usr/bin/env python3
import argparse
import json
from pathlib import Path
from pyspark.sql import SparkSession, functions as F, Window
from pyspark.ml import Pipeline
from pyspark.ml.feature import StringIndexer, OneHotEncoder, VectorAssembler
from pyspark.ml.regression import LinearRegression, GBTRegressor
from pyspark.ml.evaluation import RegressionEvaluator


def evaluate(df, name, prediction='prediction'):
    return {
        'model': name, 'count': df.count(),
        'mae': round(RegressionEvaluator(labelCol='attendance', predictionCol=prediction, metricName='mae').evaluate(df), 2),
        'rmse': round(RegressionEvaluator(labelCol='attendance', predictionCol=prediction, metricName='rmse').evaluate(df), 2)
    }


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--hdfs-base', required=True)
    p.add_argument('--batch-run', default='history_all_001')
    p.add_argument('--out', required=True, help='Local path to model_metrics.json on EMR driver')
    p.add_argument('--model-path', required=True, help='HDFS model directory, versioned; must not already exist')
    args = p.parse_args()
    spark = SparkSession.builder.appName('SportFrenzy_AttendanceML').getOrCreate()
    spark.sparkContext.setLogLevel('WARN')
    try:
        games = (spark.read.parquet(f"{args.hdfs_base.rstrip('/')}/gold/runs/{args.batch_run}/mv_game")
                 .select('game_id', 'game_date', 'season', 'home_team_code', 'away_team_code', 'attendance')
                 .filter((F.col('attendance') > 0) & (F.col('season') >= 2000) & (F.col('season') <= 2025)))
        prior = Window.partitionBy('home_team_code').orderBy('game_date', 'game_id').rowsBetween(-10, -1)
        games = (games.withColumn('home_attendance_last10', F.avg('attendance').over(prior))
                 .withColumn('month', F.month('game_date').cast('double'))
                 .withColumn('day_of_week', F.dayofweek('game_date').cast('double'))
                 .withColumn('year', F.year('game_date'))
                 .filter(F.col('home_attendance_last10').isNotNull())
                 .fillna({'home_team_code': 'UNKNOWN', 'away_team_code': 'UNKNOWN'}))
        train = games.filter(F.col('year') <= 2022).cache()
        valid = games.filter((F.col('year') >= 2023) & (F.col('year') <= 2024)).cache()
        test = games.filter(F.col('year') == 2025).cache()
        counts = [train.count(), valid.count(), test.count()]
        if min(counts) < 100:
            raise RuntimeError(f'Insufficient chronologically split rows: {counts}')
        stages = [
            StringIndexer(inputCol='home_team_code', outputCol='home_idx', handleInvalid='keep'),
            StringIndexer(inputCol='away_team_code', outputCol='away_idx', handleInvalid='keep'),
            OneHotEncoder(inputCols=['home_idx', 'away_idx'], outputCols=['home_vec', 'away_vec']),
            VectorAssembler(inputCols=['home_vec', 'away_vec', 'home_attendance_last10', 'month', 'day_of_week'],
                            outputCol='features')
        ]
        featurizer = Pipeline(stages=stages).fit(train)
        tr = featurizer.transform(train).cache()
        va = featurizer.transform(valid).cache()
        te = featurizer.transform(test).cache()
        baseline = te.withColumn('baseline', F.col('home_attendance_last10'))
        results = [evaluate(baseline, 'prior_10_home_games_mean', 'baseline')]
        models = {
            'linear_regression': LinearRegression(featuresCol='features', labelCol='attendance',
                                                  predictionCol='prediction', regParam=0.1, elasticNetParam=0.0,
                                                  maxIter=60),
            'gradient_boosted_trees': GBTRegressor(featuresCol='features', labelCol='attendance',
                                                   predictionCol='prediction', maxIter=25, maxDepth=5)
        }
        saved = {}
        for name, algorithm in models.items():
            model = algorithm.fit(tr)
            valid_metrics = evaluate(model.transform(va), name)
            test_metrics = evaluate(model.transform(te), name)
            results.append({**test_metrics, 'validation': valid_metrics})
            model.write().overwrite().save(f'{args.model_path.rstrip("/")}/{name}')
            saved[name] = f'{args.model_path.rstrip("/")}/{name}'
        featurizer.write().overwrite().save(f'{args.model_path.rstrip("/")}/features')
        report = {
            'task': 'pregame_attendance_regression', 'status': 'evaluated_not_served',
            'source': f'{args.hdfs_base}/gold/runs/{args.batch_run}/mv_game',
            'split': { 'train': '2000-2022', 'validation': '2023-2024', 'test': '2025' },
            'counts': { 'train': counts[0], 'validation': counts[1], 'test': counts[2] },
            'featureNote': 'Pregame seasonality, team identity and strictly previous home attendance. No ticket sales.',
            'models': results, 'modelPaths': saved
        }
        out = Path(args.out).expanduser()
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(report, indent=2) + '\n')
        print('MODEL EVALUATION SAVED:', out)
    finally:
        spark.stop()


if __name__ == '__main__':
    main()
