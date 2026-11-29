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
# 1. Historical catalog and canonical team identities
# ============================================================

file = "speed/api/src/catalog.js"
s = read(file)

s = replace_once(
    s,
    "const saved = cache.get(type);",
    "const saved = cache.get(file);",
    "catalog cache lookup"
)

s = replace_once(
    s,
    "cache.set(type, { mtimeMs: stat.mtimeMs, size: stat.size, rows });",
    "cache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, rows });",
    "catalog cache storage"
)

s = replace_once(
    s,
    "export function overviewCatalog() { return readJson('overview.json'); }",
    """export function overviewCatalog() {
    const overview = readJson('overview.json');

    if (!overview) return null;

    const teamCountSeason = overview.lastSeason ?? null;
    const teams = canonicalTeams(teamCountSeason);

    return {
        ...overview,
        totalTeams: teams === null || teamCountSeason === null
            ? null
            : teams.length,
        teamCountSeason
    };
}""",
    "overviewCatalog"
)

team_functions = """
// Normalize current display names without changing source identifiers.
function teamDisplayName(row) {
    if (
        Number(row.season) >= 2016 &&
        String(row.team_code || '').toUpperCase() === 'ANA'
    ) {
        return 'Los Angeles Angels';
    }

    return row.team_name || row.team_code ||
        row.lookup_team_id || 'Unknown team';
}

let canonicalTeamSource = null;
let canonicalTeamRows = [];

// Group matching source records by season and team code.
// Preserve original source identifiers for HBase detail queries.
export function canonicalTeams(season = null) {
    const rows = load('teams');

    if (!rows) return null;

    if (canonicalTeamSource !== rows) {
        const groups = new Map();

        for (const row of rows) {
            const code = String(
                row.team_code || row.lookup_team_id || ''
            ).trim().toUpperCase();

            const year = Number(row.season);

            if (!code || !Number.isInteger(year)) continue;

            const key = `${year}|${code}`;

            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(row);
        }

        canonicalTeamRows = [...groups.entries()].map(
            ([canonicalTeamId, records]) => {
                const preferred =
                    records.find(r => r.team_id_system === 'retro') ||
                    records[0];

                return {
                    ...preferred,
                    team_name: teamDisplayName(preferred),
                    canonical_team_id: canonicalTeamId,
                    franchise_id:
                        records.find(r => r.franchise_id)?.franchise_id ??
                        null,
                    aliases: [...new Set(
                        records.flatMap(r => [
                            r.team_name,
                            r.team_code,
                            r.lookup_team_id,
                            r.franchise_id
                        ]).filter(Boolean)
                    )],
                    source_ids: records.map(r => ({
                        system: r.team_id_system,
                        id: r.lookup_team_id
                    }))
                };
            }
        );

        canonicalTeamRows.sort((a, b) =>
            Number(b.season) - Number(a.season) ||
            a.team_name.localeCompare(b.team_name)
        );

        canonicalTeamSource = rows;
    }

    if (season === null || season === '') {
        return canonicalTeamRows;
    }

    return canonicalTeamRows.filter(
        row => String(row.season) === String(season)
    );
}

"""

s = replace_once(
    s,
    "export function knownHistoricalGame(gameId) {",
    team_functions + "export function knownHistoricalGame(gameId) {",
    "canonical team functions"
)

s = replace_once(
    s,
    """    const rows = load(type);
    if (!rows) return { ready: false, data: [], reason:""",
    """    const rows = type === 'teams'
        ? canonicalTeams(season || null)
        : load(type);
    if (!rows) return { ready: false, data: [], reason:""",
    "canonical team search"
)

s = replace_once(
    s,
    "const hay = fields.map(f => clean(row[f])).filter(Boolean).join(' ');",
    """const hay = [
            ...fields.map(f => clean(row[f])),
            ...(type === 'teams'
                ? (row.aliases || []).map(clean)
                : [])
        ].filter(Boolean).join(' ');""",
    "team search aliases"
)

