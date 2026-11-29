from pathlib import Path

ROOT = Path.cwd()
changes = {}

def read(relative):
    target = ROOT / relative
    if not target.is_file():
        raise RuntimeError(f"Missing file: {relative}")
    return changes.get(relative, target.read_text())

def save(relative, content):
    changes[relative] = content

def replace_once(content, old, new, label):
    if content.count(old) != 1:
        raise RuntimeError(
            f"Cannot safely update {label}: "
            "expected one matching source section"
        )
    return content.replace(old, new, 1)

def replace_section(content, start, end, new):
    if content.count(start) != 1:
        raise RuntimeError(f"Cannot locate section: {start}")
    a = content.index(start)
    b = content.index(end, a + len(start))
    return content[:a] + new + "\n" + content[b:]


# ============================================================
# 1. Meaningful event and score changes
# ============================================================

file = "speed/api/src/store.js"
s = read(file)

helpers = r"""
function present(value) {
    return value !== null &&
        value !== undefined &&
        value !== '';
}

function gameName(data) {
    return data.name ||
        `${data.awayTeam || 'Away'} vs ${data.homeTeam || 'Home'}`;
}

function scoreText(data) {
    if (!present(data.awayScore) ||
        !present(data.homeScore)) {
        return null;
    }

    return `${data.awayScore}–${data.homeScore}`;
}

// A user-facing change record is derived from the source
// observation. The original Kafka envelope remains unchanged.
export function describeUpdate(message, previous = null) {
    const data = message.data || {};
    const old = previous?.data || {};
    const matchup = gameName(data);

    const make = (type, title, description) => ({
        type,
        title,
        description,
        matchup
    });

    if (message.kind === 'play') {
        const description =
            data.description ||
            data.source_event ||
            data.event ||
            'Historical play recorded';

        return make(
            'replay_play',
            present(data.inning)
                ? `Replay · Inning ${data.inning}`
                : 'Replay play',
            String(description)
        );
    }

    if (message.kind === 'event') {
        const status = String(
            data.status || ''
        ).toLowerCase();

        const date = data.localDate ||
            data.startAt ||
            'Date to be announced';

        // Do not describe ticket products as baseball games.
        if (
            /premium seating|pinstripe pass|parking|hospitality|vip package|season tickets|ticket package|suite package|fan experience/i
                .test(matchup) ||
            !/\s(?:vs\.?|v\.?|at)\s/i.test(matchup)
        ) {
            return null;
        }

        if (
            ['cancelled', 'canceled', 'postponed', 'rescheduled']
                .includes(status) &&
            (!previous || old.status !== data.status)
        ) {
            return make(
                'schedule_status',
                status === 'postponed'
                    ? 'Game postponed'
                    : status === 'rescheduled'
                        ? 'Game rescheduled'
                        : 'Game cancelled',
                date
            );
        }

        if (!previous) {
            if (![
                'onsale', 'offsale',
                'presale', 'scheduled'
            ].includes(status)) {
                return null;
            }

            return make(
                'new_event',
                'Matchup added to schedule',
                date
            );
        }

        if (
            old.startAt !== data.startAt ||
            old.localDate !== data.localDate
        ) {
            const priorDate = old.startAt ||
                old.localDate ||
                'Date unavailable';

            const nextDate = data.startAt ||
                data.localDate ||
                'Date unavailable';

            return make(
                'schedule_change',
                'Game schedule changed',
                `${priorDate} → ${nextDate}`
            );
        }

        if (old.venue !== data.venue) {
            return make(
                'venue_change',
                'Game venue changed',
                `${old.venue || 'TBA'} → ${data.venue || 'TBA'}`
            );
        }

        if (old.status !== data.status) {
            return make(
                'schedule_status',
                'Schedule status changed',
                status || 'Status unavailable'
            );
        }

        // Do not publish a fan notification for changes
        // to URL or other non-game metadata.
        return null;
    }

    const currentScore = scoreText(data);
    const oldScore = scoreText(old);

    const status = data.statusText ||
        data.status ||
        'Score reported';

    if (
        data.completed === true &&
        old.completed !== true
    ) {
        return make(
            'final_score',
            message.isReplay
                ? 'Replay final score'
                : 'Final score',
            currentScore || status
        );
    }

    if (previous && currentScore &&
        currentScore !== oldScore) {
        return make(
            'score_change',
            message.isReplay
                ? 'Replay score changed'
                : 'Score changed',
            oldScore
                ? `${oldScore} → ${currentScore}`
                : currentScore
        );
    }

    if (
        previous &&
        (
            old.statusText !== data.statusText ||
            old.status !== data.status
        )
    ) {
        return make(
            'game_status',
            message.isReplay
                ? 'Replay status changed'
                : 'Game status changed',
            String(status)
        );
    }

    if (!previous) {
        return make(
            'score_report',
            message.isReplay
                ? 'Replay scoreboard'
                : 'Game score reported',
            currentScore
                ? `${currentScore} · ${status}`
                : String(status)
        );
    }

    return null;
}

"""

s = replace_once(
    s,
    "export class FeedStore {",
    helpers + "export class FeedStore {",
    "update descriptions"
)

