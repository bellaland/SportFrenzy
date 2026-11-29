from pathlib import Path

ROOT = Path.cwd()
changes = {}

def read(relative):
    target = ROOT / relative

    if not target.is_file():
        raise RuntimeError(
            f"Missing file: {relative}"
        )

    return changes.get(
        relative,
        target.read_text()
    )

def save(relative, content):
    changes[relative] = content

def replace_once(content, old, new, label):
    if content.count(old) != 1:
        raise RuntimeError(
            f"Cannot safely update {label}: "
            "expected one matching source section"
        )

    return content.replace(old, new, 1)


# ============================================================
# 1. Historical replay reconstruction
# ============================================================

file = "speed/api/src/historical-replay.js"

if (ROOT / file).exists():
    raise RuntimeError("Historical replay already installed")

save(file, r"""
function nonnegativeInteger(value) {
    if (
        value === null ||
        value === undefined ||
        value === ''
    ) {
        return null;
    }

    const n = Number(value);

    return Number.isSafeInteger(n) && n >= 0
        ? n
        : null;
}

function playDescription(value) {
    const code = String(value || '').trim();

    if (!code) return 'Recorded baseball play';

    const main = code.split(/[/.]/)[0];

    // Interpret only recognizable Retrosheet event types.
    // Keep the original event code for source verification.
    if (/^HR/.test(main)) return 'Home run';
    if (/^DGR/.test(main)) return 'Ground-rule double';
    if (/^S[1-9]?$/.test(main)) return 'Single';
    if (/^D[1-9]?$/.test(main)) return 'Double';
    if (/^T[1-9]?$/.test(main)) return 'Triple';
    if (/^K/.test(main)) return 'Strikeout';
    if (/^IW/.test(main)) return 'Intentional walk';
    if (/^W/.test(main)) return 'Walk';
    if (/^HP/.test(main)) return 'Hit by pitch';
    if (/^SB/.test(main)) return 'Stolen base';
    if (/^CS/.test(main)) return 'Caught stealing';
    if (/^WP/.test(main)) return 'Wild pitch';
    if (/^PB/.test(main)) return 'Passed ball';
    if (/^E[1-9]/.test(main)) return 'Fielding error';
    if (/^FC/.test(main)) return 'Fielder’s choice';

    if (/^[1-9]/.test(main)) {
        return 'Recorded fielding play';
    }

    return 'Recorded baseball play';
}

export function buildHistoricalReplay(
    game,
    plays,
    {
        resolvePlayer = () => null,
        possiblyTruncated = false
    } = {}
) {
    const ordered = [...plays].sort((a, b) =>
        Number(a.play_ordinal) -
        Number(b.play_ordinal)
    );

    const awayTeam =
        game.away_team_name ||
        game.away_team_code ||
        'Away team';

    const homeTeam =
        game.home_team_name ||
        game.home_team_code ||
        'Home team';

    const recordedAway =
        nonnegativeInteger(game.away_runs);

    const recordedHome =
        nonnegativeInteger(game.home_runs);

    const frames = [];

    let previous = null;
    let warning = null;

    for (const play of ordered) {
        const ordinal =
            nonnegativeInteger(play.play_ordinal);

        const inning =
            nonnegativeInteger(play.inning);

        const half = String(
            play.half_inning || ''
        ).toLowerCase();

        const awayBefore =
            nonnegativeInteger(
                play.away_score_before
            );

        const homeBefore =
            nonnegativeInteger(
                play.home_score_before
            );

        const runs =
            nonnegativeInteger(
                play.runs_on_play
            );

        const outsAfter =
            nonnegativeInteger(
                play.outs_after
            );

        if (
            play.game_id !== game.game_id ||
            ordinal === null ||
            inning === null ||
            inning < 1 ||
            !['top', 'bottom'].includes(half) ||
            awayBefore === null ||
            homeBefore === null ||
            runs === null
        ) {
            warning =
                'A play contains incomplete score information.';

            break;
        }

        // A sequence beginning mid-game is not presented
        // as a complete replay from the first play.
        if (!previous && ordinal !== 1) {
            warning =
                'The opening play records are unavailable.';

            break;
        }

        if (
            previous &&
            ordinal !== previous.playOrdinal + 1
        ) {
            warning =
                'The recorded play sequence contains a gap.';

            break;
        }

        if (
            previous &&
            (
                previous.awayScore !== awayBefore ||
                previous.homeScore !== homeBefore
            )
        ) {
            warning =
                'Recorded scores are discontinuous between plays.';

            break;
        }

        const battingCode =
            play.batting_team_code;

        const expectedBattingCode =
            half === 'top'
                ? game.away_team_code
                : game.home_team_code;

        if (
            battingCode &&
            expectedBattingCode &&
            battingCode !== expectedBattingCode
        ) {
            warning =
                'A recorded batting team does not match the inning.';

            break;
        }

        const awayScore =
            awayBefore +
            (half === 'top' ? runs : 0);

        const homeScore =
            homeBefore +
            (half === 'bottom' ? runs : 0);

        const frame = {
            playOrdinal: ordinal,
            inning,
            halfInning: half,

            awayTeam,
            homeTeam,

            awayScoreBefore: awayBefore,
            homeScoreBefore: homeBefore,

            awayScore,
            homeScore,

            runsOnPlay: runs,

            outsBefore:
                nonnegativeInteger(
                    play.outs_before
                ),

            outsAfter:
                outsAfter !== null &&
                outsAfter <= 3
                    ? outsAfter
                    : null,

            battingTeam:
                half === 'top'
                    ? awayTeam
                    : homeTeam,

            batterName:
                play.retro_batter_id
                    ? resolvePlayer(
                        play.retro_batter_id
                    )
                    : null,

            pitcherName:
                play.retro_pitcher_id
                    ? resolvePlayer(
                        play.retro_pitcher_id
                    )
                    : null,

            description:
                playDescription(
                    play.source_event
                ),

            sourceEvent:
                play.source_event || null
        };

        frames.push(frame);
        previous = frame;
    }

    const last = frames.at(-1);

    const finalScoreMatches = Boolean(
        last &&
        recordedAway !== null &&
        recordedHome !== null &&
        last.awayScore === recordedAway &&
        last.homeScore === recordedHome
    );

    if (possiblyTruncated && !warning) {
        warning =
            'The available play sequence may be truncated.';
    }

    if (
        frames.length &&
        !finalScoreMatches &&
        !warning
    ) {
        warning =
            'The last available play does not match the recorded final score.';
    }

    const sequenceVerified =
        frames.length > 0 &&
        frames.length === ordered.length &&
        !warning &&
        finalScoreMatches &&
        game.completed_result !== false;

    return {
        game: {
            gameId: game.game_id,
            date: game.game_date,
            season: game.season,

            awayTeam,
            homeTeam,

            awayTeamCode:
                game.away_team_code,

            homeTeamCode:
                game.home_team_code,

            recordedAwayScore:
                recordedAway,

            recordedHomeScore:
                recordedHome,

            attendance:
                game.attendance ?? null
        },

        ready: frames.length > 0,

        receivedPlayCount:
            ordered.length,

        playCount:
            frames.length,

        finalScoreMatches,
        sequenceVerified,

        warning:
            warning ||
            (!frames.length
                ? 'No usable historical plays are available.'
                : null),

        frames
    };
}
""")