save(file, s)


# ============================================================
# 2. Shared upcoming matchup eligibility
# ============================================================

file = "speed/api/src/providers.js"
s = read(file)

s = replace_once(
    s,
    "export function normalizeSportstats(payload, leagueCode = '') {",
    r"""
// Return the advertised game date, avoiding UTC date shifts.
export function eventDate(record) {
    const d = record?.data || record || {};

    const value = String(
        d.localDate || d.startAt || ''
    ).slice(0, 10);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;

    const parsed = new Date(`${value}T00:00:00Z`);

    if (
        Number.isNaN(parsed.getTime()) ||
        parsed.toISOString().slice(0, 10) !== value
    ) {
        return null;
    }

    return value;
}

export function isUpcomingMatchup(record, now = new Date()) {
    const d = record?.data || record || {};
    const name = String(d.name || '').trim();
    const status = String(d.status || '').toLowerCase();
    const date = eventDate(record);

    if (!d.eventId || !name || !date) return false;

    // Include scheduled events, not cancelled or postponed products.
    if (!['onsale', 'offsale', 'presale', 'scheduled'].includes(status)) {
        return false;
    }

    let today = chicagoDate(now);

    if (d.timezone) {
        try {
            const parts = new Intl.DateTimeFormat('en-US', {
                timeZone: d.timezone,
                year: 'numeric',
                month: '2-digit',
                day: '2-digit'
            }).formatToParts(now);

            const p = Object.fromEntries(
                parts.map(part => [part.type, part.value])
            );

            today = `${p.year}-${p.month}-${p.day}`;
        } catch {
            // Fall back to Chicago time for an invalid provider timezone.
        }
    }

    if (date < today) return false;

    if (d.startAt && /T/.test(d.startAt)) {
        const timestamp = Date.parse(d.startAt);
        if (Number.isFinite(timestamp) && timestamp <= now.getTime()) {
            return false;
        }
    }

    // Exclude ticket packages that are not individual games.
    if (
        /premium seating|pinstripe pass|parking|hospitality|vip package|season tickets|ticket package|suite package|fan experience/i.test(name)
    ) {
        return false;
    }

    // Current provider candidate must identify a matchup.
    // League-wide authoritative fixture matching is a later step.
    return /\s(?:vs\.?|v\.?|at)\s/i.test(name);
}

function matchupIdentity(record) {
    const d = record.data || record;
    const name = String(d.name || '')
        .toLowerCase()
        .replace(/\s(?:vs\.?|v\.?)\s/g, ' vs ')
        .replace(/\s+/g, ' ')
        .trim();

    const timestamp = Date.parse(d.startAt || '');

    // Do not collapse possible doubleheaders when an exact
    // start time is unavailable.
    if (!d.startAt || !/T/.test(d.startAt) ||
        !Number.isFinite(timestamp) || !d.venue) {
        return `event:${d.eventId}`;
    }

    return [
        name,
        new Date(timestamp).toISOString(),
        String(d.venue).trim().toLowerCase()
    ].join('|');
}

export function upcomingMatchups(records, now = new Date()) {
    const unique = new Map();

    for (const record of records) {
        if (!isUpcomingMatchup(record, now)) continue;

        const key = matchupIdentity(record);

        if (!unique.has(key)) unique.set(key, record);
    }

    return [...unique.values()].sort((a, b) =>
        eventDate(a).localeCompare(eventDate(b)) ||
        String(a.data?.startAt || '').localeCompare(
            String(b.data?.startAt || '')
        ) ||
        String(a.entityId || '').localeCompare(
            String(b.entityId || '')
        )
    );
}

export function upcomingSummary(records, now = new Date()) {
    const games = upcomingMatchups(records, now);

    return {
        count: games.length,
        firstDate: games.length ? eventDate(games[0]) : null,
        lastDate: games.length
            ? eventDate(games[games.length - 1])
            : null
    };
}

export function normalizeSportstats(payload, leagueCode = '') {
""",
    "upcoming matchup functions"
)