s = replace_once(
    s,
    "        this.feed = [];",
    """        this.feed = [];
        this.activity = [];
        this.replaySessionByGame = new Map();""",
    "activity storage"
)

new_ingest = r"""
    ingest(raw) {
        const msg = validateUpdate(raw);

        if (this.ids.has(msg.messageId)) {
            return false;
        }

        const map = msg.kind === 'event'
            ? this.events
            : msg.isReplay
                ? this.replayGames
                : this.games;

        const existing = map.get(msg.entityId);

        const newReplaySession =
            msg.isReplay &&
            Boolean(msg.sessionId) &&
            this.replaySessionByGame.get(msg.entityId)
                !== msg.sessionId;

        const previous = newReplaySession
            ? null
            : existing;

        // Protect current state from older source revisions.
        if (msg.kind !== 'play') {
            const oldTime =
                previous?.sourceUpdatedAt ??
                previous?.observedAt;

            const nextTime =
                msg.sourceUpdatedAt ??
                msg.observedAt;

            if (
                oldTime &&
                Date.parse(nextTime) <
                    Date.parse(oldTime)
            ) {
                return false;
            }

            map.set(msg.entityId, msg);
        }

        if (
            msg.isReplay &&
            msg.kind !== 'event'
        ) {
            if (msg.sessionId) {
                this.replaySessionByGame.set(
                    msg.entityId,
                    msg.sessionId
                );
            }

            if (msg.kind === 'play') {
                const oldData =
                    previous?.data || {};

                // Merge only score fields actually supplied
                // by the historical replay source.
                const nextData = {
                    ...oldData
                };

                for (const key of [
                    'homeTeam',
                    'awayTeam',
                    'homeScore',
                    'awayScore',
                    'inning',
                    'halfInning',
                    'half_inning',
                    'status',
                    'statusText',
                    'completed',
                    'startAt'
                ]) {
                    if (present(msg.data[key])) {
                        nextData[key] = msg.data[key];
                    }
                }

                nextData.lastPlay =
                    msg.data.description ||
                    msg.data.source_event ||
                    msg.data.event ||
                    'Recorded play';

                if (newReplaySession &&
                    nextData.completed == null) {
                    nextData.completed = false;
                }

                map.set(msg.entityId, {
                    ...msg,
                    kind: 'score',
                    data: nextData
                });
            }
        }

        this.feed.push(msg);
        this.ids.add(msg.messageId);

        if (this.feed.length > this.limit) {
            const removed = this.feed.shift();
            this.ids.delete(removed.messageId);
        }

        const description =
            describeUpdate(msg, previous);

        if (description) {
            this.activity.push({
                messageId: msg.messageId,
                entityId: msg.entityId,
                observedAt: msg.observedAt,
                isReplay: msg.isReplay,
                sessionId: msg.sessionId,
                ...description
            });

            if (this.activity.length > this.limit) {
                this.activity.shift();
            }
        }

        // A consistent snapshot includes the latest replay
        // scoreboard, filtered upcoming schedule and activity.
        this.broadcastSnapshot();

        return true;
    }

    broadcastSnapshot() {
        if (!this.clients.size) return;

        const frame =
            `event: snapshot\ndata: ${JSON.stringify(this.snapshot())}\n\n`;

        for (const res of this.clients) {
            if (res.destroyed) {
                this.clients.delete(res);
            } else {
                res.write(frame);
            }
        }
    }
"""

s = replace_section(
    s,
    "    ingest(raw) {",
    "    upcomingEvents(now = new Date()) {",
    new_ingest
)

s = replace_once(
    s,
    """            events,
            feed: this.feed.filter(row =>""",
    """            events,
            activity: [...this.activity].reverse(),
            feed: this.feed.filter(row =>""",
    "activity snapshot"
)

save(file, s)


# ============================================================
# 2. Current snapshot and meaningful updates API
# ============================================================

file = "speed/api/src/app.js"
s = read(file)

routes = r"""
            if (
                req.method === 'GET' &&
                path === '/api/live/snapshot'
            ) {
                return send(200, {
                    ...store.snapshot(),
                    updatedAt: new Date().toISOString(),
                    providers: getProviderStatus()
                });
            }

            if (
                req.method === 'GET' &&
                path === '/api/live/activity'
            ) {
                const limit = Math.min(
                    100,
                    Math.max(
                        1,
                        Math.floor(
                            Number(
                                base.searchParams.get('limit')
                            ) || 30
                        )
                    )
                );

                return send(200, {
                    data: store.activity
                        .slice(-limit)
                        .reverse()
                });
            }

"""

s = replace_once(
    s,
    """            if (req.method === 'GET' && path === '/api/stream') {""",
    routes +
    """            if (req.method === 'GET' && path === '/api/stream') {""",
    "live snapshot API"
)

s = replace_once(
    s,
    """                const heartbeat = setInterval(() => { if (!res.destroyed) res.write(': heartbeat\\n\\n'); }, 20000);""",
    r"""                const heartbeat = setInterval(() => {
                    if (!res.destroyed) {
                        res.write(
                            `event: snapshot\ndata: ${JSON.stringify(store.snapshot())}\n\n`
                        );
                    }
                }, 20000);""",
    "periodic stream refresh"
)

