#!/usr/bin/env node

import {
    readFileSync,
    writeFileSync,
    mkdirSync,
    renameSync
} from 'node:fs';

import {
    resolve,
    dirname
} from 'node:path';

const TEAM_CODES = Object.freeze({
    108: 'ANA',
    109: 'ARI',
    110: 'BAL',
    111: 'BOS',
    112: 'CHN',
    113: 'CIN',
    114: 'CLE',
    115: 'COL',
    116: 'DET',
    117: 'HOU',
    118: 'KCA',
    119: 'LAN',
    120: 'WAS',
    121: 'NYN',
    133: 'ATH',
    134: 'PIT',
    135: 'SDN',
    136: 'SEA',
    137: 'SFN',
    138: 'SLN',
    139: 'TBA',
    140: 'TEX',
    141: 'TOR',
    142: 'MIN',
    143: 'PHI',
    144: 'ATL',
    145: 'CHA',
    146: 'MIA',
    147: 'NYA',
    158: 'MIL'
});

function opt(flag, fallback) {
    const i = process.argv.indexOf(flag);

    return i >= 0
        ? process.argv[i + 1]
        : fallback;
}

const api = opt(
    '--api',
    'http://127.0.0.1:4000'
);

const catalog = resolve(
    opt(
        '--games',
        'speed/api/catalog/games.ndjson'
    )
);

const out = resolve(
    opt(
        '--out',
        'speed/api/catalog/forecast_fixtures.json'
    )
);

const limit = Number(opt('--limit', '0'));

function validDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return false;
    }

    const date = new Date(`${value}T00:00:00Z`);

    return Number.isFinite(date.getTime())
        && date.toISOString().slice(0, 10) === value;
}

async function main() {
    const knownCodes = new Set();

    const historicalGames = readFileSync(
        catalog,
        'utf8'
    ).split(/\r?\n/).filter(Boolean);

    for (const line of historicalGames) {
        const game = JSON.parse(line);

        if (Number(game.season) < 2025) {
            continue;
        }

        for (const side of ['home', 'away']) {
            const code =
                game[`${side}_team_code`];

            if (code) {
                knownCodes.add(code);
            }
        }
    }

    const missingCodes = Object.values(
        TEAM_CODES
    ).filter(code => !knownCodes.has(code));

    if (missingCodes.length) {
        throw new Error(
            'Historical team identities missing: ' +
            missingCodes.join(', ')
        );
    }

    const response = await fetch(
        `${api}/api/events`,
        {
            signal: AbortSignal.timeout(30000)
        }
    );

    if (!response.ok) {
        throw new Error(
            `Upcoming schedule HTTP ${response.status}`
        );
    }

    const payload = await response.json();

    if (!Array.isArray(payload.data)) {
        throw new Error(
            'Invalid upcoming schedule response'
        );
    }

    const fixtures = [];
    const skipped = [];
    const seen = new Set();

    const today = new Intl.DateTimeFormat(
        'en-CA',
        {
            timeZone: 'America/Chicago',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        }
    ).format(new Date());

    for (const row of payload.data) {
        const d = row.data || {};

        const id = String(d.eventId || '');

        const date = String(d.localDate || '');

        const homeCode =
            TEAM_CODES[d.homeTeamId];

        const awayCode =
            TEAM_CODES[d.awayTeamId];

        const reject = reason => {
            skipped.push({
                eventId: id,
                eventName: d.name || null,
                reason
            });
        };

        if (
            row.source !== 'mlb_stats_api' ||
            !d.mlbGameId ||
            id !== `mlb_${d.mlbGameId}`
        ) {
            reject('Missing verified MLB game identity');
            continue;
        }

        if (
            !validDate(date) ||
            date < today
        ) {
            reject('Invalid or historical game date');
            continue;
        }

        if (
            !homeCode ||
            !awayCode ||
            homeCode === awayCode ||
            !d.homeTeam ||
            !d.awayTeam
        ) {
            reject('Unresolved MLB team identity');
            continue;
        }

        if (
            d.gameType !== 'R' ||
            d.status !== 'scheduled'
        ) {
            reject('Not a scheduled regular-season game');
            continue;
        }

        if (seen.has(id)) {
            reject('Duplicate fixture identity');
            continue;
        }

        seen.add(id);

        fixtures.push({
            eventId: id,

            mlbGameId: d.mlbGameId,

            eventName: d.name,

            gameDate: date,

            homeTeamCode: homeCode,
            awayTeamCode: awayCode,

            homeTeam: d.homeTeam,
            awayTeam: d.awayTeam,

            homeTeamId: d.homeTeamId,
            awayTeamId: d.awayTeamId,

            venue: d.venue || null,

            startAt: d.startAt || null
        });
    }

    fixtures.sort(
        (a, b) =>
            a.gameDate.localeCompare(b.gameDate) ||
            a.eventId.localeCompare(b.eventId)
    );

    const selected = limit > 0
        ? fixtures.slice(0, limit)
        : fixtures;

    if (!selected.length) {
        throw new Error(
            'No verified upcoming MLB fixtures'
        );
    }

    const teams = new Set(
        selected.flatMap(f => [
            f.homeTeamCode,
            f.awayTeamCode
        ])
    );

    const result = {
        source: 'mlb_stats_api',

        reviewed: true,

        validation:
            'Explicit MLB game and team identifiers verified against historical team codes',

        generatedAt: new Date().toISOString(),

        fixtures: selected,

        skipped
    };

    mkdirSync(
        dirname(out),
        { recursive: true }
    );

    writeFileSync(
        `${out}.tmp`,
        JSON.stringify(result, null, 2) + '\n'
    );

    renameSync(`${out}.tmp`, out);

    console.log('Verified fixtures:', selected.length);
    console.log('Teams represented:', teams.size);
    console.log('Skipped records:', skipped.length);
    console.log('First game:', selected[0].gameDate);
    console.log(
        'Last game:',
        selected[selected.length - 1].gameDate
    );
    console.log('Saved:', out);
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