save(file, s)


# ============================================================
# 3. Consistent event state for HTTP and SSE
# ============================================================

file = "speed/api/src/store.js"
s = read(file)

s = replace_once(
    s,
    "import { validateUpdate } from './contract.js';",
    """import { validateUpdate } from './contract.js';
import { upcomingMatchups, upcomingSummary } from './providers.js';""",
    "store imports"
)

s = replace_once(
    s,
    r"const frame = `event: update\nid: ${msg.messageId}\ndata: ${JSON.stringify(msg)}\n\n`;",
    r"""// Event changes can remove or replace previously scheduled games.
        // Publish the complete normalized snapshot for event revisions.
        const frame = msg.kind === 'event'
            ? `event: snapshot\ndata: ${JSON.stringify(this.snapshot())}\n\n`
            : `event: update\nid: ${msg.messageId}\ndata: ${JSON.stringify(msg)}\n\n`;""",
    "SSE event frame"
)

s = replace_once(
    s,
    """    snapshot() {
        return { games: [...this.games.values()], replayGames: [...this.replayGames.values()],
            events: [...this.events.values()], feed: [...this.feed] };
    }""",
    """    upcomingEvents(now = new Date()) {
        return upcomingMatchups(this.events.values(), now);
    }

    upcomingOverview(now = new Date()) {
        return upcomingSummary(this.events.values(), now);
    }

    snapshot() {
        const events = this.upcomingEvents();
        const visibleIds = new Set(events.map(row => row.entityId));

        return {
            games: [...this.games.values()],
            replayGames: [...this.replayGames.values()],
            events,
            feed: this.feed.filter(row =>
                row.kind !== 'event' ||
                visibleIds.has(row.entityId)
            )
        };
    }""",
    "normalized store snapshot"
)

save(file, s)


# ============================================================
# 4. Extend the existing overview and events API
# ============================================================

file = "speed/api/src/app.js"
s = read(file)

s = replace_once(
    s,
    """if (req.method === 'GET' && path === '/api/events') return send(200, { data: [...store.events.values()] });""",
    """if (req.method === 'GET' && path === '/api/events') {
                return send(200, {
                    data: store.upcomingEvents(),
                    rawCount: store.events.size
                });
            }""",
    "events API"
)

s = replace_once(
    s,
    """                const overview = overviewCatalog();
                return send(200, { data: overview, catalogReady: Boolean(overview),
                    live: { games: store.games.size,
                        completedGames: [...store.games.values()].filter(game => game.data?.completed === true).length,
                        events: store.events.size, replayGames: store.replayGames.size } });""",
    """                const overview = overviewCatalog();
                const upcoming = store.upcomingOverview();

                return send(200, {
                    data: overview,
                    catalogReady: Boolean(overview),
                    upcoming,
                    live: {
                        games: store.games.size,
                        completedGames: [...store.games.values()]
                            .filter(game => game.data?.completed === true)
                            .length,
                        events: upcoming.count,
                        rawEvents: store.events.size,
                        replayGames: store.replayGames.size
                    }
                });""",
    "overview API"
)

save(file, s)


# ============================================================
# 5. React shared formatting and Home page
# ============================================================

file = "speed/client/src/main.jsx"
s = read(file)

s = replace_once(
    s,
    "const EMPTY = { games: [], replayGames: [], events: [], feed: [] };",
    """const EMPTY = {
    games: [], replayGames: [], events: [],
    feed: [], eventsReady: false
};""",
    "initial live state"
)

s = replace_once(
    s,
    "setData({ ...EMPTY, ...snap, feed: [...(snap.feed || [])].reverse() });",
    """setData({
                ...EMPTY,
                ...snap,
                eventsReady: true,
                feed: [...(snap.feed || [])].reverse()
            });""",
    "live snapshot state"
)

