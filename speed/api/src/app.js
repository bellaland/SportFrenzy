import http from 'node:http';
import { buildHistoricalReplay }
    from './historical-replay.js';
import {
    canonicalPlayer,
    canonicalTeamById,
    searchDirectory
} from './catalog.js';
import { FeedStore } from './store.js';
import { historicalGame, historicalView, historicalGamesOnDate, historicalLeaderboard, activeSnapshot, historicalPlays, catalogMetadata } from './hbase.js';
import { catalogStatus, overviewCatalog, modelMetrics, searchCatalog, recentCatalogGames, forecastCatalog, knownHistoricalGame, playerDisplayName,
    searchHistoricalGames, historicalGameSummary
} from './catalog.js';
import {
    feedbackEnabled,
    distributedFeedbackEnabled,
    feedbackSummary,
    submitFeedback,
    personalFeedback
} from './feedback-service.js';
import { authConfiguration, requireUser } from './auth.js';


function validProfileId(value) {
    return /^[A-Za-z0-9_-]{1,128}$/.test(
        String(value)
    );
}

function mergeAvailableFields(records) {
    const result = {};

    for (const row of records) {
        if (!row || typeof row !== 'object') continue;

        for (const [key, value] of Object.entries(row)) {
            if (value != null && value !== '') {
                result[key] = value;
            }
        }
    }

    return result;
}

// Try known source aliases, without guessing identifiers.
async function findHistoricalProfile(view, keys) {
    let failure = null;
    let receivedResponse = false;

    for (const key of [...new Set(keys)]) {
        try {
            const record = await historicalView(view, key);
            receivedResponse = true;

            if (record) {
                return {
                    record,
                    unavailable: false
                };
            }
        } catch (error) {
            if (error.status === 400) throw error;

            failure = error;
        }
    }

    return {
        record: null,
        unavailable: Boolean(
            failure && !receivedResponse
        )
    };
}