# ============================================================
# 2. Historical replay API
# ============================================================

file = "speed/api/src/app.js"
s = read(file)

s = replace_once(
    s,
    "import http from 'node:http';",
    """import http from 'node:http';
import { buildHistoricalReplay }
    from './historical-replay.js';""",
    "historical replay import"
)

route = r"""
            // Read-only replay data.
            // Playback sessions are controlled independently
            // inside each user's browser.
            const historicalReplayRoute = path.match(
                /^\/api\/history\/games\/([^/]+)\/replay$/
            );

            if (
                req.method === 'GET' &&
                historicalReplayRoute
            ) {
                const id = decodeURIComponent(
                    historicalReplayRoute[1]
                );

                if (!/^[A-Za-z0-9_]{5,80}$/.test(id)) {
                    return send(400, {
                        error: 'Invalid game ID'
                    });
                }

                const summary =
                    historicalGameSummary(id);

                const [detail, playRows] =
                    await Promise.allSettled([
                        historicalGame(id),
                        historicalPlays(id, 1000)
                    ]);

                const game = {
                    ...(summary || {}),

                    ...(detail.status === 'fulfilled'
                        ? detail.value || {}
                        : {})
                };

                if (!game.game_id) {
                    return send(
                        detail.status === 'rejected'
                            ? 503
                            : 404,
                        {
                            error:
                                'Historical game information unavailable'
                        }
                    );
                }

                if (playRows.status === 'rejected') {
                    return send(503, {
                        error:
                            'Historical play-by-play is temporarily unavailable'
                    });
                }

                const plays = playRows.value;

                const result = buildHistoricalReplay(
                    game,
                    plays,
                    {
                        possiblyTruncated:
                            plays.length >= 1000,

                        resolvePlayer: id =>
                            canonicalPlayer(id)?.name ||
                            playerDisplayName(id) ||
                            null
                    }
                );

                return send(200, result);
            }

"""

