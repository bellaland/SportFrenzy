from pathlib import Path

ROOT = Path.cwd()
changes = {}

def read(relative):
    p = ROOT / relative
    if not p.is_file():
        raise RuntimeError(f"Missing required file: {relative}")
    return changes.get(relative, p.read_text())

def save(relative, content):
    changes[relative] = content

def replace_once(content, old, new, label):
    if content.count(old) != 1:
        raise RuntimeError(
            f"Cannot safely update {label}: "
            f"expected one matching source section"
        )
    return content.replace(old, new, 1)

def replace_section(content, start, end, new):
    if content.count(start) != 1:
        raise RuntimeError(f"Cannot identify section: {start}")

    a = content.index(start)
    b = content.index(end, a + len(start))

    return content[:a] + new + "\n" + content[b:]


# ============================================================
# 1. Historical game search and pagination
# ============================================================

file = "speed/api/src/catalog.js"
s = read(file)

game_search = r"""
// Historical Game Explorer search index.
// Reuse the existing catalog cache and sort once per data revision.

let gameSearchSource = null;
let gameSearchRows = [];

function gameSearchIndex() {
    const rows = load('games');

    if (!rows) return null;

    if (gameSearchSource !== rows) {
        gameSearchRows = [...rows].sort((a, b) =>
            String(b.game_date || '').localeCompare(
                String(a.game_date || '')
            ) ||
            String(a.game_id || '').localeCompare(
                String(b.game_id || '')
            )
        );

        gameSearchSource = rows;
    }

    return gameSearchRows;
}

function gameSearchError(message) {
    const error = new Error(message);
    error.status = 400;
    return error;
}

function validGameDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return false;
    }

    const parsed = new Date(`${value}T00:00:00Z`);

    return Number.isFinite(parsed.getTime()) &&
        parsed.toISOString().slice(0, 10) === value;
}

function searchWords(value) {
    return String(value ?? '')
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
}

function textMatches(value, query) {
    const terms = searchWords(query);

    if (!terms.length) return true;

    const haystack = searchWords(value).join(' ');

    return terms.every(term => haystack.includes(term));
}

function teamMatches(row, side, query) {
    if (!query) return true;

    const name = row[`${side}_team_name`];
    const code = row[`${side}_team_code`];

    return textMatches(`${name || ''} ${code || ''}`, query);
}

function matchesOpponents(row, team, opponent) {
    return (
        teamMatches(row, 'home', team) &&
        teamMatches(row, 'away', opponent)
    ) || (
        teamMatches(row, 'away', team) &&
        teamMatches(row, 'home', opponent)
    );
}

export function historicalGameSummary(gameId) {
    const rows = load('games');

    return rows?.find(
        row => row.game_id === gameId
    ) || null;
}

export function searchHistoricalGames({
    q = '',
    team = '',
    opponent = '',
    date = '',
    season = '',
    page = 1,
    limit = 24
} = {}) {
    for (const value of [q, team, opponent]) {
        if (String(value).length > 100) {
            throw gameSearchError('Search text is too long');
        }
    }

    if (date && !validGameDate(date)) {
        throw gameSearchError('Invalid game date');
    }

    if (season && !/^\d{4}$/.test(String(season))) {
        throw gameSearchError('Invalid season');
    }

    if (date && season &&
        date.slice(0, 4) !== String(season)) {
        throw gameSearchError(
            'Game date does not match selected season'
        );
    }

    const requestedPage = Number(page);
    const requestedLimit = Number(limit);

    if (!Number.isSafeInteger(requestedPage) ||
        requestedPage < 1) {
        throw gameSearchError('Invalid page');
    }

    if (!Number.isSafeInteger(requestedLimit) ||
        requestedLimit < 1 ||
        requestedLimit > 50) {
        throw gameSearchError('Invalid page size');
    }

    const rows = gameSearchIndex();

    if (rows === null) {
        return {
            ready: false,
            data: [],
            total: 0,
            page: 1,
            limit: requestedLimit,
            totalPages: 0
        };
    }

    const take = requestedLimit;
    const offset = (requestedPage - 1) * take;

    if (!Number.isSafeInteger(offset)) {
        throw gameSearchError('Invalid page offset');
    }

    let total = 0;
    const results = [];

    // Count all matches, but retain only the requested page.
    for (const row of rows) {
        if (date && row.game_date !== date) continue;

        if (season &&
            String(row.season) !== String(season)) continue;

        if (!matchesOpponents(row, team, opponent)) continue;

        const searchable = [
            row.game_id,
            row.home_team_name,
            row.away_team_name,
            row.home_team_code,
            row.away_team_code
        ].filter(Boolean).join(' ');

        if (q && !textMatches(searchable, q)) continue;

        if (total >= offset &&
            results.length < take) {
            results.push(row);
        }

        total++;
    }

    return {
        ready: true,
        data: results,
        total,
        page: requestedPage,
        limit: take,
        totalPages: Math.ceil(total / take),
        hasPrevious: requestedPage > 1,
        hasNext: offset + take < total
    };
}

"""