s = replace_once(
    s,
    "if (msg.kind !== 'play') next[group] = [msg, ...prev[group].filter(x => x.entityId !== msg.entityId)].slice(0, 250);",
    """if (msg.kind !== 'play' && msg.kind !== 'event') {
                    next[group] = [
                        msg,
                        ...prev[group].filter(x => x.entityId !== msg.entityId)
                    ].slice(0, 250);
                }""",
    "normalized event stream"
)

s = replace_once(
    s,
    "{typeof value === 'number' ? fmt(value) : String(value)}",
    """{label === 'Season' ? String(value)
                        : typeof value === 'number'
                            ? fmt(value)
                            : String(value)}""",
    "season year formatting"
)

# Remove provider labels from the fan-facing event card.
s = replace_once(
    s,
    '<span className="eyebrow">UPCOMING MLB EVENT</span><Badge>Ticketmaster</Badge>',
    '<span className="eyebrow">UPCOMING MLB GAME</span><Badge>Scheduled</Badge>',
    "event card heading"
)

s = replace_once(
    s,
    'rel="noopener noreferrer">Ticketmaster</a>',
    'rel="noopener noreferrer">Tickets</a>',
    "ticket link wording"
)

home = r"""
function formatGameDate(value) {
    if (!value) return 'Date unavailable';

    const date = new Date(
        `${String(value).slice(0, 10)}T00:00:00Z`
    );

    if (Number.isNaN(date.getTime())) return String(value);

    return date.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        timeZone: 'UTC'
    });
}

function Home({ live, go }) {
    const [overview, getOverview] = useRequest();
    const [recent, getRecent] = useRequest();

    const [season, setSeason] = useState('');
    const [selected, setSelected] = useState(null);

    useEffect(() => {
        void getOverview('/api/overview');
        void getRecent('/api/history/recent?limit=4');
    }, []);

    // Fetch authoritative details only when a game is opened.
    const selectedGameId = selected?.kind === 'game'
        ? selected.record?.game_id
        : null;

    useEffect(() => {
        if (!selectedGameId) return;

        let active = true;
        const controller = new AbortController();
        const id = encodeURIComponent(selectedGameId);

        async function loadGameDetails() {
            const results = await Promise.allSettled([
                fetchJson(`/api/history/games/${id}`, {
                    signal: controller.signal
                }),
                fetchJson(`/api/history/games/${id}/plays?limit=60`, {
                    signal: controller.signal
                })
            ]);

            if (!active) return;

            const [detail, plays] = results;

            setSelected(previous => {
                if (
                    !previous ||
                    previous.record?.game_id !== selectedGameId
                ) return previous;

                return {
                    ...previous,
                    record: detail.status === 'fulfilled'
                        ? {
                            ...previous.record,
                            ...detail.value.data
                        }
                        : previous.record,
                    plays: plays.status === 'fulfilled'
                        ? plays.value.data || []
                        : [],
                    loading: false,
                    error: results.some(r => r.status === 'rejected')
                        ? 'Additional details unavailable'
                        : ''
                };
            });
        }

        void loadGameDetails();

        return () => {
            active = false;
            controller.abort();
        };
    }, [selectedGameId]);

    const data = overview.data?.data;

    const seasons = [...(data?.seasons || [])]
        .sort((a, b) => Number(b.season) - Number(a.season));

    const selectedYear = season || String(
        data?.lastSeason || seasons[0]?.season || ''
    );

    const seasonStats = seasons.find(
        row => String(row.season) === selectedYear
    );

    const upcoming = live.eventsReady
        ? live.events
        : [];

    const upcomingCount = live.eventsReady
        ? upcoming.length
        : overview.data?.upcoming?.count;

    const eventDates = upcoming.map(row =>
        String(
            row.data?.localDate ||
            row.data?.startAt || ''
        ).slice(0, 10)
    ).filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date)).sort();

    const firstDate = live.eventsReady
        ? eventDates[0]
        : overview.data?.upcoming?.firstDate;

    const lastDate = live.eventsReady
        ? eventDates[eventDates.length - 1]
        : overview.data?.upcoming?.lastDate;

    const upcomingRange = firstDate && lastDate
        ? firstDate === lastDate
            ? formatGameDate(firstDate)
            : `${formatGameDate(firstDate)} – ${formatGameDate(lastDate)}`
        : 'Schedule currently unavailable';

    const recentGames = recent.data?.data || [];

    function openGame(record) {
        setSelected({
            record,
            kind: 'game',
            title: `${nameOr(
                record.away_team_name,
                record.away_team_code
            )} vs ${nameOr(
                record.home_team_name,
                record.home_team_code
            )}`,
            status: 'Completed MLB game',
            loading: true,
            error: '',
            plays: []
        });
    }

    return <>
        <div className="hero">
            <div className="kicker">BASEBALL, EVERY DAY</div>

            <h1>MLB all in one <span>for you.</span></h1>

            <p>
                From historical games to upcoming matchups,
                explore live scores, teams, players,
                statistics and predictions — all in one place.
            </p>

            <div className="hero-actions">
                <button onClick={() => go('/games')}>
                    Explore games
                </button>

                <button
                    className="outline"
                    onClick={() => go('/live')}
                >
                    Live &amp; Events
                </button>
            </div>

            <div className="hero-stripes" aria-hidden="true">
                <i/><i/><i/>
            </div>
        </div>

        {overview.error && <Notice tone="warn">
            Some historical statistics are temporarily unavailable.
        </Notice>}

        <div className="metric-grid">
            <Metric
                value={fmt(data?.totalGames)}
                label="Historical games"
                sub={data
                    ? `${data.firstSeason}–${data.lastSeason}`
                    : 'MLB history'}
            />

            <Metric
                value={fmt(data?.totalPlayers)}
                label="MLB players"
                sub="Historical player profiles"
            />

            <Metric
                value={fmt(data?.totalTeams)}
                label="MLB teams"
                sub={data?.teamCountSeason
                    ? `${data.teamCountSeason} season`
                    : 'Team statistics'}
            />

            <Metric
                value={fmt(upcomingCount)}
                label="Upcoming matchups"
                sub={upcomingRange}
            />
        </div>

        <div className="two-col">
            <Panel title="Explore MLB seasons">
                {seasons.length ? <>
                    <label className="home-season-picker">
                        <span>Choose a season</span>

                        <select
                            value={selectedYear}
                            onChange={e => setSeason(e.target.value)}
                        >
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

                    <p className="muted">
                        {fmt(data?.seasonCount)} available historical seasons
                    </p>

                    {seasonStats && <div className="home-season-stats">
                        <div>
                            <small>Games recorded</small>
                            <strong>{fmt(seasonStats.games)}</strong>
                        </div>

                        <div>
                            <small>Average attendance</small>
                            <strong>{
                                seasonStats.averageAttendance == null
                                    ? '—'
                                    : fmt(Math.round(
                                        seasonStats.averageAttendance
                                    ))
                            }</strong>
                        </div>
                    </div>}
                </> : <Notice>
                    {overview.loading
                        ? 'Loading MLB seasons…'
                        : 'Season statistics are unavailable.'}
                </Notice>}
            </Panel>

            <Panel title="Discover more baseball">
                <p>
                    Explore historical matchups, compare
                    teams, discover player statistics and
                    predict upcoming game outcomes.
                </p>

                <div className="hero-actions">
                    <button onClick={() => go('/games')}>
                        Browse games
                    </button>

                    <button
                        className="secondary-button"
                        onClick={() => go('/analytics')}
                    >
                        Teams &amp; players
                    </button>

                    <button
                        className="secondary-button"
                        onClick={() => go('/predictions')}
                    >
                        Predictions
                    </button>
                </div>
            </Panel>
        </div>

        <Panel
            title="Latest recorded game results"
            action={
                <button
                    className="text-button"
                    onClick={() => go('/live')}
                >
                    All results
                </button>
            }
        >
            {recent.loading
                ? <Notice>Loading game results…</Notice>
                : recent.error || recent.data?.ready === false
                    ? <Notice tone="warn">
                        Recent results are temporarily unavailable.
                    </Notice>
                    : recentGames.length
                        ? <>
                            <div className="cards">
                                {recentGames.slice(0, 4).map(game =>
                                    <GameCard
                                        key={game.game_id}
                                        game={game}
                                        type="catalog"
                                        onClick={openGame}
                                    />
                                )}
                            </div>

                            <p className="muted">
                                Historical results through {
                                    formatGameDate(
                                        recentGames[0]?.game_date
                                    )
                                }.
                            </p>
                        </>
                        : <Notice>
                            No completed games are available.
                        </Notice>
            }
        </Panel>

        <Panel
            title="Upcoming matchups"
            action={
                <button
                    className="text-button"
                    onClick={() => go('/live')}
                >
                    See schedule
                </button>
            }
        >
            {upcoming.length ? <>
                <div className="cards">
                    {upcoming.slice(0, 3).map(row =>
                        <EventCard
                            key={row.entityId}
                            item={row}
                            onClick={record => setSelected({
                                record,
                                kind: 'event',
                                title: record.name || 'Upcoming game'
                            })}
                        />
                    )}
                </div>

                <p className="muted">
                    Available schedule coverage may be incomplete.
                </p>
            </> : <Notice>
                {live.eventsReady
                    ? 'No upcoming matchups are currently available.'
                    : 'Loading the upcoming schedule…'}
            </Notice>}
        </Panel>

        {selected && <RecordModal
            record={selected.record}
            kind={selected.kind}
            title={selected.title}
            status={selected.status || ''}
            plays={selected.plays || []}
            loading={selected.loading || false}
            error={selected.error || ''}
            onClose={() => setSelected(null)}
        />}
    </>;
}
"""

