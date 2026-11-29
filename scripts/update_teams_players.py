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
# 1. Shared player identity and directory search
# ============================================================

file = "speed/api/src/catalog.js"
s = read(file)

directory_functions = r"""
// ============================================================
// Team and player directory
// ============================================================

let playerDirectorySource = null;
let playerDirectoryRows = [];
let playerIdentityIndex = new Map();

function directoryError(message) {
    const error = new Error(message);
    error.status = 400;
    return error;
}

function directoryText(value) {
    return String(value ?? '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

function directoryMatches(values, query) {
    const terms = directoryText(query)
        .split(/\s+/)
        .filter(Boolean);

    const text = values.map(directoryText).join(' ');

    return terms.every(term => text.includes(term));
}

function playerName(row) {
    return row.name ||
        [row.first_name, row.last_name]
            .filter(Boolean).join(' ') ||
        row.player_name ||
        'Unknown player';
}

function playerIds(row) {
    return [...new Set([
        row.player_id,
        row.retro_player_id
    ].filter(Boolean).map(String))];
}

// Merge only records connected by explicit identifiers.
// Never merge different players simply because their names match.
export function canonicalPlayers() {
    const rows = load('players');

    if (rows === null) return null;

    if (playerDirectorySource === rows) {
        return playerDirectoryRows;
    }

    const parent = new Map();

    function find(id) {
        if (!parent.has(id)) parent.set(id, id);

        let root = id;

        while (parent.get(root) !== root) {
            root = parent.get(root);
        }

        while (parent.get(id) !== id) {
            const next = parent.get(id);
            parent.set(id, root);
            id = next;
        }

        return root;
    }

    function union(a, b) {
        const left = find(a);
        const right = find(b);

        if (left !== right) {
            parent.set(right, left);
        }
    }

    for (const row of rows) {
        const ids = playerIds(row);

        if (!ids.length) continue;

        find(ids[0]);

        for (const id of ids.slice(1)) {
            union(ids[0], id);
        }
    }

    const groups = new Map();

    for (const row of rows) {
        const ids = playerIds(row);

        if (!ids.length) continue;

        const root = find(ids[0]);

        if (!groups.has(root)) {
            groups.set(root, []);
        }

        groups.get(root).push(row);
    }

    playerIdentityIndex = new Map();

    playerDirectoryRows = [...groups.values()]
        .map(records => {
            const preferred = records.find(
                row => row.player_id &&
                    row.retro_player_id &&
                    row.player_id !== row.retro_player_id
            ) || records[0];

            const ids = [...new Set(
                records.flatMap(playerIds)
            )];

            const merged = {};

            for (const row of records) {
                for (const [key, value] of Object.entries(row)) {
                    if (
                        value != null &&
                        value !== '' &&
                        (merged[key] == null ||
                            merged[key] === '')
                    ) {
                        merged[key] = value;
                    }
                }
            }

            for (const [key, value] of Object.entries(preferred)) {
                if (value != null && value !== '') {
                    merged[key] = value;
                }
            }

            const result = {
                ...merged,
                player_id: preferred.player_id ||
                    preferred.retro_player_id,
                name: playerName(merged),
                source_ids: ids,
                aliases: [...new Set(
                    records.map(playerName)
                )]
            };

            for (const id of ids) {
                playerIdentityIndex.set(id, result);
            }

            return result;
        });

    playerDirectoryRows.sort((a, b) =>
        a.name.localeCompare(b.name) ||
        String(a.player_id).localeCompare(
            String(b.player_id)
        )
    );

    playerDirectorySource = rows;

    return playerDirectoryRows;
}

export function canonicalPlayer(playerId) {
    const rows = canonicalPlayers();

    if (rows === null) return null;

    return playerIdentityIndex.get(
        String(playerId)
    ) || null;
}

export function canonicalTeamById(
    season,
    teamId
) {
    const rows = canonicalTeams(season);

    if (rows === null) return null;

    const key = String(teamId).toUpperCase();

    return rows.find(row =>
        String(row.team_code || '')
            .toUpperCase() === key ||
        String(row.lookup_team_id || '')
            .toUpperCase() === key ||
        (row.source_ids || []).some(source =>
            String(source.id).toUpperCase() === key
        )
    ) || null;
}

export function searchDirectory({
    type,
    season = '',
    q = '',
    page = 1,
    limit = 30
} = {}) {
    if (!['teams', 'players'].includes(type)) {
        throw directoryError(
            'Invalid directory category'
        );
    }

    if (String(q).length > 100) {
        throw directoryError(
            'Search text is too long'
        );
    }

    if (type === 'teams' &&
        !/^\d{4}$/.test(String(season))) {
        throw directoryError(
            'Invalid team season'
        );
    }

    const number = Number(page);
    const size = Number(limit);

    if (
        !Number.isSafeInteger(number) ||
        number < 1 ||
        !Number.isSafeInteger(size) ||
        size < 1 ||
        size > 50 ||
        !Number.isSafeInteger((number - 1) * size)
    ) {
        throw directoryError(
            'Invalid directory pagination'
        );
    }

    const rows = type === 'teams'
        ? canonicalTeams(season)
        : canonicalPlayers();

    if (rows === null) {
        return {
            ready: false,
            data: [],
            total: 0,
            page: number,
            totalPages: 0
        };
    }

    const matched = rows.filter(row =>
        directoryMatches([
            type === 'teams'
                ? row.team_name
                : row.name,
            row.first_name,
            row.last_name,
            row.team_code,
            row.lookup_team_id,
            row.player_id,
            row.retro_player_id,
            ...(row.aliases || [])
        ], q)
    );

    const offset = (number - 1) * size;

    return {
        ready: true,
        data: matched.slice(offset, offset + size),
        total: matched.length,
        page: number,
        limit: size,
        totalPages: Math.ceil(matched.length / size),
        hasPrevious: number > 1,
        hasNext: offset + size < matched.length
    };
}

"""