anchor = "            const playRoute = path.match("

s = replace_once(
    s,
    anchor,
    route + anchor,
    "historical replay route"
)

save(file, s)


# ============================================================
# 3. Suppress initial schedule notifications
# ============================================================

file = "speed/api/src/polling.js"
s = read(file)

s = replace_once(
    s,
    "    const emit = async records => {",
    """    let scheduleInitialized = false;

    const emit = async (
        records,
        initialScheduleLoad = false
    ) => {""",
    "schedule baseline initialization"
)

s = replace_once(
    s,
    "            await publish(createUpdate(record));",
    """            const message = createUpdate(record);

            if (
                initialScheduleLoad &&
                record.kind === 'event'
            ) {
                message.initialObservation = true;
            }

            await publish(message);""",
    "initial observation metadata"
)

s = replace_once(
    s,
    "            status.ticketmaster.updates = await emit(rows);",
    """            status.ticketmaster.updates =
                await emit(
                    rows,
                    !scheduleInitialized
                );

            if (rows.length > 0) {
                scheduleInitialized = true;
            }""",
    "initial schedule publication"
)

save(file, s)


# ============================================================
# 4. More accurate activity notifications
# ============================================================

file = "speed/api/src/store.js"
s = read(file)

s = replace_once(
    s,
    "    const matchup = gameName(data);",
    """    const matchup = gameName({
        ...old,
        ...data
    });""",
    "inherit matchup names"
)

s = replace_once(
    s,
    """    if (message.kind === 'event') {
        const status""",
    """    if (message.kind === 'event') {
        // The initial provider snapshot is not evidence
        // that the league announced these games today.
        if (
            message.initialObservation === true &&
            !previous
        ) {
            return null;
        }

        const status""",
    "suppress initial schedule noise"
)

s = replace_once(
    s,
    "'Matchup added to schedule'",
    "'New matchup discovered'",
    "accurate schedule wording"
)

save(file, s)


# ============================================================
# 5. Personal historical replay UI
# ============================================================

file = "speed/client/src/main.jsx"
s = read(file)

