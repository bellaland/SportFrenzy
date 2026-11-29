import { createHash } from 'node:crypto';
const VIEWS = new Set([
    'game_by_id', 'games_by_date', 'team_season', 'head_to_head',
    'player_profile', 'player_stats', 'leaderboard', 'game_plays'
]);
const tablePart = value => /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(value);
const decode = data => Buffer.from(data, 'base64').toString('utf8');

function decodeRows(payload) {
    return (payload?.Row ?? []).flatMap(row => {
        const cell = row?.Cell?.find(c => decode(c.column ?? '') === 'd:json');
        if (!cell) return [];
        return [{ rowKey: decode(row.key), data: JSON.parse(decode(cell.$)) }];
    });
}

function getBase() {
    const base = process.env.HBASE_REST_URL?.trim();
    if (!base) {
        const err = new Error('Historical HBase unavailable: configure HBASE_REST_URL and an SSH tunnel to the private HBase REST gateway');
        err.status = 503; throw err;
    }
    const u = new URL(base);
    const privateAllowed = process.env.ALLOW_PRIVATE_HBASE === 'true' &&
        Boolean(process.env.HBASE_PRIVATE_HOST) && u.hostname === process.env.HBASE_PRIVATE_HOST &&
        u.protocol === 'http:' && u.port === '8070' && !u.username && !u.password &&
        u.pathname === '/' && !u.search && !u.hash;
    if (!privateAllowed && !['127.0.0.1', 'localhost', '::1'].includes(u.hostname)) {
        const err = new Error('HBASE_REST_URL must target loopback via a private SSH tunnel');
        err.status = 503; throw err;
    }
    return base.replace(/\/$/, '');
}

async function requestRows(table, rowSpec, search = '') {
    const url = `${getBase()}/${encodeURIComponent(table)}/${rowSpec}${search}`;
    let response;
    try {
        response = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
    } catch (err) {
        const e = new Error(`Cannot reach private HBase REST gateway: ${err.message}`);
        e.status = 503; throw e;
    }
    if (response.status === 404 || response.status === 204) return [];
    if (!response.ok) {
        const e = new Error(`HBase REST returned HTTP ${response.status}`);
        e.status = 502; throw e;
    }
    return decodeRows(await response.json());
}

export async function activeSnapshot() {
    const ns = process.env.HBASE_NAMESPACE || 'sf';
    if (!tablePart(ns)) throw new Error('Invalid HBase namespace');
    const base = getBase();
    const url = `${base}/${encodeURIComponent(`${ns}:catalog`)}/active`;
    let res;
    try {
        res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
    } catch (error) {
        const e = new Error(`Cannot reach private HBase REST gateway. Check the SSH tunnel to ${base}: ${error.message}`);
        e.status = 503;
        throw e;
    }
    if (!res.ok) throw new Error(`Active catalog lookup failed: HTTP ${res.status}`);
    const body = await res.json();
    const cell = body?.Row?.[0]?.Cell?.find(c => decode(c.column || '') === 'd:snapshot');
    const snapshot = cell && decode(cell.$);
    if (!snapshot || !tablePart(snapshot)) throw new Error('No valid active serving snapshot in sf:catalog');
    return snapshot;
}

async function servingTable(view) {
    if (!VIEWS.has(view)) throw new Error('Unsupported historical view');
    const namespace = process.env.HBASE_NAMESPACE || 'sf';
    const snapshot = await activeSnapshot();
    return `${namespace}:${view}__${snapshot}`;
}