s = replace_once(
    s,
    "export function knownHistoricalGame(gameId) {",
    game_search +
    "\nexport function knownHistoricalGame(gameId) {",
    "historical game search index"
)

save(file, s)


# ============================================================
# 2. Improve existing HBase play retrieval
# ============================================================

file = "speed/api/src/hbase.js"
s = read(file)

s = replace_once(
    s,
    "const count = Math.min(100, Math.max(1, Number(limit) || 30));",
    """const maximum = view === 'game_plays' ? 1000 : 100;
    const count = Math.min(
        maximum,
        Math.max(1, Math.floor(Number(limit) || 30))
    );""",
    "historical play retrieval limit"
)

s = replace_once(
    s,
    """    return historicalPrefix('game_plays', `${salt}|${gameId}|`, Math.min(limit, 100));""",
    """    const rows = await historicalPrefix(
        'game_plays',
        `${salt}|${gameId}|`,
        Math.min(limit, 1000)
    );

    return rows.sort((a, b) =>
        Number(a.play_ordinal ?? 0) -
        Number(b.play_ordinal ?? 0)
    );""",
    "ordered game plays"
)

save(file, s)


# ============================================================
# 3. Extend existing API routes
# ============================================================

file = "speed/api/src/app.js"
s = read(file)

s = replace_once(
    s,
    "knownHistoricalGame, playerDisplayName } from './catalog.js';",
    """knownHistoricalGame, playerDisplayName,
    searchHistoricalGames, historicalGameSummary
} from './catalog.js';""",
    "game explorer imports"
)

search_route = """
            // Paginated historical game searches.
            // The existing generic search endpoint remains intact
            // for backwards compatibility.
            if (
                req.method === 'GET' &&
                path === '/api/history/game-search'
            ) {
                const filters = {
                    q: base.searchParams.get('q') || '',
                    team: base.searchParams.get('team') || '',
                    opponent: base.searchParams.get('opponent') || '',
                    date: base.searchParams.get('date') || '',
                    season: base.searchParams.get('season') || '',
                    page: base.searchParams.get('page') || '1',
                    limit: base.searchParams.get('limit') || '24'
                };

                return send(200, searchHistoricalGames(filters));
            }

"""

s = replace_once(
    s,
    """            if (req.method === 'GET' && path === '/api/history/search') {""",
    search_route +
    """            if (req.method === 'GET' && path === '/api/history/search') {""",
    "paginated game search route"
)

old_plays = """                const gameId = decodeURIComponent(playRoute[1]);
                return send(200, { gameId, data: await historicalPlays(gameId, Number(base.searchParams.get('limit') || 60)) });"""

new_plays = """                const gameId = decodeURIComponent(playRoute[1]);
                const limit = Number(
                    base.searchParams.get('limit') || 60
                );

                if (
                    !Number.isSafeInteger(limit) ||
                    limit < 1 ||
                    limit > 1000
                ) {
                    return send(400, {
                        error: 'Invalid play-by-play limit'
                    });
                }

                const plays = await historicalPlays(gameId, limit);

                return send(200, {
                    gameId,
                    data: plays,
                    count: plays.length,
                    possiblyTruncated: plays.length >= limit
                });"""

s = replace_once(
    s,
    old_plays,
    new_plays,
    "play-by-play API"
)

old_detail = """                const game = await historicalGame(id);
                return game ? send(200, { data: game }) : send(404, { error: 'Game not found' });"""