component = r"""
function HistoricalReplay() {
    const overview = useDirectoryRequest(
        '/api/overview'
    );

    const [season, setSeason] = useState('');
    const [team, setTeam] = useState('');
    const [date, setDate] = useState('');

    const [filters, setFilters] =
        useState(null);

    const [page, setPage] = useState(1);

    const [game, setGame] = useState(null);

    const years = [
        ...(overview.data?.data?.seasons || [])
    ].map(row => String(row.season))
        .sort((a, b) => Number(b) - Number(a));

    const selectedSeason =
        season ||
        String(
            overview.data?.data?.lastSeason ||
            years[0] ||
            ''
        );

    const query = new URLSearchParams({
        season:
            filters?.season ||
            selectedSeason,

        team:
            filters?.team || '',

        date:
            filters?.date || '',

        page: String(page),
        limit: '24'
    });

    const games = useDirectoryRequest(
        selectedSeason
            ? `/api/history/game-search?${query}`
            : null
    );

    const rows = games.data?.data || [];

    const dateConflict =
        date &&
        selectedSeason &&
        date.slice(0, 4) !== selectedSeason;

    function search(event) {
        event.preventDefault();

        setPage(1);
        setGame(null);

        setFilters({
            season: selectedSeason,
            team: team.trim(),
            date
        });
    }

    return <>
        <Panel title="Choose a historical game">
            <p className="muted">
                Replay actual recorded MLB games at
                your own pace. Your playback is
                independent of other users.
            </p>

            <form
                className="form-grid"
                onSubmit={search}
            >
                <label>
                    Season

                    <select
                        value={selectedSeason}
                        onChange={e => {
                            setSeason(e.target.value);
                            setFilters(null);
                            setPage(1);
                            setDate('');
                            setGame(null);
                        }}
                    >
                        {!years.length &&
                            <option value="">
                                Loading seasons…
                            </option>
                        }

                        {years.map(year =>
                            <option
                                key={year}
                                value={year}
                            >
                                {year}
                            </option>
                        )}
                    </select>
                </label>

                <label>
                    Team

                    <input
                        maxLength={100}
                        value={team}
                        placeholder="Dodgers, Yankees, White Sox…"
                        onChange={e =>
                            setTeam(e.target.value)
                        }
                    />
                </label>

                <label>
                    Game date

                    <input
                        type="date"
                        value={date}
                        min={selectedSeason
                            ? `${selectedSeason}-01-01`
                            : undefined}

                        max={selectedSeason
                            ? `${selectedSeason}-12-31`
                            : undefined}

                        onChange={e =>
                            setDate(e.target.value)
                        }
                    />
                </label>

                <div className="wide game-filter-actions">
                    <button
                        type="submit"
                        disabled={
                            !selectedSeason ||
                            Boolean(dateConflict)
                        }
                    >
                        Find games
                    </button>

                    <button
                        type="button"
                        className="secondary-button"
                        onClick={() => {
                            setTeam('');
                            setDate('');
                            setFilters(null);
                            setPage(1);
                            setGame(null);
                        }}
                    >
                        Clear filters
                    </button>
                </div>

                {dateConflict &&
                    <Notice tone="warn">
                        Choose a date within the
                        selected season.
                    </Notice>
                }
            </form>

            {overview.error &&
                <Notice tone="warn">
                    Season information is unavailable.
                </Notice>}

            {games.loading
                ? <Notice>Loading games…</Notice>

                : games.error ||
                    games.data?.ready === false
                    ? <Notice tone="warn">
                        Historical games are unavailable.
                    </Notice>

                    : rows.length
                        ? <>
                            <label className="replay-game-picker">
                                Matchup

                                <select
                                    value={game?.game_id || ''}
                                    onChange={e => {
                                        const selected =
                                            rows.find(row =>
                                                row.game_id ===
                                                    e.target.value
                                            );

                                        setGame(
                                            selected || null
                                        );
                                    }}
                                >
                                    <option value="">
                                        Select a matchup
                                    </option>

                                    {rows.map(row =>
                                        <option
                                            key={row.game_id}
                                            value={row.game_id}
                                        >
                                            {row.game_date}
                                            {' · '}
                                            {nameOr(
                                                row.away_team_name,
                                                row.away_team_code
                                            )}
                                            {' vs '}
                                            {nameOr(
                                                row.home_team_name,
                                                row.home_team_code
                                            )}
                                        </option>
                                    )}
                                </select>
                            </label>

                            <DirectoryPagination
                                result={games.data}
                                onPage={value => {
                                    setPage(value);
                                    setGame(null);
                                }}
                            />
                        </>

                        : <Notice>
                            No matching games are available.
                        </Notice>
            }
        </Panel>

        {game &&
            <HistoricalReplayPlayer
                key={game.game_id}
                gameId={game.game_id}
            />
        }
    </>;
}

function HistoricalReplayPlayer({ gameId }) {
    const request = useDirectoryRequest(
        `/api/history/games/${
            encodeURIComponent(gameId)
        }/replay`
    );

    const [cursor, setCursor] = useState(0);

    const [playing, setPlaying] =
        useState(false);

    const [speed, setSpeed] = useState(1);

    const replay = request.data?.game?.gameId ===
        gameId
            ? request.data
            : null;

    const frames = replay?.frames || [];
    const total = frames.length;

    // Index zero is the initial recorded scoreboard.
    // Index one represents the first completed play.
    const frame =
        cursor > 0
            ? frames[cursor - 1]
            : null;

    const initial = frames[0];

    const ended =
        total > 0 && cursor >= total;

    useEffect(() => {
        if (!playing || !total) return;

        if (cursor >= total) {
            setPlaying(false);
            return;
        }

        const timer = setTimeout(() => {
            setCursor(value =>
                Math.min(total, value + 1)
            );
        }, 2000 / speed);

        return () => clearTimeout(timer);

    }, [playing, cursor, total, speed]);

    function seek(value) {
        setPlaying(false);

        setCursor(
            Math.max(
                0,
                Math.min(total, value)
            )
        );
    }

    if (request.loading) {
        return <Panel title="Historical replay">
            <Notice>
                Loading recorded play-by-play…
            </Notice>
        </Panel>;
    }

    if (request.error) {
        return <Panel title="Historical replay">
            <Notice tone="warn">
                Historical play-by-play is temporarily
                unavailable. Try another game.
            </Notice>
        </Panel>;
    }

    if (!replay?.ready) {
        return <Panel title="Historical replay">
            <Notice>
                {replay?.warning ||
                    'No usable play-by-play is available for this game.'}
            </Notice>
        </Panel>;
    }

    const game = replay.game;

    const awayScore = frame
        ? frame.awayScore
        : initial.awayScoreBefore;

    const homeScore = frame
        ? frame.homeScore
        : initial.homeScoreBefore;

    const outs = frame
        ? frame.outsAfter
        : initial.outsBefore;

    const currentInning = frame || initial;

    return <Panel
        title="Historical game replay"
        action={<Badge kind="gold">REPLAY</Badge>}
    >
        <div className="personal-replay-board">
            <div className="personal-replay-heading">
                <span>HISTORICAL REPLAY</span>

                <span>
                    {formatGameDate(game.date)}
                </span>
            </div>

            <div className="replay-inning">
                {ended
                    ? replay.sequenceVerified
                        ? 'Recorded sequence finished'
                        : 'End of available plays'

                    : cursor === 0
                        ? 'Ready to play'

                        : `${
                            currentInning.halfInning === 'top'
                                ? 'Top'
                                : 'Bottom'
                        } · Inning ${currentInning.inning}`}
            </div>

            <div className="replay-score-grid">
                <div>
                    <small>AWAY</small>
                    <strong>{game.awayTeam}</strong>
                    <b>{awayScore}</b>
                </div>

                <span>–</span>

                <div>
                    <small>HOME</small>
                    <strong>{game.homeTeam}</strong>
                    <b>{homeScore}</b>
                </div>
            </div>

            {outs != null &&
                <div className="replay-outs">
                    <span>Outs</span>

                    {[1, 2, 3].map(value =>
                        <span
                            key={value}
                            className={
                                value <= outs
                                    ? 'replay-out active'
                                    : 'replay-out'
                            }
                        />
                    )}

                    <span>{outs}</span>
                </div>
            }
        </div>

        <div className="replay-current-play">
            <small>
                {cursor
                    ? `PLAY ${cursor} OF ${total}`
                    : 'GAME READY'}
            </small>

            <h3>
                {frame?.description ||
                    'Start the historical replay'}
            </h3>

            {frame?.battingTeam &&
                <p>
                    Batting: {frame.battingTeam}
                </p>
            }

            {frame?.batterName &&
                <p>
                    Batter: {frame.batterName}
                </p>
            }

            {frame?.pitcherName &&
                <p>
                    Pitcher: {frame.pitcherName}
                </p>
            }

            {frame?.runsOnPlay > 0 &&
                <p className="replay-scoring">
                    {frame.runsOnPlay}
                    {' '}
                    {frame.runsOnPlay === 1
                        ? 'run scored'
                        : 'runs scored'}
                    {' · '}
                    {frame.battingTeam}
                </p>
            }

            {frame &&
                frame.description === 'Recorded baseball play' &&
                frame.sourceEvent &&
                    <small className="muted">
                        Original play notation:
                        {' '}
                        {frame.sourceEvent}
                    </small>
            }
        </div>

        <label className="replay-progress-label">
            Replay progress: {cursor} / {total}

            <input
                type="range"
                min={0}
                max={total}
                step={1}
                value={cursor}
                onChange={e =>
                    seek(Number(e.target.value))
                }
            />
        </label>

        <div className="replay-controls">
            <button
                type="button"
                onClick={() => {
                    if (ended) setCursor(0);

                    setPlaying(value => !value);
                }}
            >
                {playing
                    ? 'Pause'
                    : ended
                        ? 'Replay again'
                        : cursor > 0
                            ? 'Resume'
                            : 'Start replay'}
            </button>

            <button
                type="button"
                className="secondary-button"
                disabled={cursor === 0}
                onClick={() =>
                    seek(cursor - 1)
                }
            >
                Previous play
            </button>

            <button
                type="button"
                className="secondary-button"
                disabled={ended}
                onClick={() =>
                    seek(cursor + 1)
                }
            >
                Next play
            </button>

            <button
                type="button"
                className="secondary-button"
                onClick={() => seek(0)}
            >
                Restart
            </button>
        </div>

        <div className="replay-speed">
            <span>Playback speed</span>

            {[1, 2, 5, 10].map(value =>
                <button
                    key={value}
                    type="button"
                    aria-pressed={speed === value}
                    className={
                        speed === value
                            ? 'analytics-tab active'
                            : 'secondary-button'
                    }
                    onClick={() =>
                        setSpeed(value)
                    }
                >
                    {value}×
                </button>
            ))}
        </div>

        {replay.warning &&
            <Notice tone="warn">
                {replay.warning}
                {' '}
                Only verified available plays are shown.
            </Notice>
        }

        {ended && replay.sequenceVerified &&
            <Notice>
                The replayed score matches the
                recorded historical final score:
                {' '}
                {game.awayTeam}
                {' '}
                {game.recordedAwayScore}
                {' – '}
                {game.recordedHomeScore}
                {' '}
                {game.homeTeam}.
            </Notice>
        }

        {cursor > 0 &&
            <div className="replay-timeline">
                <h3>Recent plays</h3>

                {frames
                    .slice(
                        Math.max(0, cursor - 6),
                        cursor
                    )
                    .reverse()
                    .map(item =>
                        <div
                            className="live-activity-item"
                            key={item.playOrdinal}
                        >
                            <span className={
                                item.runsOnPlay > 0
                                    ? 'live-activity-dot score'
                                    : 'live-activity-dot'
                            }/>

                            <div>
                                <strong>
                                    {item.description}
                                </strong>

                                <p>
                                    Inning {item.inning}
                                    {' · '}
                                    {item.battingTeam}
                                </p>

                                <small>
                                    {item.batterName || ''}
                                    {item.runsOnPlay > 0
                                        ? ` · ${item.runsOnPlay} run(s)`
                                        : ''}
                                </small>
                            </div>

                            <time>
                                {item.awayScore}
                                {' – '}
                                {item.homeScore}
                            </time>
                        </div>
                    )}
            </div>
        }

        <p className="muted">
            Playback uses historical recorded plays.
            Playback timing is simulated and is not
            the original game's real-time duration.
        </p>
    </Panel>;
}

"""

