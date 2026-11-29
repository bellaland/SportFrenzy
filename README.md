# MPCS 53014 Big Data Architecture Final Project: SportFrenzy
SportFrenzy is a big data application for sport enthusiasts, coaches, players, sport analysts to get live sport event information, explore historical game results, analyze teams & players performance, predict upcoming game winning rate and attendance amount and share user feedback.

User can access the web application via https://d29wzh2bx7g80.cloudfront.net/, related code and demo videos can be accessed via https://github.com/bellaland/SportFrenzy. 

SportFrenzy uses Lambda architecture to provide real-time sports information. In the Batch layer, we use HDFS. In the Serving layer, we use HBase. In the Speed layer, we use Kafka and Spark. Keep separate batch snapshots and incremental speed views, reconcile them using watermarks. Use AWS for web components like React static assets served from S3 CloudFront, API Gateway and Lambda to access HBase through private networking, and cluster to run Kafka, Spark, Hive, HDFS and HBase. Cluster handles expensive data processing. Web layer handles user requests using S3, CloudFront, API Gateway, Lambda and React for user facing queries and visualization. ML prediction uses Spark MLlib to predict outcomes and evaluate predictions.

| Layer | Implementation | Function |
| ----- | -------------- | -------- |
| Batch | HDFS, Spark SQL, Hive | Process historical statistics, game logs, attendance, ML features |
| Serving | HBase, REST backend, Node.js | Combine precomputed and current views for fast queries |
| Speed | Kafka, Spark streaming | Process new game scores, status changes, event observations |


## Data
Below you can find the data source used in the application.
| Source | Type | Content | Link |
| ------ | ---- | ------- | ---- |
| TicketMaster | API | Current and future Event | https://app.ticketmaster.com/discovery/v2/events.json |
| SportStats | API | Result | https://api.sportstatsapi.com/api/v1/baseball/matches |
| Retrosheet | CSV | Historical event (1897-2025) | https://www.retrosheet.org/downloads/csvdownloads.html? |
| Lahman | CSV | Historical event (1871-2025) | https://sabr.app.box.com/s/y1prhc795jk8zvmelfd3jq7tl389y6cd |


## How to build
Use Lambda architecture and techniques as below.
| Component | Programming | Tool | 
| --------- | ----------- | ---- | 
| API ingestion and scheduling | TypeScript,Node.js | npm | 
| JSON schema validation | TypeScript, JSON schema | npm | 
| Kafka producers | TypeScript,Node.js | npm | 
| Batch processing | Scala, Spark SQL | Maven |
| Streaming | Scala, Spark Streaming | Maven |
| ML | Scala, Spark MLlib | Maven |
| Serving database setup |HBase Shell, SQL, script | Shell |
| Backend REST API | TypeScript, Node.js | npm |
| Frontend dashboard | TypeScript, React | Vite, npm |
| AWS infra | CloudFormation YAML | AWS CLI |

1. Ingest historical data model from Retrosheet and Lahman to build batch layer.
Firstly, ingest bronze data from raw 14 CSVs.
| Source | Table | Purpose |
| ------ | ----- | ------- |
| Retrosheet | applayers.csv | |
| Retrosheet | batting.csv | |
| Retrosheet | discreps.csv | |
| Retrosheet | ejections.csv | |
| Retrosheet | fielding.csv | |
| Retrosheet | gameinfo.csv | |
| Retrosheet | pitching.csv | |
| Retrosheet | plays.csv | |
| Retrosheet | teamstats.csv | |
| Lahman | Batting.csv | |
| Lahman | People.csv | |
| Lahman | Pitching.csv | |
| Lahman | Teams.csv | |
| Lahman | TeamsFranchises.csv | |

Secondly, build silver tables.
| Table | Purpose |
| ----- | ------- |
| fact_game | information by game including date, team, final score, attendance |
| fact_team_game | information by team per game including hits, home runs, strikeouts |
| dim_team_season | historical team identities and names |
| fact_lahman_team_season | lahman's annual team stats |

