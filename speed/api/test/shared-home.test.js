
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    canonicalTeams,
    overviewCatalog,
    searchCatalog
} from '../src/catalog.js';

import {
    upcomingMatchups,
    upcomingSummary
} from '../src/providers.js';

import { FeedStore } from '../src/store.js';
import { createUpdate } from '../src/contract.js';
import { createApp } from '../src/app.js';

const now = new Date('2026-11-28T12:00:00Z');

function event(id, name, date, status = 'onsale') {
    return {
        entityId: `ticketmaster:${id}`,
        kind: 'event',
        source: 'ticketmaster',
        data: {
            eventId: id,
            name,
            localDate: date,
            status
        }
    };
}

test('team count deduplicates source records within a season', () => {
    const dir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'sf-home-catalog-')
    );

    const old = process.env.HISTORY_CATALOG_DIR;
    process.env.HISTORY_CATALOG_DIR = dir;

    try {
        const rows = [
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
                franchise_id: 'NYY',
                season: 2025
            },
            {
                team_id_system: 'retro',
                lookup_team_id: 'CHA',
                team_code: 'CHA',
                team_name: 'Chicago White Sox',
                season: 2025
            },
            {
                team_id_system: 'retro',
                lookup_team_id: 'NYA',
                team_code: 'NYA',
                team_name: 'New York Yankees',
                season: 2024
            }
        ];

        fs.writeFileSync(
            path.join(dir, 'teams.ndjson'),
            rows.map(row => JSON.stringify(row)).join('\n') + '\n'
        );

        fs.writeFileSync(
            path.join(dir, 'overview.json'),
            JSON.stringify({
                totalGames: 100,
                totalPlayers: 50,
                lastSeason: 2025
            })
        );

        assert.equal(canonicalTeams(2025).length, 2);
        assert.equal(canonicalTeams().length, 3);
        assert.equal(overviewCatalog().totalTeams, 2);
        assert.equal(overviewCatalog().teamCountSeason, 2025);

        const result = searchCatalog({
            type: 'teams',
            q: 'Yankees',
            season: '2025'
        });

        assert.equal(result.data.length, 1);
        assert.equal(result.data[0].source_ids.length, 2);
        assert.equal(result.data[0].franchise_id, 'NYY');

        const alias = searchCatalog({
            type: 'teams',
            q: 'NYY',
            season: '2025'
        });

        assert.equal(alias.data.length, 1);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });

        if (old === undefined) delete process.env.HISTORY_CATALOG_DIR;
        else process.env.HISTORY_CATALOG_DIR = old;
    }
});

test('upcoming matchup filtering excludes packages and inactive events', () => {
    const rows = [
        event('a', 'Yankees vs. White Sox', '2027-09-15'),
        event('b', 'Dodgers vs. White Sox', '2027-02-19'),
        event('c', 'Yankees vs. White Sox Premium Seating', '2027-09-15'),
        event('d', 'Pinstripe Pass Yankees vs. White Sox', '2027-09-15'),
        event('e', 'Yankees vs. White Sox', '2028-11-15', 'postponed'),
        event('f', 'Yankees vs. White Sox', '2027-09-14', 'cancelled'),
        event('g', 'Yankees vs. White Sox', '2025-09-14'),
        event('h', 'Stadium Tour', '2027-09-14'),
        event('i', 'Yankees vs. White Sox', '2027-02-30')
    ];

    assert.deepEqual(
        upcomingMatchups(rows, now).map(x => x.data.eventId),
        ['b', 'a']
    );

    assert.deepEqual(upcomingSummary(rows, now), {
        count: 2,
        firstDate: '2027-02-19',
        lastDate: '2027-09-15'
    });
});

test('same-date games without exact times are not collapsed', () => {
    const rows = [
        event('doubleheader1', 'Yankees vs. White Sox', '2027-09-15'),
        event('doubleheader2', 'Yankees vs. White Sox', '2027-09-15')
    ];

    assert.equal(upcomingMatchups(rows, now).length, 2);
});

test('postponed revision removes game from normalized store view', () => {
    const store = new FeedStore();

    const row = event(
        'scheduled1',
        'Yankees vs. White Sox',
        '2099-09-15'
    );

    store.ingest(createUpdate(row));

    assert.equal(store.upcomingEvents(now).length, 1);

    store.ingest(createUpdate({
        ...row,
        data: {
            ...row.data,
            status: 'postponed'
        }
    }));

    assert.equal(store.upcomingEvents(now).length, 0);
    assert.equal(store.snapshot().events.length, 0);

    // Raw provider record is retained for diagnostics.
    assert.equal(store.events.size, 1);
});

test('overview and events endpoints use the same normalized collection', async () => {
    const store = new FeedStore();

    store.ingest(createUpdate(
        event('valid', 'Yankees vs. White Sox', '2099-09-15')
    ));

    store.ingest(createUpdate(
        event(
            'package',
            'Yankees vs. White Sox Premium Seating',
            '2099-09-15'
        )
    ));

    const { server } = createApp({ store });

    await new Promise(resolve =>
        server.listen(0, '127.0.0.1', resolve)
    );

    const base = `http://127.0.0.1:${server.address().port}`;

    try {
        const events = await (
            await fetch(`${base}/api/events`)
        ).json();

        const overview = await (
            await fetch(`${base}/api/overview`)
        ).json();

        assert.equal(events.data.length, 1);
        assert.equal(events.rawCount, 2);
        assert.equal(overview.upcoming.count, 1);
        assert.equal(overview.live.events, events.data.length);
        assert.equal(overview.live.rawEvents, 2);
    } finally {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
    }
});
