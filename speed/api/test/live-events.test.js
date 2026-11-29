
import test from 'node:test';
import assert from 'node:assert/strict';

import { FeedStore } from '../src/store.js';
import { createUpdate } from '../src/contract.js';
import { ChangeDetector } from '../src/providers.js';
import { createApp } from '../src/app.js';

function score(data, extra = {}) {
    return createUpdate({
        kind: 'score',
        source: 'sportstats',
        entityId: 'sportstats:test-game',

        data: {
            homeTeam: 'Home team',
            awayTeam: 'Away team',
            homeScore: 2,
            awayScore: 1,
            statusText: 'Live',
            ...data
        },

        ...extra
    });
}

function event(data, id = 'game1') {
    return createUpdate({
        kind: 'event',
        source: 'ticketmaster',
        entityId: `ticketmaster:${id}`,

        data: {
            eventId: id,
            name: 'Yankees vs. White Sox',
            localDate: '2099-09-15',
            status: 'onsale',
            ...data
        }
    });
}

test('score change describes old and new scores', () => {
    const store = new FeedStore();

    store.ingest(score({}));
    store.ingest(score({ homeScore: 3 }));

    const latest = store.activity.at(-1);

    assert.equal(latest.type, 'score_change');
    assert.equal(latest.description, '1–2 → 1–3');
    assert.equal(store.games.size, 1);
});

test('completed game emits a final score notification', () => {
    const store = new FeedStore();

    store.ingest(score({}));

    store.ingest(score({
        completed: true,
        statusText: 'Finished'
    }));

    assert.equal(
        store.activity.at(-1).type,
        'final_score'
    );
});

test('postponed event is removed from schedule but retained in activity', () => {
    const store = new FeedStore();

    store.ingest(event({}));
    store.ingest(event({ status: 'postponed' }));

    const snapshot = store.snapshot();

    assert.equal(snapshot.events.length, 0);

    assert.equal(
        snapshot.activity[0].title,
        'Game postponed'
    );
});

test('premium seating does not generate a new matchup notification', () => {
    const store = new FeedStore();

    store.ingest(event({
        name: 'Yankees vs. White Sox Premium Seating'
    }));

    assert.equal(
        store.snapshot().events.length,
        0
    );

    assert.equal(
        store.activity.length,
        0
    );
});

test('replay play updates historical scoreboard without modifying live scores', () => {
    const store = new FeedStore();

    store.ingest(score({}));

    const replay = createUpdate({
        kind: 'play',
        source: 'retrosheet_replay',
        entityId: 'replay:game1',
        isReplay: true,
        sessionId: 'session-1',

        data: {
            inning: 3,
            homeTeam: 'Historical home',
            awayTeam: 'Historical away',
            homeScore: 4,
            awayScore: 2,
            description: 'Recorded hit'
        }
    });

    store.ingest(replay);

    assert.equal(
        store.games.size,
        1
    );

    assert.equal(
        store.replayGames.size,
        1
    );

    const state = store.snapshot();

    assert.equal(
        state.replayGames[0].data.homeScore,
        4
    );

    assert.equal(
        state.replayGames[0].data.inning,
        3
    );

    assert.equal(
        state.activity[0].isReplay,
        true
    );
});

test('replay does not invent absent score fields', () => {
    const store = new FeedStore();

    store.ingest(createUpdate({
        kind: 'play',
        source: 'retrosheet_replay',
        entityId: 'replay:game2',
        isReplay: true,
        sessionId: 'session-2',

        data: {
            inning: 1,
            description: 'Recorded play'
        }
    }));

    const replay =
        store.replayGames.get('replay:game2');

    assert.equal(
        replay.data.homeScore,
        undefined
    );

    assert.equal(
        replay.data.awayScore,
        undefined
    );
});

test('failed publications can be retried before delivery is remembered', () => {
    const detector = new ChangeDetector();

    const record = {
        source: 'sportstats',
        entityId: 'game1',
        data: {
            homeScore: 2
        }
    };

    assert.equal(detector.isNew(record), true);
    assert.equal(detector.isNew(record), true);

    detector.remember(record);

    assert.equal(detector.isNew(record), false);
});

test('snapshot and activity endpoints expose current observations', async () => {
    const store = new FeedStore();

    store.ingest(score({}));
    store.ingest(score({ homeScore: 5 }));

    const { server } = createApp({ store });

    await new Promise(resolve =>
        server.listen(0, '127.0.0.1', resolve)
    );

    const base =
        `http://127.0.0.1:${server.address().port}`;

    try {
        const snapshot = await (
            await fetch(
                `${base}/api/live/snapshot`
            )
        ).json();

        assert.equal(
            snapshot.games[0].data.homeScore,
            5
        );

        const activity = await (
            await fetch(
                `${base}/api/live/activity?limit=10`
            )
        ).json();

        assert.equal(
            activity.data[0].type,
            'score_change'
        );

    } finally {
        server.closeAllConnections?.();

        await new Promise(resolve =>
            server.close(resolve)
        );
    }
});
