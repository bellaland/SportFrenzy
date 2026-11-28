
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
