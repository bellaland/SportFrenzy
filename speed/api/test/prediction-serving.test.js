import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { normalizeSportstats } from '../src/providers.js';

async function listen(server) {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${server.address().port}`;
}

test('forecast API serves only verified Spark inference outputs, never evaluation-only metrics', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-inference-'));
    const old = process.env.HISTORY_CATALOG_DIR;
    process.env.HISTORY_CATALOG_DIR = dir;
    fs.writeFileSync(path.join(dir, 'model_metrics.json'), JSON.stringify({ task:'pregame_attendance_regression', models:[{mae:3839.66}] }));
    const { server } = createApp();
    const root = await listen(server);
    try {
        let result = await (await fetch(root + '/api/predictions')).json();
        assert.equal(result.ready, false);
        assert.deepEqual(result.data, []);
        assert.match(result.reason, /Run Spark inference/);
        const missing = await fetch(root + '/api/predictions/example-id');
        assert.equal(missing.status, 404);
        fs.writeFileSync(path.join(dir, 'forecast_predictions.json'), JSON.stringify({
            generatedAt: '2026-11-27T10:00:00Z', status: 'model_inference', model: 'gradient_boosted_trees',
            predictions: [
                { eventId: 'example-id', model: 'gradient_boosted_trees', gameDate: '2027-09-14', predictedAttendance: 33000 },
                { eventId: 'bad-id', model: 'gradient_boosted_trees', gameDate: '2027-09-15', predictedAttendance: null },
            ]
        }));
        result = await (await fetch(root + '/api/predictions')).json();
        assert.equal(result.ready, true);
        assert.equal(result.data.length, 1);
        assert.equal(result.data[0].predictedAttendance, 33000);
        const selected = await (await fetch(root + '/api/predictions/example-id')).json();
        assert.equal(selected.data.eventId, 'example-id');
        const skipped = await fetch(root + '/api/predictions/bad-id');
        assert.equal(skipped.status, 404);
    } finally {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(dir, { recursive: true, force: true });
        if (old === undefined) delete process.env.HISTORY_CATALOG_DIR;
        else process.env.HISTORY_CATALOG_DIR = old;
    }
});

test('completed SportStats games require terminal status and both final scores', () => {
    const records = normalizeSportstats({ data: [
            { id: 'g1', league_name: 'MLB', status_code: 3, status: 'Finished',
                home_team: { score: 4 }, away_team: { score: 1 } },
            { id: 'g2', league_name: 'MLB', status: 'Live',
                home_team: { score: 2 }, away_team: { score: 1 } },
            { id: 'g3', league_name: 'MLB', status: 'Finished',
                home_team: { score: 2 }, away_team: { score: null } },
        ]});
    assert.deepEqual(records.map(x => x.data.completed), [true, false, false]);
});
