# MPCS 53014 Big Data Architecture Final Project: SportFrenzy 
SportFrenzy is a big data application to provide sports analystics and real-time information for MLB baseball enthusiasts, coaches, players, and sport analysts. It integerates historical MLB game results, team and player statistics, upcoming events, live observations, historical play-by-play replay, attendance forecasts, estimated winning probabilities, and user feedback into the big data web application.

The application uses the Lambda architecture and big data techniques from raw data ingestion and distributed batch computation to query optimized serving, incremental streaming, machine learning, and cloud deployment.

SportFrenzy contains 226,221 games from 1897 to 2026, 24,270 player profiles, and 30 teams. The volumes of source data and processed data are listed as below.

| Data | Volume |
|---|---:|
| Historical game (1897–2026) | 228,690 games |
| Batch and HBase snapshot game count | 226,221 games |
| MLB teams | 30 |
| MLB players | 24,531 players |
| Batch and HBase snapshot player count | 24,270 players |
| Upcoming matchup prediction | 2,430 matchups |
| Historical data source | 14 CSVs (9 Retrosheet, 5 Lahman) |
| Uncompressed historical data source | 10.90 GB |
| HDFS Bronze data | 10.5 GB |
| Batch datasets | 19 Silver tables, 20 Gold views; 691.6 MB |
| Historical play-by-play serving data | 16,756,076 |
| Total historical HBase rows | 17,420,104 |
| Serving and speed views | 8 HBase views, 4 speed tables |
| Compressed historical archives | Retrosheet 762 MB, Lahman 5 MB |

## 1. Application Links