Thirdly, build gold tables.
| Table | Purpose |
| ----- | ------- |
| mv_game | game detail page |
| mv_team_game | team performance in individual games |
| mv_team_season | wins, losses, winning percentage, runs by team per year |
| mv_games_by_season | seasonal game counts and run totals |
| mv_games_by_date | game calendar and daily analytics |
| mv_head_to_head | historical matchups |
| mv_attendance_by_team_season | attendance trends |

2. Build serving layer by creating pre-computed tables. 

3. Build speed layer using Kafka and 
## Webpage
1. Games: schedules, scores, inning summaries, source freshness
2. Events: upcoming events, venues, tickets
3. Historical analytics: team records, game counts, attendance, trends
4. Predictions: outcome, attendance


## API
| Method | Endpoint | Data |
| ------ | -------- | ---- |
| GET | /api/games?date=... | Games by date view |
| GET | /api/games/{id} | Current game and historical information |
| GET | /api/events?team=... | Current event ticket view |
| GET | /api/teams/{id}/stats | Historical batch view |
| GET | /api/games/{id}/prediction | Spark ML prediction view |
| GET | /api/system/freshness | Latest successful source observations |
| POST | /api/feedback | Authenticated user submission to Kafka |


### Environment
| Component | Version | Path |
| --------- | ------- | ---- |
| Region | AWS us-east-2 | ip-172-31-28-224.us-east-2.compute.internal |
| SSH user | hadoop | n/a |
| Spark | 3.5.8-amzn-0 | n/a |
| Scala | 2.12.18 | n/a |
| Java | 17.0.21 | n/a |
| HBase | 2.6.4-amzn-2 | n/a |
| Hive/Beeline | ok | n/a |

1. hostname
ip-172-31-28-224.us-east-2.compute.internal

2. whoami
hadoop

3. hdfs dfs -ls /
Found 5 items
drwxr-xr-x   - hdfs   hdfsadmingroup          0 2026-11-04 23:16 /apps
drwxr-xr-x   - hadoop hdfsadmingroup          0 2026-11-08 22:23 /inputs
drwxrwxrwt   - hdfs   hdfsadmingroup          0 2026-11-10 21:56 /tmp
drwxr-xr-x   - hdfs   hdfsadmingroup          0 2026-11-08 22:26 /user
drwxr-xr-x   - hdfs   hdfsadmingroup          0 2026-11-04 23:16 /var