save(file, s)


# ============================================================
# 3. Fix provider change detection after failed publication
# ============================================================

file = "speed/api/src/providers.js"
s = read(file)

old_detector = """    changed(sourceRecord) {
        const signature = stableHash({ data: sourceRecord.data, updated: sourceRecord.sourceUpdatedAt });
        const key = `${sourceRecord.source}|${sourceRecord.entityId}`;
        if (this.seen.get(key) === signature) return false;
        this.seen.delete(key); this.seen.set(key, signature);
        if (this.seen.size > this.maxEntries) this.seen.delete(this.seen.keys().next().value);
        return true;
    }"""

new_detector = """    identity(sourceRecord) {
        return {
            signature: stableHash({
                data: sourceRecord.data,
                updated: sourceRecord.sourceUpdatedAt
            }),
            key: `${sourceRecord.source}|${sourceRecord.entityId}`
        };
    }

    isNew(sourceRecord) {
        const { key, signature } =
            this.identity(sourceRecord);

        return this.seen.get(key) !== signature;
    }

    remember(sourceRecord) {
        const { key, signature } =
            this.identity(sourceRecord);

        this.seen.delete(key);
        this.seen.set(key, signature);

        if (this.seen.size > this.maxEntries) {
            this.seen.delete(
                this.seen.keys().next().value
            );
        }
    }

    changed(sourceRecord) {
        if (!this.isNew(sourceRecord)) {
            return false;
        }

        this.remember(sourceRecord);
        return true;
    }"""

s = replace_once(
    s,
    old_detector,
    new_detector,
    "provider change detector"
)

save(file, s)

file = "speed/api/src/polling.js"
s = read(file)

s = replace_once(
    s,
    """            if (!detector.changed(record)) continue;
            await publish(createUpdate(record)); count++;""",
    """            if (!detector.isNew(record)) continue;

            await publish(createUpdate(record));

            // Mark as delivered only after publishing succeeds.
            detector.remember(record);

            count++;""",
    "publication retry protection"
)

save(file, s)


# ============================================================
# 4. Kafka authentication for local and cluster modes
# ============================================================

file = "speed/api/src/kafka.js"
s = read(file)

kafka = r"""
import { TOPICS } from './contract.js';

const TOPIC_FOR_KIND = {
    score: TOPICS.score,
    event: TOPICS.event,
    play: TOPICS.play
};

function brokers() {
    return (process.env.KAFKA_BROKERS || '')
        .split(',')
        .map(value => value.trim())
        .filter(Boolean);
}

export function hasKafka() {
    return brokers().length > 0;
}

export async function kafkaClient() {
    const { Kafka, logLevel } =
        await import('kafkajs');

    const mode =
        process.env.KAFKA_AUTH_MODE || 'none';

    const config = {
        clientId:
            process.env.KAFKA_CLIENT_ID ||
            'sportfrenzy-node',

        brokers: brokers(),
        logLevel: logLevel.WARN,

        connectionTimeout: 10000,
        requestTimeout: 30000,

        retry: {
            retries: 5
        }
    };

    if (mode === 'msk-iam') {
        const { generateAuthToken } =
            await import(
                'aws-msk-iam-sasl-signer-js'
            );

        const region =
            process.env.AWS_REGION ||
            'us-east-2';

        config.ssl = true;

        config.sasl = {
            mechanism: 'oauthbearer',

            oauthBearerProvider: async () => {
                const token =
                    await generateAuthToken({
                        region
                    });

                return {
                    value: token.token
                };
            }
        };

    } else if (mode !== 'none') {
        throw new Error(
            'Unsupported KAFKA_AUTH_MODE'
        );
    }

    return new Kafka(config);
}

export async function createKafkaPublisher() {
    const kafka = await kafkaClient();

    const producer = kafka.producer({
        allowAutoTopicCreation: false
    });

    await producer.connect();

    return {
        async publish(message) {
            // Route all replay observations, including score
            // snapshots, to the same replay topic.
            const topic = message.isReplay
                ? TOPICS.play
                : TOPIC_FOR_KIND[message.kind];

            if (!topic) {
                throw new Error(
                    'Unsupported message topic'
                );
            }

            await producer.send({
                topic,
                acks: -1,

                messages: [{
                    key: message.entityId,

                    value: JSON.stringify(message),

                    headers: {
                        schemaVersion: '1.0'
                    }
                }]
            });
        },

        close: () => producer.disconnect()
    };
}

export async function startKafkaConsumer(store) {
    const kafka = await kafkaClient();

    const consumer = kafka.consumer({
        groupId:
            process.env.KAFKA_GROUP_ID ||
            'sportfrenzy-api-demo',

        allowAutoTopicCreation: false
    });

    await consumer.connect();

    try {
        for (const topic of
            new Set(Object.values(TOPICS))) {

            await consumer.subscribe({
                topic,

                fromBeginning:
                    process.env.KAFKA_FROM_BEGINNING
                        === 'true'
            });
        }

        await consumer.run({
            eachMessage: async ({ message }) => {
                if (!message.value) return;

                try {
                    store.ingest(
                        JSON.parse(
                            message.value.toString('utf8')
                        )
                    );
                } catch (error) {
                    console.error(
                        'Invalid Kafka update:',
                        error.message
                    );
                }
            }
        });

    } catch (error) {
        await consumer.disconnect();
        throw error;
    }

    return () => consumer.disconnect();
}
"""

