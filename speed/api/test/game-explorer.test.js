
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    searchHistoricalGames,
    historicalGameSummary
} from '../src/catalog.js';

import { createApp } from '../src/app.js';

const records = [
    {
        game_id: 'NYA202507040',
        game_date: '2025-07-04',
        season: 2025,
        home_team_name: 'New York Yankees',
        home_team_code: 'NYA',
        away_team_name: 'Chicago White Sox',
        away_team_code: 'CHA',
        home_runs: 5,
        away_runs: 3,
        attendance: 42000
    },
    {
        game_id: 'CHA202507050',
        game_date: '2025-07-05',
        season: 2025,
        home_team_name: 'Chicago White Sox',
        home_team_code: 'CHA',
        away_team_name: 'New York Yankees',
        away_team_code: 'NYA',
        home_runs: 4,
        away_runs: 2,
        attendance: 30000
    },
    {
        game_id: 'NYA202407040',
        game_date: '2024-07-04',
        season: 2024,
        home_team_name: 'New York Yankees',
        away_team_name: 'Chicago White Sox'
    },
    {
        game_id: 'BOS202507040',
        game_date: '2025-07-04',
        season: 2025,
        home_team_name: 'Boston Red Sox',
        away_team_name: 'New York Yankees'
    }
];

async function withCatalog(run) {
    const dir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'sf-game-explorer-')
    );

    const original = process.env.HISTORY_CATALOG_DIR;
    process.env.HISTORY_CATALOG_DIR = dir;

    try {
        fs.writeFileSync(
            path.join(dir, 'games.ndjson'),
            records.map(row => JSON.stringify(row))
                .join('\n') + '\n'
        );

        await run();

    } finally {
        fs.rmSync(dir, {
            recursive: true,
            force: true
        });

        if (original === undefined) {
            delete process.env.HISTORY_CATALOG_DIR;
        } else {
            process.env.HISTORY_CATALOG_DIR = original;
        }
    }
}

test('matchup search supports both home and away order', async () => {
    await withCatalog(() => {
        const result = searchHistoricalGames({
            team: 'Yankees',
            opponent: 'White Sox',
            season: '2025'
        });

        assert.equal(result.total, 2);

        assert.deepEqual(
            result.data.map(row => row.game_id),
            ['CHA202507050', 'NYA202507040']
        );
    });
});

test('game date and season filters work together', async () => {
    await withCatalog(() => {
        const result = searchHistoricalGames({
            team: 'Yankees',
            date: '2025-07-04',
            season: '2025'
        });

        assert.equal(result.total, 2);
        assert.equal(
            result.data.every(
                row => row.game_date === '2025-07-04'
            ),
            true
        );
    });
});

test('pagination preserves the total matching game count', async () => {
    await withCatalog(() => {
        const first = searchHistoricalGames({
            team: 'Yankees',
            page: 1,
            limit: 2
        });

        const second = searchHistoricalGames({
            team: 'Yankees',
            page: 2,
            limit: 2
        });

        assert.equal(first.total, 4);
        assert.equal(first.totalPages, 2);
        assert.equal(first.hasNext, true);
        assert.equal(second.hasNext, false);
        assert.equal(second.hasPrevious, true);

        const ids = [
            ...first.data,
            ...second.data
        ].map(row => row.game_id);

        assert.equal(new Set(ids).size, 4);
    });
});

test('game searches reject invalid dates and pagination', () => {
    assert.throws(
        () => searchHistoricalGames({
            date: '2025-02-30'
        }),
        /Invalid game date/
    );

    assert.throws(
        () => searchHistoricalGames({
            date: '2025-07-04',
            season: '2024'
        }),
        /does not match/
    );

    assert.throws(
        () => searchHistoricalGames({ page: -1 }),
        /Invalid page/
    );

    assert.throws(
        () => searchHistoricalGames({ limit: 10000 }),
        /Invalid page size/
    );
});

test('game summary lookup uses exact game identifiers', async () => {
    await withCatalog(() => {
        assert.equal(
            historicalGameSummary('NYA202507040').home_runs,
            5
        );

        assert.equal(
            historicalGameSummary('missing-game'),
            null
        );
    });
});

test('paginated game search is available through the HTTP API', async () => {
    await withCatalog(async () => {
        const { server } = createApp();

        await new Promise(resolve =>
            server.listen(0, '127.0.0.1', resolve)
        );

        const base =
            `http://127.0.0.1:${server.address().port}`;

        try {
            const response = await fetch(
                base +
                '/api/history/game-search' +
                '?team=Yankees&opponent=White%20Sox' +
                '&season=2025&page=1&limit=1'
            );

            assert.equal(response.status, 200);

            const result = await response.json();

            assert.equal(result.total, 2);
            assert.equal(result.data.length, 1);
            assert.equal(result.totalPages, 2);

        } finally {
            server.closeAllConnections?.();

            await new Promise(resolve =>
                server.close(resolve)
            );
        }
    });
});

test('game details preserve catalog summary during gateway outage', async () => {
    await withCatalog(async () => {
        const original = process.env.HBASE_REST_URL;

        process.env.HBASE_REST_URL =
            'http://127.0.0.1:1';

        const { server } = createApp();

        await new Promise(resolve =>
            server.listen(0, '127.0.0.1', resolve)
        );

        const base =
            `http://127.0.0.1:${server.address().port}`;

        try {
            const response = await fetch(
                base +
                '/api/history/games/NYA202507040'
            );

            assert.equal(response.status, 200);

            const result = await response.json();

            assert.equal(result.detailed, false);
            assert.equal(result.data.home_runs, 5);
            assert.equal(result.data.attendance, 42000);

        } finally {
            server.closeAllConnections?.();

            await new Promise(resolve =>
                server.close(resolve)
            );

            if (original === undefined) {
                delete process.env.HBASE_REST_URL;
            } else {
                process.env.HBASE_REST_URL = original;
            }
        }
    });
});
