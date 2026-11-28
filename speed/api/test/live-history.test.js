import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/app.js';
import { createPoller } from '../src/polling.js';
import { fetchSportstats, normalizeSportstats } from '../src/providers.js';

const b64 = text => Buffer.from(String(text)).toString('base64');
const wrap = (key, qualifier, json) => ({ key: b64(key), Cell: [{ column: b64(qualifier), $: b64(json) }] });
const jsonCell = (key, obj) => wrap(key, 'd:json', JSON.stringify(obj));

async function start(server) {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return server.address().port;
}
async function close(server) {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
}

test('historical game date and leaderboard pages resolve active catalog (base64 HBase REST)', async () => {
    const original = process.env.HBASE_REST_URL;
    const mockHBase = http.createServer((req, res) => {
        const url = decodeURIComponent(req.url || '');
        res.setHeader('Content-Type', 'application/json');
        if (url.includes('sf:catalog/active')) return res.end(JSON.stringify({ Row: [wrap('active', 'd:snapshot', 'serving_all_001')] }));
        if (url.includes('games_by_date__serving_all_001/20250704|*')) {
            return res.end(JSON.stringify({ Row: [jsonCell('20250704|TEST2025', {
                    game_id: 'TEST2025', game_date: '2025-07-04', away_runs: 3, home_runs: 4
                })] }));
        }
        if (url.includes('leaderboard__serving_all_001/2025|home_runs|*')) {
            return res.end(JSON.stringify({ Row: [jsonCell('2025|home_runs|00001|id1', { player_id: 'id1', rank: 1, value: 60, season: 2025, metric: 'home_runs' })] }));
        }
        res.statusCode = 404; res.end('{}');
    });
    const hbasePort = await start(mockHBase);
    process.env.HBASE_REST_URL = `http://127.0.0.1:${hbasePort}`;
    const { server } = createApp();
    const port = await start(server);
    try {
        const status = await (await fetch(`http://127.0.0.1:${port}/api/history/status`)).json();
        assert.equal(status.snapshot, 'serving_all_001');
        const games = await (await fetch(`http://127.0.0.1:${port}/api/history/games?date=2025-07-04`)).json();
        assert.equal(games.data.length, 1); assert.equal(games.data[0].game_id, 'TEST2025');
        const leaders = await (await fetch(`http://127.0.0.1:${port}/api/history/leaderboard?season=2025&metric=home_runs`)).json();
        assert.equal(leaders.data.length, 1); assert.equal(leaders.data[0].player_id, 'id1');
        const invalid = await fetch(`http://127.0.0.1:${port}/api/history/leaderboard?season=2025&metric=unexpected`);
        assert.equal(invalid.status, 400);
    } finally {
        await close(server); await close(mockHBase);
        if (original === undefined) delete process.env.HBASE_REST_URL;
        else process.env.HBASE_REST_URL = original;
    }
});

test('SportStatsAPI uses verified MLB league_id and returns normalized MLB scores', async () => {
    const original = globalThis.fetch;
    let called = '';
    globalThis.fetch = async (url, { headers }) => {
        called = String(url);
        assert.equal(headers.Authorization, 'Bearer fake-token');
        return { ok: true, json: async () => ({ success: true, data: [{
                    code: 'match123', league_code: 'l2k4', league_name: 'USA: MLB', start_date: '2026-09-27',
                    home_team: { name: 'Home', score: 6 }, away_team: { name: 'Away', score: 4 }
                }] }) };
    };
    try {
        const rows = await fetchSportstats('2026-09-27', 'fake-token', 'l2k4');
        assert.match(called, /league_id=l2k4/);
        assert.match(called, /date=2026-09-27/);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].data.homeScore, 6);
    } finally { globalThis.fetch = original; }
});

test('poller detects changes and exposes provider status without secrets', async () => {
    const messages = [];
    const env = { TICKETMASTER_API_KEY: 'hidden-ticket-key', SPORTSTATS_API_KEY: 'hidden-score-key', MLB_LEAGUE_CODE: 'l2k4' };
    const poller = createPoller({
        env, publish: async msg => messages.push(msg),
        loadTicketmaster: async () => [{ kind: 'event', source: 'ticketmaster', entityId: 'ticketmaster:evt1', data: { eventId: 'evt1', name: 'MLB event' } }],
        loadSportstats: async () => normalizeSportstats({ data: [{ code: 'x12', league_code: 'l2k4', home_team: { score: 2 }, away_team: { score: 1 } }] }, 'l2k4')
    });
    await poller.events(); await poller.scores('2026-09-27');
    assert.equal(messages.length, 2);
    await poller.events(); await poller.scores('2026-09-27');
    assert.equal(messages.length, 2);
    assert.equal(poller.status().sportstats.queryDate, '2026-09-27');
    assert.equal(JSON.stringify(poller.status()).includes('hidden-score-key'), false);
});
