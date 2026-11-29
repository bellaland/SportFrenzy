
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    buildHistoricalReplay
} from '../src/historical-replay.js';

import {
    FeedStore
} from '../src/store.js';

import {
    createUpdate
} from '../src/contract.js';

const game = {
    game_id: 'TEST202511010',
    game_date: '2025-11-01',
    season: 2025,
    away_team_code: 'LAN',
    home_team_code: 'TOR',
    away_team_name: 'Away',
    home_team_name: 'Home',
    away_runs: 1,
    home_runs: 2,
    completed_result: true
};

function play(ordinal, half, away, home, runs) {
    return {
        game_id: game.game_id,
        play_ordinal: ordinal,
        inning: 1,
        half_inning: half,
        away_score_before: away,
        home_score_before: home,
        runs_on_play: runs,
        source_event: 'S8',
        outs_after: 0
    };
}

test('historical replay reconstructs recorded scores', () => {
    const result = buildHistoricalReplay(
        game,
        [
            play(1, 'top', 0, 0, 1),
            play(2, 'bottom', 1, 0, 2)
        ]
    );

    assert.equal(result.playCount, 2);
    assert.equal(result.frames[0].awayScore, 1);
    assert.equal(result.frames[0].homeScore, 0);

    assert.equal(result.frames[1].awayScore, 1);
    assert.equal(result.frames[1].homeScore, 2);

    assert.equal(result.finalScoreMatches, true);
    assert.equal(result.sequenceVerified, true);
});

test('missing scores are not converted into zero', () => {
    const result = buildHistoricalReplay(
        game,
        [
            play(1, 'top', null, 0, 1)
        ]
    );

    assert.equal(result.ready, false);
    assert.equal(result.sequenceVerified, false);
});

test('score discontinuity produces partial replay', () => {
    const result = buildHistoricalReplay(
        game,
        [
            play(1, 'top', 0, 0, 1),
            play(2, 'bottom', 5, 0, 2)
        ]
    );

    assert.equal(result.playCount, 1);
    assert.equal(result.sequenceVerified, false);
    assert.match(result.warning, /discontinuous/);
});

test('play sequence gaps are detected', () => {
    const result = buildHistoricalReplay(
        game,
        [
            play(1, 'top', 0, 0, 1),
            play(3, 'bottom', 1, 0, 2)
        ]
    );

    assert.equal(result.playCount, 1);
    assert.equal(result.sequenceVerified, false);
    assert.match(result.warning, /gap/);
});

test('truncated records are not marked verified', () => {
    const result = buildHistoricalReplay(
        game,
        [
            play(1, 'top', 0, 0, 1),
            play(2, 'bottom', 1, 0, 2)
        ],
        {
            possiblyTruncated: true
        }
    );

    assert.equal(result.finalScoreMatches, true);
    assert.equal(result.sequenceVerified, false);
});

test('initial schedule does not flood activity notifications', () => {
    const store = new FeedStore();

    const initial = createUpdate({
        kind: 'event',
        source: 'ticketmaster',
        entityId: 'ticketmaster:game1',
        data: {
            eventId: 'game1',
            name: 'Yankees vs. White Sox',
            localDate: '2099-06-15',
            status: 'onsale'
        }
    });

    initial.initialObservation = true;

    store.ingest(initial);

    assert.equal(
        store.snapshot().events.length,
        1
    );

    assert.equal(
        store.activity.length,
        0
    );

    store.ingest(createUpdate({
        kind: 'event',
        source: 'ticketmaster',
        entityId: 'ticketmaster:game1',
        data: {
            ...initial.data,
            status: 'postponed'
        }
    }));

    assert.equal(
        store.snapshot().events.length,
        0
    );

    assert.equal(
        store.activity.at(-1).title,
        'Game postponed'
    );
});
