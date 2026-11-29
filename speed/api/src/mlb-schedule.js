import { getJson } from './providers.js';

export function normalizeMlbSchedule(payload) {
    if (!Array.isArray(payload?.dates)) {
        throw new Error(
            'Invalid MLB schedule response'
        );
    }

    const records = new Map();

    for (const day of payload.dates) {
        for (const game of day.games || []) {
            if (game.gameType !== 'R') {
                continue;
            }

            const home = game.teams?.home?.team;
            const away = game.teams?.away?.team;

            if (
                !game.gamePk ||
                !home?.id ||
                !away?.id ||
                !home?.name ||
                !away?.name ||
                !game.officialDate
            ) {
                continue;
            }

            const detailedStatus = String(
                game.status?.detailedState || ''
            );

            const abstractStatus = String(
                game.status?.abstractGameState || ''
            );

            let status = 'unknown';

            if (/cancel/i.test(detailedStatus)) {
                status = 'cancelled';
            } else if (
                /postpon/i.test(detailedStatus)
            ) {
                status = 'postponed';
            } else if (
                /suspend/i.test(detailedStatus)
            ) {
                status = 'suspended';
            } else if (
                abstractStatus === 'Final'
            ) {
                status = 'final';
            } else if (
                abstractStatus === 'Live'
            ) {
                status = 'inprogress';
            } else if (
                abstractStatus === 'Preview'
            ) {
                status = 'scheduled';
            }

            const id = `mlb_${game.gamePk}`;

            const data = {
                eventId: id,
                mlbGameId: game.gamePk,
                canonicalGameId: id,

                league: 'MLB',
                season: Number(game.season),

                name: `${away.name} vs. ${home.name}`,

                homeTeam: home.name,
                awayTeam: away.name,
                homeTeamId: home.id,
                awayTeamId: away.id,

                gameType: game.gameType,

                localDate: game.officialDate,

                startAt: (
                    game.status?.startTimeTBD ||
                    game.startTimeTBD
                ) ? null : game.gameDate ?? null,

                timezone:
                    game.venue?.timeZone?.id ?? null,

                venue: game.venue?.name ?? null,

                venueId: game.venue?.id ?? null,

                city:
                    game.venue?.location?.city ?? null,

                status,
                statusText: detailedStatus,

                doubleHeader:
                    game.doubleHeader ?? null,

                gameNumber:
                    game.gameNumber ?? null,

                url: null,
                ticketmasterEventId: null
            };

            records.set(id, {
                kind: 'event',
                source: 'mlb_stats_api',
                entityId: `mlb_stats_api:${game.gamePk}`,
                data,
                sourceUpdatedAt: null
            });
        }
    }

    return [...records.values()];
}

export async function fetchMlbSchedule(
    season,
    now = new Date()
) {
    const url = new URL(
        'https://statsapi.mlb.com/api/v1/schedule'
    );

    url.searchParams.set('sportId', '1');
    url.searchParams.set('season', String(season));
    url.searchParams.set('gameType', 'R');

    url.searchParams.set(
        'hydrate',
        'team,venue'
    );

    const payload = await getJson(url);

    const records = normalizeMlbSchedule(payload);

    console.log(
        `MLB schedule ${season}:`,
        records.length,
        'game records'
    );

    return records;
}

const aliases = {
    108: ['los angeles angels', 'la angels'],
    109: ['arizona diamondbacks', 'dbacks', 'd-backs'],
    110: ['baltimore orioles'],
    111: ['boston red sox'],
    112: ['chicago cubs'],
    113: ['cincinnati reds'],
    114: ['cleveland guardians'],
    115: ['colorado rockies'],
    116: ['detroit tigers'],
    117: ['houston astros'],
    118: ['kansas city royals'],
    119: ['los angeles dodgers', 'la dodgers'],
    120: ['washington nationals'],
    121: ['new york mets', 'ny mets'],
    133: ['athletics', 'oakland athletics'],
    134: ['pittsburgh pirates'],
    135: ['san diego padres'],
    136: ['seattle mariners'],
    137: ['san francisco giants'],
    138: ['st louis cardinals'],
    139: ['tampa bay rays'],
    140: ['texas rangers'],
    141: ['toronto blue jays'],
    142: ['minnesota twins'],
    143: ['philadelphia phillies'],
    144: ['atlanta braves'],
    145: ['chicago white sox'],
    146: ['miami marlins'],
    147: ['new york yankees', 'ny yankees'],
    158: ['milwaukee brewers']
};