s = replace_once(
    s,
    "function Live({ live, auth, go }) {",
    component +
    "function Live({ live, auth, go }) {",
    "personal replay components"
)


# ============================================================
# 6. Add personal replay to the existing Replay tab
# ============================================================

start = """        {tab === 'replay' &&"""
end = """        <Panel title="Game updates">"""

if s.count(start) != 1:
    raise RuntimeError(
        "Cannot locate existing Live Replay tab"
    )

a = s.index(start)
b = s.index(end, a)

old_replay = s[a:b]

new_replay = r"""
        {tab === 'replay' && <>
            <HistoricalReplay/>

            <Panel
                title="Shared replay broadcast"
                action={
                    <Badge kind="gold">REPLAY</Badge>
                }
            >
                <p className="muted">
                    Historical games being replayed
                    through the shared event stream
                    appear here separately.
                </p>

                {replayGames.filter(
                    row => row.source !== 'demo'
                ).length
                    ? <div className="game-search-grid">
                        {replayGames.filter(
                            row => row.source !== 'demo'
                        ).map(game =>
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
                        No shared historical game
                        broadcast is available.
                    </Notice>
                }
            </Panel>
        </>}

"""

s = s[:a] + new_replay + s[b:]

# A summary replaces the initial notification flood.

s = replace_once(
    s,
    """        <Panel title="Game updates">
            <div className="live-activity-filter">""",
    """        <Panel title="Game updates">
            {live.eventsReady &&
                live.events.length > 0 &&
                    <div className="schedule-loaded-summary">
                        <strong>
                            Upcoming schedule loaded
                        </strong>

                        <p>
                            {fmt(live.events.length)}
                            {' '}
                            available matchups
                        </p>

                        <small>
                            New observations and subsequent
                            schedule changes appear below.
                        </small>
                    </div>
            }

            <div className="live-activity-filter">""",
    "initial schedule summary"
)