s = replace_section(
    s,
    "function Home({ live, go, connection }) {",
    "function ProviderStatus(",
    home
)

s = replace_once(
    s,
    "{route === '/' && <Home live={live} go={go} connection={connection}/>}",
    "{route === '/' && <Home live={live} go={go}/>}",
    "Home component invocation"
)

s = replace_once(
    s,
    """            <div className="header-stream"><span className={`indicator ${connection === 'connected' ? 'on' : ''}`}/>{connection === 'connected' ? 'UPDATES ON' : 'RECONNECTING'}</div>""",
    "",
    "remove header stream indicator"
)

s = replace_once(
    s,
    """        <footer className="site-footer"><div><b>SportsFrenzy MLB</b> · MLB game results, team statistics and predictions</div>
            <div>Independent educational project. Not affiliated with Major League Baseball. Predictions are estimates, not guaranteed outcomes.</div></footer>""",
    """        <footer className="site-footer">
            <div><b>SportFrenzy MLB</b></div>
        </footer>""",
    "simplified footer"
)

# Consistent naming in the existing brand.
s = s.replace("SPORTSFRENZY", "SPORTFRENZY")
s = s.replace("SportsFrenzy", "SportFrenzy")

# Use the filtered event list for prediction selection and display.
s = replace_once(
    s,
    "const display = selectedEvent ? (chosen ? [chosen] : []) : predictions;",
    """const eligibleIds = new Set(events.map(e => String(e.eventId)));

    const display = selectedEvent
        ? (chosen && eligibleIds.has(String(chosen.eventId))
            ? [chosen] : [])
        : predictions.filter(p =>
            eligibleIds.has(String(p.eventId))
        );""",
    "eligible prediction fixtures"
)