s = replace_once(
    s,
    "export function knownHistoricalGame(gameId) {",
    directory_functions +
    "export function knownHistoricalGame(gameId) {",
    "team and player directory functions"
)

save(file, s)


# ============================================================
# 2. Team and player detail API
# ============================================================

file = "speed/api/src/app.js"
s = read(file)

# Separate import avoids modifying earlier Game Explorer imports.
s = replace_once(
    s,
    "import http from 'node:http';",
    """import http from 'node:http';
import {
    canonicalPlayer,
    canonicalTeamById,
    searchDirectory
} from './catalog.js';""",
    "directory API imports"
)

helpers = r"""
function validProfileId(value) {
    return /^[A-Za-z0-9_-]{1,128}$/.test(
        String(value)
    );
}

function mergeAvailableFields(records) {
    const result = {};

    for (const row of records) {
        if (!row || typeof row !== 'object') continue;

        for (const [key, value] of Object.entries(row)) {
            if (value != null && value !== '') {
                result[key] = value;
            }
        }
    }

    return result;
}

// Try known source aliases, without guessing identifiers.
async function findHistoricalProfile(view, keys) {
    let failure = null;
    let receivedResponse = false;

    for (const key of [...new Set(keys)]) {
        try {
            const record = await historicalView(view, key);
            receivedResponse = true;

            if (record) {
                return {
                    record,
                    unavailable: false
                };
            }
        } catch (error) {
            if (error.status === 400) throw error;

            failure = error;
        }
    }

    return {
        record: null,
        unavailable: Boolean(
            failure && !receivedResponse
        )
    };
}

"""

s = replace_once(
    s,
    "export function createApp(",
    helpers + "export function createApp(",
    "profile lookup helpers"
)

directory_routes = r"""
            // Team directory: canonical teams for a selected season.
            if (
                req.method === 'GET' &&
                path === '/api/history/teams'
            ) {
                return send(200, searchDirectory({
                    type: 'teams',
                    season: base.searchParams.get('season') ||
                        String(overviewCatalog()?.lastSeason || ''),
                    q: base.searchParams.get('q') || '',
                    page: base.searchParams.get('page') || '1',
                    limit: base.searchParams.get('limit') || '50'
                }));
            }

            // Career player directory; season selection applies
            // to the player statistics and leaderboard, not identity.
            if (
                req.method === 'GET' &&
                path === '/api/history/players'
            ) {
                return send(200, searchDirectory({
                    type: 'players',
                    q: base.searchParams.get('q') || '',
                    page: base.searchParams.get('page') || '1',
                    limit: base.searchParams.get('limit') || '24'
                }));
            }

            const teamProfileRoute = path.match(
                /^\/api\/history\/team-profile\/(\d{4})\/([^/]+)$/
            );

            if (
                req.method === 'GET' &&
                teamProfileRoute
            ) {
                const season = teamProfileRoute[1];
                const id = decodeURIComponent(
                    teamProfileRoute[2]
                );

                if (!validProfileId(id)) {
                    return send(400, {
                        error: 'Invalid team identifier'
                    });
                }

                const team = canonicalTeamById(
                    season,
                    id
                );

                if (!team) {
                    return send(404, {
                        error: 'Team not found for this season'
                    });
                }

                const sourceIds = (
                    team.source_ids || []
                ).filter(source =>
                    ['retro', 'lahman'].includes(
                        source.system
                    ) && validProfileId(source.id)
                );

                const lookups = sourceIds.map(source => ({
                    system: source.system,
                    key: `${source.system}|${source.id}|${season}`
                }));

                const results = await Promise.allSettled(
                    lookups.map(source =>
                        historicalView(
                            'team_season',
                            source.key
                        )
                    )
                );

                const records = results.map((result, i) => ({
                    system: lookups[i].system,
                    record: result.status === 'fulfilled'
                        ? result.value
                        : null
                }));

                // Prefer Retrosheet for overlapping game-based
                // counts. Fill missing values from Lahman.
                const stats = mergeAvailableFields([
                    records.find(r =>
                        r.system === 'lahman'
                    )?.record,
                    records.find(r =>
                        r.system === 'retro'
                    )?.record
                ]);

                const detailed = records.some(
                    item => Boolean(item.record)
                );

                return send(200, {
                    data: {
                        ...team,
                        ...stats,

                        // Keep the normalized display identity.
                        team_name: team.team_name,
                        season: Number(season),
                        canonical_team_id:
                            team.canonical_team_id
                    },
                    detailed,
                    partial: results.some(
                        result => result.status === 'rejected'
                    )
                });
            }

            const playerProfileRoute = path.match(
                /^\/api\/history\/player-profile\/([^/]+)$/
            );

            if (
                req.method === 'GET' &&
                playerProfileRoute
            ) {
                const id = decodeURIComponent(
                    playerProfileRoute[1]
                );

                if (!validProfileId(id)) {
                    return send(400, {
                        error: 'Invalid player identifier'
                    });
                }

                const season =
                    base.searchParams.get('season') || '';

                if (season && !/^\d{4}$/.test(season)) {
                    return send(400, {
                        error: 'Invalid player season'
                    });
                }

                const player = canonicalPlayer(id);

                const ids = [...new Set([
                    id,
                    ...(player?.source_ids || [])
                ])].filter(validProfileId);

                const [profile, seasonStats] =
                    await Promise.all([
                        findHistoricalProfile(
                            'player_profile',
                            ids
                        ),

                        season
                            ? findHistoricalProfile(
                                'player_stats',
                                ids.map(value =>
                                    `${value}|${season}`
                                )
                            )
                            : Promise.resolve({
                                record: null,
                                unavailable: false
                            })
                    ]);

                if (!player && !profile.record &&
                    !seasonStats.record) {

                    if (
                        profile.unavailable ||
                        seasonStats.unavailable
                    ) {
                        return send(503, {
                            error: 'Player information unavailable'
                        });
                    }

                    return send(404, {
                        error: 'Player not found'
                    });
                }

                return send(200, {
                    data: {
                        ...mergeAvailableFields([
                            player,
                            profile.record
                        ]),
                        player_id: player?.player_id || id,
                        name: player?.name ||
                            profile.record?.name ||
                            playerDisplayName(id) ||
                            null
                    },

                    season: season
                        ? Number(season)
                        : null,

                    stats: seasonStats.record,

                    profileAvailable:
                        Boolean(profile.record),

                    statsAvailable:
                        Boolean(seasonStats.record),

                    statsUnavailable:
                        seasonStats.unavailable
                });
            }

"""