new_detail = """                try {
                    const game = await historicalGame(id);

                    if (game) {
                        return send(200, {
                            data: game,
                            detailed: true
                        });
                    }

                    const summary = historicalGameSummary(id);

                    if (summary) {
                        return send(200, {
                            data: summary,
                            detailed: false
                        });
                    }

                    return send(404, {
                        error: 'Game not found'
                    });

                } catch (error) {
                    if (![502, 503].includes(error.status)) {
                        throw error;
                    }

                    const summary = historicalGameSummary(id);

                    if (!summary) throw error;

                    return send(200, {
                        data: summary,
                        detailed: false
                    });
                }"""

s = replace_once(
    s,
    old_detail,
    new_detail,
    "game detail resilience"
)

save(file, s)


# ============================================================
# 4. React game winner and detailed game results
# ============================================================

file = "speed/client/src/main.jsx"
s = read(file)

winner_function = """
function recordedGameWinner(record) {
    const d = record?.data || record || {};

    const homeScore = d.home_runs ?? d.homeScore;
    const awayScore = d.away_runs ?? d.awayScore;

    if (
        d.completed_result === false ||
        d.completed === false ||
        homeScore == null ||
        awayScore == null ||
        homeScore === '' ||
        awayScore === '' ||
        !Number.isFinite(Number(homeScore)) ||
        !Number.isFinite(Number(awayScore))
    ) {
        return null;
    }

    if (Number(homeScore) === Number(awayScore)) {
        return { label: 'Tie', side: null };
    }

    if (Number(homeScore) > Number(awayScore)) {
        return {
            side: 'home',
            label: d.home_team_name ||
                d.homeTeam ||
                d.home_team_code ||
                'Home team'
        };
    }

    return {
        side: 'away',
        label: d.away_team_name ||
            d.awayTeam ||
            d.away_team_code ||
            'Away team'
    };
}

"""

s = replace_once(
    s,
    "function RecordModal(",
    winner_function + "function RecordModal(",
    "game winner helper"
)

s = replace_once(
    s,
    """    const game = ['game','provider','replay'].includes(kind);""",
    """    const game = ['game','provider','replay'].includes(kind);
    const winner = kind === 'game'
        ? recordedGameWinner(d)
        : null;""",
    "game detail winner"
)

s = replace_once(
    s,
    """        ['Date', d.game_date || d.startAt], ['Season', d.season],""",
    """        ['Date', d.game_date || d.startAt],
        ['Season', d.season],
        ['Winner', winner?.label],""",
    "winner field"
)

# Improve historical result wording without presenting
# missing completion flags as a scheduled game.

s = replace_once(
    s,
    """['Result', d.completed_result || d.completed ? 'Final' : d.status || 'Scheduled'],""",
    """['Result', kind === 'game' && winner
            ? 'Final'
            : d.completed_result || d.completed
                ? 'Final'
                : d.statusText || d.status || 'Result unavailable'],""",
    "historical result status"
)


# ============================================================
# 5. Improve play-by-play presentation
# ============================================================

play_component = r"""
function GamePlayList({ plays, possiblyTruncated = false }) {
    const [inning, setInning] = useState('');
    const [visible, setVisible] = useState(30);

    const ordered = [...plays].sort((a, b) =>
        Number(a.play_ordinal ?? 0) -
        Number(b.play_ordinal ?? 0)
    );

    const innings = [...new Set(
        ordered.map(play => play.inning)
            .filter(value => value != null)
    )].sort((a, b) => Number(a) - Number(b));

    const filtered = inning
        ? ordered.filter(
            play => String(play.inning) === inning
        )
        : ordered;

    return <section className="game-plays">
        <h3>Play-by-play</h3>

        <div className="play-controls">
            <label>
                Inning
                <select
                    value={inning}
                    onChange={e => {
                        setInning(e.target.value);
                        setVisible(30);
                    }}
                >
                    <option value="">All innings</option>

                    {innings.map(value =>
                        <option key={value} value={value}>
                            Inning {value}
                        </option>
                    )}
                </select>
            </label>

            <p className="muted">
                {fmt(filtered.length)} recorded plays
            </p>
        </div>

        <div className="play-list">
            {filtered.slice(0, visible).map((play, i) =>
                <div
                    className="play-row"
                    key={`${play.play_ordinal ?? i}-${i}`}
                >
                    <strong>
                        #{play.play_ordinal ?? i + 1}
                    </strong>

                    <span>
                        Inning {play.inning ?? '—'}
                        {' '}
                        {play.half_inning || ''}
                    </span>

                    <span>
                        {play.description ||
                            play.source_event ||
                            'Recorded play'}
                    </span>
                </div>
            )}
        </div>

        {visible < filtered.length &&
            <button
                type="button"
                className="secondary-button"
                onClick={() =>
                    setVisible(value => value + 30)
                }
            >
                Show more plays
            </button>
        }

        {possiblyTruncated &&
            <p className="muted">
                Showing the available portion of this game's
                play-by-play.
            </p>
        }
    </section>;
}

"""