function normalizeName(value) {
    return String(value || '')
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

function containsName(text, name) {
    const value = ` ${normalizeName(text)} `;
    return value.includes(
        ` ${normalizeName(name)} `
    );
}

function includesTeam(name, id, officialName) {
    const names = [
        officialName,
        ...(aliases[id] || [])
    ].filter(Boolean);

    return names.some(
        alias => containsName(name, alias)
    );
}

export function enrichMlbSchedule(
    fixtures,
    tickets
) {
    const byDate = new Map();

    for (const record of tickets) {
        const d = record.data || record;

        if (
            !d.localDate ||
            !d.name ||
            !d.url
        ) {
            continue;
        }

        if (
            /premium seating|parking|pinstripe pass|hospitality|vip package|season tickets|ticket package|suite package/i
                .test(d.name)
        ) {
            continue;
        }

        if (
            !['onsale', 'offsale', 'presale', 'scheduled']
                .includes(d.status)
        ) {
            continue;
        }

        if (!byDate.has(d.localDate)) {
            byDate.set(d.localDate, []);
        }

        byDate.get(d.localDate).push(d);
    }

    const matches = fixtures.map(record => {
        const d = record.data;

        let candidates = (
            byDate.get(d.localDate) || []
        ).filter(ticket =>
            includesTeam(
                ticket.name,
                d.homeTeamId,
                d.homeTeam
            ) &&
            includesTeam(
                ticket.name,
                d.awayTeamId,
                d.awayTeam
            )
        );

        // Resolve exact venue when both sources
        // provide comparable venue names.
        const venueMatches = candidates.filter(t =>
            t.venue &&
            d.venue &&
            normalizeName(t.venue) ===
                normalizeName(d.venue)
        );

        if (venueMatches.length) {
            candidates = venueMatches;
        }

        // Prefer comparable exact game times.
        if (d.startAt) {
            const timeMatches = candidates.filter(t =>
                t.startAt &&
                Math.abs(
                    Date.parse(t.startAt) -
                    Date.parse(d.startAt)
                ) <= 15 * 60 * 1000
            );

            if (timeMatches.length) {
                candidates = timeMatches;
            }
        }

        return {
            record,
            candidates
        };
    });

    // A ticket listing must not be assigned to
    // multiple official games.
    const usage = new Map();

    for (const item of matches) {
        if (item.candidates.length === 1) {
            const id = item.candidates[0].eventId;

            usage.set(
                id,
                (usage.get(id) || 0) + 1
            );
        }
    }

    return matches.map(({ record, candidates }) => {
        if (candidates.length !== 1) {
            return record;
        }

        const ticket = candidates[0];

        if (usage.get(ticket.eventId) !== 1) {
            return record;
        }

        return {
            ...record,
            data: {
                ...record.data,
                url: ticket.url,

                ticketmasterEventId:
                    ticket.eventId,

                ticketStatus:
                    ticket.status
            }
        };
    });
}

export async function fetchLeagueSchedule(
    keyword,
    ticketmasterKey
) {
    const { fetchTicketmaster } =
        await import('./providers.js');

    const now = new Date();

    const currentYear = now.getUTCFullYear();

    const configuredSeason = Number(
        process.env.MLB_SCHEDULE_SEASON
    );

    const seasons = Number.isInteger(configuredSeason)
        && configuredSeason >= currentYear
        ? [configuredSeason]
        : [currentYear, currentYear + 1];

    const fixtures = [];

    for (const season of seasons) {
        fixtures.push(
            ...await fetchMlbSchedule(season, now)
        );
    }

    let tickets = [];

    if (ticketmasterKey) {
        try {
            tickets = await fetchTicketmaster(
                keyword || 'MLB',
                ticketmasterKey
            );
        } catch (error) {
            console.error(
                'Ticket enrichment unavailable:',
                error.message
            );
        }
    }

    const enriched = enrichMlbSchedule(
        fixtures,
        tickets
    );

    console.log(
        'MLB fixtures:',
        enriched.length,
        'Matched ticket listings:',
        enriched.filter(row => row.data.url).length
    );

    return enriched;
}