save(file, kafka)


# ============================================================
# 5. Frontend snapshot recovery
# ============================================================

file = "speed/client/src/main.jsx"
s = read(file)

stream = r"""
function useLiveStream() {
    const [data, setData] = useState({
        ...EMPTY,
        activity: []
    });

    const [connection, setConnection] =
        useState('connecting');

    useEffect(() => {
        let active = true;
        let connected = false;
        let pending = false;

        const controller =
            new AbortController();

        const source =
            new EventSource(`${API}/api/stream`);

        function applySnapshot(snapshot) {
            if (!active) return;

            setData({
                ...EMPTY,
                ...snapshot,

                eventsReady: true,

                activity:
                    snapshot.activity || [],

                feed: [
                    ...(snapshot.feed || [])
                ].reverse()
            });
        }

        source.onopen = () => {
            connected = true;
            setConnection('connected');
        };

        source.onerror = () => {
            connected = false;
            setConnection('reconnecting');
        };

        source.addEventListener(
            'snapshot',
            event => {
                try {
                    applySnapshot(
                        JSON.parse(event.data)
                    );
                } catch {
                    // Wait for the next valid snapshot.
                }
            }
        );

        // HTTP recovery also supports environments where
        // a persistent SSE connection is unavailable.
        async function recover() {
            if (!active || connected || pending) {
                return;
            }

            pending = true;

            try {
                const snapshot = await fetchJson(
                    '/api/live/snapshot',
                    { signal: controller.signal }
                );

                if (!connected) {
                    applySnapshot(snapshot);
                }
            } catch {
                // Preserve last known data during a failure.
            } finally {
                pending = false;
            }
        }

        void recover();

        const timer =
            setInterval(recover, 15000);

        return () => {
            active = false;
            controller.abort();
            source.close();
            clearInterval(timer);
        };

    }, []);

    return { data, connection };
}

"""

s = replace_section(
    s,
    "function useLiveStream() {",
    "function Badge(",
    stream
)


# ============================================================
# 6. Live & Events page
# ============================================================