s = replace_once(
    s,
    """            if (req.method === 'GET' && path.startsWith('/api/history/players/')) {""",
    directory_routes +
    """            if (req.method === 'GET' && path.startsWith('/api/history/players/')) {""",
    "team and player profile routes"
)

save(file, s)


# ============================================================
# 3. Dedicated Teams & Players frontend
# ============================================================

file = "speed/client/src/main.jsx"
s = read(file)

analytics = r"""
const PLAYER_METRICS = [
    ['home_runs', 'Home runs'],
    ['hits', 'Hits'],
    ['pitching_strikeouts', 'Pitching strikeouts']
];

function profileName(row) {
    return row?.name ||
        row?.player_name ||
        [row?.first_name, row?.last_name]
            .filter(Boolean).join(' ') ||
        'Player profile';
}

function availableNumber(value) {
    return value !== null &&
        value !== undefined &&
        value !== '' &&
        Number.isFinite(Number(value));
}

function firstAvailable(record, keys) {
    for (const key of keys) {
        const value = record?.[key];

        if (value !== null &&
            value !== undefined &&
            value !== '') {
            return value;
        }
    }

    return null;
}

// Avoid stale responses when switching seasons,
// profiles, tabs or search result pages.
function useDirectoryRequest(route) {
    const [state, setState] = useState({
        loading: Boolean(route),
        data: null,
        error: ''
    });

    useEffect(() => {
        if (!route) {
            setState({
                loading: false,
                data: null,
                error: ''
            });
            return;
        }

        const controller = new AbortController();
        let active = true;

        setState({
            loading: true,
            data: null,
            error: ''
        });

        async function load() {
            try {
                const data = await fetchJson(route, {
                    signal: controller.signal
                });

                if (active) {
                    setState({
                        loading: false,
                        data,
                        error: ''
                    });
                }
            } catch (error) {
                if (active) {
                    setState({
                        loading: false,
                        data: null,
                        error: error.message
                    });
                }
            }
        }

        void load();

        return () => {
            active = false;
            controller.abort();
        };
    }, [route]);

    return state;
}

function ProfileStats({ items }) {
    const rows = items.filter(
        item => item.value != null &&
            item.value !== ''
    );

    if (!rows.length) return null;

    return <div className="profile-stats">
        {rows.map(item =>
            <div
                className="profile-stat"
                key={item.label}
            >
                <small>{item.label}</small>

                <strong>
                    {item.formatted ??
                        (availableNumber(item.value)
                            ? fmt(item.value)
                            : String(item.value))}
                </strong>
            </div>
        )}
    </div>;
}

function ProfileDialog({
    title,
    subtitle,
    children,
    onClose
}) {
    useEffect(() => {
        const handle = event => {
            if (event.key === 'Escape') {
                onClose();
            }
        };

        document.addEventListener(
            'keydown',
            handle
        );

        return () => document.removeEventListener(
            'keydown',
            handle
        );
    }, [onClose]);

    return <div
        className="record-overlay"
        onMouseDown={event => {
            if (event.target === event.currentTarget) {
                onClose();
            }
        }}
    >
        <section
            className="record-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={title}
        >
            <div className="record-dialog-header">
                <div>
                    <span className="kicker">
                        {subtitle}
                    </span>

                    <h2>{title}</h2>
                </div>

                <button
                    type="button"
                    className="secondary-button"
                    onClick={onClose}
                >
                    Close ×
                </button>
            </div>

            {children}
        </section>
    </div>;
}

function TeamProfile({
    team,
    season,
    onClose,
    onGame
}) {
    const code = team.team_code ||
        team.lookup_team_id;

    const profile = useDirectoryRequest(
        `/api/history/team-profile/${season}/${
            encodeURIComponent(code)
        }`
    );

    const gameParams = new URLSearchParams({
        team: String(code),
        season: String(season),
        limit: '6'
    });

    const games = useDirectoryRequest(
        `/api/history/game-search?${gameParams}`
    );

    const d = profile.data?.data || team;

    const wins = firstAvailable(d, [
        'wins',
        'W'
    ]);

    const losses = firstAvailable(d, [
        'losses',
        'L'
    ]);

    const denominator =
        availableNumber(wins) &&
        availableNumber(losses)
            ? Number(wins) + Number(losses)
            : null;

    const winRate = denominator > 0
        ? 100 * Number(wins) / denominator
        : null;

    const items = [
        {
            label: 'Games',
            value: firstAvailable(d, [
                'games', 'G'
            ])
        },
        {
            label: 'Wins',
            value: wins
        },
        {
            label: 'Losses',
            value: losses
        },
        {
            label: 'Winning percentage',
            value: winRate,
            formatted: winRate == null
                ? null
                : `${winRate.toFixed(1)}%`
        },
        {
            label: 'Runs scored',
            value: firstAvailable(d, [
                'runs_scored',
                'runs_for',
                'R'
            ])
        },
        {
            label: 'Runs allowed',
            value: firstAvailable(d, [
                'runs_allowed',
                'runs_against',
                'RA'
            ])
        },
        {
            label: 'Recorded attendance',
            value: firstAvailable(d, [
                'total_attendance',
                'attendance'
            ])
        },
        {
            label: 'Average attendance',
            value: availableNumber(
                d.average_attendance
            )
                ? Math.round(
                    Number(d.average_attendance)
                )
                : null
        }
    ];

    return <ProfileDialog
        title={d.team_name || team.team_name}
        subtitle={`TEAM PROFILE · ${season}`}
        onClose={onClose}
    >
        {profile.loading &&
            <Notice>Loading team statistics…</Notice>}

        {(profile.error ||
            profile.data?.detailed === false) &&
            <Notice tone="warn">
                Detailed season statistics are
                currently unavailable.
            </Notice>}

        <h3>{season} season overview</h3>

        <ProfileStats items={items}/>

        <h3>Recent games in {season}</h3>

        {games.loading
            ? <Notice>Loading game results…</Notice>
            : games.error
                ? <Notice tone="warn">
                    Game results are temporarily unavailable.
                </Notice>
                : games.data?.data?.length
                    ? <div className="profile-game-list">
                        {games.data.data.map(game =>
                            <GameSearchCard
                                key={game.game_id}
                                game={game}
                                onOpen={onGame}
                            />
                        )}
                    </div>
                    : <Notice>
                        No matching games are available.
                    </Notice>
        }
    </ProfileDialog>;
}

function PlayerProfile({
    player,
    initialSeason,
    seasons,
    onClose
}) {
    const [season, setSeason] =
        useState(String(initialSeason || ''));

    const id = player.player_id ||
        player.retro_player_id;

    const profile = useDirectoryRequest(
        `/api/history/player-profile/${
            encodeURIComponent(id)
        }?season=${encodeURIComponent(season)}`
    );

    const d = profile.data?.data || player;
    const stats = profile.data?.stats || {};

    const batting = [
        {
            label: 'Games',
            value: firstAvailable(stats, [
                'batting_games', 'games'
            ])
        },
        {
            label: 'At bats',
            value: firstAvailable(stats, [
                'at_bats', 'AB'
            ])
        },
        {
            label: 'Hits',
            value: firstAvailable(stats, [
                'hits', 'H'
            ])
        },
        {
            label: 'Home runs',
            value: firstAvailable(stats, [
                'home_runs', 'HR'
            ])
        },
        {
            label: 'Runs batted in',
            value: firstAvailable(stats, [
                'rbi', 'runs_batted_in', 'RBI'
            ])
        },
        {
            label: 'Runs scored',
            value: firstAvailable(stats, [
                'batting_runs', 'runs_scored', 'R'
            ])
        },
        {
            label: 'Stolen bases',
            value: firstAvailable(stats, [
                'stolen_bases', 'SB'
            ])
        }
    ];

    const hits = firstAvailable(stats, [
        'hits', 'H'
    ]);

    const atBats = firstAvailable(stats, [
        'at_bats', 'AB'
    ]);

    if (
        availableNumber(hits) &&
        availableNumber(atBats) &&
        Number(atBats) > 0
    ) {
        const average =
            Number(hits) / Number(atBats);

        batting.push({
            label: 'Batting average',
            value: average,
            formatted: average.toFixed(3)
                .replace(/^0/, '')
        });
    }

    const pitching = [
        {
            label: 'Pitching games',
            value: stats.pitching_games
        },
        {
            label: 'Pitching wins',
            value: stats.pitching_wins
        },
        {
            label: 'Pitching losses',
            value: stats.pitching_losses
        },
        {
            label: 'Pitching strikeouts',
            value: stats.pitching_strikeouts
        },
        {
            label: 'Saves',
            value: stats.saves
        },
        {
            label: 'Earned run average',
            value: availableNumber(stats.era)
                ? Number(stats.era)
                : null,
            formatted: availableNumber(stats.era)
                ? Number(stats.era).toFixed(2)
                : null
        }
    ];

    return <ProfileDialog
        title={profileName(d)}
        subtitle="PLAYER PROFILE"
        onClose={onClose}
    >
        <h3>Career information</h3>

        <ProfileStats items={[
            {
                label: 'MLB debut',
                value: d.debut || d.debut_date
            },
            {
                label: 'Last recorded MLB game',
                value: d.final_game
            },
            {
                label: 'Birth date',
                value: d.birth_date
            },
            {
                label: 'Bats',
                value: d.bats
            },
            {
                label: 'Throws',
                value: d.throws
            }
        ]}/>

        <div className="profile-season-control">
            <label>
                Season statistics

                <select
                    value={season}
                    onChange={event =>
                        setSeason(event.target.value)
                    }
                >
                    {seasons.map(year =>
                        <option
                            key={year}
                            value={year}
                        >
                            {year}
                        </option>
                    )}
                </select>
            </label>
        </div>

        {profile.loading &&
            <Notice>Loading player information…</Notice>}

        {profile.error &&
            <Notice tone="warn">
                Additional player information is
                temporarily unavailable.
            </Notice>}

        {!profile.loading &&
            !profile.error &&
            profile.data &&
            !profile.data.statsAvailable &&
            <Notice>
                {profile.data.statsUnavailable
                    ? 'Season statistics are temporarily unavailable.'
                    : 'No recorded statistics for this player in the selected season.'}
            </Notice>}

        {profile.data?.statsAvailable && <>
            {stats.team_name &&
                <p className="muted">
                    Team: {stats.team_name}
                </p>
            }

            {batting.some(item =>
                item.value != null
            ) && <>
                <h3>Batting statistics</h3>
                <ProfileStats items={batting}/>
            </>}

            {pitching.some(item =>
                item.value != null
            ) && <>
                <h3>Pitching statistics</h3>
                <ProfileStats items={pitching}/>
            </>}
        </>}
    </ProfileDialog>;
}

function DirectoryPagination({
    result,
    onPage
}) {
    if (!result?.totalPages ||
        result.totalPages <= 1) {
        return null;
    }

    return <div className="game-pagination">
        <button
            type="button"
            className="secondary-button"
            disabled={!result.hasPrevious}
            onClick={() =>
                onPage(result.page - 1)
            }
        >
            Previous
        </button>

        <span>
            Page {result.page} of {result.totalPages}
        </span>

        <button
            type="button"
            className="secondary-button"
            disabled={!result.hasNext}
            onClick={() =>
                onPage(result.page + 1)
            }
        >
            Next
        </button>
    </div>;
}

function Analytics() {
    const overview = useDirectoryRequest(
        '/api/overview'
    );

    const [tab, setTab] = useState('teams');
    const [season, setSeason] = useState('');
    const [metric, setMetric] =
        useState('home_runs');

    const [query, setQuery] = useState('');
    const [submitted, setSubmitted] =
        useState('');

    const [page, setPage] = useState(1);
    const [selected, setSelected] =
        useState(null);

    const [selectedGame, setSelectedGame] =
        useState(null);

    const years = [
        ...(overview.data?.data?.seasons || [])
    ].map(row => String(row.season))
        .sort((a, b) => Number(b) - Number(a));

    const selectedSeason = season ||
        String(
            overview.data?.data?.lastSeason ||
            years[0] || ''
        );

    const params = new URLSearchParams({
        q: submitted,
        page: String(page),
        limit: tab === 'teams' ? '50' : '24'
    });

    if (tab === 'teams' && selectedSeason) {
        params.set('season', selectedSeason);
    }

    const directoryRoute = tab === 'teams'
        ? selectedSeason
            ? `/api/history/teams?${params}`
            : null
        : tab === 'players'
            ? `/api/history/players?${params}`
            : null;

    const directory = useDirectoryRequest(
        directoryRoute
    );

    const leaderboard = useDirectoryRequest(
        tab === 'leaders' && selectedSeason
            ? `/api/history/leaderboard?season=${
                encodeURIComponent(selectedSeason)
            }&metric=${
                encodeURIComponent(metric)
            }&limit=20`
            : null
    );

    const metricName = PLAYER_METRICS.find(
        item => item[0] === metric
    )?.[1] || 'Statistic';

    function changeTab(value) {
        setTab(value);
        setQuery('');
        setSubmitted('');
        setPage(1);
        setSelected(null);
        setSelectedGame(null);
    }

    function search(event) {
        event.preventDefault();
        setPage(1);
        setSubmitted(query.trim());
    }

    const rows = directory.data?.data || [];
    const leaders = leaderboard.data?.data || [];

    const gameId = selectedGame?.game_id;

    const gameDetail = useDirectoryRequest(
        gameId
            ? `/api/history/games/${
                encodeURIComponent(gameId)
            }`
            : null
    );

    const gamePlays = useDirectoryRequest(
        gameId
            ? `/api/history/games/${
                encodeURIComponent(gameId)
            }/plays?limit=1000`
            : null
    );

    return <>
        <Heading
            kicker="MLB STATISTICS"
            title="Teams & Players"
            desc="Explore your favorite teams,
                player profiles and seasonal leaders."
        />

        <div
            className="analytics-tabs"
            role="group"
            aria-label="Statistics category"
        >
            {[
                ['teams', 'Teams'],
                ['players', 'Players'],
                ['leaders', 'Leaderboard']
            ].map(([value, label]) =>
                <button
                    type="button"
                    key={value}
                    aria-pressed={tab === value}
                    className={
                        tab === value
                            ? 'analytics-tab active'
                            : 'analytics-tab'
                    }
                    onClick={() => changeTab(value)}
                >
                    {label}
                </button>
            )}
        </div>

        <Panel title={
            tab === 'teams'
                ? 'Explore MLB teams'
                : tab === 'players'
                    ? 'Find a player'
                    : 'Season leaderboard'
        }>
            <form
                className="form-grid"
                onSubmit={search}
            >
                <label>
                    {tab === 'players'
                        ? 'Profile statistics season'
                        : 'Season'}

                    <select
                        value={selectedSeason}
                        disabled={!years.length}
                        onChange={event => {
                            setSeason(event.target.value);
                            setPage(1);
                            setSelected(null);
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

                {tab === 'leaders'
                    ? <label>
                        Statistic

                        <select
                            value={metric}
                            onChange={event =>
                                setMetric(event.target.value)
                            }
                        >
                            {PLAYER_METRICS.map(
                                ([value, label]) =>
                                    <option
                                        key={value}
                                        value={value}
                                    >
                                        {label}
                                    </option>
                            )}
                        </select>
                    </label>

                    : <>
                        <label>
                            {tab === 'teams'
                                ? 'Team name'
                                : 'Player name'}

                            <input
                                maxLength={100}
                                value={query}
                                onChange={event =>
                                    setQuery(event.target.value)
                                }
                                placeholder={
                                    tab === 'teams'
                                        ? 'New York Yankees'
                                        : 'Aaron Judge'
                                }
                            />
                        </label>

                        <div className="wide game-filter-actions">
                            <button type="submit">
                                Search {tab}
                            </button>

                            <button
                                type="button"
                                className="secondary-button"
                                onClick={() => {
                                    setQuery('');
                                    setSubmitted('');
                                    setPage(1);
                                }}
                            >
                                Clear
                            </button>
                        </div>
                    </>
                }
            </form>

            {overview.error &&
                <Notice tone="warn">
                    Season information is temporarily
                    unavailable.
                </Notice>
            }

            {tab === 'players' &&
                <p className="muted">
                    Search the historical player directory.
                    The selected season determines which
                    statistics appear in each player profile.
                </p>
            }
        </Panel>

        {tab !== 'leaders' &&
            <Panel
                title={tab === 'teams'
                    ? `${selectedSeason} teams`
                    : 'Player directory'}
                action={
                    directory.data?.ready &&
                    <Badge>
                        {fmt(directory.data.total)}
                        {' '}
                        {tab}
                    </Badge>
                }
            >
                {directory.loading
                    ? <Notice>Loading {tab}…</Notice>
                    : directory.error ||
                        directory.data?.ready === false
                        ? <Notice tone="warn">
                            Records are temporarily unavailable.
                        </Notice>
                        : rows.length
                            ? <>
                                <div className="directory-grid">
                                    {rows.map((row, i) =>
                                        <article
                                            className="directory-card"
                                            key={
                                                row.canonical_team_id ||
                                                row.player_id ||
                                                i
                                            }
                                        >
                                            <div className="directory-identity">
                                                <span
                                                    className="directory-mark"
                                                    aria-hidden="true"
                                                >
                                                    {tab === 'teams'
                                                        ? row.team_code ||
                                                            'MLB'
                                                        : profileName(row)
                                                            .split(/\s+/)
                                                            .slice(0, 2)
                                                            .map(n => n[0])
                                                            .join('')
                                                    }
                                                </span>

                                                <div>
                                                    <h3>
                                                        {tab === 'teams'
                                                            ? row.team_name
                                                            : profileName(row)}
                                                    </h3>

                                                    <small>
                                                        {tab === 'teams'
                                                            ? `${row.season} season`
                                                            : 'MLB player'}
                                                    </small>
                                                </div>
                                            </div>

                                            <button
                                                type="button"
                                                className="text-button"
                                                onClick={() =>
                                                    setSelected({
                                                        kind: tab,
                                                        row
                                                    })
                                                }
                                            >
                                                {tab === 'teams'
                                                    ? 'Team profile'
                                                    : 'Player profile'}
                                            </button>
                                        </article>
                                    )}
                                </div>

                                <DirectoryPagination
                                    result={directory.data}
                                    onPage={setPage}
                                />
                            </>

                            : <Notice>
                                No matching records found.
                            </Notice>
                }
            </Panel>
        }

        {tab === 'leaders' &&
            <Panel
                title={`${selectedSeason} ${metricName.toLowerCase()} leaders`}
                action={<Badge>Season statistics</Badge>}
            >
                {leaderboard.loading
                    ? <Notice>Loading leaderboard…</Notice>
                    : leaderboard.error
                        ? <Notice tone="warn">
                            Leaderboard statistics are
                            temporarily unavailable.
                        </Notice>
                        : leaders.length
                            ? <div className="table-wrap">
                                <table>
                                    <thead>
                                        <tr>
                                            <th>Rank</th>
                                            <th>Player</th>
                                            <th>Season</th>
                                            <th>{metricName}</th>
                                            <th>Profile</th>
                                        </tr>
                                    </thead>

                                    <tbody>
                                        {leaders.map((row, i) =>
                                            <tr key={
                                                `${row.player_id}-${i}`
                                            }>
                                                <td>
                                                    {row.rank ?? i + 1}
                                                </td>

                                                <td>
                                                    <button
                                                        type="button"
                                                        className="text-button"
                                                        onClick={() =>
                                                            setSelected({
                                                                kind: 'players',
                                                                row
                                                            })
                                                        }
                                                    >
                                                        {profileName(row)}
                                                    </button>
                                                </td>

                                                <td>{row.season}</td>

                                                <td>
                                                    <strong>
                                                        {fmt(row.value)}
                                                    </strong>
                                                </td>

                                                <td>
                                                    <button
                                                        type="button"
                                                        className="secondary-button"
                                                        onClick={() =>
                                                            setSelected({
                                                                kind: 'players',
                                                                row
                                                            })
                                                        }
                                                    >
                                                        View
                                                    </button>
                                                </td>
                                            </tr>
                                        )}
                                    </tbody>
                                </table>
                            </div>
                            : <Notice>
                                No leaderboard records are
                                available for this season.
                            </Notice>
                }
            </Panel>
        }

        {selected?.kind === 'teams' &&
            !selectedGame &&
            <TeamProfile
                key={
                    selected.row.canonical_team_id ||
                    selected.row.team_code
                }
                team={selected.row}
                season={selectedSeason}
                onClose={() => setSelected(null)}
                onGame={setSelectedGame}
            />
        }

        {selected?.kind === 'players' &&
            <PlayerProfile
                key={selected.row.player_id}
                player={selected.row}
                initialSeason={selectedSeason}
                seasons={years}
                onClose={() => setSelected(null)}
            />
        }

        {selectedGame &&
            <RecordModal
                key={gameId}
                kind="game"
                record={{
                    ...selectedGame,
                    ...(gameDetail.data?.data || {})
                }}
                title={`${nameOr(
                    selectedGame.away_team_name,
                    selectedGame.away_team_code
                )} vs ${nameOr(
                    selectedGame.home_team_name,
                    selectedGame.home_team_code
                )}`}
                loading={
                    gameDetail.loading ||
                    gamePlays.loading
                }
                error={
                    gameDetail.error ||
                    (gameDetail.data?.detailed === false
                        ? 'Additional details unavailable'
                        : '')
                }
                plays={gamePlays.data?.data || []}
                playsUnavailable={
                    Boolean(gamePlays.error)
                }
                possiblyTruncated={
                    gamePlays.data?.possiblyTruncated
                }
                onClose={() => setSelectedGame(null)}
            />
        }
    </>;
}
"""

