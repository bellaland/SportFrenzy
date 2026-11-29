from pathlib import Path
import subprocess

p = Path("speed/ml/train_attendance.py")

original = p.read_text()
s = original

def replace_once(old, new):
    global s
    assert s.count(old) == 1, (
        "Expected exactly one occurrence:\n" + old
    )
    s = s.replace(old, new, 1)

if "deploymentRefit" not in s:

    # Extend the historical coverage.
    replace_once(
        "(F.col('season') <= 2025)",
        "(F.col('season') <= 2026)"
    )

    # Use chronological evaluation splits.
    replace_once(
        "train = games.filter(F.col('year') <= 2022).cache()",
        "train = games.filter(F.col('year') <= 2023).cache()"
    )

    replace_once(
        "valid = games.filter((F.col('year') >= 2023) & (F.col('year') <= 2024)).cache()",
        "valid = games.filter((F.col('year') >= 2024) & (F.col('year') <= 2025)).cache()"
    )

    replace_once(
        "test = games.filter(F.col('year') == 2025).cache()",
        "test = games.filter(F.col('year') == 2026).cache()"
    )

    # Prevent same-day games from leaking into
    # the pregame attendance feature.
    replace_once(
        """        games = (games.withColumn('home_attendance_last10', F.avg('attendance').over(prior))
                 .withColumn('month', F.month('game_date').cast('double'))""",

        """        daily_prior = (
            games.withColumn(
                'home_attendance_last10',
                F.avg('attendance').over(prior)
            )
            .withColumn(
                'prior_home_games',
                F.count('attendance').over(prior)
            )
            .withColumn(
                '__day_rank',
                F.row_number().over(
                    Window.partitionBy(
                        'home_team_code', 'game_date'
                    ).orderBy('game_id')
                )
            )
            .filter(F.col('__day_rank') == 1)
            .select(
                'home_team_code',
                'game_date',
                'home_attendance_last10',
                'prior_home_games'
            )
        )

        games = (games.join(
                     daily_prior,
                     ['home_team_code', 'game_date'],
                     'inner'
                 )
                 .filter(F.col('prior_home_games') >= 10)
                 .withColumn('month', F.month('game_date').cast('double'))"""
    )

    # Save evaluation-only model artifacts separately.
    replace_once(
        """            model.write().overwrite().save(f'{args.model_path.rstrip("/")}/{name}')
            saved[name] = f'{args.model_path.rstrip("/")}/{name}'
        featurizer.write().overwrite().save(f'{args.model_path.rstrip("/")}/features')""",

        """            evaluation_path = (
                f'{args.model_path.rstrip("/")}/evaluation/{name}'
            )
            model.write().save(evaluation_path)
            saved[name] = evaluation_path

        featurizer.write().save(
            f'{args.model_path.rstrip("/")}/evaluation/features'
        )

        # Preserve held-out evaluation metrics.
        # Refit deployment models using all eligible
        # historical observations through 2026.
        full = games.cache()
        full_count = full.count()

        deployment_features = Pipeline(stages=stages).fit(full)
        deployment_rows = deployment_features.transform(full).cache()

        deployment_paths = {}

        deployment_features.write().save(
            f'{args.model_path.rstrip("/")}/features'
        )

        for name, algorithm in models.items():
            deployed_model = algorithm.fit(deployment_rows)
            destination = f'{args.model_path.rstrip("/")}/{name}'
            deployed_model.write().save(destination)
            deployment_paths[name] = destination

        print('DEPLOYMENT TRAINING ROWS:', full_count)"""
    )

    replace_once(
        "'status': 'evaluated_not_served'",
        "'status': 'evaluated_and_refitted'"
    )

    replace_once(
        "'split': { 'train': '2000-2022', 'validation': '2023-2024', 'test': '2025' }",
        "'split': { 'train': '2000-2023', 'validation': '2024-2025', 'test': '2026' }"
    )

    replace_once(
        "'models': results, 'modelPaths': saved",

        """'models': results,
            'evaluationModelPaths': saved,
            'modelPaths': deployment_paths,
            'deploymentRefit': {
                'period': '2000-2026',
                'rows': full_count,
                'model': 'gradient_boosted_trees'
            }"""
    )

backup = p.with_suffix(".py.before-2026-refresh.bak")

if not backup.exists():
    backup.write_text(original)

try:
    compile(s, str(p), "exec")
    p.write_text(s)

except Exception:
    p.write_text(original)
    raise

print("SUCCESS: Attendance training updated for 2026")