- **[Application URL](https://d29wzh2bx7g80.cloudfront.net/)** - deployed big data application SportFrenzy
- **[Github Repo](https://github.com/bellaland/SportFrenzy)** - source code, demo screenshots and README
- **[Github Release Demo video](https://github.com/bellaland/SportFrenzy/releases/tag/demo)** or **[Google Drive Demo video](https://drive.google.com/file/d/13bgKcBiQHRCVFhSBz0DaafyZxTIgH4j1/view?usp=sharing)** - all features demo

## 2. Use Big Data Architecture to build SportFrenzy

SportFrenzy is a big data application using Lambda architecture to support sports analytics. It precomputes historical games, stores them in a distributed serving database, processes new games through a durable message queue, and exposes the results through a web application. 

### 2.1 Lambda Architecture
SportFrenzy uses Lambda architecture to build batch, serving and speed layers as below.

```mermaid
flowchart TD
    A[Retrosheet and Lahman CSVs] --> B[HDFS Bronze: raw data]
    A2[MLB historical schedule and details] --> C
    B --> C[Spark SQL: typed Silver facts and dimensions]
    C --> D[Gold analytical views]
    D --> E[HBase versioned historical views]
    D --> M[Spark MLlib attendance forecasting]
    D --> W[Historical-form win probability]
    M --> P[Precomputed predictions]
    W --> P
    F[Ticketmaster / SportStats / MLB schedule API] --> G[Node.js producers and validation]
    R[Historical replay] --> G
    G --> K[Kafka / MSK topics]
    K --> S[Spark Structured Streaming on EMR]
    S --> H[HBase persistent speed views]
    S --> Q[HDFS checkpoints]
    E --> J[Node.js API / AWS Lambda]
    H --> J
    P --> J
    U[Browser: React SPA] --> CF[CloudFront HTTPS]
    CF --> S3[S3 static website assets]
    CF --> AG[API Gateway]
    AG --> J
    U -. Authentication .-> CO[Cognito]
```

| Layer | Technology | Responsibility |
|---|---|---|
| Batch | HDFS, Scala, Spark SQL, Parquet, optional Hive registration | Preserve historical inputs, clean and join records, compute analytical views and ML features. |
| Serving | HBase, HBase REST, Node.js | Publish versioned materialized views; serve point lookups and bounded prefix scans. |
| Speed | Kafka/MSK, Node.js, Scala, Spark Structured Streaming | Consume new observations and replay messages, validate and persist incremental state. |
| Machine learning | PySpark MLlib, Python | Train and evaluate attendance models; generate forecasts and historical-form win estimates. |
| Web | React, Vite, Node.js, API Gateway, Lambda, S3, CloudFront, Cognito | Provide interactive queries, visualizations, authentication and refresh. |
| Infrastructure | AWS EMR, YARN, CloudFormation, IAM | Separate distributed processing from serverless request handling and provision cloud resources. |


### 2.2 The Vs of Big Data
SportFrenzy supports scalable processing and follows Vs of big data as below.

| Dimension | Application to SportFrenzy |
|---|---|
| Volume | 10.90 GB of original CSV data, 10.5 GB Bronze storage, 226,221 games, 24,270 player profiles and 16,756,076 play records in the serving snapshot, silver and gold occupy 691.6 MB|
| Velocity | Scheduled API ingestion, Kafka messages and incremental Spark batch update current observations without rebuilding the historical dataset |
| Variety | Historical CSVs, typed Parquet tables, nested API JSON, schedules, scores, event observations, replay records and feedback |
| Veracity | Explicit schemas, normalized identifiers, validated event envelopes, rejection records, temporal ordering and separation of replay from actual observations |
| Variability | Game day and off season workloads differ, Kafka buffers incoming messages, Spark resources can be adjusted, serverless web tier scales independently |
| Value | Historical exploration, performance comparisons, upcoming event discovery, attendance forecasting, estimated matchup outcomes |


### 2.3 Hadoop & Data Lake
SportFrenzy uses HDFS, scalable storage and veracity to store raw historical files in HDFS and apply distributed processing to game and play-level records.

### 2.4 Hive & Data Ingestion
SportFrenzy uses typed data, efficient storage, SQL transformations, and external tables to build bronze CSV manifest, typed silver and gold parquet, Spark SQL and Hive intergration.

### 2.5 Serving Layer
SportFrenzy uses precomputed views, NoSQL, row keys, and HBase REST to build 8 historical HBase views, composite keys, versioned publication and REST access. It provides game, date, season, team, player and leaderboard views.

### 2.6 Spark & Kafka
SportFrenzy uses distributed transformation, aggregation, and durable queues to build scala Spark jobs and Node.js Kafka producers. Historical play replay provides repeatable streaming services.

### 2.7 Speed Layer
SportFrenzy uses two stage ingestion, mutable real time views, and concurrency to build Kafka to Spark structured streaming to HBase and conditional row mutations and checkpoints.

### 2.8 Web Layer
SportFrenzy uses CDN, SPA, serverless API, private networking and authentication to build React/Vite, S3, CloudFront, API Gateway, Lambda, HBase REST and Cognito.

### 2.9 SparkML
SportFrenzy uses PySpark MLlib to train regression models and predict attendance and winning rate.

### 2.10 AWS Deployment
SportFrenzy uses AWS to deploy and build scalable web services.


## 3. Data

### 3.1 Raw data
Below you can find the data source used in the application.
| Source | Format | Coverage and purpose |
|---|---|---|
| [Retrosheet](https://www.retrosheet.org/downloads/csvdownloads.html) | CSV | Historical game records, team and player game statistics, play-by-play|
| [SABR Lahman database](https://sabr.app.box.com/s/y1prhc795jk8zvmelfd3jq7tl389y6cd) | CSV | Historical player, team and franchise statistics|
| [MLB Stats API](https://statsapi.mlb.com/) | JSON | Schedule, recent game results, game details and player statistics |
| [Ticketmaster Discovery API](https://app.ticketmaster.com/discovery/v2/events.json) | JSON | Current and future sporting events and venue information |
| [SportStats API](https://api.sportstatsapi.com/api/v1/baseball/matches) | JSON | Game scores, status and results |
| Historical replay | JSON | Replay sessions|
| User feedback | JSON | Ratings and comments|

### 3.2 Batch layer
Big data techniques prove storege efficiency. In the batch layer, combined Silver and Gold data is approximately 93.6% smaller than Bronze directory (about 15.5× smaller). This reflects schema selection, cleaning, normalization, columnar Parquet encoding and transformations. Big data techinuques also show veracity. The batch layer reports zero rejected games, zero malformed play rows, zero invalid play keys, zero unknown game play records and zero duplicate Lahman batting or pitching stint keys. They also preserve 52 team score conflicts, 416 team mapping issues, 21 ambiguous player-ID mappings, 9 duplicate Retrosheet batting candidates, 2 duplicate fielding candidates and 57 play score conflicts for inspection. 

#### 3.2.1 Bronze data, raw historical data
Original historical data are stored in HDFS. The manifest is [`batch/schemas/bronze_sources.json`](batch/schemas/bronze_sources.json), with related scala schema definitions in `BronzeSchemas.scala`.

| Source | File | Purpose | Expected raw bytes |
|---|---|---|---:|
| Retrosheet | `allplayers.csv` | Historical player identities and reference information | 11,518,282 |
| Retrosheet | `batting.csv` | Game-level batting statistics | 684,510,209 |
| Retrosheet | `discreps.csv` | Historical data discrepancies | 9,105,488 |
| Retrosheet | `ejections.csv` | Ejection records | 1,882,653 |
| Retrosheet | `fielding.csv` | Game-level fielding statistics | 513,703,534 |
| Retrosheet | `gameinfo.csv` | Game identifiers, dates, teams, scores and attendance | 45,446,111 |
| Retrosheet | `pitching.csv` | Game-level pitching statistics | 157,426,406 |
| Retrosheet | `plays.csv` | Detailed play-by-play events | 9,267,481,903 |
| Retrosheet | `teamstats.csv` | Team statistics by game | 190,224,031 |
| Lahman | `Batting.csv` | Player batting statistics by season/stint | 7,999,073 |
| Lahman | `People.csv` | Player identities and biographies | 3,223,128 |
| Lahman | `Pitching.csv` | Player pitching statistics by season/stint | 5,112,472 |
| Lahman | `Teams.csv` | Team statistics by season | 701,384 |
| Lahman | `TeamsFranchises.csv` | Franchise identifiers and names | 5,610 |
| **Total** | **14 files** | | **10,898,340,284** |

#### 3.2.2 Silver data, typed data 
Spark reads raw data using schemas, normalizes values and identifiers, and writes typed Parquest datasets. Fact tables represent measurable observations, dimension tables provide identities and descriptive attributes.

| Table / view | Run | Rows | Logical size | Grain and purpose |
|---|---|---:|---:|---|
| `fact_game` | Base | 226,221 | 4.2 MiB | Game-level date, teams, scores and attendance |
| `fact_team_game` | Base | 452,442 | 4.0 MiB | Team per game; canonical performance records |
| `dim_team_season` | Base | 3,614 | 447.8 KiB | Historical team identities by season |
| `fact_lahman_team_season` | Base | 3,614 | 501.4 KiB | Lahman annual team statistics |
| `fact_team_game_alternatives` | Base | 53,688 | 833.5 KiB | Alternative source records retained separately |
| `dim_franchise` | Extended | 203 | 4.5 KiB | Historical franchise identities |
| `dim_player` | Extended | 24,270 | 540.6 KiB | Player identities and profiles |
| `dim_retro_player_season` | Extended | 131,211 | 3.0 MiB | Retrosheet player/team/season reference |
| `fact_batting_season_stint` | Extended | 128,598 | 4.2 MiB | Batting by player, season and stint |
| `fact_discrepancy` | Extended | 140,231 | 2.2 MiB | Historical discrepancies |
| `fact_ejection` | Extended | 19,780 | 1.0 MiB | Ejection records |
| `fact_pitching_season_stint` | Extended | 57,630 | 2.9 MiB | Pitching by player, season and stint |
| `fact_play` | Extended | 16,756,076* | 255.1 MiB | Ordered play-by-play records |
| `fact_player_game_batting` | Extended | 5,729,830 | 27.9 MiB | Player batting by game |
| `fact_player_game_batting_alternatives` | Extended | 41,958 | 870.2 KiB | Alternative batting records |
| `fact_player_game_fielding` | Extended | 5,274,440 | 22.3 MiB | Player fielding by game |
| `fact_player_game_fielding_alternatives` | Extended | 15,517 | 421.6 KiB | Alternative fielding records |
| `fact_player_game_pitching` | Extended | 1,239,820 | 9.5 MiB | Player pitching by game |
| `fact_player_game_pitching_alternatives` | Extended | 34,433 | 770.7 KiB | Alternative pitching records |
**Total: 19 Silver tables, 30,333,576 rows and 340.7 MB.**

#### 3.2.3 Gold data, analytical views
Spark SQL and DataFrame transformations apply joins, filtering, grouping, aggregation, and window operations before web requests arrive. Columnar Parquet storage is used for analytical projection and distributed scans.

| Table / view | Run | Rows | Logical size | Grain and purpose |
|---|---|---:|---:|---|
| `mv_attendance_by_team_season` | Base | 3,007 | 323.3 KiB | Attendance trends |
| `mv_game` | Base | 226,221 | 4.7 MiB | Historical game details |
| `mv_games_by_date` | Base | 25,374 | 445.5 KiB | Daily game analytics |
| `mv_games_by_season` | Base | 529 | 176.9 KiB | Seasonal game summaries |
| `mv_head_to_head` | Base | 17,885 | 343.7 KiB | Historical matchup comparisons |
| `mv_lahman_team_season` | Base | 3,614 | 761.2 KiB | Lahman annual team statistics |
| `mv_team_game` | Base | 452,442 | 14.3 MiB | Team performance per game |
| `mv_team_season` | Base | 3,043 | 671.4 KiB | Team seasonal performance |
| `mv_discrepancies_by_season` | Extended | 263 | 65.6 KiB | Discrepancy summaries |
| `mv_ejections_by_season` | Extended | 2,802 | 124.4 KiB | Ejection summaries |
| `mv_franchise` | Extended | 203 | 6.5 KiB | Franchise profiles |
| `mv_game_play_summary` | Extended | 208,691 | 5.2 MiB | Game-level play and scoring summaries |
| `mv_player_batting_season` | Extended | 118,184 | 11.0 MiB | Player batting by season |
| `mv_player_directory` | Extended | 24,270 | 540.6 KiB | Player identity lookup |
| `mv_player_game_batting` | Extended | 5,729,820 | 121.2 MiB | Player game batting analytics |
| `mv_player_game_fielding` | Extended | 5,183,581 | 107.5 MiB | Player game fielding analytics |
| `mv_player_game_pitching` | Extended | 1,239,820 | 44.1 MiB | Player game pitching analytics |
| `mv_player_pitching_season` | Extended | 52,953 | 5.3 MiB | Player pitching by season |
| `mv_retro_player_season` | Extended | 113,790 | 5.0 MiB | Retrosheet player seasonal summary |
| `mv_scoring_by_inning` | Extended | 3,738,184 | 29.2 MiB | Inning and half-inning scoring summaries |
**Total: 20 Gold views, 17,144,676 rows and 350.9 MB.**


### 3.3 Serving layer
Serving layer avoids executing expensive Spark SQL or Hive jobs for requests. `ServingViews.scala` transforms analytical datasets into 8 lookup views. `ServingPublisher.scala` publishes, verifies and activates a named snapshot.

| HBase view | Row key | Query pattern | Published rows |
|---|---|---|---:|
| `game_by_id` | game ID | Point lookup of a game | 226,221 |
| `games_by_date` | yyyyMMdd, game ID | Date-prefix scan | 226,221 |
| `team_season` | ID system, team ID, season | Team and season history | 6,657 |
| `head_to_head` | team A, team B, season | Matchup history | 17,885 |
| `player_profile` | player ID | Player profile | 24,270 |
| `player_stats` | player ID, season | Player season statistics | 118,184 |
| `leaderboard` | season, metric, padded rank, player ID | Ordered top-player queries | 44,590 |
| `game_plays` | hash salt, game ID, padded play ordinal | Ordered play-by-play lookup | 16,756,076 |
**Total: 8 verified historical HBase views, 17,420,104 published rows.**

### 3.4 Speed layer
Speed layer uses two stage ingestion: producers publish normalized observations to a durable message queue, and a streaming application consumers the queue to update current views. Node.js provider processes poll APIs, normalize payloads and publish score and event observations to Kafka/MSK topics. Spark structured streaming subscribes to score, event, and replay topics and processes bounded micro batches on YARN. Each message is validated for source, schema version, entity ID, message ID, timestamp, and replay flag. Invalid messages are recorded with topic metadata. Valid observations are writtern to HBase using revisions and conditional operations. Spark checkpoints persist progress in HDFS,a restarted query can resume using existing checkpoint. API reads current state and frontend regreshes it. Historical replay is isolated from actual results.

| Speed table | Function |
|---|---|
| `live_game_state` | Latest score/status observation per game entity |
| `live_event_state` | Latest event observation per entity |
| `replay_events` | Immutable replay events scoped by session, entity and message ID |
| `speed_rejected` | Invalid-envelope metadata, keyed by Kafka topic |

### 3.5 Predictions using machine learning
SportFrenzy uses distributed machine learning to predict attendance and winning rate. Attendance prediction loads the gold game dataset, filters positive attendance records, builds prior home game attendance features, and encodes team identities, month, and day of week using SparkML pipeline. It splits train through 2023, validation in 2024-2025 and test in 2026. Regression error is measured via MAE and RMSE. Forecasts are precomputed. Winning probability prediction estimated each team's recent form from outcomes preceding matchup date and uses 162 recent games per team, min history requirement, smoothing and historical home field advantage. Forecasts are normalized to sum to one. 

| Prediction | Method | User-facing output |
|---|---|---|
| Attendance | PySpark MLlib regression: linear regression and gradient-boosted trees, compared with a baseline | Estimated number of audience |
| Winning probability | Historical team form and smoothed league home field advantage | Home and away win probabilities |

## 4. Features & Deployment
SportFrenzy has 6 pages as below. React SPA is built with Vite and delivered through S3 and CloudFront. API Gateway routes JSON requests to AWS Lambda, backend accesses the cluster's HBase REST service through private networking. The cluster applies distributed computation. Cognito handles user authentication. Infra is defined in `infra/template.yaml` and deployed with AWS CLI and CloudFormation scripts. Routes are defined in `speed/api/src/app.js` and API contract is defined in `speed/contracts/openapi.yaml`.

| Page | Function |
|---|---|
| Home | Overview, navigation, latest completed games and upcoming events |
| Game Explorer | Historical game search by team, season and date |
| Live & Events | Upcoming events, current observations, latest results, replay and updates |
| Teams & Players | Profiles, season statistics and leaderboards for hits, home runs and pitching strikeouts |
| Predictions | Upcoming matchups, estimated win probabilities and attendance |
| Account | Cognito sign-in/sign-out, game ratings and comments |

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/overview` | Homepage summary |
| GET | `/api/history/games?date=2025-07-04&limit=3` | Historical games by day |
| GET | `/api/history/games/{gameId}` | Game details |
| GET | `/api/history/search` | Historical search |
| GET | `/api/history/teams` | Team directory |
| GET | `/api/history/players` | Player directory |
| GET | `/api/history/players/{playerId}` | Player profile and statistics |
| GET | `/api/history/leaderboard?season=2025&metric=home_runs` | Seasonal leaderboard |
| GET | `/api/live/snapshot` | Current live event snapshot |
| GET | `/api/events` | Upcoming event observations |
| GET | `/api/predictions` | Precomputed attendance and winning estimates |
| GET | `/api/health`, `/api/history/status`, `/api/speed/status` | System and data availability |
| GET | `/api/providers/status` | Provider freshness and status |
| POST | `/api/feedback` | Authenticated feedback when enabled |

## 5. Application code
SportFrenzy is built using following tools and code.

| Component | Language & build tool |
|---|---|
| Batch, serving and speed layer | Scala & Maven |
| ML | Python & PySpark MLlib |
| API, ingestion, validation and Kafka producers | JavaScript, Node.js & npm |
| Web application | React JSX & Vite , npm |
| Infrastructure and deployment | CloudFormation YAML , Bash & AWS CLI |

```text
SportFrenzy/
├── batch/
│   ├── pom.xml
│   ├── schemas/bronze_sources.json
│   ├── src/main/scala/com/sportfrenzy/batch/
│   │   ├── BronzeSchemas.scala
│   │   ├── HistoricalBatch.scala
│   │   ├── ExtendedBatch.scala
│   │   ├── OrderedPlays.scala
│   │   └── Mlb*.scala
│   ├── scripts/                      # Submit, verify batch runs
│   └── tests/
├── serving/
│   ├── pom.xml
│   ├── src/main/scala/com/sportfrenzy/serving/
│   │   ├── ServingViews.scala
│   │   ├── ServingPublisher.scala
│   │   └── HBaseStore.scala
│   ├── scripts/run_serving.sh
│   └── tests/
├── speed/
│   ├── pom.xml
│   ├── src/main/scala/com/sportfrenzy/speed/
│   │   ├── SpeedStreaming.scala
│   │   └── FeedbackStreaming.scala
│   ├── api/                          # Node.js REST API, providers, auth, Kafka
│   │   ├── src/
│   │   └── test/
│   ├── client/                       # React SPA, Vite build
│   ├── ml/                           # Attendance, winning predictions
│   ├── contracts/openapi.yaml
│   ├── fixtures/
│   └── scripts/                      # Local, cluster operations
├── ingestion/                        # Ingestion by source
├── scripts/                          # MLB enrichment, integration utilities
├── infra/                            # AWS CloudFormation, deployment
├── tests/production_smoke.py
├── screenshots/
└── README.md
```

## 6. How to run
User can log in to SportFrenzy and view live or historical game information directly. To run the source code, need access to EMR cluster, Kafka/MSK, HBase and AWS infra, source data and deployment catalogs. Please refer to following environment information to configure.

| Component | Environment |
|---|---|
| AWS region | `us-east-2` |
| Cluster SSH user | `hadoop` |
| Hadoop | 3.4.2-amzn-2 |
| Spark | 3.5.8-amzn-0 |
| Scala | 2.12.18 |
| Java | 17 |
| HBase | 2.6.4-amzn-2 |
| Kafka | MSK and Kafka client |
| Local tools | Git, Maven, Python 3, Node.js 20+, npm, AWS CLI |

Build the application using following commands. Stage built JARs on cluster in `~/sportfrenzy/jars/` using the filenames expected by the submit scripts. Copy the source scripts, configure the cluster environment and verify HDFS, YARN, HBase and MSK connectivity before running jobs. Some runtime paths in the cluster scripts need to stage scripts and provider code into `config/`, `scripts/` and `runtime/provider/` under `~/sportfrenzy`.

```bash
git clone https://github.com/bellaland/SportFrenzy.git
cd SportFrenzy
mvn -f batch/pom.xml clean package
mvn -f serving/pom.xml clean package
mvn -f speed/pom.xml clean package
(cd speed/api && npm ci && npm test)
(cd speed/client && npm ci && npm run build)
```

Ingest and process historical data in the cluster. Use a new run ID. The original cluster deployment uses staged copies under `scripts/`. Download and unpack the Retrosheet and Lahman archives and upload the 14 required CSVs to their corresponding HDFS Bronze source directories. Include the MLB enrichment inputs if rebuilding the 2026 snapshot.

```bash
cd ~/sportfrenzy
source config/cluster.env
hdfs dfs -ls -R "$HDFS_BASE/bronze"
hdfs dfs -du -h "$HDFS_BASE/bronze"

bash batch/scripts/submit_batch.sh history_all_001 all
bash batch/scripts/verify_batch.sh history_all_001
bash batch/scripts/submit_extended_batch.sh history_all_001 extended_all_001 all all
bash batch/scripts/verify_extended_batch.sh extended_all_001
hdfs dfs -cat "$HDFS_BASE/gold/runs/extended_all_001/_EXTENDED_READY"
```

Publish and activate historical serving snapshot. Use a new snapshot name for a new publication and activate after verification. Confirm historical access through HBase REST and `/api/history/status`.

```bash
bash serving/scripts/check_serving_prereqs.sh
bash serving/scripts/run_serving.sh publish serving_all_001 history_all_001 extended_all_001 all all
bash serving/scripts/run_serving.sh verify serving_all_001 history_all_001 extended_all_001 all all
bash serving/scripts/run_serving.sh activate serving_all_001 history_all_001 extended_all_001 all all
```

Run speed layer. Configure authorized MSK brokers, score, event, replay topic names, IAM authentication and persistent HDFS checkpoint location in `config/cluster.env`. Create topics before starting consumers. `create_kafka_topics.sh` is a Kafka setup helper. For a smoke test, use `run_speed smoke once` with the dedicated smoke topic and checkpoint. Inspect provider logs, Kafka messages and `SPEED MICRO-BATCH COMMITTED` output. Preserve the live checkpoint when restarting the same query.

```bash
cd ~/sportfrenzy
source config/cluster.env
mkdir -p run logs

bash speed/scripts/cluster/supervise-provider.sh

cd ~/sportfrenzy
source config/cluster.env
source speed/scripts/cluster/streaming.sh
run_speed live continuous
```

Train the model using a new model output path. Use the forecast and export scripts with the matching batch run, trained model, fixture data and generated catalog destinations. Deployment needs `games.ndjson`, `players.ndjson`, `teams.ndjson`, `overview.json` and `forecast_predictions.json` under `speed/api/catalog/`.

```bash
mkdir -p data/forecasts/run_002
spark-submit --master yarn speed/ml/train_attendance.py \
  --hdfs-base "$HDFS_BASE" --batch-run history_all_001 \
  --out data/forecasts/run_002/model_metrics_002.json \
  --model-path "$HDFS_BASE/models/attendance/run_002"
python3 speed/ml/predict_attendance.py --help
python3 speed/scripts/export_dashboard_catalog.py --help
```
Run SportFrenzy. Prepare env files in `speed/api/` and `speed/client/` and configure the SSH tunnel for the private HBase REST gateway. Open `http://localhost:5173`. The API listens on `http://127.0.0.1:4000`. The local HBase tunnel uses port `18080`.

```bash
bash speed/scripts/start_local.sh

bash speed/scripts/check_status.sh
curl -fsS http://127.0.0.1:4000/api/health
curl -fsS 'http://127.0.0.1:4000/api/history/games?date=2025-07-04&limit=3'
```

Deploy with authorized AWS identity, shared stack outputs, private HBase endpoint and catalogs. Build the React frontend using the stack's site and Cognito settings and uploads it to S3. The website is served through CloudFront. The deployed API depends on the cluster.

```bash
bash infra/deploy.sh

bash infra/deploy-site.sh
```

Test and validate deployed website. SportFrenzy follows the workflow: historical files in HDFS → Silver and Gold computation and verification → HBase serving snapshot → provider observation in Kafka → Spark micro-batch commit → refreshed API and webpage. Use source schema contract tests to validate manifest and batch schemas. Use streaming smoke test to demonstrate ingestion, validation and HBase mutation. Use recovery and revision tests to check duplicate and previous updates and checkpoint behavior. Use API integration tests to check historical lookup, live events, prediction serving, replay and authentication. Use production smoke test to check deployed historical data, persistent events, predictions, directories and replay. Check the application's functions. 

```bash
python3 -m unittest discover -s batch/tests
python3 -m unittest discover -s serving/tests
python3 -m unittest discover -s speed/ml/tests
(cd speed/api && npm test)
python3 tests/production_smoke.py
```

## 7. Application Design
SportFrenzy follows state of the art big data architecture and techniques.
- balance batch and speed layer: batch layer produce historical views, speed layer handles new observations, SportFrenzy reconcile current-state revisions independently of historical snapshot activation.
- serving layer flexibility: HBase views improve lookup efficiency but need additional storage and view design. Spark SQL is used for complex analysis.
- real-time data ingestion: streaming data depends on API quota, polling interval, and MLB season. Label replayed historical plays. 
- persistent layer: HBase persistance and Spark checkpoints support restart recovery.
- ML forecast: precompute attendance and winning forecasts

### References 
MPCS 53014 course materials.