if "function GameSearchCard(" not in s:
    raise RuntimeError(
        "Apply the previous Game Explorer update first"
    )

s = replace_section(
    s,
    "function Analytics() {",
    "function Predictions(",
    analytics
)

save(file, s)


# ============================================================
# 4. Preserve the existing stadium theme
# ============================================================

file = "speed/client/src/style.css"
s = read(file)

marker = "/* SportFrenzy Teams and Players */"

if marker in s:
    raise RuntimeError(
        "Teams and Players styles already installed"
    )

s += """

/* SportFrenzy Teams and Players */

.analytics-tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    margin: 18px 0;
}

.analytics-tabs .analytics-tab {
    background: #ffffff;
    color: #081f43;
    border: 1px solid #cbd7e7;
    border-radius: 9px;
    padding: 11px 22px;
    font-weight: 650;
}

.analytics-tabs .analytics-tab.active {
    background: #114b91;
    color: #ffffff;
    border-color: #114b91;
    box-shadow: inset 0 -3px 0 #b92437;
}

.directory-grid {
    display: grid;
    grid-template-columns:
        repeat(auto-fit, minmax(min(100%, 250px), 1fr));
    gap: 14px;
}

.directory-card {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    align-items: flex-start;
    gap: 18px;
    padding: 19px;
    background: #ffffff;
    border: 1px solid #dce6f4;
    border-radius: 12px;
    box-shadow: 0 3px 12px rgba(8,31,67,.05);
}

.directory-identity {
    display: flex;
    align-items: center;
    gap: 13px;
    width: 100%;
}

.directory-identity > div {
    min-width: 0;
}

.directory-identity h3 {
    margin: 0 0 5px;
    color: #081f43;
    overflow-wrap: anywhere;
}

.directory-identity small {
    color: #63748b;
}

.directory-mark {
    display: flex;
    justify-content: center;
    align-items: center;
    flex: 0 0 48px;
    height: 48px;
    background: #114b91;
    color: #ffffff;
    border-radius: 10px;
    border-bottom: 3px solid #b92437;
    font-size: 14px;
    font-weight: 750;
}

.profile-stats {
    display: grid;
    grid-template-columns:
        repeat(auto-fit, minmax(min(100%, 145px), 1fr));
    gap: 12px;
    margin: 15px 0 24px;
}

.profile-stat {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 15px;
    border-radius: 10px;
    background: #f4f7fc;
    border: 1px solid #dce6f4;
    overflow-wrap: anywhere;
}

.profile-stat small {
    color: #52647d;
}

.profile-stat strong {
    color: #114b91;
    font-size: 23px;
}

.profile-season-control {
    margin: 16px 0;
}

.profile-season-control label {
    display: flex;
    flex-direction: column;
    gap: 8px;
    color: #081f43;
    font-weight: 600;
}

.profile-season-control select {
    max-width: 250px;
    padding: 10px 14px;
    border: 1px solid #c7d7eb;
    border-radius: 8px;
    background: #ffffff;
    color: #081f43;
}

.profile-game-list {
    display: grid;
    grid-template-columns:
        repeat(auto-fit, minmax(min(100%, 280px), 1fr));
    gap: 13px;
}

@media (max-width: 540px) {
    .analytics-tabs {
        gap: 6px;
    }

    .analytics-tabs .analytics-tab {
        flex: 1 1 auto;
        padding: 10px 12px;
    }

    .directory-grid,
    .profile-game-list {
        grid-template-columns: 1fr;
    }

    .profile-stat strong {
        font-size: 20px;
    }
}
"""