save(file, s)


# ============================================================
# 7. Existing MLB color theme
# ============================================================

file = "speed/client/src/style.css"
s = read(file)

if "/* SportFrenzy Personal Replay */" in s:
    raise RuntimeError("Replay styles already installed")

s += """

/* SportFrenzy Personal Replay */

.replay-game-picker {
    display: flex;
    flex-direction: column;
    gap: 9px;
    margin: 16px 0;
    color: #081f43;
    font-weight: 600;
}

.replay-game-picker select {
    width: 100%;
    padding: 12px;
    border: 1px solid #c7d7eb;
    border-radius: 8px;
    color: #081f43;
    background: #ffffff;
}

.personal-replay-board {
    background: linear-gradient(
        135deg, #081f43, #114b91
    );
    color: #ffffff;
    padding: 24px;
    border-radius: 12px;
    border-bottom: 4px solid #b92437;
}

.personal-replay-heading {
    display: flex;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
    font-size: 12px;
    color: #dbeafe;
}

.personal-replay-heading span:first-child {
    font-weight: 700;
    letter-spacing: .08em;
}

.replay-inning {
    text-align: center;
    font-size: 15px;
    margin: 20px 0 10px;
    color: #dbeafe;
}

.replay-score-grid {
    display: grid;
    grid-template-columns:
        minmax(0, 1fr) auto minmax(0, 1fr);
    align-items: center;
    gap: 20px;
    text-align: center;
}

.replay-score-grid > div {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
}

.replay-score-grid small {
    color: #cbd5e1;
}

.replay-score-grid strong {
    color: #ffffff;
    overflow-wrap: anywhere;
}

.replay-score-grid b {
    color: #ffffff;
    font-size: clamp(38px, 6vw, 68px);
    line-height: 1.2;
    font-variant-numeric: tabular-nums;
}

.replay-outs {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    margin-top: 20px;
    font-size: 12px;
}

.replay-out {
    display: inline-block;
    width: 12px;
    height: 12px;
    background: #6480a6;
    border-radius: 50%;
}

.replay-out.active {
    background: #e14654;
}

.replay-current-play {
    padding: 18px;
    margin: 18px 0;
    border: 1px solid #dce6f4;
    background: #f4f7fc;
    border-radius: 10px;
}

.replay-current-play h3 {
    color: #081f43;
    margin: 8px 0;
}

.replay-current-play p {
    margin: 6px 0;
    color: #294767;
}

.replay-current-play .replay-scoring {
    color: #b92437;
    font-weight: 700;
}

.replay-progress-label {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin: 15px 0;
    font-weight: 600;
    color: #081f43;
}

.replay-progress-label input {
    width: 100%;
    accent-color: #114b91;
}

.replay-controls,
.replay-speed {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
    margin: 16px 0;
}

.replay-speed > span {
    font-weight: 600;
    color: #081f43;
}

.replay-speed .analytics-tab.active {
    background: #114b91;
    color: #ffffff;
}

.replay-timeline {
    margin-top: 20px;
}

.schedule-loaded-summary {
    border-left: 4px solid #114b91;
    padding: 16px;
    border-radius: 6px;
    background: #f4f7fc;
    color: #081f43;
    margin-bottom: 20px;
}

.schedule-loaded-summary p {
    margin: 6px 0;
}

.schedule-loaded-summary small {
    color: #63748b;
}

@media (max-width: 540px) {
    .personal-replay-board {
        padding: 15px;
    }

    .replay-score-grid {
        gap: 10px;
    }

    .replay-controls button {
        flex: 1 1 40%;
    }
}
"""