s = replace_once(
    s,
    '<Panel title="Upcoming events" action={<Badge>Ticketmaster</Badge>}>',
    '<Panel title="Upcoming matchups" action={<Badge>Scheduled games</Badge>}>',
    "live page upcoming heading"
)

save(file, s)


# ============================================================
# 6. Preserve stadium image and existing color theme
# ============================================================

file = "speed/client/src/style.css"
s = read(file)

if "/* SportFrenzy home season controls */" in s:
    raise RuntimeError("Home styles appear to be installed already")

s += """

/* SportFrenzy home season controls */

.home-season-picker {
    display: flex;
    flex-direction: column;
    gap: 9px;
    margin: 14px 0;
    font-weight: 600;
    color: #081f43;
}

.home-season-picker select {
    width: 100%;
    padding: 12px 14px;
    border: 1px solid #c7d7eb;
    border-radius: 9px;
    background: #ffffff;
    color: #081f43;
    font: inherit;
}

.home-season-picker select:focus {
    outline: 2px solid #114b91;
    outline-offset: 2px;
}

.home-season-stats {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
    margin-top: 18px;
}

.home-season-stats > div {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 16px;
    border-radius: 10px;
    border: 1px solid #dce6f4;
    background: #f4f7fc;
}

.home-season-stats small {
    color: #52647d;
}

.home-season-stats strong {
    color: #114b91;
    font-size: clamp(22px, 3vw, 30px);
}

.site-footer {
    justify-content: center;
    text-align: center;
}

@media (max-width: 480px) {
    .home-season-stats {
        grid-template-columns: 1fr;
    }
}
"""