live_page = r"""
function LiveScoreCard({
    game,
    replay = false,
    onOpen
}) {
    const d = game.data || {};

    const completed =
        d.completed === true ||
        finishedScore(game);

    const status = completed
        ? 'FINAL'
        : replay
            ? 'REPLAY'
            : String(
                d.statusText ||
                d.status ||
                'Score reported'
            );

    return <article className="game-search-card">
        <div className="card-top">
            <span className="eyebrow">
                {replay
                    ? 'HISTORICAL REPLAY'
                    : d.startAt
                        ? formatGameDate(d.startAt)
                        : 'MLB GAME'}
            </span>

            <Badge kind={
                replay
                    ? 'gold'
                    : completed
                        ? 'blue'
                        : 'red'
            }>
                {status}
            </Badge>
        </div>

        <div className="game-search-score">
            <div className="game-side">
                <small>AWAY</small>
                <strong>
                    {d.awayTeam || 'Away team'}
                </strong>
                <b>{d.awayScore ?? '—'}</b>
            </div>

            <span className="game-score-divider">
                :
            </span>

            <div className="game-side">
                <small>HOME</small>
                <strong>
                    {d.homeTeam || 'Home team'}
                </strong>
                <b>{d.homeScore ?? '—'}</b>
            </div>
        </div>

        {d.inning != null &&
            <p className="muted">
                Inning {d.inning}
                {' '}
                {d.halfInning ||
                    d.half_inning ||
                    ''}
            </p>
        }

        {d.lastPlay &&
            <p className="live-last-play">
                {d.lastPlay}
            </p>
        }

        <div className="card-bottom">
            <span>
                {replay
                    ? 'Recorded game'
                    : 'Latest reported score'}
            </span>

            <button
                type="button"
                className="text-button"
                onClick={() => onOpen(game)}
            >
                View details
            </button>
        </div>
    </article>;
}

function Live({ live, auth, go }) {
    const [tab, setTab] =
        useState('upcoming');

    const [team, setTeam] =
        useState('');

    const [date, setDate] =
        useState('');

    const [selected, setSelected] =
        useState(null);

    const [activityFilter, setActivityFilter] =
        useState('all');

    const [visible, setVisible] =
        useState(12);

    const recent = useDirectoryRequest(
        '/api/history/recent?limit=12'
    );

    const providers = useDirectoryRequest(
        '/api/providers/status'
    );

    const todayGames = live.games || [];

    const finished = todayGames.filter(
        finishedScore
    );

    const inProgress = todayGames.filter(game => {
        const d = game.data || {};

        return !finishedScore(game) &&
            /live|in.?progress|playing|inning/i.test(
                String(
                    d.statusText ||
                    d.status ||
                    ''
                )
            );
    });

    const otherReported = todayGames.filter(game =>
        !finishedScore(game) &&
        !inProgress.includes(game)
    );

    const replayGames =
        live.replayGames || [];

    const historyGames =
        recent.data?.data || [];

    const normalize = value =>
        String(value || '')
            .toLowerCase()
            .trim();

    function matchesTeam(value) {
        return !team.trim() ||
            normalize(value)
                .includes(normalize(team));
    }

    function matchesDate(value) {
        return !date ||
            String(value || '').slice(0, 10)
                === date;
    }

    const upcoming = (
        live.events || []
    ).filter(item => {
        const d = item.data || {};

        return matchesTeam(d.name) &&
            matchesDate(
                d.localDate || d.startAt
            );
    });

    const activity = (
        live.activity || []
    ).filter(item =>
        activityFilter === 'all' ||
        (
            activityFilter === 'replay'
                ? item.isReplay
                : !item.isReplay
        )
    );

    function switchTab(value) {
        setTab(value);
        setVisible(12);
        setSelected(null);
    }

    function openProvider(game, replay = false) {
        setSelected({
            kind: replay ? 'replay' : 'provider',
            entityId: game.entityId,
            record: game.data || {},
            title: `${game.data?.awayTeam ||
                'Away'} vs ${game.data?.homeTeam ||
                'Home'}`
        });
    }

    function openHistory(game) {
        setSelected({
            kind: 'game',
            record: game,

            title: `${nameOr(
                game.away_team_name,
                game.away_team_code
            )} vs ${nameOr(
                game.home_team_name,
                game.home_team_code
            )}`
        });
    }

    const gameId = selected?.kind === 'game'
        ? selected.record?.game_id
        : null;

    const detail = useDirectoryRequest(
        gameId
            ? `/api/history/games/${
                encodeURIComponent(gameId)
            }`
            : null
    );

    const plays = useDirectoryRequest(
        gameId
            ? `/api/history/games/${
                encodeURIComponent(gameId)
            }/plays?limit=1000`
            : null
    );

    const selectedLiveRecord =
        selected?.kind === 'provider'
            ? todayGames.find(
                game =>
                    game.entityId === selected.entityId
            )?.data

            : selected?.kind === 'replay'
                ? replayGames.find(
                    game =>
                        game.entityId === selected.entityId
                )?.data

                : selected?.kind === 'event'
                    ? live.events.find(
                        game =>
                            game.entityId === selected.entityId
                    )?.data

                    : null;

    const selectedRecord = selected
        ? {
            ...selected.record,
            ...(selectedLiveRecord || {}),
            ...(detail.data?.data || {})
        }
        : null;

    const scoreProvider =
        providers.data?.data?.sportstats;

    const eventProvider =
        providers.data?.data?.ticketmaster;

    return <>
        <Heading
            kicker="BASEBALL, EVERY DAY"
            title="Live & Events"
            desc="Follow game scores, discover upcoming
                matchups and relive baseball history."
        />

        <div className="metric-grid">
            <Metric
                value={live.eventsReady
                    ? fmt(inProgress.length)
                    : '—'}
                label="Live games reported"
                sub="Latest available scores"
            />

            <Metric
                value={live.eventsReady
                    ? fmt(live.events.length)
                    : '—'}
                label="Upcoming matchups"
                sub="Available schedule"
            />

            <Metric
                value={fmt(finished.length)}
                label="Reported final scores"
                sub="Current score collection"
            />

            <Metric
                value={fmt(replayGames.length)}
                label="Recorded game replays"
                sub="Historical games"
            />
        </div>

        <div className="analytics-tabs">
            {[
                ['scores', 'Live scores'],
                ['upcoming', 'Upcoming'],
                ['results', 'Results'],
                ['replay', 'Replay']
            ].map(([value, label]) =>
                <button
                    key={value}
                    type="button"
                    aria-pressed={tab === value}
                    className={
                        tab === value
                            ? 'analytics-tab active'
                            : 'analytics-tab'
                    }
                    onClick={() =>
                        switchTab(value)
                    }
                >
                    {label}
                </button>
            )}
        </div>

        {tab === 'scores' && <>
            <Panel title="Games in progress">
                {inProgress.length
                    ? <div className="game-search-grid">
                        {inProgress.map(game =>
                            <LiveScoreCard
                                key={game.entityId}
                                game={game}
                                onOpen={openProvider}
                            />
                        )}
                    </div>

                    : <Notice>
                        {scoreProvider?.error
                            ? 'Current scores are temporarily unavailable.'
                            : scoreProvider?.lastSuccess
                                ? 'No games in progress have been reported.'
                                : 'Waiting for current game scores.'}
                    </Notice>
                }

                {scoreProvider?.lastSuccess &&
                    <p className="muted">
                        Scores last checked:
                        {' '}
                        {showDate(
                            scoreProvider.lastSuccess
                        )}
                    </p>
                }
            </Panel>

            {otherReported.length > 0 &&
                <Panel title="Other reported games">
                    <div className="game-search-grid">
                        {otherReported.map(game =>
                            <LiveScoreCard
                                key={game.entityId}
                                game={game}
                                onOpen={openProvider}
                            />
                        )}
                    </div>
                </Panel>
            }
        </>}

        {tab === 'upcoming' &&
            <Panel
                title="Upcoming matchups"
                action={
                    <Badge>
                        {fmt(upcoming.length)} games
                    </Badge>
                }
            >
                <div className="form-grid">
                    <label>
                        Team

                        <input
                            value={team}
                            placeholder="Filter by team name"
                            onChange={event => {
                                setTeam(
                                    event.target.value
                                );
                                setVisible(12);
                            }}
                        />
                    </label>

                    <label>
                        Game date

                        <input
                            type="date"
                            value={date}
                            onChange={event => {
                                setDate(
                                    event.target.value
                                );
                                setVisible(12);
                            }}
                        />
                    </label>

                    <div className="wide">
                        <button
                            className="secondary-button"
                            type="button"
                            onClick={() => {
                                setTeam('');
                                setDate('');
                                setVisible(12);
                            }}
                        >
                            Clear filters
                        </button>
                    </div>
                </div>

                {!live.eventsReady
                    ? <Notice>
                        Loading upcoming matchups…
                    </Notice>

                    : upcoming.length
                        ? <>
                            <div className="cards">
                                {upcoming
                                    .slice(0, visible)
                                    .map(item =>
                                        <EventCard
                                            key={item.entityId}
                                            item={item}
                                            onClick={record =>
                                                setSelected({
                                                    kind: 'event',
                                                    entityId:
                                                        item.entityId,
                                                    record,
                                                    title:
                                                        record.name ||
                                                        'Upcoming game'
                                                })
                                            }
                                        />
                                    )}
                            </div>

                            {visible < upcoming.length &&
                                <button
                                    type="button"
                                    className="secondary-button live-more"
                                    onClick={() =>
                                        setVisible(
                                            value => value + 12
                                        )
                                    }
                                >
                                    Show more games
                                </button>
                            }
                        </>

                        : <Notice>
                            No upcoming matchups match
                            the selected filters.
                        </Notice>
                }

                <p className="muted">
                    Schedule coverage may be incomplete.
                    Game dates can change.
                </p>

                {eventProvider?.lastSuccess &&
                    <p className="muted">
                        Schedule last checked:
                        {' '}
                        {showDate(
                            eventProvider.lastSuccess
                        )}
                    </p>
                }
            </Panel>
        }

        {tab === 'results' && <>
            <Panel title="Recently reported final scores">
                {finished.length
                    ? <div className="game-search-grid">
                        {finished.map(game =>
                            <LiveScoreCard
                                key={game.entityId}
                                game={game}
                                onOpen={openProvider}
                            />
                        )}
                    </div>

                    : <Notice>
                        No newly completed games have
                        been reported in the current collection.
                    </Notice>
                }
            </Panel>

            <Panel title="Latest historical results">
                {recent.loading
                    ? <Notice>
                        Loading historical results…
                    </Notice>

                    : recent.error ||
                        recent.data?.ready === false
                        ? <Notice tone="warn">
                            Historical results are unavailable.
                        </Notice>

                        : historyGames.length
                            ? <div className="game-search-grid">
                                {historyGames.map(game =>
                                    <GameSearchCard
                                        key={game.game_id}
                                        game={game}
                                        onOpen={openHistory}
                                    />
                                )}
                            </div>

                            : <Notice>
                                No historical results available.
                            </Notice>
                }

                <p className="muted">
                    {historyGames.length
                        ? `Historical records through ${
                            formatGameDate(
                                historyGames[0].game_date
                            )
                        }.`
                        : 'Explore more historical games.'}
                </p>

                <button
                    type="button"
                    className="text-button"
                    onClick={() => go('/games')}
                >
                    Explore game history
                </button>
            </Panel>
        </>}

        {tab === 'replay' &&
            <Panel
                title="Historical game replay"
                action={<Badge kind="gold">REPLAY</Badge>}
            >
                <p className="muted">
                    Follow recorded game events as they
                    are replayed. These are historical
                    observations, not current live games.
                </p>

                {replayGames.length
                    ? <div className="game-search-grid">
                        {replayGames.map(game =>
                            <LiveScoreCard
                                key={game.entityId}
                                game={game}
                                replay
                                onOpen={row =>
                                    openProvider(row, true)
                                }
                            />
                        )}
                    </div>

                    : <Notice>
                        No historical game replay is
                        currently available.
                    </Notice>
                }
            </Panel>
        }

        <Panel title="Game updates">
            <div className="live-activity-filter">
                <label>
                    Show updates

                    <select
                        value={activityFilter}
                        onChange={event =>
                            setActivityFilter(
                                event.target.value
                            )
                        }
                    >
                        <option value="all">
                            All updates
                        </option>

                        <option value="current">
                            Current games and schedule
                        </option>

                        <option value="replay">
                            Historical replay
                        </option>
                    </select>
                </label>
            </div>

            {activity.length
                ? <div
                    className="live-activity-list"
                    aria-live="polite"
                >
                    {activity.slice(0, 30).map(item =>
                        <article
                            className="live-activity-item"
                            key={item.messageId}
                        >
                            <span className={
                                item.isReplay
                                    ? 'live-activity-dot replay'
                                    : item.type === 'score_change' ||
                                        item.type === 'final_score'
                                        ? 'live-activity-dot score'
                                        : 'live-activity-dot'
                            }/>

                            <div>
                                <strong>{item.title}</strong>

                                <p>{item.matchup}</p>

                                <small>
                                    {item.description}
                                </small>
                            </div>

                            <time>
                                {showDate(item.observedAt)}
                            </time>
                        </article>
                    )}
                </div>

                : <Notice>
                    No game updates have been
                    received for this category.
                </Notice>
            }
        </Panel>

        <Feedback
            items={live}
            historyGames={historyGames}
            auth={auth}
            onLogin={() => go('/login')}
        />

        {selected &&
            <RecordModal
                key={
                    gameId ||
                    selected.entityId ||
                    selected.title
                }

                record={selectedRecord}
                title={selected.title}
                kind={selected.kind}

                status={
                    selected.kind === 'replay'
                        ? 'Historical game replay'

                        : selected.kind === 'event' &&
                            !selectedLiveRecord
                            ? 'This matchup is no longer in the available schedule.'

                            : ''
                }

                loading={Boolean(
                    gameId &&
                    (detail.loading || plays.loading)
                )}

                error={
                    gameId
                        ? detail.error ||
                            (detail.data?.detailed === false
                                ? 'Additional details unavailable'
                                : '')
                        : ''
                }

                plays={
                    gameId
                        ? plays.data?.data || []
                        : []
                }

                playsUnavailable={
                    Boolean(gameId && plays.error)
                }

                possiblyTruncated={
                    plays.data?.possiblyTruncated
                }

                onClose={() => setSelected(null)}
            />
        }
    </>;
}
"""