save(file, s)


# ============================================================
# 5. Team and player regression tests
# ============================================================

file = "speed/api/test/teams-players.test.js"

if (ROOT / file).exists():
    raise RuntimeError("Teams and Players tests already exist")

save(file, r"""
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

import {
    canonicalPlayers,
    canonicalPlayer,
    canonicalTeamById,
    searchDirectory
} from '../src/catalog.js';

import { createApp } from '../src/app.js';

const players = [
    {
        player_id: 'judgeaa01',
        retro_player_id: 'judga001',
        name: 'Aaron Judge'
    },
    {
        player_id: 'judga001',
        name: 'Aaron Judge'
    },
    {
        player_id: 'other001',
        name: 'Aaron Judge'
    },
    {
        player_id: 'ohtansh01',
        name: 'Shohei Ohtani'
    }
];

const teams = [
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
        season: 2025
    },
    {
        team_id_system: 'retro',
        lookup_team_id: 'CHA',
        team_code: 'CHA',
        team_name: 'Chicago White Sox',
        season: 2025
    }
];

async function withCatalog(run) {
    const dir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'sf-directory-')
    );

    const old = process.env.HISTORY_CATALOG_DIR;

    process.env.HISTORY_CATALOG_DIR = dir;

    try {
        for (const [name, rows] of [
            ['teams', teams],
            ['players', players]
        ]) {
            fs.writeFileSync(
                path.join(dir, `${name}.ndjson`),
                rows.map(row => JSON.stringify(row))
                    .join('\n') + '\n'
            );
        }

        await run();

    } finally {
        fs.rmSync(dir, {
            recursive: true,
            force: true
        });

        if (old === undefined) {
            delete process.env.HISTORY_CATALOG_DIR;
        } else {
            process.env.HISTORY_CATALOG_DIR = old;
        }
    }
}

async function listen(server) {
    await new Promise(resolve =>
        server.listen(0, '127.0.0.1', resolve)
    );

    return `http://127.0.0.1:${server.address().port}`;
}

async function close(server) {
    server.closeAllConnections?.();

    await new Promise(resolve =>
        server.close(resolve)
    );
}

test('player identity merges explicit aliases, not names', async () => {
    await withCatalog(() => {
        const rows = canonicalPlayers();

        assert.equal(rows.length, 3);

        assert.equal(
            canonicalPlayer('judga001').player_id,
            'judgeaa01'
        );

        assert.equal(
            canonicalPlayer('other001').player_id,
            'other001'
        );
    });
});

test('player directory supports names and pagination', async () => {
    await withCatalog(() => {
        const result = searchDirectory({
            type: 'players',
            q: 'Judge Aaron',
            page: 1,
            limit: 1
        });

        assert.equal(result.total, 2);
        assert.equal(result.data.length, 1);
        assert.equal(result.hasNext, true);
    });
});

test('team directory uses canonical team-season rows', async () => {
    await withCatalog(() => {
        const result = searchDirectory({
            type: 'teams',
            season: 2025
        });

        assert.equal(result.total, 2);

        assert.equal(
            canonicalTeamById(2025, 'NYA').team_name,
            'New York Yankees'
        );
    });
});

test('directory rejects invalid season and page values', () => {
    assert.throws(() =>
        searchDirectory({
            type: 'teams',
            season: 'invalid'
        }),
        /Invalid team season/
    );

    assert.throws(() =>
        searchDirectory({
            type: 'players',
            page: -1
        }),
        /Invalid directory pagination/
    );
});

test('team and player directory HTTP routes work', async () => {
    await withCatalog(async () => {
        const { server } = createApp();
        const base = await listen(server);

        try {
            const t = await fetch(
                base + '/api/history/teams?season=2025'
            );

            assert.equal(t.status, 200);
            assert.equal((await t.json()).total, 2);

            const p = await fetch(
                base + '/api/history/players?q=Ohtani'
            );

            assert.equal(p.status, 200);
            assert.equal((await p.json()).total, 1);

        } finally {
            await close(server);
        }
    });
});

test('profile routes retrieve team and player statistics', async () => {
    await withCatalog(async () => {
        const b64 = value =>
            Buffer.from(String(value)).toString('base64');

        const row = (key, qualifier, value) => ({
            key: b64(key),
            Cell: [{
                column: b64(qualifier),
                $: b64(value)
            }]
        });

        const mock = http.createServer((req, res) => {
            const url = decodeURIComponent(req.url);

            res.setHeader(
                'Content-Type',
                'application/json'
            );

            if (url.includes('sf:catalog/active')) {
                return res.end(JSON.stringify({
                    Row: [
                        row(
                            'active',
                            'd:snapshot',
                            'serving_all_001'
                        )
                    ]
                }));
            }

            if (
                url.includes('team_season__') &&
                url.includes('retro|NYA|2025')
            ) {
                return res.end(JSON.stringify({
                    Row: [
                        row(
                            'retro|NYA|2025',
                            'd:json',
                            JSON.stringify({
                                wins: 90,
                                losses: 72
                            })
                        )
                    ]
                }));
            }

            if (
                url.includes('player_profile__') &&
                url.endsWith('/judgeaa01')
            ) {
                return res.end(JSON.stringify({
                    Row: [
                        row(
                            'judgeaa01',
                            'd:json',
                            JSON.stringify({
                                name: 'Aaron Judge'
                            })
                        )
                    ]
                }));
            }

            if (
                url.includes('player_stats__') &&
                url.endsWith('/judga001|2025')
            ) {
                return res.end(JSON.stringify({
                    Row: [
                        row(
                            'judga001|2025',
                            'd:json',
                            JSON.stringify({
                                home_runs: 53,
                                hits: 150
                            })
                        )
                    ]
                }));
            }

            res.statusCode = 404;
            res.end('{}');
        });

        const old = process.env.HBASE_REST_URL;

        process.env.HBASE_REST_URL =
            await listen(mock);

        const { server } = createApp();
        const base = await listen(server);

        try {
            const teamResponse = await fetch(
                base +
                '/api/history/team-profile/2025/NYA'
            );

            const team = await teamResponse.json();

            assert.equal(teamResponse.status, 200);
            assert.equal(team.detailed, true);
            assert.equal(team.data.wins, 90);

            const playerResponse = await fetch(
                base +
                '/api/history/player-profile/judgeaa01' +
                '?season=2025'
            );

            const player = await playerResponse.json();

            assert.equal(playerResponse.status, 200);
            assert.equal(player.profileAvailable, true);
            assert.equal(player.statsAvailable, true);
            assert.equal(player.stats.home_runs, 53);

        } finally {
            await close(server);
            await close(mock);

            if (old === undefined) {
                delete process.env.HBASE_REST_URL;
            } else {
                process.env.HBASE_REST_URL = old;
            }
        }
    });
});
""")


# ============================================================
# Apply all validated changes
# ============================================================

for relative, content in changes.items():
    target = ROOT / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content)

    print(f"Updated: {relative}")

print()
print("Teams and Players update completed.")
print("Review git diff, then run tests and build.")