export async function historicalView(view, key) {
    if (typeof key !== 'string' || !key || key.length > 256 || /[\/*\x00-\x1f]/.test(key)) {
        const e = new Error('Invalid HBase row key'); e.status = 400; throw e;
    }
    const table = await servingTable(view);
    const rows = await requestRows(table, encodeURIComponent(key));
    return rows.find(r => r.rowKey === key)?.data ?? null;
}

export async function historicalPrefix(view, prefix, limit = 30) {
    if (!['games_by_date', 'leaderboard', 'game_plays'].includes(view)) throw new Error('Unsupported prefix scan');
    if (!/^[A-Za-z0-9_|]{1,100}$/.test(prefix)) {
        const e = new Error('Invalid historical scan prefix'); e.status = 400; throw e;
    }
    const maximum = view === 'game_plays' ? 1000 : 100;
    const count = Math.min(
        maximum,
        Math.max(1, Math.floor(Number(limit) || 30))
    );
    const table = await servingTable(view);
    const rows = await requestRows(table, `${encodeURIComponent(prefix)}*`, `?limit=${count}`);
    return rows.filter(r => r.rowKey.startsWith(prefix)).slice(0, count).map(r => r.data);
}

export async function historicalGamesOnDate(date, limit = 30) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00Z`))) {
        const e = new Error('Invalid date (use YYYY-MM-DD)'); e.status = 400; throw e;
    }
    const prefix = date.replaceAll('-', '') + '|';
    return historicalPrefix('games_by_date', prefix, limit);
}

export async function historicalLeaderboard(season, metric, limit = 15) {
    if (!/^\d{4}$/.test(String(season)) || !['home_runs', 'hits', 'pitching_strikeouts'].includes(metric)) {
        const e = new Error('Invalid season or leaderboard metric'); e.status = 400; throw e;
    }
    return historicalPrefix('leaderboard', `${season}|${metric}|`, limit);
}

export const historicalGame = gameId => historicalView('game_by_id', gameId);

export async function historicalPlays(gameId, limit = 60) {
    if (!/^[A-Za-z0-9_]{5,80}$/.test(gameId)) {
        const e = new Error('Invalid game ID'); e.status = 400; throw e;
    }
    const salt = createHash('sha256').update(gameId).digest('hex').slice(0, 1);
    const rows = await historicalPrefix(
        'game_plays',
        `${salt}|${gameId}|`,
        Math.min(limit, 1000)
    );

    return rows.sort((a, b) =>
        Number(a.play_ordinal ?? 0) -
        Number(b.play_ordinal ?? 0)
    );
}
export async function catalogMetadata() {
    const ns = process.env.HBASE_NAMESPACE || 'sf';
    if (!tablePart(ns)) throw new Error('Invalid HBase namespace');
    const base = getBase();
    const res = await fetch(`${base}/${encodeURIComponent(`${ns}:catalog`)}/active`, {
        headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(12000)
    });
    if (!res.ok) throw new Error(`Active catalog lookup failed: HTTP ${res.status}`);
    const cells = (await res.json())?.Row?.[0]?.Cell ?? [];
    const record = Object.fromEntries(cells.map(c => [decode(c.column || '').replace(/^d:/, ''), decode(c.$ || '')]));
    if (!record.snapshot || !tablePart(record.snapshot)) throw new Error('Missing active serving snapshot');
    return { snapshot: record.snapshot, batchRun: record.batch_run ?? null,
        extendedRun: record.extended_run ?? null, updatedAt: record.updated_at ?? null };
}


// Mutable speed-layer tables, separate from historical snapshots.
const SPEED_VIEWS = Object.freeze({
    games: 'bellahe_live_game_state',
    events: 'bellahe_live_event_state'
});

export async function persistentSpeedRows(view) {
    if (!Object.hasOwn(SPEED_VIEWS, view)) {
        throw new Error('Unsupported speed view');
    }

    const table = encodeURIComponent(
        `sf:${SPEED_VIEWS[view]}`
    );

    const pageSize = 500;
    const result = new Map();

    let start = null;

    for (let page = 0; page < 100; page++) {

        const query = new URLSearchParams({
            column: 'd:json',
            limit: String(pageSize + 1)
        });

        if (start !== null) {
            query.set('startrow', start);
        }

        const response = await fetch(
            `${getBase()}/${table}/*?${query}`,
            {
                headers: {
                    Accept: 'application/json'
                },
                signal: AbortSignal.timeout(15000)
            }
        );

        if (response.status === 204) {
            return [...result.values()];
        }

        if (!response.ok) {
            throw new Error(
                `Persistent speed view HTTP ${response.status}`
            );
        }

        const rows = decodeRows(
            await response.json()
        );

        if (!rows.length) {
            return [...result.values()];
        }

        for (const row of rows) {
            result.set(row.rowKey, row.data);
        }

        const last = rows.at(-1).rowKey;

        if (rows.length < pageSize + 1) {
            return [...result.values()];
        }

        if (last === start) {
            throw new Error(
                'Speed view pagination did not advance'
            );
        }

        start = last;
    }

    throw new Error(
        'Speed view scan exceeded its safety limit'
    );
}


// Feedback data is read only by the API; user keys are never accepted from clients.
function feedbackTable() {
    return process.env.NODE_ENV !== 'production' && process.env.FEEDBACK_SMOKE_READ === 'true'
        ? 'sf:bellahe_feedback_smoke_v1' : 'sf:bellahe_feedback_v1';
}
export async function feedbackViewRow(key) {
    if (!/^[A-Za-z0-9_|-]{3,500}$/.test(key)) throw new Error('Invalid feedback row');
    const rows = await requestRows(feedbackTable(),encodeURIComponent(key));
    return rows.find(row=>row.rowKey===key)?.data ?? null;
}
export async function feedbackViewPrefix(prefix) {
    if (!/^u\|[a-f0-9]{64}\|$/.test(prefix)) throw new Error('Invalid feedback prefix');
    const rows = await requestRows(feedbackTable(),`${encodeURIComponent(prefix)}*`,'?limit=1001');
    if (rows.length>=1001) throw Object.assign(new Error('Review page limit exceeded'),{status:503});
    return rows.filter(row=>row.rowKey.startsWith(prefix)).map(row=>row.data);
}