if "function GameSearchCard(" not in s:
    raise RuntimeError(
        "Game Explorer update is required"
    )

if "function useDirectoryRequest(" not in s:
    raise RuntimeError(
        "Teams and Players update is required"
    )

s = replace_section(
    s,
    "function Live({ live, auth, go }) {",
    "function recordedGameWinner("
        if s.find(
            "function recordedGameWinner(",
            s.index("function Live({ live, auth, go }) {")
        ) > s.index("function Live({ live, auth, go }) {")
        and s.find(
            "function recordedGameWinner(",
            s.index("function Live({ live, auth, go }) {")
        ) < s.index("function GameSearchCard(")
        else "function GameSearchCard(",
    live_page
)

save(file, s)


# ============================================================
# 7. Live & Events responsive styles
# ============================================================

file = "speed/client/src/style.css"
s = read(file)

if "/* SportFrenzy Live and Events */" in s:
    raise RuntimeError(
        "Live and Events styles already installed"
    )

s += """

/* SportFrenzy Live and Events */

.live-more {
    margin-top: 18px;
}

.live-last-play {
    border-left: 3px solid #b92437;
    padding: 10px 12px;
    background: #f4f7fc;
    color: #081f43;
    border-radius: 4px;
}

.live-activity-filter {
    margin: 12px 0 20px;
}

.live-activity-filter label {
    display: flex;
    flex-direction: column;
    gap: 8px;
    font-weight: 600;
    color: #081f43;
}

.live-activity-filter select {
    max-width: 310px;
    padding: 11px;
    border: 1px solid #c7d7eb;
    border-radius: 8px;
    background: #ffffff;
    color: #081f43;
}

.live-activity-list {
    display: flex;
    flex-direction: column;
}

.live-activity-item {
    display: grid;
    grid-template-columns: 12px minmax(0, 1fr) auto;
    align-items: start;
    gap: 12px;
    padding: 15px 0;
    border-bottom: 1px solid #e4eaf3;
}

.live-activity-item:last-child {
    border-bottom: 0;
}

.live-activity-dot {
    width: 10px;
    height: 10px;
    margin-top: 5px;
    background: #114b91;
    border-radius: 50%;
}

.live-activity-dot.score {
    background: #b92437;
}

.live-activity-dot.replay {
    background: #c39741;
}

.live-activity-item strong {
    color: #081f43;
}

.live-activity-item p {
    margin: 5px 0;
    color: #294767;
}

.live-activity-item small,
.live-activity-item time {
    color: #63748b;
    font-size: 12px;
}

@media (max-width: 600px) {
    .live-activity-item {
        grid-template-columns:
            12px minmax(0, 1fr);
    }

    .live-activity-item time {
        grid-column: 2;
    }
}
"""