save(file, s)


# ============================================================
# 7. Regression tests
# ============================================================

file = "speed/api/test/shared-home.test.js"

if (ROOT / file).exists():
    raise RuntimeError(f"Test already exists: {file}")

save(file, r"""
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    canonicalTeams,
    overviewCatalog,
    searchCatalog
} from '../src/catalog.js';

import {
    upcomingMatchups,
    upcomingSummary
} from '../src/providers.js';

import { FeedStore } from '../src/store.js';
import { createUpdate } from '../src/contract.js';
import { createApp } from '../src/app.js';

const now = new Date('2026-11-28T12:00:00Z');

function event(id, name, date, status = 'onsale') {
    return {
        entityId: `ticketmaster:${id}`,
        kind: 'event',
        source: 'ticketmaster',
        data: {
            eventId: id,
            name,
            localDate: date,
            status
        }
    };
}

test('team count deduplicates source records within a season', () => {
    const dir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'sf-home-catalog-')
    );

    const old = process.env.HISTORY_CATALOG_DIR;
    process.env.HISTORY_CATALOG_DIR = dir;

    try {
        const rows = [
            {
                team_id_system: 'retro',
                lookup_team_id: 'NYA',
                team_code: 'NYA',
                team_name: 'New York Yankees',
                season: 2025
            },
            {
                team_id_system: 'lahman',
                lookup_team_id: 'NYA',
                team_code: 'NYA',
                team_name: 'New York Yankees',
                franchise_id: 'NYY',
                season: 2025
            },
            {
                team_id_system: 'retro',
                lookup_team_id: 'CHA',
                team_code: 'CHA',
                team_name: 'Chicago White Sox',
                season: 2025
            },
            {
                team_id_system: 'retro',
                lookup_team_id: 'NYA',
                team_code: 'NYA',
                team_name: 'New York Yankees',
                season: 2024
            }
        ];

        fs.writeFileSync(
            path.join(dir, 'teams.ndjson'),
            rows.map(row => JSON.stringify(row)).join('\n') + '\n'
        );

        fs.writeFileSync(
            path.join(dir, 'overview.json'),
            JSON.stringify({
                totalGames: 100,
                totalPlayers: 50,
                lastSeason: 2025
            })
        );

        assert.equal(canonicalTeams(2025).length, 2);
        assert.equal(canonicalTeams().length, 3);
        assert.equal(overviewCatalog().totalTeams, 2);
        assert.equal(overviewCatalog().teamCountSeason, 2025);

        const result = searchCatalog({
            type: 'teams',
            q: 'Yankees',
            season: '2025'
        });

        assert.equal(result.data.length, 1);
        assert.equal(result.data[0].source_ids.length, 2);
        assert.equal(result.data[0].franchise_id, 'NYY');

        const alias = searchCatalog({
            type: 'teams',
            q: 'NYY',
            season: '2025'
        });

        assert.equal(alias.data.length, 1);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });

        if (old === undefined) delete process.env.HISTORY_CATALOG_DIR;
        else process.env.HISTORY_CATALOG_DIR = old;
    }
});

test('upcoming matchup filtering excludes packages and inactive events', () => {
    const rows = [
        event('a', 'Yankees vs. White Sox', '2027-09-15'),
        event('b', 'Dodgers vs. White Sox', '2027-02-19'),
        event('c', 'Yankees vs. White Sox Premium Seating', '2027-09-15'),
        event('d', 'Pinstripe Pass Yankees vs. White Sox', '2027-09-15'),
        event('e', 'Yankees vs. White Sox', '2028-11-15', 'postponed'),
        event('f', 'Yankees vs. White Sox', '2027-09-14', 'cancelled'),
        event('g', 'Yankees vs. White Sox', '2025-09-14'),
        event('h', 'Stadium Tour', '2027-09-14'),
        event('i', 'Yankees vs. White Sox', '2027-02-30')
    ];

    assert.deepEqual(
        upcomingMatchups(rows, now).map(x => x.data.eventId),
        ['b', 'a']
    );

    assert.deepEqual(upcomingSummary(rows, now), {
        count: 2,
        firstDate: '2027-02-19',
        lastDate: '2027-09-15'
    });
});

test('same-date games without exact times are not collapsed', () => {
    const rows = [
        event('doubleheader1', 'Yankees vs. White Sox', '2027-09-15'),
        event('doubleheader2', 'Yankees vs. White Sox', '2027-09-15')
    ];

    assert.equal(upcomingMatchups(rows, now).length, 2);
});

test('postponed revision removes game from normalized store view', () => {
    const store = new FeedStore();

    const row = event(
        'scheduled1',
        'Yankees vs. White Sox',
        '2099-09-15'
    );

    store.ingest(createUpdate(row));

    assert.equal(store.upcomingEvents(now).length, 1);

    store.ingest(createUpdate({
        ...row,
        data: {
            ...row.data,
            status: 'postponed'
        }
    }));

    assert.equal(store.upcomingEvents(now).length, 0);
    assert.equal(store.snapshot().events.length, 0);

    // Raw provider record is retained for diagnostics.
    assert.equal(store.events.size, 1);
});

test('overview and events endpoints use the same normalized collection', async () => {
    const store = new FeedStore();

    store.ingest(createUpdate(
        event('valid', 'Yankees vs. White Sox', '2099-09-15')
    ));

    store.ingest(createUpdate(
        event(
            'package',
            'Yankees vs. White Sox Premium Seating',
            '2099-09-15'
        )
    ));

    const { server } = createApp({ store });

    await new Promise(resolve =>
        server.listen(0, '127.0.0.1', resolve)
    );

    const base = `http://127.0.0.1:${server.address().port}`;

    try {
        const events = await (
            await fetch(`${base}/api/events`)
        ).json();

        const overview = await (
            await fetch(`${base}/api/overview`)
        ).json();

        assert.equal(events.data.length, 1);
        assert.equal(events.rawCount, 2);
        assert.equal(overview.upcoming.count, 1);
        assert.equal(overview.live.events, events.data.length);
        assert.equal(overview.live.rawEvents, 2);
    } finally {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
    }
});
""")


# ============================================================
# Apply all validated modifications
# ============================================================

for relative, content in changes.items():
    target = ROOT / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content)
    print(f"Updated: {relative}")

print()
print("Shared data and Home update completed.")
print("Review git diff, then run backend tests and frontend build.")