save(file, s)


# ============================================================
# 8. Regression tests
# ============================================================

file = "speed/api/test/historical-replay.test.js"

if (ROOT / file).exists():
    raise RuntimeError(
        "Historical replay tests already exist"
    )

save(file, r"""
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    buildHistoricalReplay
} from '../src/historical-replay.js';

import {
    FeedStore
} from '../src/store.js';

import {
    createUpdate
} from '../src/contract.js';

const game = {
    game_id: 'TEST202511010',
    game_date: '2025-11-01',
    season: 2025,
    away_team_code: 'LAN',
    home_team_code: 'TOR',
    away_team_name: 'Away',
    home_team_name: 'Home',
    away_runs: 1,
    home_runs: 2,
    completed_result: true
};

function play(ordinal, half, away, home, runs) {
    return {
        game_id: game.game_id,
        play_ordinal: ordinal,
        inning: 1,
        half_inning: half,
        away_score_before: away,
        home_score_before: home,
        runs_on_play: runs,
        source_event: 'S8',
        outs_after: 0
    };
}

test('historical replay reconstructs recorded scores', () => {
    const result = buildHistoricalReplay(
        game,
        [
            play(1, 'top', 0, 0, 1),
            play(2, 'bottom', 1, 0, 2)
        ]
    );

    assert.equal(result.playCount, 2);
    assert.equal(result.frames[0].awayScore, 1);
    assert.equal(result.frames[0].homeScore, 0);

    assert.equal(result.frames[1].awayScore, 1);
    assert.equal(result.frames[1].homeScore, 2);

    assert.equal(result.finalScoreMatches, true);
    assert.equal(result.sequenceVerified, true);
});

test('missing scores are not converted into zero', () => {
    const result = buildHistoricalReplay(
        game,
        [
            play(1, 'top', null, 0, 1)
        ]
    );

    assert.equal(result.ready, false);
    assert.equal(result.sequenceVerified, false);
});

test('score discontinuity produces partial replay', () => {
    const result = buildHistoricalReplay(
        game,
        [
            play(1, 'top', 0, 0, 1),
            play(2, 'bottom', 5, 0, 2)
        ]
    );

    assert.equal(result.playCount, 1);
    assert.equal(result.sequenceVerified, false);
    assert.match(result.warning, /discontinuous/);
});

test('play sequence gaps are detected', () => {
    const result = buildHistoricalReplay(
        game,
        [
            play(1, 'top', 0, 0, 1),
            play(3, 'bottom', 1, 0, 2)
        ]
    );

    assert.equal(result.playCount, 1);
    assert.equal(result.sequenceVerified, false);
    assert.match(result.warning, /gap/);
});

test('truncated records are not marked verified', () => {
    const result = buildHistoricalReplay(
        game,
        [
            play(1, 'top', 0, 0, 1),
            play(2, 'bottom', 1, 0, 2)
        ],
        {
            possiblyTruncated: true
        }
    );

    assert.equal(result.finalScoreMatches, true);
    assert.equal(result.sequenceVerified, false);
});

test('initial schedule does not flood activity notifications', () => {
    const store = new FeedStore();

    const initial = createUpdate({
        kind: 'event',
        source: 'ticketmaster',
        entityId: 'ticketmaster:game1',
        data: {
            eventId: 'game1',
            name: 'Yankees vs. White Sox',
            localDate: '2099-06-15',
            status: 'onsale'
        }
    });

    initial.initialObservation = true;

    store.ingest(initial);

    assert.equal(
        store.snapshot().events.length,
        1
    );

    assert.equal(
        store.activity.length,
        0
    );

    store.ingest(createUpdate({
        kind: 'event',
        source: 'ticketmaster',
        entityId: 'ticketmaster:game1',
        data: {
            ...initial.data,
            status: 'postponed'
        }
    }));

    assert.equal(
        store.snapshot().events.length,
        0
    );

    assert.equal(
        store.activity.at(-1).title,
        'Game postponed'
    );
});
""")


# ============================================================
# Apply validated modifications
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
print("Historical replay update completed.")