s = replace_once(
    s,
    "function RecordModal(",
    play_component + "function RecordModal(",
    "play-by-play component"
)

s = replace_once(
    s,
    """plays = [], loading = false, error = '', onClose""",
    """plays = [], loading = false, error = '',
    playsUnavailable = false, possiblyTruncated = false, onClose""",
    "game detail play status"
)

old_play_display = """            {plays.length > 0 && <><h3>Play-by-play</h3><div className="play-list">{plays.map((play,i) =>
                <div className="play-row" key={`${play.play_ordinal || i}-${i}`}><strong>#{play.play_ordinal ?? i+1}</strong>
                    <span>Inning {play.inning ?? '—'} {play.half_inning || ''}</span><span>{play.source_event || play.description || 'Play event'}</span></div>)}</div></>}"""

new_play_display = """            {plays.length > 0 &&
                <GamePlayList
                    key={d.game_id || title}
                    plays={plays}
                    possiblyTruncated={possiblyTruncated}
                />
            }

            {kind === 'game' && !loading && !plays.length &&
                <Notice>
                    {playsUnavailable
                        ? 'Play-by-play is temporarily unavailable.'
                        : 'No additional play-by-play records are displayed.'}
                </Notice>
            }"""

s = replace_once(
    s,
    old_play_display,
    new_play_display,
    "play-by-play display"
)


# ============================================================
# 6. Dedicated historical Game Explorer
# ============================================================

