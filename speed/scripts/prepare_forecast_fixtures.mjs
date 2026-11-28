#!/usr/bin/env node

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

function opt(flag, fallback) { const i = process.argv.indexOf(flag); return i >= 0 ? process.argv[i+1] : fallback; }
const api = opt('--api', 'http://127.0.0.1:4000');
const catalog = resolve(opt('--games', 'api/catalog/games.ndjson'));
const out = resolve(opt('--out', 'api/catalog/forecast_fixtures.json'));
const max = Math.min(100, Math.max(1, Number(opt('--limit', '50')) || 50));
const clean = name => String(name || '').toLowerCase().replace(/\([^)]*\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const aliases = new Map([
    ['los angeles angels', 'los angeles angels of anaheim'],
    ['oakland athletics', 'athletics'],
    ['sacramento athletics', 'athletics'],
    ['tampa bay devil rays', 'tampa bay rays'],
]);
export function identifyTeams(games) {
    const latest = new Map();
    for (const game of games) {
        if (Number(game.season) < 2025) continue;
        for (const side of ['home', 'away']) {
            const code = game[`${side}_team_code`];
            const name = game[`${side}_team_name`];
            if (code && name) latest.set(clean(name), { code, name });
        }
    }
    for (const [name, canonical] of aliases) if (latest.has(canonical)) latest.set(name, latest.get(canonical));
    return latest;
}
export function parseMatch(eventName, teams) {
    let parts = eventName.match(/^(.+?)\s+vs\.?\s+(.+)$/i);
    let order = 'home_away';
    if (!parts) { parts = eventName.match(/^(.+?)\s+(?:at|@)\s+(.+)$/i); order = 'away_home'; }
    if (!parts) return null;
    const first = teams.get(clean(parts[1]));
    const second = teams.get(clean(parts[2]));
    if (!first || !second || first.code === second.code) return null;
    return order === 'home_away' ? { home: first, away: second } : { home: second, away: first };
}

async function main() {
    const lines = readFileSync(catalog, 'utf8').split(/\r?\n/).filter(Boolean);
    const teams = identifyTeams(lines.map(x => JSON.parse(x)));
    if (teams.size < 28) throw new Error('2025 MLB team mapping missing from Gold catalog');
    const response = await fetch(`${api}/api/events`, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`Ticketmaster event API HTTP ${response.status}`);
    const raw = await response.json();
    if (!Array.isArray(raw.data)) throw new Error('API did not return an events array');
    const fixtures = [];
    const skipped = [];
    const today = new Date().toISOString().slice(0, 10);
    for (const event of raw.data) {
        const d = event.data || {};
        const id = String(d.eventId || event.entityId || '');
        const date = String(d.localDate || d.startAt?.slice(0, 10) || '');
        const pairing = parseMatch(String(d.name || ''), teams);
        if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < today || !pairing) {
            skipped.push({ eventId: id, eventName: d.name, reason: 'Not a future fixture with an unambiguous MLB matchup' });
            continue;
        }
        fixtures.push({ eventId: id, eventName: d.name, gameDate: date, homeTeamCode: pairing.home.code,
            awayTeamCode: pairing.away.code, homeTeam: pairing.home.name, awayTeam: pairing.away.name, venue: d.venue || null });
        if (fixtures.length >= max) break;
    }
    const payload = { source: 'Ticketmaster + 2025 Spark Gold team identity', convention: 'vs: first listed team is assumed home; at: second listed team is home; REVIEW ALL MATCHUPS',
        reviewed: false, generatedAt: new Date().toISOString(), fixtures, skipped };
    writeFileSync(out, JSON.stringify(payload, null, 2) + '\n');
    console.log(`Wrote ${fixtures.length} potential future fixtures to ${out}; skipped ${skipped.length}.`);
    console.log('REVIEW event names, home/away team codes, and dates before running Spark inference.');
}
if (process.argv[1]?.endsWith('prepare_forecast_fixtures.mjs')) main().catch(e => { console.error(e.message); process.exitCode = 1; });