4. spark-submit --version
Welcome to
      ____              __
     / __/__  ___ _____/ /__
    _\ \/ _ \/ _ `/ __/  '_/
   /___/ .__/\_,_/_/ /_/\_\   version 3.5.8-amzn-0
      /_/
                        
Using Scala version 2.12.18, OpenJDK 64-Bit Server VM, 17.0.21
Branch branch-3.5.8-amzn-0
Compiled by user release on 2026-09-28T01:27:20Z
Revision 596c5e6b7df3bf46af05b88b038bcf396c94cbf4
Url https://git-codecommit.us-west-2.amazonaws.com/v1/repos/Aws157Spark
Type --help for more information.

5. hbase version
SLF4J: Class path contains multiple SLF4J bindings.
SLF4J: Found binding in [jar:file:/usr/lib/hbase/lib/client-facing-thirdparty/log4j-slf4j-impl-2.17.2.jar!/org/slf4j/impl/StaticLoggerBinder.class]
SLF4J: Found binding in [jar:file:/usr/lib/hadoop/lib/slf4j-reload4j-1.7.36.jar!/org/slf4j/impl/StaticLoggerBinder.class]
SLF4J: See http://www.slf4j.org/codes.html#multiple_bindings for an explanation.
SLF4J: Actual binding is of type [org.apache.logging.slf4j.Log4jLoggerFactory]
HBase 2.6.4-amzn-2
Source code repository git://ip-10-0-146-209.us-west-2.compute.internal/codebuild/output/src910986465/src/build/hbase/rpm/BUILD/hbase-2.6.4-amzn-2 revision=c9aeda40527d1fa0c820e2ada9c08163a521d4e7
Compiled by release on Wed Aug 12 09:37:25 AM UTC 2026
From source with checksum 75A2E1534B6B096BEF1CAE90678BC44FB9DAEA176651FA88FF409A3A0DFEBECA29731E0AF6ED0B36C1565B6F11C8D814600C70E3820AC24C29C483595BEBB608

6. command -v beeline
/usr/bin/beeline

7. hdfs dfs -ls /user
Found 10 items
drwxrwxrwx   - hadoop hdfsadmingroup          0 2026-11-20 23:51 /user/hadoop
drwxrwxr-x   - hbase  hbase                   0 2026-11-04 23:16 /user/hbase
drwxr-xr-x   - mapred mapred                  0 2026-11-04 23:16 /user/history
drwxrwxrwx   - hdfs   hdfsadmingroup          0 2026-11-04 23:16 /user/hive
drwxrwxrwx   - hue    hue                     0 2026-11-04 23:16 /user/hue
drwxrwxrwx   - livy   livy                    0 2026-11-04 23:16 /user/livy
drwxrwxrwx   - oozie  oozie                   0 2026-11-04 23:16 /user/oozie
drwxrwxrwx   - root   hdfsadmingroup          0 2026-11-04 23:16 /user/root
drwxrwxrwx   - spark  spark                   0 2026-11-04 23:16 /user/spark
drwxr-xr-x   - yarn   hdfsadmingroup          0 2026-11-20 17:36 /user/yarn

8. hdfs dfs -ls /tmp
Found 5 items
drwxrwxrwt   - yarn   hdfsadmingroup          0 2026-11-08 22:25 /tmp/entity-file-history
drwxrwxrwx   - mapred mapred                  0 2026-11-04 23:16 /tmp/hadoop-yarn
drwx-wx-wx   - hive   hdfsadmingroup          0 2026-11-20 05:11 /tmp/hive
drwxr-xr-x   - hadoop hdfsadmingroup          0 2026-11-08 22:18 /tmp/jars
drwxr-xr-x   - hadoop hdfsadmingroup          0 2026-11-10 21:56 /tmp/sparkml



# commands
1. run submit batch
```bash
cd ~/sportfrenzy
source config/cluster.env
bash scripts/submit_extended_batch.sh \
  history_all_001 extended_all_001 all all
```

2. run verify batch
```bash
bash scripts/verify_extended_batch.sh extended_all_001
```

3. check data
```bash
hdfs dfs -cat \
  "$HDFS_BASE/gold/runs/extended_all_001/_EXTENDED_READY"
```
## Final deployment status

SportFrenzy is deployed using AWS S3, CloudFront,
API Gateway, Lambda and Cognito, with an EMR-hosted
distributed data pipeline.

Website:
https://d29wzh2bx7g80.cloudfront.net

### Implemented

- Historical MLB analytics covering 1897–2026.
- HDFS Bronze, Silver and Gold batch processing.
- HBase historical and persistent speed views.
- Kafka ingestion and Spark Structured Streaming.
- Checkpoint-based streaming recovery.
- Revision-based persistent event reconciliation.
- Cluster-hosted MLB schedule polling.
- Supervised provider process restart.
- Spark MLlib attendance forecasting.
- Historical-form winning probability estimation.
- Historical play-by-play replay.
- Cognito authentication.
- Browser-local game reviews and comments.

### Deployment limitations

- Real user reviews are stored on the current browser,
  not in shared cloud storage.
- Distributed feedback processing is implemented but
  production activation requires secure storage.
- Ticketmaster and SportStats continuous polling
  require approved API credential configuration.
- Attendance forecasts are precomputed model outputs.
- Winning probabilities are statistical estimates.
- Automatic Spark process restart and complete
  cluster-reboot recovery are not yet verified.
- The deployment depends on course-managed infrastructure.

### Production verification

Run:

    python3 tests/production_smoke.py

The script checks authentication configuration,
historical data, persistent events, predictions,
team/player directories and historical replay data.