game_explorer = r"""
function GameSearchCard({ game, onOpen }) {
    const winner = recordedGameWinner(game);

    const away = nameOr(
        game.away_team_name,
        game.away_team_code
    );

    const home = nameOr(
        game.home_team_name,
        game.home_team_code
    );

    return <article className="game-search-card">
        <div className="card-top">
            <span className="eyebrow">
                {formatGameDate(game.game_date)}
            </span>

            <Badge>
                {winner ? 'FINAL' : 'GAME RECORD'}
            </Badge>
        </div>

        <div className="game-search-score">
            <div className={
                winner?.side === 'away'
                    ? 'game-side game-winner'
                    : 'game-side'
            }>
                <small>AWAY</small>
                <strong>{away}</strong>

                <b>{game.away_runs ?? '—'}</b>

                {winner?.side === 'away' &&
                    <small className="winner-label">
                        Winner
                    </small>
                }
            </div>

            <span className="game-score-divider">:</span>

            <div className={
                winner?.side === 'home'
                    ? 'game-side game-winner'
                    : 'game-side'
            }>
                <small>HOME</small>
                <strong>{home}</strong>

                <b>{game.home_runs ?? '—'}</b>

                {winner?.side === 'home' &&
                    <small className="winner-label">
                        Winner
                    </small>
                }
            </div>
        </div>

        <div className="card-bottom">
            <span>
                {game.attendance == null
                    ? 'Attendance unavailable'
                    : `${fmt(game.attendance)} fans`}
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

function GameExplorer() {
    const [overview, getOverview] = useRequest();

    const [filters, setFilters] = useState({
        team: '',
        opponent: '',
        season: '',
        date: '',
        q: ''
    });

    const [request, setRequest] = useState({
        filters: {
            team: '',
            opponent: '',
            season: '',
            date: '',
            q: ''
        },
        page: 1
    });

    const [results, setResults] = useState({
        loading: true,
        data: null,
        error: ''
    });

    const [selected, setSelected] = useState(null);
    const pageSize = 24;

    useEffect(() => {
        void getOverview('/api/overview');
    }, []);

    const seasons = [
        ...(overview.data?.data?.seasons || [])
    ].sort((a, b) =>
        Number(b.season) - Number(a.season)
    );

    useEffect(() => {
        let active = true;
        const controller = new AbortController();

        const params = new URLSearchParams({
            page: String(request.page),
            limit: String(pageSize)
        });

        for (const [key, value] of
            Object.entries(request.filters)) {
            if (String(value).trim()) {
                params.set(key, String(value).trim());
            }
        }

        setResults({
            loading: true,
            data: null,
            error: ''
        });

        async function search() {
            try {
                const response = await fetchJson(
                    `/api/history/game-search?${params}`,
                    { signal: controller.signal }
                );

                if (!active) return;

                setResults({
                    loading: false,
                    data: response,
                    error: ''
                });

            } catch (error) {
                if (!active) return;

                setResults({
                    loading: false,
                    data: null,
                    error: error.message
                });
            }
        }

        void search();

        return () => {
            active = false;
            controller.abort();
        };

    }, [request]);

    function updateFilter(name, value) {
        setFilters(previous => ({
            ...previous,
            [name]: value
        }));
    }

    function submit(event) {
        event.preventDefault();

        setSelected(null);

        setRequest({
            filters: { ...filters },
            page: 1
        });
    }

    function resetFilters() {
        const empty = {
            team: '',
            opponent: '',
            season: '',
            date: '',
            q: ''
        };

        setFilters(empty);
        setSelected(null);
        setRequest({
            filters: empty,
            page: 1
        });
    }

    function navigatePage(page) {
        if (page < 1) return;

        setRequest(previous => ({
            ...previous,
            page
        }));
    }

    function openGame(record) {
        setSelected({
            record,
            loading: true,
            plays: [],
            error: '',
            playsUnavailable: false,
            possiblyTruncated: false
        });
    }

    const selectedId = selected?.record?.game_id;

    useEffect(() => {
        if (!selectedId) return;

        let active = true;
        const controller = new AbortController();
        const id = encodeURIComponent(selectedId);

        async function loadDetails() {
            const [detail, playResult] =
                await Promise.allSettled([
                    fetchJson(
                        `/api/history/games/${id}`,
                        { signal: controller.signal }
                    ),
                    fetchJson(
                        `/api/history/games/${id}/plays?limit=1000`,
                        { signal: controller.signal }
                    )
                ]);

            if (!active) return;

            setSelected(previous => {
                if (
                    !previous ||
                    previous.record?.game_id !== selectedId
                ) {
                    return previous;
                }

                const detailUnavailable =
                    detail.status !== 'fulfilled' ||
                    detail.value.detailed === false;

                return {
                    ...previous,

                    record: detail.status === 'fulfilled'
                        ? {
                            ...previous.record,
                            ...detail.value.data
                        }
                        : previous.record,

                    plays: playResult.status === 'fulfilled'
                        ? playResult.value.data || []
                        : [],

                    loading: false,

                    error: detailUnavailable
                        ? 'Additional game details unavailable'
                        : '',

                    playsUnavailable:
                        playResult.status !== 'fulfilled',

                    possiblyTruncated:
                        playResult.status === 'fulfilled' &&
                        playResult.value.possiblyTruncated === true
                };
            });
        }

        void loadDetails();

        return () => {
            active = false;
            controller.abort();
        };

    }, [selectedId]);

    const response = results.data;
    const games = response?.data || [];

    const dateSeasonConflict =
        filters.date &&
        filters.season &&
        filters.date.slice(0, 4) !== filters.season;

    return <>
        <Heading
            kicker="MLB HISTORY"
            title="Game Explorer"
            desc="Discover historical matchups, final scores,
                attendance and game details."
        />

        <Panel title="Find an MLB game">
            <form className="form-grid" onSubmit={submit}>
                <label>
                    Team
                    <input
                        value={filters.team}
                        maxLength={100}
                        onChange={e =>
                            updateFilter('team', e.target.value)
                        }
                        placeholder="New York Yankees"
                    />
                </label>

                <label>
                    Opponent
                    <input
                        value={filters.opponent}
                        maxLength={100}
                        onChange={e =>
                            updateFilter('opponent', e.target.value)
                        }
                        placeholder="Chicago White Sox"
                    />
                </label>

                <label>
                    Season
                    <select
                        value={filters.season}
                        onChange={e =>
                            updateFilter('season', e.target.value)
                        }
                    >
                        <option value="">All seasons</option>

                        {seasons.map(row =>
                            <option
                                key={row.season}
                                value={String(row.season)}
                            >
                                {row.season}
                            </option>
                        )}
                    </select>
                </label>

                <label>
                    Game date
                    <input
                        type="date"
                        value={filters.date}
                        min={filters.season
                            ? `${filters.season}-01-01`
                            : undefined}
                        max={filters.season
                            ? `${filters.season}-12-31`
                            : undefined}
                        onChange={e =>
                            updateFilter('date', e.target.value)
                        }
                    />
                </label>

                <label className="wide">
                    Game ID or additional keyword
                    <input
                        value={filters.q}
                        maxLength={100}
                        onChange={e =>
                            updateFilter('q', e.target.value)
                        }
                        placeholder="Optional"
                    />
                </label>

                {dateSeasonConflict &&
                    <Notice tone="warn">
                        Choose a date within the selected season.
                    </Notice>
                }

                <div className="wide game-filter-actions">
                    <button
                        type="submit"
                        disabled={Boolean(dateSeasonConflict)}
                    >
                        Search games
                    </button>

                    <button
                        type="button"
                        className="secondary-button"
                        onClick={resetFilters}
                    >
                        Clear filters
                    </button>
                </div>
            </form>
        </Panel>

        <Panel
            title="Game results"
            action={
                response?.ready !== false &&
                response?.total != null
                    ? <Badge>
                        {fmt(response.total)} games
                    </Badge>
                    : null
            }
        >
            {results.loading
                ? <Notice>Searching MLB games…</Notice>
                : results.error
                    ? <Notice tone="warn">
                        Game search is temporarily unavailable.
                        Check your filters and try again.
                    </Notice>
                    : response?.ready === false
                        ? <Notice tone="warn">
                            Historical game records are unavailable.
                        </Notice>
                        : games.length
                            ? <>
                                <div className="game-search-grid">
                                    {games.map(game =>
                                        <GameSearchCard
                                            key={game.game_id}
                                            game={game}
                                            onOpen={openGame}
                                        />
                                    )}
                                </div>

                                <div className="game-pagination">
                                    <button
                                        type="button"
                                        className="secondary-button"
                                        disabled={!response.hasPrevious}
                                        onClick={() =>
                                            navigatePage(
                                                response.page - 1
                                            )
                                        }
                                    >
                                        Previous
                                    </button>

                                    <span>
                                        Page {response.page} of
                                        {' '}
                                        {response.totalPages}
                                    </span>

                                    <button
                                        type="button"
                                        className="secondary-button"
                                        disabled={!response.hasNext}
                                        onClick={() =>
                                            navigatePage(
                                                response.page + 1
                                            )
                                        }
                                    >
                                        Next
                                    </button>
                                </div>
                            </>
                            : <Notice>
                                No matching games.
                                Try another team, opponent,
                                season or date.
                            </Notice>
            }
        </Panel>

        {selected &&
            <RecordModal
                key={selectedId}
                record={selected.record}
                kind="game"
                title={`${nameOr(
                    selected.record.away_team_name,
                    selected.record.away_team_code
                )} vs ${nameOr(
                    selected.record.home_team_name,
                    selected.record.home_team_code
                )}`}
                status="Historical MLB game"
                plays={selected.plays}
                loading={selected.loading}
                error={selected.error}
                playsUnavailable={selected.playsUnavailable}
                possiblyTruncated={selected.possiblyTruncated}
                onClose={() => setSelected(null)}
            />
        }
    </>;
}

"""

