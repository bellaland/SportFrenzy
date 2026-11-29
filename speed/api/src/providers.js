import { createUpdate, stableHash } from './contract.js';

const toNullableNumber = value => value === null || value === undefined || value === '' || !Number.isFinite(Number(value))
    ? null : Number(value);

export function normalizeTicketmaster(payload) {
    const events = payload?._embedded?.events ?? [];
    if (!Array.isArray(events)) throw new Error('Ticketmaster events is not an array');
    return events.filter(e => e && e.id).map(e => {
        const venue = e._embedded?.venues?.[0];
        const data = {
            eventId: String(e.id), name: e.name || 'Unnamed event',
            startAt: e.dates?.start?.dateTime ?? null,
            localDate: e.dates?.start?.localDate ?? null,
            timezone: e.dates?.timezone ?? venue?.timezone ?? null,
            status: e.dates?.status?.code ?? 'unknown',
            venue: venue?.name ?? null, city: venue?.city?.name ?? null,
            url: e.url ?? null
        };
        return { kind: 'event', source: 'ticketmaster', entityId: `ticketmaster:${e.id}`,
            data, sourceUpdatedAt: null };
    });
}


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

    if (d.mlbGameId != null) {
        return `mlb:${d.mlbGameId}`;
    }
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

    if (payload?.success === false) throw new Error('SportStatsAPI returned success=false');
    if (payload?.data !== undefined && !Array.isArray(payload.data)) throw new Error('SportStats matches is not an array');
    const matches = Array.isArray(payload?.data) ? payload.data : (Array.isArray(payload) ? payload : []);
    return matches.filter(m => {
        const league = String(m.league_name ?? m.league ?? '');
        const code = String(m.league_code ?? m.league_id ?? m.division_code ?? '');
        return /\bMLB\b/i.test(league) || (leagueCode && code === String(leagueCode));
    }).filter(m => m.id != null || m.match_id != null || m.code != null).map(m => {
        const id = String(m.id ?? m.match_id ?? m.code);
        const data = {
            matchId: id, league: m.league_name ?? null,
            homeTeam: m.home_team?.name ?? m.home_team?.display_name ?? null,
            awayTeam: m.away_team?.name ?? m.away_team?.display_name ?? null,
            homeScore: toNullableNumber(m.home_team?.score ?? m.home_score),
            awayScore: toNullableNumber(m.away_team?.score ?? m.away_score),
            status: String(m.status_code ?? m.status ?? 'unknown'),
            statusText: String(m.status ?? m.status_name ?? m.status_code ?? 'unknown'),
            completed: /^(finished|final|completed|complete|ft|ended|closed|post)$/i.test(String(m.status ?? m.status_name ?? m.status_code ?? '').trim())
                && toNullableNumber(m.home_team?.score ?? m.home_score) != null
                && toNullableNumber(m.away_team?.score ?? m.away_score) != null,
            startAt: m.start_at ?? (m.start_date && m.start_time ? `${m.start_date}T${m.start_time}Z` : (m.start_date ?? m.date ?? null)),
            queryDate: m.start_date ?? m.date ?? null,
            // provider-reported source freshness (if available), not our poll timestamp
            leagueCode: m.league_code ?? null
        };
        return { kind: 'score', source: 'sportstats', entityId: `sportstats:${id}`,
            data, sourceUpdatedAt: m.updated_at ?? null };
    });
}

export class ChangeDetector {
    constructor(maxEntries = 30000) { this.seen = new Map(); this.maxEntries = maxEntries; }
    identity(sourceRecord) {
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
    }
}

export async function getJson(url, headers = {}) {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`Provider returned HTTP ${res.status}`);
    return res.json();
}

export async function fetchTicketmaster(keyword, key) {
    if (!key) throw new Error('TICKETMASTER_API_KEY not configured');
    const url = new URL('https://app.ticketmaster.com/discovery/v2/events.json');
    url.searchParams.set('apikey', key);
    url.searchParams.set('countryCode', 'US');
    url.searchParams.set('keyword', keyword);
    url.searchParams.set('size', '50');
    return normalizeTicketmaster(await getJson(url));
}

export async function fetchSportstats(date, key, leagueCode) {
    if (!key) throw new Error('SPORTSTATS_API_KEY not configured');
    const url = new URL('https://api.sportstatsapi.com/api/v1/baseball/matches');
    url.searchParams.set('date', date);
    url.searchParams.set('league_id', leagueCode || 'l2k4');
    return normalizeSportstats(await getJson(url, { Authorization: `Bearer ${key}` }), leagueCode);
}

export function chicagoDate(now = new Date()) {
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' });
    const p = Object.fromEntries(fmt.formatToParts(now).map(part => [part.type, part.value]));
    return `${p.year}-${p.month}-${p.day}`;
}
