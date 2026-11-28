import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';

async function listen(server) {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${server.address().port}`;
}

async function shutdown(server) {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
}

test('HBase outage falls back to real Gold games; recent results exclude incomplete games; ML metrics unaffected', async () => {
    const originalBase = process.env.HBASE_REST_URL;
    const originalCatalog = process.env.HISTORY_CATALOG_DIR;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sportfrenzy-gold-'));
    const games = [
        { game_id: 'A', game_date: '2025-07-04', home_team_name: 'Alpha', away_team_name: 'Bravo', home_runs: 2, away_runs: 1, completed_result: true },
        { game_id: 'B', game_date: '2025-09-27', home_team_name: 'Charlie', away_team_name: 'Delta', home_runs: 3, away_runs: 5, completed_result: true },
        { game_id: 'C', game_date: '2025-10-01', home_team_name: 'Echo', away_team_name: 'Foxtrot', home_runs: null, away_runs: null, completed_result: false }
    ];
    fs.writeFileSync(path.join(dir, 'games.ndjson'), games.map(x => JSON.stringify(x)).join('\n') + '\n');
    fs.writeFileSync(path.join(dir, 'model_metrics.json'), JSON.stringify({ task: 'pregame_attendance_regression', status: 'evaluated_not_served', models: [{ model: 'gradient_boosted_trees', mae: 3839.66 }] }));
    process.env.HISTORY_CATALOG_DIR = dir;
    process.env.HBASE_REST_URL = 'http://127.0.0.1:1'; // Deliberately disconnected local tunnel.
    const { server } = createApp();
    const url = await listen(server);
    try {
        const searchResponse = await fetch(`${url}/api/history/search?type=games&date=2025-07-04&limit=8`);
        assert.equal(searchResponse.status, 200);
        const search = await searchResponse.json();
        assert.equal(search.source, 'spark_gold_catalog_fallback');
        assert.equal(search.hbaseAvailable, false);
        assert.equal(search.data.length, 1);
        assert.equal(search.data[0].game_id, 'A');
        assert.match(search.warning, /HBase gateway unavailable/);

        const recentResponse = await fetch(`${url}/api/history/recent?limit=8`);
        assert.equal(recentResponse.status, 200);
        const recent = await recentResponse.json();
        assert.equal(recent.source, 'spark_gold_catalog');
        assert.deepEqual(recent.data.map(x => x.game_id), ['B', 'A']);
        assert.match(recent.label, /not live SportStats/);

        const statusResponse = await fetch(`${url}/api/history/status`);
        assert.equal(statusResponse.status, 200);
        const status = await statusResponse.json();
        assert.equal(status.connected, false);
        assert.equal(status.snapshot, null);
        assert.match(status.error, /SSH tunnel/);

        const badDate = await fetch(`${url}/api/history/search?type=games&date=not-a-date`);
        assert.equal(badDate.status, 400); // Input errors must not be masked by fallback.

        const ml = await (await fetch(`${url}/api/ml/status`)).json();
        assert.equal(ml.trained, true);
        assert.equal(ml.data.models[0].mae, 3839.66);
        assert.equal(ml.data.status, 'evaluated_not_served');
    } finally {
        await shutdown(server);
        fs.rmSync(dir, { recursive: true, force: true });
        if (originalBase === undefined) delete process.env.HBASE_REST_URL;
        else process.env.HBASE_REST_URL = originalBase;
        if (originalCatalog === undefined) delete process.env.HISTORY_CATALOG_DIR;
        else process.env.HISTORY_CATALOG_DIR = originalCatalog;
    }
});