# Keep the original Explorer component for the
# Teams & Players page and its existing profile functionality.

s = replace_once(
    s,
    "function Explorer(",
    game_explorer + "function Explorer(",
    "dedicated Game Explorer"
)

s = replace_once(
    s,
    "{route === '/games' && <Explorer/>}",
    "{route === '/games' && <GameExplorer/>}",
    "Game Explorer navigation"
)

save(file, s)


# ============================================================
# 7. Existing MLB theme: additional responsive game styles
# ============================================================

file = "speed/client/src/style.css"
s = read(file)

if "/* SportFrenzy Game Explorer */" in s:
    raise RuntimeError("Game Explorer styles already installed")

s += """

/* SportFrenzy Game Explorer */

.game-filter-actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 12px;
}

.game-search-grid {
    display: grid;
    grid-template-columns:
        repeat(auto-fit, minmax(min(100%, 310px), 1fr));
    gap: 16px;
}

.game-search-card {
    padding: 18px;
    border: 1px solid #dce6f4;
    border-radius: 12px;
    background: #ffffff;
    box-shadow: 0 3px 14px rgba(8, 31, 67, .05);
}

.game-search-score {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
    gap: 12px;
    align-items: center;
    text-align: center;
    padding: 20px 0;
}

.game-side {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: flex-start;
    gap: 6px;
}

.game-side > strong {
    min-height: 44px;
    overflow-wrap: anywhere;
    color: #081f43;
}

.game-side > small {
    font-size: 11px;
    color: #63748b;
}

.game-side > b {
    font-size: 34px;
    line-height: 1.2;
    color: #081f43;
}

.game-winner > b {
    color: #114b91;
}

.game-side > .winner-label {
    color: #b92437;
    font-weight: 700;
}

.game-score-divider {
    color: #8e9bae;
    font-size: 24px;
}

.game-search-card .card-bottom {
    border-top: 1px solid #e4eaf3;
    padding-top: 12px;
    gap: 10px;
    flex-wrap: wrap;
}

.game-pagination {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 16px;
    margin-top: 22px;
    color: #081f43;
}

.game-pagination button:disabled {
    opacity: .45;
    cursor: not-allowed;
}

.play-controls {
    display: flex;
    justify-content: space-between;
    align-items: end;
    flex-wrap: wrap;
    gap: 12px;
    margin: 12px 0;
}

.play-controls label {
    display: flex;
    flex-direction: column;
    gap: 7px;
}

.play-controls select {
    padding: 10px;
    border: 1px solid #c7d7eb;
    border-radius: 8px;
    background: #ffffff;
    color: #081f43;
}

.game-plays > button {
    margin-top: 14px;
}

@media (max-width: 540px) {
    .game-search-grid {
        grid-template-columns: 1fr;
    }

    .game-search-score {
        gap: 8px;
    }

    .game-side > b {
        font-size: 28px;
    }

    .game-pagination {
        gap: 8px;
    }
}
"""

