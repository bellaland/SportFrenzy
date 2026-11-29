import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultDir = fileURLToPath(new URL('../catalog/', import.meta.url));
const files = { games: 'games.ndjson', players: 'players.ndjson', teams: 'teams.ndjson' };
const cache = new Map();

export function catalogDirectory() { return process.env.HISTORY_CATALOG_DIR || defaultDir; }

function readJson(name) {
    try { return JSON.parse(fs.readFileSync(path.join(catalogDirectory(), name), 'utf8')); }
    catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
export function overviewCatalog() {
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
}
export function modelMetrics() { return readJson('model_metrics.json'); }

export function forecastCatalog() {
    const exportData = readJson('forecast_predictions.json');
    if (!exportData || exportData.status !== 'model_inference' || !Array.isArray(exportData.predictions)) return null;
    return { ...exportData, predictions: exportData.predictions.filter(p =>
            p && typeof p.eventId === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p.gameDate)
            && Number.isFinite(p.predictedAttendance) && p.predictedAttendance > 0
            && p.model === 'gradient_boosted_trees'
            && (p.homeWinProbability == null && p.awayWinProbability == null ||
                (Number.isFinite(p.homeWinProbability) && Number.isFinite(p.awayWinProbability) &&
                 p.homeWinProbability >= 0 && p.homeWinProbability <= 1 &&
                 p.awayWinProbability >= 0 && p.awayWinProbability <= 1 &&
                 Math.abs(p.homeWinProbability + p.awayWinProbability - 1) < 0.002))) };
}


function load(type) {
    const file = path.join(catalogDirectory(), files[type]);
    if (!files[type]) throw new Error('Invalid search category');
    let stat;
    try { stat = fs.statSync(file); }
    catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    const saved = cache.get(file);
    if (saved?.mtimeMs === stat.mtimeMs && saved.size === stat.size) return saved.rows;
    const rows = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((line, i) => {
        try { return JSON.parse(line); }
        catch { throw new Error(`Malformed catalog ${type}, line ${i + 1}`); }
    });
    cache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, rows });
    return rows;
}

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

export function knownHistoricalGame(gameId) {
    if (typeof gameId !== 'string' || !gameId || gameId.length > 100) return false;
    const games = load('games');
    return Boolean(games?.some(game => game.game_id === gameId));
}

export function playerDisplayName(playerId) {
    if (!playerId) return null;
    const rows = load('players');
    const key = String(playerId);
    const match = rows?.find(row => String(row.player_id || '') === key ||
        String(row.retro_player_id || '') === key);
    return match?.name || [match?.first_name, match?.last_name].filter(Boolean).join(' ') || null;
}

export function catalogStatus() {
    return Object.fromEntries(Object.keys(files).map(k => [k, Boolean(load(k))]));
}
function clean(text) { return String(text ?? '').toLowerCase().trim().replace(/\s+/g, ' '); }
export function searchCatalog({ type = 'games', q = '', date = '', season = '', limit = 30 }) {
    if (!files[type]) { const e = new Error('Invalid search category'); e.status = 400; throw e; }
    if (q.length > 100) { const e = new Error('Search is too long'); e.status = 400; throw e; }
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) { const e = new Error('Invalid date'); e.status = 400; throw e; }
    if (season && !/^\d{4}$/.test(season)) { const e = new Error('Invalid season'); e.status = 400; throw e; }
    const rows = type === 'teams'
        ? canonicalTeams(season || null)
        : load(type);
    if (!rows) return { ready: false, data: [], reason: `Export the Spark Gold ${type} catalog on the cluster and copy it to api/catalog/` };
    const term = clean(q);
    const take = Math.min(50, Math.max(1, Number(limit) || 30));
    const fields = type === 'games' ? ['home_team_name', 'away_team_name', 'home_team_code', 'away_team_code', 'game_id']
        : type === 'players' ? ['name', 'first_name', 'last_name', 'player_id', 'retro_player_id']
            : ['team_name', 'team_code', 'lookup_team_id', 'franchise_id'];
    const matched = [];
    for (const row of rows) {
        if (date && row.game_date !== date && type === 'games') continue;
        if (season && String(row.season) !== season && type !== 'players') continue;
        const hay = [
            ...fields.map(f => clean(row[f])),
            ...(type === 'teams'
                ? (row.aliases || []).map(clean)
                : [])
        ].filter(Boolean).join(' ');
        if (term && !hay.includes(term)) continue;
        matched.push(row);
        if (matched.length >= take) break;
    }
    return { ready: true, data: matched, limited: matched.length >= take };
}

let recentSource = null;
let recentRows = [];
export function recentCatalogGames(limit = 8) {
    const rows = load('games');
    if (!rows) return { ready: false, data: [], source: 'spark_gold_catalog',
        reason: 'The Spark Gold games catalog is missing. Copy games.ndjson to api/catalog/.' };
    if (rows !== recentSource) {
        recentSource = rows;
        recentRows = rows
            .filter(row => typeof row.game_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.game_date)
                && row.home_runs != null && row.away_runs != null
                && Number.isFinite(Number(row.home_runs)) && Number.isFinite(Number(row.away_runs))
                && row.completed_result !== false)
            .sort((a, b) => b.game_date.localeCompare(a.game_date)
                || String(a.game_id || '').localeCompare(String(b.game_id || '')));
    }
    const cap = Math.min(24, Math.max(1, Math.floor(Number(limit) || 8)));
    return { ready: true, source: 'spark_gold_catalog',
        label: 'Historical completed MLB games — not live SportStats scores',
        data: recentRows.slice(0, cap) };
}


// Cache verified completed MLB game identifiers
// for batch-speed reconciliation.
let completedMlbSource = null;
let completedMlbIds = new Set();

export function completedMlbGameIds() {
    const rows = load('games');

    if (!rows) {
        throw new Error('Historical catalog unavailable');
    }

    if (completedMlbSource !== rows) {
        completedMlbIds = new Set(
            rows.filter(row =>
                /^mlb_\\d+$/.test(row.game_id) &&
                row.home_runs != null &&
                row.away_runs != null &&
                row.completed_result !== false
            ).map(row => row.game_id)
        );

        completedMlbSource = rows;
    }

    return completedMlbIds;
}