export function createApp({ store = new FeedStore(), devToken = process.env.DEV_TOKEN || '',
                              webOrigin = process.env.WEB_ORIGIN || 'http://localhost:5173',
                              getProviderStatus = () => ({ ticketmaster: { configured: false }, sportstats: { configured: false } }) } = {}) {
    const handler = async (req, res) => {
        const base = new URL(req.url ?? '/', 'http://localhost');
        const path = base.pathname;
        const origin = req.headers.origin;
        if (origin && origin === webOrigin) {
            res.setHeader('Access-Control-Allow-Origin', webOrigin);
            res.setHeader('Vary', 'Origin');
            res.setHeader('Access-Control-Allow-Headers', 'Content-Type,X-Dev-Token,Authorization');
            res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
        }
        if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
        const send = (status, body) => {
            res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify(body));
        };
        try {
            if (req.method === 'GET' && path === '/api/health') return send(200, {
                status: 'ok', transport: process.env.KAFKA_BROKERS ? 'kafka' : 'local',
                historicalGateway: Boolean(process.env.HBASE_REST_URL)
            });
            if (req.method === 'GET' && path === '/api/auth/status') return send(200, { configured: authConfiguration().enabled, feedbackRequiresLogin: true });
            if (req.method === 'GET' && path === '/api/auth/me') {
                const user = await requireUser(req);
                return send(200, { authenticated: true, user });
            }
            if (req.method === 'GET' && path === '/api/speed/status') {
                return send(200, store.speedStatus || {
                    enabled: false,
                    connected: false
                });
            }

            if (req.method === 'GET' && path === '/api/providers/status') return send(200, { data: getProviderStatus() });
            if (req.method === 'GET' && path === '/api/live/games') return send(200, { data: [...store.games.values()] });
            if (req.method === 'GET' && path === '/api/replay/games') return send(200, { data: [...store.replayGames.values()] });
            if (req.method === 'GET' && path === '/api/events') {
                return send(200, {
                    data: store.upcomingEvents(),
                    rawCount: store.events.size
                });
            }
            if (req.method === 'GET' && path === '/api/feed') {
                const raw = Number(base.searchParams.get('limit') ?? 50);
                const n = Number.isInteger(raw) ? Math.min(250, Math.max(1, raw)) : 50;
                return send(200, { data: store.feed.slice(-n).reverse() });
            }

            if (
                req.method === 'GET' &&
                path === '/api/live/snapshot'
            ) {
                return send(200, {
                    ...store.snapshot(),
                    updatedAt: new Date().toISOString(),
                    providers: getProviderStatus()
                });
            }

            if (
                req.method === 'GET' &&
                path === '/api/live/activity'
            ) {
                const limit = Math.min(
                    100,
                    Math.max(
                        1,
                        Math.floor(
                            Number(
                                base.searchParams.get('limit')
                            ) || 30
                        )
                    )
                );

                return send(200, {
                    data: store.activity
                        .slice(-limit)
                        .reverse()
                });
            }

            if (req.method === 'GET' && path === '/api/stream') {
                res.writeHead(200, {
                    'Content-Type': 'text/event-stream; charset=utf-8',
                    'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive',
                    'X-Accel-Buffering': 'no'
                });
                const detach = store.attach(res);
                const heartbeat = setInterval(() => {
                    store.sendSnapshot(res);
                }, 20000);
                req.on('close', () => { clearInterval(heartbeat); detach(); });
                return;
            }
            if (req.method === 'GET' && path === '/api/overview') {
                const overview = overviewCatalog();
                const upcoming = store.upcomingOverview();

                return send(200, {
                    data: overview,
                    catalogReady: Boolean(overview),
                    upcoming,
                    live: {
                        games: store.games.size,
                        completedGames: [...store.games.values()]
                            .filter(game => game.data?.completed === true)
                            .length,
                        events: upcoming.count,
                        rawEvents: store.events.size,
                        replayGames: store.replayGames.size
                    }
                });
            }

            // Paginated historical game searches.
            // The existing generic search endpoint remains intact
            // for backwards compatibility.
            if (
                req.method === 'GET' &&
                path === '/api/history/game-search'
            ) {
                const filters = {
                    q: base.searchParams.get('q') || '',
                    team: base.searchParams.get('team') || '',
                    opponent: base.searchParams.get('opponent') || '',
                    date: base.searchParams.get('date') || '',
                    season: base.searchParams.get('season') || '',
                    page: base.searchParams.get('page') || '1',
                    limit: base.searchParams.get('limit') || '24'
                };

                return send(200, searchHistoricalGames(filters));
            }

            if (req.method === 'GET' && path === '/api/history/search') {
                const type = base.searchParams.get('type') || 'games';
                const date = base.searchParams.get('date') || '';
                const q = base.searchParams.get('q') || '';
                const season = base.searchParams.get('season') || '';
                const limit = base.searchParams.get('limit') || '30';

                if (type === 'games' && date && !q.trim() && !season) {
                    try {
                        return send(200, { ready: true, source: 'hbase', data: await historicalGamesOnDate(date, limit) });
                    } catch (error) {
                        if (error.status !== 503) throw error;
                        const fallback = searchCatalog({ type, date, limit });
                        if (!fallback.ready) throw error;
                        return send(200, { ...fallback, type, source: 'spark_gold_catalog_fallback',
                            hbaseAvailable: false,
                            warning: 'HBase gateway unavailable; showing exported Spark Gold records. Reconnect the SSH tunnel to view authoritative HBase details and plays.' });
                    }
                }
                return send(200, { type, source: 'spark_gold_catalog', ...searchCatalog({ type, date, q, season, limit }) });
            }
            if (req.method === 'GET' && path === '/api/history/recent') {
                return send(200, recentCatalogGames(base.searchParams.get('limit') || 8));
            }
            if (req.method === 'GET' && path === '/api/predictions') {
                const report = forecastCatalog();
                return send(200, { ready: Boolean(report?.predictions?.length), data: report?.predictions || [],
                    generatedAt: report?.generatedAt || null, model: report?.model || null,
                    skipped: report?.skipped || [],
                    reason: report ? (report.predictions.length ? null : 'No eligible forecasts in model export')
                        : 'Run Spark inference and copy forecast_predictions.json to api/catalog/. No estimates are invented.' });
            }
            const predictionRoute = path.match(/^\/api\/predictions\/([^/]+)$/);
            if (req.method === 'GET' && predictionRoute) {
                const id = decodeURIComponent(predictionRoute[1]);
                if (id.length > 256) return send(400, { error: 'Invalid event ID' });
                const match = forecastCatalog()?.predictions?.find(p => p.eventId === id);
                return match ? send(200, { data: match })
                    : send(404, { error: 'No measured model forecast exists for this event. Run upcoming-game inference first.' });
            }
            if (req.method === 'GET' && path === '/api/ml/status') {
                const metrics = modelMetrics();
                const published = forecastCatalog();
                return send(200, { trained: Boolean(metrics), data: metrics,
                    forecastServing: { ready: Boolean(published?.predictions?.length), count: published?.predictions?.length || 0,
                        generatedAt: published?.generatedAt || null, mode: 'precomputed_spark_batch' },
                    label: published?.predictions?.length ? 'Measured evaluation and precomputed Spark forecasts available; not on-demand live inference'
                        : 'Measured model evaluation only; run Spark inference to publish real upcoming-game forecasts' });
            }
            if (req.method === 'GET' && path === '/api/pipeline/status') {
                let historical = { configured: Boolean(process.env.HBASE_REST_URL), connected: false };
                if (historical.configured) {
                    try { historical = { ...historical, connected: true, ...(await catalogMetadata()) }; }
                    catch (e) { historical.error = e.message; }
                }
                return send(200, {
                    historical, provider: getProviderStatus(), searchCatalogs: catalogStatus(),
                    localStream: { connectedSseClients: store.clients.size, providerGames: store.games.size,
                        completedProviderGames: [...store.games.values()].filter(game => game.data?.completed === true).length,
                        upcomingEvents: store.events.size, replayGames: store.replayGames.size,
                        retainedFeedMessages: store.feed.length },
                    feedback: { enabled: feedbackEnabled() && authConfiguration().enabled, authenticated: true, ...(await feedbackSummary()) },
                    yarn: { connected: false, message: 'YARN application metrics not configured; local counters are not Spark job counts' },
                    kafka: { configured: Boolean(process.env.KAFKA_BROKERS), note: 'Configuration is not proof of active consumers or persisted HBase speed tables' }
                });
            }

            if (
                req.method === 'GET' &&
                path === '/api/feedback/me'
            ) {
                const user = await requireUser(req);

                const entityId =
                    base.searchParams.get('entityId') || '';

                if (
                    entityId &&
                    !/^[A-Za-z0-9:._|\-]{3,256}$/.test(entityId)
                ) {
                    return send(400, {
                        error: 'Invalid game identifier'
                    });
                }

                const reviews = await Promise.all((await personalFeedback(
                    user,
                    entityId
                )).map(async row => {
                    const game = historicalGameSummary(
                        row.entityId
                    );

                    const liveRecord = store.games.get(
                        row.entityId
                    )?.data;

                    let gameName = null;
                    let gameDate = null;

                    if (game) {
                        const away =
                            game.away_team_name ||
                            game.away_team_code;

                        const home =
                            game.home_team_name ||
                            game.home_team_code;

                        gameName = `${away} vs ${home}`;

                        gameDate = game.game_date;
                    } else if (liveRecord) {
                        gameName =
                            `${liveRecord.awayTeam || 'Away'} vs ` +
                            `${liveRecord.homeTeam || 'Home'}`;

                        gameDate =
                            liveRecord.queryDate ||
                            liveRecord.startAt?.slice(0, 10) ||
                            null;
                    }

                    return {
                        ...row,
                        gameName,
                        gameDate,
                        summary: await feedbackSummary(
                            row.entityId
                        )
                    };
                }));

                return send(200, {
                    data: reviews,
                    total: reviews.length
                });
            }

            if (req.method === 'GET' && path === '/api/feedback/summary') {
                return send(200, { enabled: feedbackEnabled(), ...(await feedbackSummary(base.searchParams.get('entityId') || '')) });
            }
            if (req.method === 'POST' && path === '/api/feedback') {

                const user = await requireUser(req);
                const remote = req.socket.remoteAddress || '';
                if (!feedbackEnabled())
                    return send(503, { error: 'Game reviews are temporarily unavailable. Please try again later.' });
                if (!distributedFeedbackEnabled() && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote))
                    return send(403, { error: 'Game reviews are unavailable from this connection.' });
                let raw = '';
                for await (const chunk of req) {
                    raw += chunk.toString('utf8');
                    if (raw.length > 4096) return send(413, { error: 'Feedback too large' });
                }
                let value;
                try { value = JSON.parse(raw); } catch { return send(400, { error: 'Invalid JSON' }); }
                const historical = historicalGameSummary(
                    value?.entityId
                );

                const liveGame = store.games.get(
                    value?.entityId
                )?.data;

                const historicalFinished =
                    historical &&
                    historical.completed_result !== false &&
                    historical.home_runs != null &&
                    historical.away_runs != null;

                const liveFinished =
                    liveGame &&
                    liveGame.completed === true &&
                    liveGame.homeScore != null &&
                    liveGame.awayScore != null;

                const allowed = Boolean(
                    historicalFinished ||
                    liveFinished
                );
                if (!allowed) return send(404, { error: 'Choose a game from the available list' });
                const result = await submitFeedback(value, user);
                return send(result.pending ? 202 : 201, result);
            }

            // Read-only replay data.
            // Playback sessions are controlled independently
            // inside each user's browser.
            const historicalReplayRoute = path.match(
                /^\/api\/history\/games\/([^/]+)\/replay$/
            );

            if (
                req.method === 'GET' &&
                historicalReplayRoute
            ) {
                const id = decodeURIComponent(
                    historicalReplayRoute[1]
                );

                if (!/^[A-Za-z0-9_]{5,80}$/.test(id)) {
                    return send(400, {
                        error: 'Invalid game ID'
                    });
                }

                const summary =
                    historicalGameSummary(id);

                const [detail, playRows] =
                    await Promise.allSettled([
                        historicalGame(id),
                        historicalPlays(id, 1000)
                    ]);

                const game = {
                    ...(summary || {}),

                    ...(detail.status === 'fulfilled'
                        ? detail.value || {}
                        : {})
                };

                if (!game.game_id) {
                    return send(
                        detail.status === 'rejected'
                            ? 503
                            : 404,
                        {
                            error:
                                'Historical game information unavailable'
                        }
                    );
                }

                if (playRows.status === 'rejected') {
                    return send(503, {
                        error:
                            'Historical play-by-play is temporarily unavailable'
                    });
                }

                const plays = playRows.value;

                const result = buildHistoricalReplay(
                    game,
                    plays,
                    {
                        possiblyTruncated:
                            plays.length >= 1000,

                        resolvePlayer: id =>
                            canonicalPlayer(id)?.name ||
                            playerDisplayName(id) ||
                            null
                    }
                );

                return send(200, result);
            }

            const playRoute = path.match(/^\/api\/history\/games\/([^/]+)\/plays$/);
            if (req.method === 'GET' && playRoute) {
                const gameId = decodeURIComponent(playRoute[1]);
                const limit = Number(
                    base.searchParams.get('limit') || 60
                );

                if (
                    !Number.isSafeInteger(limit) ||
                    limit < 1 ||
                    limit > 1000
                ) {
                    return send(400, {
                        error: 'Invalid play-by-play limit'
                    });
                }

                const plays = await historicalPlays(gameId, limit);

                return send(200, {
                    gameId,
                    data: plays,
                    count: plays.length,
                    possiblyTruncated: plays.length >= limit
                });
            }
            if (req.method === 'GET' && path === '/api/history/status') {
                if (!process.env.HBASE_REST_URL) return send(200, { configured: false, connected: false, snapshot: null });
                try {
                    return send(200, { configured: true, connected: true, snapshot: await activeSnapshot() });
                } catch (error) {
                    if (error.status !== 503) throw error;
                    return send(200, { configured: true, connected: false, snapshot: null, error: error.message });
                }
            }
            if (req.method === 'GET' && path === '/api/history/games') {
                const date = base.searchParams.get('date') || '2025-07-04';
                const limit = Math.min(50, Math.max(1, Number(base.searchParams.get('limit') || 30)));
                return send(200, { date, data: await historicalGamesOnDate(date, limit) });
            }
            if (req.method === 'GET' && path === '/api/history/leaderboard') {
                const season = base.searchParams.get('season') || '2025';
                const metric = base.searchParams.get('metric') || 'home_runs';
                const limit = Math.min(50, Math.max(1, Number(base.searchParams.get('limit') || 15)));
                const rows = await historicalLeaderboard(season, metric, limit);
                return send(200, { season, metric, data: rows.map(row => ({
                    ...row, player_name: playerDisplayName(row.player_id) || row.player_name || null
                })) });
            }
            if (req.method === 'GET' && path.startsWith('/api/history/games/')) {
                const id = decodeURIComponent(path.slice('/api/history/games/'.length));
                if (!id || id.length > 256 || id.includes('/')) return send(400, { error: 'Invalid game ID' });
                try {
                    const game = await historicalGame(id);

                    if (game) {
                        return send(200, {
                            data: game,
                            detailed: true
                        });
                    }

                    const summary = historicalGameSummary(id);

                    if (summary) {
                        return send(200, {
                            data: summary,
                            detailed: false
                        });
                    }

                    return send(404, {
                        error: 'Game not found'
                    });

                } catch (error) {
                    if (![502, 503].includes(error.status)) {
                        throw error;
                    }

                    const summary = historicalGameSummary(id);

                    if (!summary) throw error;

                    return send(200, {
                        data: summary,
                        detailed: false
                    });
                }
            }

            // Team directory: canonical teams for a selected season.
            if (
                req.method === 'GET' &&
                path === '/api/history/teams'
            ) {
                return send(200, searchDirectory({
                    type: 'teams',
                    season: base.searchParams.get('season') ||
                        String(overviewCatalog()?.lastSeason || ''),
                    q: base.searchParams.get('q') || '',
                    page: base.searchParams.get('page') || '1',
                    limit: base.searchParams.get('limit') || '50'
                }));
            }

            // Career player directory; season selection applies
            // to the player statistics and leaderboard, not identity.
            if (
                req.method === 'GET' &&
                path === '/api/history/players'
            ) {
                return send(200, searchDirectory({
                    type: 'players',
                    q: base.searchParams.get('q') || '',
                    page: base.searchParams.get('page') || '1',
                    limit: base.searchParams.get('limit') || '24'
                }));
            }

            const teamProfileRoute = path.match(
                /^\/api\/history\/team-profile\/(\d{4})\/([^/]+)$/
            );

            if (
                req.method === 'GET' &&
                teamProfileRoute
            ) {
                const season = teamProfileRoute[1];
                const id = decodeURIComponent(
                    teamProfileRoute[2]
                );

                if (!validProfileId(id)) {
                    return send(400, {
                        error: 'Invalid team identifier'
                    });
                }

                const team = canonicalTeamById(
                    season,
                    id
                );

                if (!team) {
                    return send(404, {
                        error: 'Team not found for this season'
                    });
                }

                const sourceIds = (
                    team.source_ids || []
                ).filter(source =>
                    ['retro', 'lahman'].includes(
                        source.system
                    ) && validProfileId(source.id)
                );

                const lookups = sourceIds.map(source => ({
                    system: source.system,
                    key: `${source.system}|${source.id}|${season}`
                }));

                const results = await Promise.allSettled(
                    lookups.map(source =>
                        historicalView(
                            'team_season',
                            source.key
                        )
                    )
                );

                const records = results.map((result, i) => ({
                    system: lookups[i].system,
                    record: result.status === 'fulfilled'
                        ? result.value
                        : null
                }));

                // Prefer Retrosheet for overlapping game-based
                // counts. Fill missing values from Lahman.
                const stats = mergeAvailableFields([
                    records.find(r =>
                        r.system === 'lahman'
                    )?.record,
                    records.find(r =>
                        r.system === 'retro'
                    )?.record
                ]);

                const detailed = records.some(
                    item => Boolean(item.record)
                );

                return send(200, {
                    data: {
                        ...team,
                        ...stats,

                        // Keep the normalized display identity.
                        team_name: team.team_name,
                        season: Number(season),
                        canonical_team_id:
                            team.canonical_team_id
                    },
                    detailed,
                    partial: results.some(
                        result => result.status === 'rejected'
                    )
                });
            }

            const playerProfileRoute = path.match(
                /^\/api\/history\/player-profile\/([^/]+)$/
            );

            if (
                req.method === 'GET' &&
                playerProfileRoute
            ) {
                const id = decodeURIComponent(
                    playerProfileRoute[1]
                );

                if (!validProfileId(id)) {
                    return send(400, {
                        error: 'Invalid player identifier'
                    });
                }

                const season =
                    base.searchParams.get('season') || '';

                if (season && !/^\d{4}$/.test(season)) {
                    return send(400, {
                        error: 'Invalid player season'
                    });
                }

                const player = canonicalPlayer(id);

                const ids = [...new Set([
                    id,
                    ...(player?.source_ids || [])
                ])].filter(validProfileId);

                const [profile, seasonStats] =
                    await Promise.all([
                        findHistoricalProfile(
                            'player_profile',
                            ids
                        ),

                        season
                            ? findHistoricalProfile(
                                'player_stats',
                                ids.map(value =>
                                    `${value}|${season}`
                                )
                            )
                            : Promise.resolve({
                                record: null,
                                unavailable: false
                            })
                    ]);

                if (!player && !profile.record &&
                    !seasonStats.record) {

                    if (
                        profile.unavailable ||
                        seasonStats.unavailable
                    ) {
                        return send(503, {
                            error: 'Player information unavailable'
                        });
                    }

                    return send(404, {
                        error: 'Player not found'
                    });
                }

                return send(200, {
                    data: {
                        ...mergeAvailableFields([
                            player,
                            profile.record
                        ]),
                        player_id: player?.player_id || id,
                        name: player?.name ||
                            profile.record?.name ||
                            playerDisplayName(id) ||
                            null
                    },

                    season: season
                        ? Number(season)
                        : null,

                    stats: seasonStats.record,

                    profileAvailable:
                        Boolean(profile.record),

                    statsAvailable:
                        Boolean(seasonStats.record),

                    statsUnavailable:
                        seasonStats.unavailable
                });
            }

            if (req.method === 'GET' && path.startsWith('/api/history/players/')) {
                const playerId = decodeURIComponent(path.slice('/api/history/players/'.length));
                if (!playerId || playerId.length > 128 || playerId.includes('/')) return send(400, { error: 'Invalid player ID' });
                const player = await historicalView('player_profile', playerId);
                return player ? send(200, { data: player }) : send(404, { error: 'Player not found' });
            }
            const playerStats = path.match(/^\/api\/history\/player-stats\/([^/]+)\/(\d{4})$/);
            if (req.method === 'GET' && playerStats) {
                const playerId = decodeURIComponent(playerStats[1]);
                if (!playerId || playerId.length > 128 || playerId.includes('|')) return send(400, { error: 'Invalid player ID' });
                const stats = await historicalView('player_stats', `${playerId}|${playerStats[2]}`);
                return stats ? send(200, { data: stats }) : send(404, { error: 'Player stats not found' });
            }
            const teamSeason = path.match(/^\/api\/history\/team-season\/(retro|lahman)\/([^/]+)\/(\d{4})$/);
            if (req.method === 'GET' && teamSeason) {
                const teamId = decodeURIComponent(teamSeason[2]);
                if (!teamId || teamId.length > 128 || teamId.includes('|')) return send(400, { error: 'Invalid team ID' });
                const team = await historicalView('team_season', `${teamSeason[1]}|${teamId}|${teamSeason[3]}`);
                return team ? send(200, { data: team }) : send(404, { error: 'Team season not found' });
            }

            if (req.method === 'POST' && path === '/api/dev/ingest') {
                if (process.env.NODE_ENV === 'production') return send(404, { error: 'Not found' });
                if (!devToken || req.headers['x-dev-token'] !== devToken) return send(403, { error: 'Forbidden' });
                let raw = '';
                for await (const chunk of req) {
                    raw += chunk.toString('utf8');
                    if (raw.length > 32768) return send(413, { error: 'Message too large' });
                }
                let data;
                try { data = JSON.parse(raw); } catch { return send(400, { error: 'Invalid JSON' }); }
                const accepted = store.ingest(data);
                return send(202, { accepted });
            }
            return send(404, { error: 'Not found' });
        } catch (err) {
            const status = err.status || (/Invalid|Unsupported|Event must/.test(err.message) ? 400 : 502);
            return send(status, { error: err.message });
        }
    };
    return { server: http.createServer(handler), store };
}