save(file, s)


# ============================================================
# 8. Regression tests
# ============================================================

file = "speed/api/test/live-events.test.js"

if (ROOT / file).exists():
    raise RuntimeError(
        "Live Events tests already exist"
    )

save(file, r"""
import test from 'node:test';
import assert from 'node:assert/strict';

import { FeedStore } from '../src/store.js';
import { createUpdate } from '../src/contract.js';
import { ChangeDetector } from '../src/providers.js';
import { createApp } from '../src/app.js';

function score(data, extra = {}) {
    return createUpdate({
        kind: 'score',
        source: 'sportstats',
        entityId: 'sportstats:test-game',

        data: {
            homeTeam: 'Home team',
            awayTeam: 'Away team',
            homeScore: 2,
            awayScore: 1,
            statusText: 'Live',
            ...data
        },

        ...extra
    });
}

function event(data, id = 'game1') {
    return createUpdate({
        kind: 'event',
        source: 'ticketmaster',
        entityId: `ticketmaster:${id}`,

        data: {
            eventId: id,
            name: 'Yankees vs. White Sox',
            localDate: '2099-09-15',
            status: 'onsale',
            ...data
        }
    });
}

test('score change describes old and new scores', () => {
    const store = new FeedStore();

    store.ingest(score({}));
    store.ingest(score({ homeScore: 3 }));

    const latest = store.activity.at(-1);

    assert.equal(latest.type, 'score_change');
    assert.equal(latest.description, '1–2 → 1–3');
    assert.equal(store.games.size, 1);
});

test('completed game emits a final score notification', () => {
    const store = new FeedStore();

    store.ingest(score({}));

    store.ingest(score({
        completed: true,
        statusText: 'Finished'
    }));

    assert.equal(
        store.activity.at(-1).type,
        'final_score'
    );
});

test('postponed event is removed from schedule but retained in activity', () => {
    const store = new FeedStore();

    store.ingest(event({}));
    store.ingest(event({ status: 'postponed' }));

    const snapshot = store.snapshot();

    assert.equal(snapshot.events.length, 0);

    assert.equal(
        snapshot.activity[0].title,
        'Game postponed'
    );
});

test('premium seating does not generate a new matchup notification', () => {
    const store = new FeedStore();

    store.ingest(event({
        name: 'Yankees vs. White Sox Premium Seating'
    }));

    assert.equal(
        store.snapshot().events.length,
        0
    );

    assert.equal(
        store.activity.length,
        0
    );
});

test('replay play updates historical scoreboard without modifying live scores', () => {
    const store = new FeedStore();

    store.ingest(score({}));

    const replay = createUpdate({
        kind: 'play',
        source: 'retrosheet_replay',
        entityId: 'replay:game1',
        isReplay: true,
        sessionId: 'session-1',

        data: {
            inning: 3,
            homeTeam: 'Historical home',
            awayTeam: 'Historical away',
            homeScore: 4,
            awayScore: 2,
            description: 'Recorded hit'
        }
    });

    store.ingest(replay);

    assert.equal(
        store.games.size,
        1
    );

    assert.equal(
        store.replayGames.size,
        1
    );

    const state = store.snapshot();

    assert.equal(
        state.replayGames[0].data.homeScore,
        4
    );

    assert.equal(
        state.replayGames[0].data.inning,
        3
    );

    assert.equal(
        state.activity[0].isReplay,
        true
    );
});

test('replay does not invent absent score fields', () => {
    const store = new FeedStore();

    store.ingest(createUpdate({
        kind: 'play',
        source: 'retrosheet_replay',
        entityId: 'replay:game2',
        isReplay: true,
        sessionId: 'session-2',

        data: {
            inning: 1,
            description: 'Recorded play'
        }
    }));

    const replay =
        store.replayGames.get('replay:game2');

    assert.equal(
        replay.data.homeScore,
        undefined
    );

    assert.equal(
        replay.data.awayScore,
        undefined
    );
});

test('failed publications can be retried before delivery is remembered', () => {
    const detector = new ChangeDetector();

    const record = {
        source: 'sportstats',
        entityId: 'game1',
        data: {
            homeScore: 2
        }
    };

    assert.equal(detector.isNew(record), true);
    assert.equal(detector.isNew(record), true);

    detector.remember(record);

    assert.equal(detector.isNew(record), false);
});

test('snapshot and activity endpoints expose current observations', async () => {
    const store = new FeedStore();

    store.ingest(score({}));
    store.ingest(score({ homeScore: 5 }));

    const { server } = createApp({ store });

    await new Promise(resolve =>
        server.listen(0, '127.0.0.1', resolve)
    );

    const base =
        `http://127.0.0.1:${server.address().port}`;

    try {
        const snapshot = await (
            await fetch(
                `${base}/api/live/snapshot`
            )
        ).json();

        assert.equal(
            snapshot.games[0].data.homeScore,
            5
        );

        const activity = await (
            await fetch(
                `${base}/api/live/activity?limit=10`
            )
        ).json();

        assert.equal(
            activity.data[0].type,
            'score_change'
        );

    } finally {
        server.closeAllConnections?.();

        await new Promise(resolve =>
            server.close(resolve)
        );
    }
});
""")


# ============================================================
# Write all changes after successful compatibility checks
# ============================================================

for relative, content in changes.items():
    target = ROOT / relative

    target.parent.mkdir(
        parents=True,
        exist_ok=True
    )

    target.write_text(content)

    print(f"Updated: {relative}")

print()
print("Live and Events update completed.")
print("Install the IAM signer, then run tests and build.")