save(file, s)


# ============================================================
# 8. Game Explorer regression tests
# ============================================================

file = "speed/api/test/game-explorer.test.js"

if (ROOT / file).exists():
    raise RuntimeError("Game Explorer tests already exist")

save(file, r"""
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    searchHistoricalGames,
    historicalGameSummary
} from '../src/catalog.js';

import { createApp } from '../src/app.js';

const records = [
    {
        game_id: 'NYA202507040',
        game_date: '2025-07-04',
        season: 2025,
        home_team_name: 'New York Yankees',
        home_team_code: 'NYA',
        away_team_name: 'Chicago White Sox',
        away_team_code: 'CHA',
        home_runs: 5,
        away_runs: 3,
        attendance: 42000
    },
    {
        game_id: 'CHA202507050',
        game_date: '2025-07-05',
        season: 2025,
        home_team_name: 'Chicago White Sox',
        home_team_code: 'CHA',
        away_team_name: 'New York Yankees',
        away_team_code: 'NYA',
        home_runs: 4,
        away_runs: 2,
        attendance: 30000
    },
    {
        game_id: 'NYA202407040',
        game_date: '2024-07-04',
        season: 2024,
        home_team_name: 'New York Yankees',
        away_team_name: 'Chicago White Sox'
    },
    {
        game_id: 'BOS202507040',
        game_date: '2025-07-04',
        season: 2025,
        home_team_name: 'Boston Red Sox',
        away_team_name: 'New York Yankees'
    }
];

async function withCatalog(run) {
    const dir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'sf-game-explorer-')
    );

    const original = process.env.HISTORY_CATALOG_DIR;
    process.env.HISTORY_CATALOG_DIR = dir;

    try {
        fs.writeFileSync(
            path.join(dir, 'games.ndjson'),
            records.map(row => JSON.stringify(row))
                .join('\n') + '\n'
        );

        await run();

    } finally {
        fs.rmSync(dir, {
            recursive: true,
            force: true
        });

        if (original === undefined) {
            delete process.env.HISTORY_CATALOG_DIR;
        } else {
            process.env.HISTORY_CATALOG_DIR = original;
        }
    }
}

test('matchup search supports both home and away order', async () => {
    await withCatalog(() => {
        const result = searchHistoricalGames({
            team: 'Yankees',
            opponent: 'White Sox',
            season: '2025'
        });

        assert.equal(result.total, 2);

        assert.deepEqual(
            result.data.map(row => row.game_id),
            ['CHA202507050', 'NYA202507040']
        );
    });
});

test('game date and season filters work together', async () => {
    await withCatalog(() => {
        const result = searchHistoricalGames({
            team: 'Yankees',
            date: '2025-07-04',
            season: '2025'
        });

        assert.equal(result.total, 2);
        assert.equal(
            result.data.every(
                row => row.game_date === '2025-07-04'
            ),
            true
        );
    });
});

test('pagination preserves the total matching game count', async () => {
    await withCatalog(() => {
        const first = searchHistoricalGames({
            team: 'Yankees',
            page: 1,
            limit: 2
        });

        const second = searchHistoricalGames({
            team: 'Yankees',
            page: 2,
            limit: 2
        });

        assert.equal(first.total, 4);
        assert.equal(first.totalPages, 2);
        assert.equal(first.hasNext, true);
        assert.equal(second.hasNext, false);
        assert.equal(second.hasPrevious, true);

        const ids = [
            ...first.data,
            ...second.data
        ].map(row => row.game_id);

        assert.equal(new Set(ids).size, 4);
    });
});

test('game searches reject invalid dates and pagination', () => {
    assert.throws(
        () => searchHistoricalGames({
            date: '2025-02-30'
        }),
        /Invalid game date/
    );

    assert.throws(
        () => searchHistoricalGames({
            date: '2025-07-04',
            season: '2024'
        }),
        /does not match/
    );

    assert.throws(
        () => searchHistoricalGames({ page: -1 }),
        /Invalid page/
    );

    assert.throws(
        () => searchHistoricalGames({ limit: 10000 }),
        /Invalid page size/
    );
});

test('game summary lookup uses exact game identifiers', async () => {
    await withCatalog(() => {
        assert.equal(
            historicalGameSummary('NYA202507040').home_runs,
            5
        );

        assert.equal(
            historicalGameSummary('missing-game'),
            null
        );
    });
});

test('paginated game search is available through the HTTP API', async () => {
    await withCatalog(async () => {
        const { server } = createApp();

        await new Promise(resolve =>
            server.listen(0, '127.0.0.1', resolve)
        );

        const base =
            `http://127.0.0.1:${server.address().port}`;

        try {
            const response = await fetch(
                base +
                '/api/history/game-search' +
                '?team=Yankees&opponent=White%20Sox' +
                '&season=2025&page=1&limit=1'
            );

            assert.equal(response.status, 200);

            const result = await response.json();

            assert.equal(result.total, 2);
            assert.equal(result.data.length, 1);
            assert.equal(result.totalPages, 2);

        } finally {
            server.closeAllConnections?.();

            await new Promise(resolve =>
                server.close(resolve)
            );
        }
    });
});

test('game details preserve catalog summary during gateway outage', async () => {
    await withCatalog(async () => {
        const original = process.env.HBASE_REST_URL;

        process.env.HBASE_REST_URL =
            'http://127.0.0.1:1';

        const { server } = createApp();

        await new Promise(resolve =>
            server.listen(0, '127.0.0.1', resolve)
        );

        const base =
            `http://127.0.0.1:${server.address().port}`;

        try {
            const response = await fetch(
                base +
                '/api/history/games/NYA202507040'
            );

            assert.equal(response.status, 200);

            const result = await response.json();

            assert.equal(result.detailed, false);
            assert.equal(result.data.home_runs, 5);
            assert.equal(result.data.attendance, 42000);

        } finally {
            server.closeAllConnections?.();

            await new Promise(resolve =>
                server.close(resolve)
            );

            if (original === undefined) {
                delete process.env.HBASE_REST_URL;
            } else {
                process.env.HBASE_REST_URL = original;
            }
        }
    });
});
""")


# ============================================================
# Apply all modifications after validation
# ============================================================

for relative, content in changes.items():
    target = ROOT / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content)

    print(f"Updated: {relative}")

print()
print("Game Explorer update completed.")
print("Review git diff and run regression tests.")
