import test from 'node:test';
import assert from 'node:assert/strict';
import { createUpdate, validateUpdate } from '../src/contract.js';
import { ChangeDetector, normalizeSportstats, normalizeTicketmaster } from '../src/providers.js';
import { FeedStore } from '../src/store.js';
import { createApp } from '../src/app.js';

const score = { kind: 'score', source: 'demo', entityId: 'demo:test', data: { homeScore: 2, awayScore: 1, homeTeam: 'H', awayTeam: 'A' }, isReplay: true };

test('valid envelope and duplicate protection', () => {
    const msg = createUpdate(score); validateUpdate(msg);
    const store = new FeedStore();
    assert.equal(store.ingest(msg), true); assert.equal(store.ingest(msg), false);
    assert.equal(store.snapshot().replayGames.length, 1);
    assert.equal(store.snapshot().games.length, 0);
});

test('normalizes Ticketmaster without inventing price fields', () => {
    const rows = normalizeTicketmaster({ _embedded: { events: [{ id: 'abc', name: 'Demo game', dates: { start: { localDate: '2027-01-05' } } }] } });
    assert.equal(rows[0].entityId, 'ticketmaster:abc');
    assert.equal(rows[0].data.localDate, '2027-01-05');
    assert.equal(Object.hasOwn(rows[0].data, 'price'), false);
});

test('normalizes MLB score and skips non-MLB records', () => {
    const rows = normalizeSportstats({ success: true, data: [
            { id: 1, league_name: 'USA: MLB', home_team: { name: 'H', score: '3' }, away_team: { name: 'A', score: null }, status_code: 'finished' },
            { id: 2, league_name: 'Japanese Baseball', home_team: {}, away_team: {} }
        ] });
    assert.equal(rows.length, 1); assert.equal(rows[0].data.homeScore, 3); assert.equal(rows[0].data.awayScore, null);
});

test('change detector emits only changed state', () => {
    const detector = new ChangeDetector();
    assert.equal(detector.changed(score), true);
    assert.equal(detector.changed(score), false);
    assert.equal(detector.changed({ ...score, data: { ...score.data, homeScore: 4 } }), true);
});

test('HTTP health, dev ingress and SSE snapshot', async () => {
    const { server } = createApp({ devToken: 'unit-test-token' });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    try {
        const health = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
        assert.equal(health.status, 'ok');
        const unauthorized = await fetch(`http://127.0.0.1:${port}/api/dev/ingest`, { method: 'POST', body: '{}' });
        assert.equal(unauthorized.status, 403);
        const publish = await fetch(`http://127.0.0.1:${port}/api/dev/ingest`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dev-Token': 'unit-test-token' }, body: JSON.stringify(createUpdate(score))
        });
        assert.equal(publish.status, 202);
        const games = await (await fetch(`http://127.0.0.1:${port}/api/replay/games`)).json();
        assert.equal(games.data.length, 1);
        const controller = new AbortController();
        const sse = await fetch(`http://127.0.0.1:${port}/api/stream`, { signal: controller.signal });
        const reader = sse.body.getReader();
        const first = new TextDecoder().decode((await reader.read()).value);
        assert.match(first, /event: snapshot/);
        controller.abort();
    } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

