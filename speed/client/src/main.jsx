import {
    sharedReplayId,
    rememberReplay,
    ReplayShareButton,
    RecentReplays
} from './replay-sharing.jsx';

import { LiveScheduleSummary } from './live-summary.jsx';
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { useCognitoAuth } from './auth.js';

import {
    useFanProfile,
    FanAccountMenu,
    FanProfile,
    FanReviewPage,
    FanReviews,
    accountRequest
} from './account.jsx';


const API = import.meta.env.VITE_API_BASE || 'http://127.0.0.1:4000';
const NAV = [
    ['/', 'Home'], ['/live', 'Live & Events'], ['/games', 'Game Explorer'],
    ['/analytics', 'Teams & Players'], ['/predictions', 'Predictions']
];
const EMPTY = {
    games: [], replayGames: [], events: [],
    feed: [], eventsReady: false
};
const fmt = value => value == null ? '—' : Number(value).toLocaleString();
const showDate = date => {
    if (!date) return 'Date unavailable';
    const x = new Date(date);
    return Number.isNaN(x.getTime()) ? String(date) : x.toLocaleString();
};
const nameOr = (name, code) => name || code || 'Unknown team';
const lower = x => String(x ?? '').toLowerCase();
const finishedScore = game => {
    const d = game?.data || game || {};
    return (d.completed === true || /^(finished|final|completed|complete|ft|ended|closed|post)$/i.test(String(d.statusText || d.status || '').trim()))
        && Number.isFinite(Number(d.homeScore)) && Number.isFinite(Number(d.awayScore))
        && d.homeScore != null && d.awayScore != null;
};

async function fetchJson(route, opts) {
    const response = await fetch(`${API}${route}`, opts);
    const content = await response.json();
    if (!response.ok) throw new Error(content.error || `HTTP ${response.status}`);
    return content;
}

function useRequest() {
    const [result, setResult] = useState({ loading: false, data: null, error: '' });
    async function load(route) {
        setResult({ loading: true, data: null, error: '' });
        try { const answer = await fetchJson(route); setResult({ loading: false, data: answer, error: '' }); return answer; }
        catch (err) { setResult({ loading: false, data: null, error: err.message }); return null; }
    }
    return [result, load];
}
function useNavigation() {
    const [route, setRoute] = useState(window.location.pathname);
    useEffect(() => {
        const handle = () => setRoute(window.location.pathname);
        window.addEventListener('popstate', handle);
        return () => window.removeEventListener('popstate', handle);
    }, []);
    function go(path) { window.history.pushState({}, '', path); setRoute(path); window.scrollTo({ top: 0, behavior: 'smooth' }); }
    return [route, go];
}
function Stream({ onStatus }) {
    useEffect(() => {
        if (import.meta.env.VITE_DISABLE_SSE === 'true') return;
        const stream = new EventSource(`${API}/api/stream`);
        stream.onopen = () => onStatus('connected');
        stream.onerror = () => onStatus('reconnecting');
        return () => stream.close();
    }, [onStatus]);
    return null;
}

function useLiveStream() {
    const [data, setData] = useState({
        ...EMPTY,
        activity: []
    });

    const [connection, setConnection] =
        useState('connecting');

    useEffect(() => {
        let active = true;
        let connected = false;
        let pending = false;

        const controller =
            new AbortController();

        const source = import.meta.env.VITE_DISABLE_SSE === 'true' ? null :
            new EventSource(`${API}/api/stream`);

        function applySnapshot(snapshot) {
            if (!active) return;

            setData({
                ...EMPTY,
                ...snapshot,

                eventsReady: true,

                activity:
                    snapshot.activity || [],

                feed: [
                    ...(snapshot.feed || [])
                ].reverse()
            });
        }

        if (source) {
        source.onopen = () => {
            connected = true;
            setConnection('connected');
        };

        source.onerror = () => {
            connected = false;
            setConnection('reconnecting');
        };

        source.addEventListener(
            'snapshot',
            event => {
                try {
                    applySnapshot(
                        JSON.parse(event.data)
                    );
                } catch {
                    // Wait for the next valid snapshot.
                }
            }
        );

        }

        // HTTP recovery also supports environments where
        // a persistent SSE connection is unavailable.
        async function recover() {
            if (!active || connected || pending) {
                return;
            }

            pending = true;

            try {
                const snapshot = await fetchJson(
                    '/api/live/snapshot',
                    { signal: controller.signal }
                );

                if (!connected) {
                    applySnapshot(snapshot);
                    setConnection('connected');
                }
            } catch {
                // Preserve last known data during a failure.
            } finally {
                pending = false;
            }
        }

        void recover();

        const timer =
            setInterval(recover, 15000);

        return () => {
            active = false;
            controller.abort();
            source?.close();
            clearInterval(timer);
        };

    }, []);

    return { data, connection };
}


function Badge({ children, kind = 'blue' }) { return <span className={`badge badge-${kind}`}>{children}</span>; }
function Heading({ kicker, title, desc }) {
    return <div className="page-heading"><div className="kicker">{kicker}</div><h1>{title}</h1>{desc && <p>{desc}</p>}</div>;
}
function Notice({ children, tone = 'info' }) { return <div className={`notice notice-${tone}`} role="status">{children}</div>; }
function Loader({ state, empty = 'No records to display.' }) {
    if (state.loading) return <Notice>Loading…</Notice>;
    if (state.error) return <Notice tone="error">{state.error}</Notice>;
    return <Notice>{empty}</Notice>;
}

function recordedGameWinner(record) {
    const d = record?.data || record || {};

    const homeScore = d.home_runs ?? d.homeScore;
    const awayScore = d.away_runs ?? d.awayScore;

    if (
        d.completed_result === false ||
        d.completed === false ||
        homeScore == null ||
        awayScore == null ||
        homeScore === '' ||
        awayScore === '' ||
        !Number.isFinite(Number(homeScore)) ||
        !Number.isFinite(Number(awayScore))
    ) {
        return null;
    }

    if (Number(homeScore) === Number(awayScore)) {
        return { label: 'Tie', side: null };
    }

    if (Number(homeScore) > Number(awayScore)) {
        return {
            side: 'home',
            label: d.home_team_name ||
                d.homeTeam ||
                d.home_team_code ||
                'Home team'
        };
    }

    return {
        side: 'away',
        label: d.away_team_name ||
            d.awayTeam ||
            d.away_team_code ||
            'Away team'
    };
}


function GamePlayList({ plays, possiblyTruncated = false }) {
    const [inning, setInning] = useState('');
    const [visible, setVisible] = useState(30);

    const ordered = [...plays].sort((a, b) =>
        Number(a.play_ordinal ?? 0) -
        Number(b.play_ordinal ?? 0)
    );

    const innings = [...new Set(
        ordered.map(play => play.inning)
            .filter(value => value != null)
    )].sort((a, b) => Number(a) - Number(b));

    const filtered = inning
        ? ordered.filter(
            play => String(play.inning) === inning
        )
        : ordered;

    return <section className="game-plays">
        <h3>Play-by-play</h3>

        <div className="play-controls">
            <label>
                Inning
                <select
                    value={inning}
                    onChange={e => {
                        setInning(e.target.value);
                        setVisible(30);
                    }}
                >
                    <option value="">All innings</option>

                    {innings.map(value =>
                        <option key={value} value={value}>
                            Inning {value}
                        </option>
                    )}
                </select>
            </label>

            <p className="muted">
                {fmt(filtered.length)} recorded plays
            </p>
        </div>

        <div className="play-list">
            {filtered.slice(0, visible).map((play, i) =>
                <div
                    className="play-row"
                    key={`${play.play_ordinal ?? i}-${i}`}
                >
                    <strong>
                        #{play.play_ordinal ?? i + 1}
                    </strong>

                    <span>
                        Inning {play.inning ?? '—'}
                        {' '}
                        {play.half_inning || ''}
                    </span>

                    <span>
                        {play.description ||
                            play.source_event ||
                            'Recorded play'}
                    </span>
                </div>
            )}
        </div>

        {visible < filtered.length &&
            <button
                type="button"
                className="secondary-button"
                onClick={() =>
                    setVisible(value => value + 30)
                }
            >
                Show more plays
            </button>
        }

        {possiblyTruncated &&
            <p className="muted">
                Showing the available portion of this game's
                play-by-play.
            </p>
        }
    </section>;
}

function RecordModal({ record, title = 'Game details', kind = 'record', status = '', plays = [], loading = false, error = '',
    playsUnavailable = false, possiblyTruncated = false, onClose }) {
    useEffect(() => {
        if (!record) return undefined;
        const close = event => { if (event.key === 'Escape') onClose(); };
        document.addEventListener('keydown', close);
        return () => document.removeEventListener('keydown', close);
    }, [record, onClose]);
    if (!record) return null;
    const d = record.data && typeof record.data === 'object' ? record.data : record;
    const game = ['game','provider','replay'].includes(kind);
    const winner = kind === 'game'
        ? recordedGameWinner(d)
        : null;
    const away = d.awayTeam || d.away_team_name || d.away_team_code || 'Away';
    const home = d.homeTeam || d.home_team_name || d.home_team_code || 'Home';
    const fields = kind === 'event' ? [
        ['Event', d.name], ['Date', d.startAt || d.localDate], ['Stadium', d.venue],
        ['City', d.city], ['Status', d.status]
    ] : kind === 'player' ? [
        ['Player', d.name || [d.first_name, d.last_name].filter(Boolean).join(' ')],
        ['Debut', d.debut], ['Final MLB game', d.final_game], ['Birth date', d.birth_date],
        ['Season', d.season], ['Team', d.team_name], ['Home runs', d.home_runs],
        ['Hits', d.hits], ['Strikeouts', d.pitching_strikeouts]
    ] : kind === 'team' ? [
        ['Team', d.team_name], ['Season', d.season], ['Wins', d.wins],
        ['Losses', d.losses], ['Games', d.games], ['Attendance', d.attendance]
    ] : [
        ['Date', d.game_date || d.startAt],
        ['Season', d.season],
        ['Winner', winner?.label],
        ['Result', kind === 'game' && winner
            ? 'Final'
            : d.completed_result || d.completed
                ? 'Final'
                : d.statusText || d.status || 'Result unavailable'],
        ['Attendance', d.attendance], ['Stadium', d.venue || d.venue_name || d.venue_code],
        ['Innings', d.innings], ['Day / night', d.day_night]
    ];
    const details = fields.filter(([, value]) => value !== undefined && value !== null && value !== '');
    return <div className="record-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
        <section className="record-dialog" role="dialog" aria-modal="true" aria-label={title}>
            <div className="record-dialog-header"><div><span className="kicker">{kind === 'player' ? 'PLAYER PROFILE' : kind === 'team' ? 'TEAM PROFILE' : kind === 'event' ? 'EVENT DETAILS' : 'GAME DETAILS'}</span>
                <h2>{title}</h2></div>
                <button type="button" className="secondary-button" onClick={onClose} aria-label="Close details">Close ×</button></div>
            {status && <p className="muted">{status}</p>}
            {game && <div className="record-scoreboard"><div><small>AWAY</small><strong>{away}</strong></div>
                <div className="record-score"><b>{d.awayScore ?? d.away_runs ?? '—'}</b><span>–</span><b>{d.homeScore ?? d.home_runs ?? '—'}</b></div>
                <div><small>HOME</small><strong>{home}</strong></div></div>}
            {loading && <Notice>Loading more game details…</Notice>}
            {error && <Notice tone="warn">Additional details are temporarily unavailable. You can still see the game summary.</Notice>}
            {details.length > 0 && <><h3>At a glance</h3><dl className="record-fields">{details.map(([label,value]) => <div key={label}><dt>{label}</dt><dd>{label === 'Season' ? String(value)
                        : typeof value === 'number'
                            ? fmt(value)
                            : String(value)}</dd></div>)}</dl></>}
            {kind === 'event' && typeof d.url === 'string' && /^https:\/\//.test(d.url) && <p><a href={d.url} target="_blank" rel="noopener noreferrer">See event information and tickets</a></p>}
            {plays.length > 0 &&
                <GamePlayList
                    key={d.game_id || title}
                    plays={plays}
                    possiblyTruncated={possiblyTruncated}
                />
            }

            {kind === 'game' && !loading && !plays.length &&
                <Notice>
                    {playsUnavailable
                        ? 'Play-by-play is temporarily unavailable.'
                        : 'No additional play-by-play records are displayed.'}
                </Notice>
            }
        </section></div>;
}
function DataStatus({ connected, label }) {
    return <span className={`connection ${connected ? 'good' : 'bad'}`}><span className="indicator"/>{label}</span>;
}
function GameCard({ game, type = 'historical', onClick }) {
    const d = game?.data || game || {};
    const provider = type === 'provider';
    const replay = type === 'replay';
    const away = provider || replay ? d.awayTeam : nameOr(d.away_team_name, d.away_team_code);
    const home = provider || replay ? d.homeTeam : nameOr(d.home_team_name, d.home_team_code);
    const awayScore = provider || replay ? d.awayScore : d.away_runs;
    const homeScore = provider || replay ? d.homeScore : d.home_runs;
    return <article className="game-card">
        <div className="card-top"><span className="eyebrow">{d.game_date || d.startAt || d.season || 'MLB game'}</span>
            <Badge kind={replay ? 'gold' : provider ? 'red' : 'blue'}>{replay ? 'REPLAY' : provider ? (finishedScore(game) ? 'FINAL' : 'LATEST SCORE') : 'FINAL'}</Badge></div>
        <div className="game-teams"><div className="team"><small>AWAY</small><strong>{away}</strong></div>
            <div className="score-line"><strong>{awayScore ?? '—'}</strong><span>:</span><strong>{homeScore ?? '—'}</strong></div>
            <div className="team right"><small>HOME</small><strong>{home}</strong></div></div>
        <div className="card-bottom"><span>{d.status || (d.completed_result ? 'Final' : '')}</span>
            {onClick ? <button className="text-button" type="button" onClick={() => onClick(d)}>View details</button> : null}</div>
    </article>;
}
function EventCard({ item, onClick }) {
    const d = item.data || {};
    return <article className="event-card">
        <div className="card-top"><span className="eyebrow">UPCOMING MLB GAME</span><Badge>Scheduled</Badge></div>
        <h3>{d.name || 'Unnamed event'}</h3><p>{d.venue || 'Venue TBA'}{d.city ? ` · ${d.city}` : ''}</p>
        <div className="card-bottom"><span>{d.startAt ? showDate(d.startAt) : d.localDate || 'Date TBA'}</span>
            <span className="card-actions">{onClick && <button type="button" className="text-button" onClick={() => onClick(d)}>View details</button>}{d.url ? <a href={d.url} target="_blank" rel="noopener noreferrer">Tickets</a> : null}</span></div>
    </article>;
}
function Metric({ value, label, sub }) { return <div className="metric"><span className="metric-value">{value}</span><span className="metric-label">{label}</span>{sub && <small>{sub}</small>}</div>; }
function Panel({ title, action, children }) {
    return <section className="panel"><div className="panel-heading"><h2>{title}</h2>{action}</div>{children}</section>;
}

function formatGameDate(value) {
    if (!value) return 'Date unavailable';

    const date = new Date(
        `${String(value).slice(0, 10)}T00:00:00Z`
    );

    if (Number.isNaN(date.getTime())) return String(value);

    return date.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        timeZone: 'UTC'
    });
}

function Home({ live, go }) {
    const [overview, getOverview] = useRequest();
    const [recent, getRecent] = useRequest();

    const [season, setSeason] = useState('');
    const [selected, setSelected] = useState(null);

    useEffect(() => {
        void getOverview('/api/overview');
        void getRecent('/api/history/recent?limit=4');
    }, []);

    // Fetch authoritative details only when a game is opened.
    const selectedGameId = selected?.kind === 'game'
        ? selected.record?.game_id
        : null;

    useEffect(() => {
        if (!selectedGameId) return;

        let active = true;
        const controller = new AbortController();
        const id = encodeURIComponent(selectedGameId);

        async function loadGameDetails() {
            const results = await Promise.allSettled([
                fetchJson(`/api/history/games/${id}`, {
                    signal: controller.signal
                }),
                fetchJson(`/api/history/games/${id}/plays?limit=60`, {
                    signal: controller.signal
                })
            ]);

            if (!active) return;

            const [detail, plays] = results;

            setSelected(previous => {
                if (
                    !previous ||
                    previous.record?.game_id !== selectedGameId
                ) return previous;

                return {
                    ...previous,
                    record: detail.status === 'fulfilled'
                        ? {
                            ...previous.record,
                            ...detail.value.data
                        }
                        : previous.record,
                    plays: plays.status === 'fulfilled'
                        ? plays.value.data || []
                        : [],
                    loading: false,
                    error: results.some(r => r.status === 'rejected')
                        ? 'Additional details unavailable'
                        : ''
                };
            });
        }

        void loadGameDetails();

        return () => {
            active = false;
            controller.abort();
        };
    }, [selectedGameId]);

    const data = overview.data?.data;

    const seasons = [...(data?.seasons || [])]
        .sort((a, b) => Number(b.season) - Number(a.season));

    const selectedYear = season || String(
        data?.lastSeason || seasons[0]?.season || ''
    );

    const seasonStats = seasons.find(
        row => String(row.season) === selectedYear
    );

    const upcoming = live.eventsReady
        ? live.events
        : [];

    const upcomingCount = live.eventsReady
        ? upcoming.length
        : overview.data?.upcoming?.count;

    const eventDates = upcoming.map(row =>
        String(
            row.data?.localDate ||
            row.data?.startAt || ''
        ).slice(0, 10)
    ).filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date)).sort();

    const firstDate = live.eventsReady
        ? eventDates[0]
        : overview.data?.upcoming?.firstDate;

    const lastDate = live.eventsReady
        ? eventDates[eventDates.length - 1]
        : overview.data?.upcoming?.lastDate;

    const upcomingRange = firstDate && lastDate
        ? firstDate === lastDate
            ? formatGameDate(firstDate)
            : `${formatGameDate(firstDate)} – ${formatGameDate(lastDate)}`
        : 'Schedule currently unavailable';

    const recentGames = recent.data?.data || [];

    function openGame(record) {
        setSelected({
            record,
            kind: 'game',
            title: `${nameOr(
                record.away_team_name,
                record.away_team_code
            )} vs ${nameOr(
                record.home_team_name,
                record.home_team_code
            )}`,
            status: 'Completed MLB game',
            loading: true,
            error: '',
            plays: []
        });
    }

    return <>
        <div className="hero">
            <div className="kicker">BASEBALL, EVERY DAY</div>

            <h1>MLB all in one <span>for you.</span></h1>

            <p>
                From historical games to upcoming matchups,
                explore live scores, teams, players,
                statistics and predictions — all in one place.
            </p>

            <div className="hero-actions">
                <button onClick={() => go('/games')}>
                    Explore games
                </button>

                <button
                    className="outline"
                    onClick={() => go('/live')}
                >
                    Live &amp; Events
                </button>
            </div>

            <div className="hero-stripes" aria-hidden="true">
                <i/><i/><i/>
            </div>
        </div>

        {overview.error && <Notice tone="warn">
            Some historical statistics are temporarily unavailable.
        </Notice>}

        <div className="metric-grid">
            <Metric
                value={fmt(data?.totalGames)}
                label="Historical games"
                sub={data
                    ? `${data.firstSeason}–${data.lastSeason}`
                    : 'MLB history'}
            />

            <Metric
                value={fmt(data?.totalPlayers)}
                label="MLB players"
                sub="Historical player profiles"
            />

            <Metric
                value={fmt(data?.totalTeams)}
                label="MLB teams"
                sub={data?.teamCountSeason
                    ? `${data.teamCountSeason} season`
                    : 'Team statistics'}
            />

            <Metric
                value={fmt(upcomingCount)}
                label="Upcoming matchups"
                sub={upcomingRange}
            />
        </div>

        <div className="two-col">
            <Panel title="Explore MLB seasons">
                {seasons.length ? <>
                    <label className="home-season-picker">
                        <span>Choose a season</span>

                        <select
                            value={selectedYear}
                            onChange={e => setSeason(e.target.value)}
                        >
                            {seasons.map(row =>
                                <option
                                    key={row.season}
                                    value={String(row.season)}
                                >
                                    {row.season}
                                </option>
                            )}
                        </select>
                    </label>

                    <p className="muted">
                        {fmt(data?.seasonCount)} available historical seasons
                    </p>

                    {seasonStats && <div className="home-season-stats">
                        <div>
                            <small>Games recorded</small>
                            <strong>{fmt(seasonStats.games)}</strong>
                        </div>

                        <div>
                            <small>Average attendance</small>
                            <strong>{
                                seasonStats.averageAttendance == null
                                    ? '—'
                                    : fmt(Math.round(
                                        seasonStats.averageAttendance
                                    ))
                            }</strong>
                        </div>
                    </div>}
                </> : <Notice>
                    {overview.loading
                        ? 'Loading MLB seasons…'
                        : 'Season statistics are unavailable.'}
                </Notice>}
            </Panel>

            <Panel title="Discover more baseball">
                <p>
                    Explore historical matchups, compare
                    teams, discover player statistics and
                    predict upcoming game outcomes.
                </p>

                <div className="hero-actions">
                    <button onClick={() => go('/games')}>
                        Browse games
                    </button>

                    <button
                        className="secondary-button"
                        onClick={() => go('/analytics')}
                    >
                        Teams &amp; players
                    </button>

                    <button
                        className="secondary-button"
                        onClick={() => go('/predictions')}
                    >
                        Predictions
                    </button>
                </div>
            </Panel>
        </div>

        <Panel
            title="Latest recorded game results"
            action={
                <button
                    className="text-button"
                    onClick={() => go('/live')}
                >
                    All results
                </button>
            }
        >
            {recent.loading
                ? <Notice>Loading game results…</Notice>
                : recent.error || recent.data?.ready === false
                    ? <Notice tone="warn">
                        Recent results are temporarily unavailable.
                    </Notice>
                    : recentGames.length
                        ? <>
                            <div className="cards">
                                {recentGames.slice(0, 4).map(game =>
                                    <GameCard
                                        key={game.game_id}
                                        game={game}
                                        type="catalog"
                                        onClick={openGame}
                                    />
                                )}
                            </div>

                            <p className="muted">
                                Historical results through {
                                    formatGameDate(
                                        recentGames[0]?.game_date
                                    )
                                }.
                            </p>
                        </>
                        : <Notice>
                            No completed games are available.
                        </Notice>
            }
        </Panel>

        <Panel
            title="Upcoming matchups"
            action={
                <button
                    className="text-button"
                    onClick={() => go('/live')}
                >
                    See schedule
                </button>
            }
        >
            {upcoming.length ? <>
                <div className="cards">
                    {upcoming.slice(0, 3).map(row =>
                        <EventCard
                            key={row.entityId}
                            item={row}
                            onClick={record => setSelected({
                                record,
                                kind: 'event',
                                title: record.name || 'Upcoming game'
                            })}
                        />
                    )}
                </div>

                <p className="muted">
                    Available schedule coverage may be incomplete.
                </p>
            </> : <Notice>
                {live.eventsReady
                    ? 'No upcoming matchups are currently available.'
                    : 'Loading the upcoming schedule…'}
            </Notice>}
        </Panel>

        {selected && <RecordModal
            record={selected.record}
            kind={selected.kind}
            title={selected.title}
            status={selected.status || ''}
            plays={selected.plays || []}
            loading={selected.loading || false}
            error={selected.error || ''}
            onClose={() => setSelected(null)}
        />}
    </>;
}

function ProviderStatus({ providers }) {
    const labels = [['ticketmaster', 'Ticketmaster events'], ['sportstats', 'SportStats scores']];
    return <div className="provider-cards">{labels.map(([key, name]) => {
        const x = providers?.[key] || {};
        return <div className="provider-card" key={key}><div className="card-top"><b>{name}</b>
            <Badge kind={x.error ? 'red' : x.lastSuccess ? 'green' : 'gray'}>{x.error ? 'Error' : x.lastSuccess ? 'Fetched' : 'Pending'}</Badge></div>
            <p>{x.error ? x.error : x.lastSuccess ? `${x.count ?? 0} records • ${showDate(x.lastSuccess)}` : x.configured ? 'Awaiting first poll' : 'API key not configured'}</p>
            {x.queryDate && <small>Requested: {x.queryDate}</small>}
        </div>;
    })}</div>;
}
function Feedback({ items, historyGames = [], auth, onLogin }) {
    const [entity, setEntity] = useState('');
    const [rating, setRating] = useState(5);
    const [comment, setComment] = useState('');
    const [message, setMessage] = useState('');
    const options = [...items.games.map(x => ({id:x.entityId, label:`${x.data?.awayTeam || 'Away'} vs ${x.data?.homeTeam || 'Home'}`})),
        ...historyGames.filter(g => g.game_id).map(g => ({id:g.game_id, label:`${nameOr(g.away_team_name,g.away_team_code)} vs ${nameOr(g.home_team_name,g.home_team_code)} · ${g.game_date}`})),
        ...items.replayGames.map(x => ({id:x.entityId, label:`${x.data?.awayTeam || 'Away'} vs ${x.data?.homeTeam || 'Home'} (replay)`}))];
    async function submit(e) {
        e.preventDefault();
        if (!entity) return;
        try {
            if (!auth.signedIn || !auth.token) { onLogin(); return; }
            const result = await fetchJson('/api/feedback', { method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth.token}` },
                body: JSON.stringify({ entityId: entity, rating: Number(rating), comment }) });
            setMessage(result.pending ? 'Review submitted. Check My Reviews after processing.' : `Thanks for your feedback! This game has ${result.responses} review(s) with an average rating of ${result.averageRating}/5.`);
            setComment('');
        } catch (err) { setMessage(err.message); }
    }
    return <Panel title="Your game review" action={<Badge kind="gold">Fan ratings</Badge>}>
        <p className="muted">Sign in to rate a game and share your experience.</p>
        {!auth.signedIn && <Notice>You're browsing as a guest. <button type="button" onClick={onLogin}>Sign in to rate games</button></Notice>}
        <form className="form-grid" onSubmit={submit}>
            <label className="wide">Game<select required value={entity} onChange={e => setEntity(e.target.value)}><option value="">Choose an observed game</option>
                {options.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}
            </select></label>
            <label>Rating<select value={rating} onChange={e => setRating(Number(e.target.value))}>{[5,4,3,2,1].map(i => <option value={i} key={i}>{i} / 5</option>)}</select></label>
            <label className="wide">Comment (optional)<textarea value={comment} maxLength={280} onChange={e => setComment(e.target.value)} placeholder="How was the game experience?" /></label>
            <div className="wide"><button type="submit" disabled={!entity || !auth.signedIn}>Submit feedback</button></div>
        </form>
        {message && <Notice>{message}</Notice>}
    </Panel>;
}

function LiveScoreCard({
    game,
    replay = false,
    onOpen
}) {
    const d = game.data || {};

    const completed =
        d.completed === true ||
        finishedScore(game);

    const status = completed
        ? 'FINAL'
        : replay
            ? 'REPLAY'
            : String(
                d.statusText ||
                d.status ||
                'Score reported'
            );

    return <article className="game-search-card">
        <div className="card-top">
            <span className="eyebrow">
                {replay
                    ? 'HISTORICAL REPLAY'
                    : d.startAt
                        ? formatGameDate(d.startAt)
                        : 'MLB GAME'}
            </span>

            <Badge kind={
                replay
                    ? 'gold'
                    : completed
                        ? 'blue'
                        : 'red'
            }>
                {status}
            </Badge>
        </div>

        <div className="game-search-score">
            <div className="game-side">
                <small>AWAY</small>
                <strong>
                    {d.awayTeam || 'Away team'}
                </strong>
                <b>{d.awayScore ?? '—'}</b>
            </div>

            <span className="game-score-divider">
                :
            </span>

            <div className="game-side">
                <small>HOME</small>
                <strong>
                    {d.homeTeam || 'Home team'}
                </strong>
                <b>{d.homeScore ?? '—'}</b>
            </div>
        </div>

        {d.inning != null &&
            <p className="muted">
                Inning {d.inning}
                {' '}
                {d.halfInning ||
                    d.half_inning ||
                    ''}
            </p>
        }

        {d.lastPlay &&
            <p className="live-last-play">
                {d.lastPlay}
            </p>
        }

        <div className="card-bottom">
            <span>
                {replay
                    ? 'Recorded game'
                    : 'Latest reported score'}
            </span>

            <button
                type="button"
                className="text-button"
                onClick={() => onOpen(game)}
            >
                View details
            </button>
        </div>
    </article>;
}


function HistoricalReplay() {
    const overview = useDirectoryRequest(
        '/api/overview'
    );

    const [season, setSeason] = useState('');
    const [team, setTeam] = useState('');
    const [date, setDate] = useState('');

    const [filters, setFilters] =
        useState(null);

    const [page, setPage] = useState(1);

    const [game, setGame] = useState(() => {
        const id = sharedReplayId();

        return id ? { game_id: id } : null;
    });

    const years = [
        ...(overview.data?.data?.seasons || [])
    ].map(row => String(row.season))
        .sort((a, b) => Number(b) - Number(a));

    const selectedSeason =
        season ||
        String(
            years.find(year => Number(year) <= 2025) ||
            years[0] ||
            ''
        );

    const query = new URLSearchParams({
        season:
            filters?.season ||
            selectedSeason,

        team:
            filters?.team || '',

        date:
            filters?.date || '',

        page: String(page),
        limit: '24'
    });

    const games = useDirectoryRequest(
        selectedSeason
            ? `/api/history/game-search?${query}`
            : null
    );

    const rows = games.data?.data || [];

    const dateConflict =
        date &&
        selectedSeason &&
        date.slice(0, 4) !== selectedSeason;

    function search(event) {
        event.preventDefault();

        setPage(1);
        setGame(null);

        setFilters({
            season: selectedSeason,
            team: team.trim(),
            date
        });
    }

    return <>
        <Panel title="Choose a historical game">
            <p className="muted">
                Replay actual recorded MLB games at
                your own pace. Your playback is
                independent of other users.
            </p>

            <form
                className="form-grid"
                onSubmit={search}
            >
                <label>
                    Season

                    <select
                        value={selectedSeason}
                        onChange={e => {
                            setSeason(e.target.value);
                            setFilters(null);
                            setPage(1);
                            setDate('');
                            setGame(null);
                        }}
                    >
                        {!years.length &&
                            <option value="">
                                Loading seasons…
                            </option>
                        }

                        {years.map(year =>
                            <option
                                key={year}
                                value={year}
                            >
                                {year}
                            </option>
                        )}
                    </select>
                </label>

                <label>
                    Team

                    <input
                        maxLength={100}
                        value={team}
                        placeholder="Dodgers, Yankees, White Sox…"
                        onChange={e =>
                            setTeam(e.target.value)
                        }
                    />
                </label>

                <label>
                    Game date

                    <input
                        type="date"
                        value={date}
                        min={selectedSeason
                            ? `${selectedSeason}-01-01`
                            : undefined}

                        max={selectedSeason
                            ? `${selectedSeason}-12-31`
                            : undefined}

                        onChange={e =>
                            setDate(e.target.value)
                        }
                    />
                </label>

                <div className="wide game-filter-actions">
                    <button
                        type="submit"
                        disabled={
                            !selectedSeason ||
                            Boolean(dateConflict)
                        }
                    >
                        Find games
                    </button>

                    <button
                        type="button"
                        className="secondary-button"
                        onClick={() => {
                            setTeam('');
                            setDate('');
                            setFilters(null);
                            setPage(1);
                            setGame(null);
                        }}
                    >
                        Clear filters
                    </button>
                </div>

                {dateConflict &&
                    <Notice tone="warn">
                        Choose a date within the
                        selected season.
                    </Notice>
                }
            </form>

            {overview.error &&
                <Notice tone="warn">
                    Season information is unavailable.
                </Notice>}

            {games.loading
                ? <Notice>Loading games…</Notice>

                : games.error ||
                    games.data?.ready === false
                    ? <Notice tone="warn">
                        Historical games are unavailable.
                    </Notice>

                    : rows.length
                        ? <>
                            <label className="replay-game-picker">
                                Matchup

                                <select
                                    value={game?.game_id || ''}
                                    onChange={e => {
                                        const selected =
                                            rows.find(row =>
                                                row.game_id ===
                                                    e.target.value
                                            );

                                        setGame(
                                            selected || null
                                        );
                                    }}
                                >
                                    <option value="">
                                        Select a matchup
                                    </option>

                                    {game?.game_id &&
                                    !rows.some(row =>
                                        row.game_id === game.game_id
                                    ) &&
                                    <option value={game.game_id}>
                                        Shared or recently replayed game
                                    </option>
                                }

                                    {rows.map(row =>
                                        <option
                                            key={row.game_id}
                                            value={row.game_id}
                                        >
                                            {row.game_date}
                                            {' · '}
                                            {nameOr(
                                                row.away_team_name,
                                                row.away_team_code
                                            )}
                                            {' vs '}
                                            {nameOr(
                                                row.home_team_name,
                                                row.home_team_code
                                            )}
                                        </option>
                                    )}
                                </select>
                            </label>

                            <DirectoryPagination
                                result={games.data}
                                onPage={value => {
                                    setPage(value);
                                    setGame(null);
                                }}
                            />
                        </>

                        : <Notice>
                            No matching games are available.
                        </Notice>
            }
        </Panel>

        {game &&
            <HistoricalReplayPlayer
                key={game.game_id}
                gameId={game.game_id}
            />
        }

        <RecentReplays
            onOpen={row => {
                setGame({
                    game_id: row.gameId
                });
            }}
        />
    </>;
}

function HistoricalReplayPlayer({ gameId }) {
    const request = useDirectoryRequest(
        `/api/history/games/${
            encodeURIComponent(gameId)
        }/replay`
    );

    const [cursor, setCursor] = useState(0);

    const [playing, setPlaying] =
        useState(false);

    const [speed, setSpeed] = useState(1);

    const replay = request.data?.game?.gameId ===
        gameId
            ? request.data
            : null;

    const frames = replay?.frames || [];
    const total = frames.length;

    // Index zero is the initial recorded scoreboard.
    // Index one represents the first completed play.
    const frame =
        cursor > 0
            ? frames[cursor - 1]
            : null;

    const initial = frames[0];

    const ended =
        total > 0 && cursor >= total;

    useEffect(() => {
        if (!playing || !total) return;

        if (cursor >= total) {
            setPlaying(false);
            return;
        }

        const timer = setTimeout(() => {
            setCursor(value =>
                Math.min(total, value + 1)
            );
        }, 2000 / speed);

        return () => clearTimeout(timer);

    }, [playing, cursor, total, speed]);

    const replayStarted = cursor > 0;

    useEffect(() => {
        if (replayStarted &&
            replay?.ready &&
            total > 0) {
            rememberReplay(replay.game);
        }
    }, [replayStarted, replay, total]);

    function seek(value) {
        setPlaying(false);

        setCursor(
            Math.max(
                0,
                Math.min(total, value)
            )
        );
    }

    if (request.loading) {
        return <Panel title="Historical replay">
            <Notice>
                Loading recorded play-by-play…
            </Notice>
        </Panel>;
    }

    if (request.error) {
        return <Panel title="Historical replay">
            <Notice tone="warn">
                Historical play-by-play is temporarily
                unavailable. Try another game.
            </Notice>
        </Panel>;
    }

    if (!replay?.ready || !total) {
        return <Panel title="Historical replay">
            <Notice>
                {replay?.warning ||
                    'No usable play-by-play is available for this game.'}
            </Notice>
        </Panel>;
    }

    const game = replay.game;

    const awayScore = frame
        ? frame.awayScore
        : initial.awayScoreBefore;

    const homeScore = frame
        ? frame.homeScore
        : initial.homeScoreBefore;

    const outs = frame
        ? frame.outsAfter
        : initial.outsBefore;

    const currentInning = frame || initial;

    return <Panel
        title="Historical game replay"
        action={<Badge kind="gold">REPLAY</Badge>}
    >
        <ReplayShareButton gameId={gameId}/>

        <div className="personal-replay-board">
            <div className="personal-replay-heading">
                <span>HISTORICAL REPLAY</span>

                <span>
                    {formatGameDate(game.date)}
                </span>
            </div>

            <div className="replay-inning">
                {ended
                    ? replay.sequenceVerified
                        ? 'Recorded sequence finished'
                        : 'End of available plays'

                    : cursor === 0
                        ? 'Ready to play'

                        : `${
                            currentInning.halfInning === 'top'
                                ? 'Top'
                                : 'Bottom'
                        } · Inning ${currentInning.inning}`}
            </div>

            <div className="replay-score-grid">
                <div>
                    <small>AWAY</small>
                    <strong>{game.awayTeam}</strong>
                    <b>{awayScore}</b>
                </div>

                <span>–</span>

                <div>
                    <small>HOME</small>
                    <strong>{game.homeTeam}</strong>
                    <b>{homeScore}</b>
                </div>
            </div>

            {outs != null &&
                <div className="replay-outs">
                    <span>Outs</span>

                    {[1, 2, 3].map(value =>
                        <span
                            key={value}
                            className={
                                value <= outs
                                    ? 'replay-out active'
                                    : 'replay-out'
                            }
                        />
                    )}

                    <span>{outs}</span>
                </div>
            }
        </div>

        <div className="replay-current-play">
            <small>
                {cursor
                    ? `PLAY ${cursor} OF ${total}`
                    : 'GAME READY'}
            </small>

            <h3>
                {frame?.description ||
                    'Start the historical replay'}
            </h3>

            {frame?.battingTeam &&
                <p>
                    Batting: {frame.battingTeam}
                </p>
            }

            {frame?.batterName &&
                <p>
                    Batter: {frame.batterName}
                </p>
            }

            {frame?.pitcherName &&
                <p>
                    Pitcher: {frame.pitcherName}
                </p>
            }

            {frame?.runsOnPlay > 0 &&
                <p className="replay-scoring">
                    {frame.runsOnPlay}
                    {' '}
                    {frame.runsOnPlay === 1
                        ? 'run scored'
                        : 'runs scored'}
                    {' · '}
                    {frame.battingTeam}
                </p>
            }

            {frame &&
                frame.description === 'Recorded baseball play' &&
                frame.sourceEvent &&
                    <small className="muted">
                        Original play notation:
                        {' '}
                        {frame.sourceEvent}
                    </small>
            }
        </div>

        <label className="replay-progress-label">
            Replay progress: {cursor} / {total}

            <input
                type="range"
                min={0}
                max={total}
                step={1}
                value={cursor}
                onChange={e =>
                    seek(Number(e.target.value))
                }
            />
        </label>

        <div className="replay-controls">
            <button
                type="button"
                onClick={() => {
                    if (ended) setCursor(0);

                    setPlaying(value => !value);
                }}
            >
                {playing
                    ? 'Pause'
                    : ended
                        ? 'Replay again'
                        : cursor > 0
                            ? 'Resume'
                            : 'Start replay'}
            </button>

            <button
                type="button"
                className="secondary-button"
                disabled={cursor === 0}
                onClick={() =>
                    seek(cursor - 1)
                }
            >
                Previous play
            </button>

            <button
                type="button"
                className="secondary-button"
                disabled={ended}
                onClick={() =>
                    seek(cursor + 1)
                }
            >
                Next play
            </button>

            <button
                type="button"
                className="secondary-button"
                onClick={() => seek(0)}
            >
                Restart
            </button>
        </div>

        <div className="replay-speed">
            <span>Playback speed</span>

            {[1, 2, 5, 10].map(value =>
                <button
                    key={value}
                    type="button"
                    aria-pressed={speed === value}
                    className={
                        speed === value
                            ? 'analytics-tab active'
                            : 'secondary-button'
                    }
                    onClick={() =>
                        setSpeed(value)
                    }
                >
                    {value}×
                </button>
            )}
        </div>

        {replay.warning &&
            <Notice tone="warn">
                {replay.warning}
                {' '}
                Only verified available plays are shown.
            </Notice>
        }

        {ended && replay.sequenceVerified &&
            <Notice>
                The replayed score matches the
                recorded historical final score:
                {' '}
                {game.awayTeam}
                {' '}
                {game.recordedAwayScore}
                {' – '}
                {game.recordedHomeScore}
                {' '}
                {game.homeTeam}.
            </Notice>
        }

        {cursor > 0 &&
            <div className="replay-timeline">
                <h3>Recent plays</h3>

                {frames
                    .slice(
                        Math.max(0, cursor - 6),
                        cursor
                    )
                    .reverse()
                    .map(item =>
                        <div
                            className="live-activity-item"
                            key={item.playOrdinal}
                        >
                            <span className={
                                item.runsOnPlay > 0
                                    ? 'live-activity-dot score'
                                    : 'live-activity-dot'
                            }/>

                            <div>
                                <strong>
                                    {item.description}
                                </strong>

                                <p>
                                    Inning {item.inning}
                                    {' · '}
                                    {item.battingTeam}
                                </p>

                                <small>
                                    {item.batterName || ''}
                                    {item.runsOnPlay > 0
                                        ? ` · ${item.runsOnPlay} run(s)`
                                        : ''}
                                </small>
                            </div>

                            <time>
                                {item.awayScore}
                                {' – '}
                                {item.homeScore}
                            </time>
                        </div>
                    )}
            </div>
        }

        <p className="muted">
            Playback uses historical recorded plays.
            Playback timing is simulated and is not
            the original game's real-time duration.
        </p>
    </Panel>;
}

function Live({ live, auth, go }) {
    const [tab, setTab] =
        useState('upcoming');

    // sf-shared-replay-tab
    useEffect(() => {
        const params = new URLSearchParams(
            window.location.search
        );

        if (params.get('tab') === 'replay') {
            setTab('replay');
        }
    }, []);


    const [team, setTeam] =
        useState('');

    const [date, setDate] =
        useState('');

    const [selected, setSelected] =
        useState(null);

    const [activityFilter, setActivityFilter] =
        useState('all');

    const [visible, setVisible] =
        useState(12);

    const recent = useDirectoryRequest(
        '/api/history/recent?limit=12'
    );

    const providers = useDirectoryRequest(
        '/api/providers/status'
    );

    const todayGames = live.games || [];

    const finished = todayGames.filter(
        finishedScore
    );

    const inProgress = todayGames.filter(game => {
        const d = game.data || {};

        return !finishedScore(game) &&
            /live|in.?progress|playing|inning/i.test(
                String(
                    d.statusText ||
                    d.status ||
                    ''
                )
            );
    });

    const otherReported = todayGames.filter(game =>
        !finishedScore(game) &&
        !inProgress.includes(game)
    );

    const replayGames =
        live.replayGames || [];

    const historyGames =
        recent.data?.data || [];

    const normalize = value =>
        String(value || '')
            .toLowerCase()
            .trim();

    function matchesTeam(value) {
        return !team.trim() ||
            normalize(value)
                .includes(normalize(team));
    }

    function matchesDate(value) {
        return !date ||
            String(value || '').slice(0, 10)
                === date;
    }

    const upcoming = (
        live.events || []
    ).filter(item => {
        const d = item.data || {};

        return matchesTeam(d.name) &&
            matchesDate(
                d.localDate || d.startAt
            );
    });

    const activity = (
        live.activity || []
    ).filter(item =>
        activityFilter === 'all' ||
        (
            activityFilter === 'replay'
                ? item.isReplay
                : !item.isReplay
        )
    );

    function switchTab(value) {
        setTab(value);
        setVisible(12);
        setSelected(null);
    }

    function openProvider(game, replay = false) {
        setSelected({
            kind: replay ? 'replay' : 'provider',
            entityId: game.entityId,
            record: game.data || {},
            title: `${game.data?.awayTeam ||
                'Away'} vs ${game.data?.homeTeam ||
                'Home'}`
        });
    }

    function openHistory(game) {
        setSelected({
            kind: 'game',
            record: game,

            title: `${nameOr(
                game.away_team_name,
                game.away_team_code
            )} vs ${nameOr(
                game.home_team_name,
                game.home_team_code
            )}`
        });
    }

    const gameId = selected?.kind === 'game'
        ? selected.record?.game_id
        : null;

    const detail = useDirectoryRequest(
        gameId
            ? `/api/history/games/${
                encodeURIComponent(gameId)
            }`
            : null
    );

    const plays = useDirectoryRequest(
        gameId
            ? `/api/history/games/${
                encodeURIComponent(gameId)
            }/plays?limit=1000`
            : null
    );

    const selectedLiveRecord =
        selected?.kind === 'provider'
            ? todayGames.find(
                game =>
                    game.entityId === selected.entityId
            )?.data

            : selected?.kind === 'replay'
                ? replayGames.find(
                    game =>
                        game.entityId === selected.entityId
                )?.data

                : selected?.kind === 'event'
                    ? live.events.find(
                        game =>
                            game.entityId === selected.entityId
                    )?.data

                    : null;

    const selectedRecord = selected
        ? {
            ...selected.record,
            ...(selectedLiveRecord || {}),
            ...(detail.data?.data || {})
        }
        : null;

    const scoreProvider =
        providers.data?.data?.sportstats;

    const eventProvider =
        providers.data?.data?.ticketmaster;

    return <>
        <Heading
            kicker="BASEBALL, EVERY DAY"
            title="Live & Events"
            desc="Follow game scores, discover upcoming
                matchups and relive baseball history."
        />

        <div className="analytics-tabs">
            {[
                ['scores', 'Live scores'],
                ['upcoming', 'Upcoming'],
                ['results', 'Results'],
                ['replay', 'Replay'],
                ['updates', 'Game updates']
            ].map(([value, label]) =>
                <button
                    key={value}
                    type="button"
                    aria-pressed={tab === value}
                    className={
                        tab === value
                            ? 'analytics-tab active'
                            : 'analytics-tab'
                    }
                    onClick={() =>
                        switchTab(value)
                    }
                >
                    {label}
                </button>
            )}
        </div>

        {tab === 'scores' && <>
            <Panel title={
            inProgress.length
                ? "Games in progress"
                : "Latest available final scores"
        }>
                {inProgress.length
                    ? <div className="game-search-grid">
                        {inProgress.map(game =>
                            <LiveScoreCard
                                key={game.entityId}
                                game={game}
                                onOpen={openProvider}
                            />
                        )}
                    </div>

                    :
        <div className="sf-final-score-fallback">
            <p className="muted">
                {scoreProvider?.error
                    ? 'Current scores are temporarily unavailable.'
                    : scoreProvider?.lastSuccess
                        ? 'No games are currently reported live.'
                        : 'Checking current game scores.'}
                {' '}
                Showing the latest recorded results.
            </p>

                {recent.loading
                    ? <Notice>
                        Loading historical results…
                    </Notice>

                    : recent.error ||
                        recent.data?.ready === false
                        ? <Notice tone="warn">
                            Historical results are unavailable.
                        </Notice>

                        : historyGames.length
                            ? <div className="game-search-grid">
                                {historyGames.map(game =>
                                    <GameSearchCard
                                        key={game.game_id}
                                        game={game}
                                        onOpen={openHistory}
                                    />
                                )}
                            </div>

                            : <Notice>
                                No historical results available.
                            </Notice>
                }

                <p className="muted">
                    {historyGames.length
                        ? `Historical records through ${
                            formatGameDate(
                                historyGames[0].game_date
                            )
                        }.`
                        : 'Explore more historical games.'}
                </p>

                <button
                    type="button"
                    className="text-button"
                    onClick={() => go('/games')}
                >
                    Explore game history
                </button>

        </div>

                }

                {scoreProvider?.lastSuccess &&
                    <p className="muted">
                        Scores last checked:
                        {' '}
                        {showDate(
                            scoreProvider.lastSuccess
                        )}
                    </p>
                }
            </Panel>

            {otherReported.length > 0 &&
                <Panel title="Other reported games">
                    <div className="game-search-grid">
                        {otherReported.map(game =>
                            <LiveScoreCard
                                key={game.entityId}
                                game={game}
                                onOpen={openProvider}
                            />
                        )}
                    </div>
                </Panel>
            }
        </>}

        {tab === 'upcoming' &&
            <Panel
                title="Upcoming matchups"
                action={
                    <Badge>
                        {fmt(upcoming.length)} games
                    </Badge>
                }
            >
                <div className="form-grid">
                    <label>
                        Team

                        <input
                            value={team}
                            placeholder="Filter by team name"
                            onChange={event => {
                                setTeam(
                                    event.target.value
                                );
                                setVisible(12);
                            }}
                        />
                    </label>

                    <label>
                        Game date

                        <input
                            type="date"
                            value={date}
                            onChange={event => {
                                setDate(
                                    event.target.value
                                );
                                setVisible(12);
                            }}
                        />
                    </label>

                    <div className="wide">
                        <button
                            className="secondary-button"
                            type="button"
                            onClick={() => {
                                setTeam('');
                                setDate('');
                                setVisible(12);
                            }}
                        >
                            Clear filters
                        </button>
                    </div>
                </div>

                {!live.eventsReady
                    ? <Notice>
                        Loading upcoming matchups…
                    </Notice>

                    : upcoming.length
                        ? <>
                            <div className="cards">
                                {upcoming
                                    .slice(0, visible)
                                    .map(item =>
                                        <EventCard
                                            key={item.entityId}
                                            item={item}
                                            onClick={record =>
                                                setSelected({
                                                    kind: 'event',
                                                    entityId:
                                                        item.entityId,
                                                    record,
                                                    title:
                                                        record.name ||
                                                        'Upcoming game'
                                                })
                                            }
                                        />
                                    )}
                            </div>

                            {visible < upcoming.length &&
                                <button
                                    type="button"
                                    className="secondary-button live-more"
                                    onClick={() =>
                                        setVisible(
                                            value => value + 12
                                        )
                                    }
                                >
                                    Show more games
                                </button>
                            }
                        </>

                        : <Notice>
                            No upcoming matchups match
                            the selected filters.
                        </Notice>
                }

                <p className="muted">
                    Schedule coverage may be incomplete.
                    Game dates can change.
                </p>

                {eventProvider?.lastSuccess &&
                    <p className="muted">
                        Schedule last checked:
                        {' '}
                        {showDate(
                            eventProvider.lastSuccess
                        )}
                    </p>
                }
            </Panel>
        }

        {tab === 'results' && <>
            {finished.length > 0 && <Panel title="Recently reported final scores">
                {finished.length
                    ? <div className="game-search-grid">
                        {finished.map(game =>
                            <LiveScoreCard
                                key={game.entityId}
                                game={game}
                                onOpen={openProvider}
                            />
                        )}
                    </div>

                    : <Notice>
                        No new final scores are currently available.
                    </Notice>
                }
            </Panel>}

            <Panel title={
                finished.length
                    ? "Latest historical results"
                    : "Latest available final scores"
            }>
                {recent.loading
                    ? <Notice>
                        Loading historical results…
                    </Notice>

                    : recent.error ||
                        recent.data?.ready === false
                        ? <Notice tone="warn">
                            Historical results are unavailable.
                        </Notice>

                        : historyGames.length
                            ? <div className="game-search-grid">
                                {historyGames.map(game =>
                                    <GameSearchCard
                                        key={game.game_id}
                                        game={game}
                                        onOpen={openHistory}
                                    />
                                )}
                            </div>

                            : <Notice>
                                No historical results available.
                            </Notice>
                }

                <p className="muted">
                    {historyGames.length
                        ? `Historical records through ${
                            formatGameDate(
                                historyGames[0].game_date
                            )
                        }.`
                        : 'Explore more historical games.'}
                </p>

                <button
                    type="button"
                    className="text-button"
                    onClick={() => go('/games')}
                >
                    Explore game history
                </button>
            </Panel>
        </>}


        {tab === 'replay' && <>
            <HistoricalReplay/>

            {replayGames.some(row => row.source !== 'demo') && <Panel
                title="Shared replay broadcast"
                action={
                    <Badge kind="gold">REPLAY</Badge>
                }
            >
                <p className="muted">
                    Historical games being replayed
                    through the shared event stream
                    appear here separately.
                </p>

                {replayGames.filter(
                    row => row.source !== 'demo'
                ).length
                    ? <div className="game-search-grid">
                        {replayGames.filter(
                            row => row.source !== 'demo'
                        ).map(game =>
                            <LiveScoreCard
                                key={game.entityId}
                                game={game}
                                replay
                                onOpen={row =>
                                    openProvider(row, true)
                                }
                            />
                        )}
                    </div>

                    : <Notice>
                        No shared historical game
                        broadcast is available.
                    </Notice>
                }
            </Panel>}
        </>}

        {tab === 'updates' &&
            <LiveScheduleSummary
                events={live.events || []}
                historyGames={historyGames}
            />
        }

        {tab === 'updates' &&
            (live.activity || []).length > 0 /* sf-hide-empty-activity */ && (
<Panel title="Game updates">
            {live.eventsReady &&
                live.events.length > 0 &&
                    <div className="schedule-loaded-summary">
                        <strong>
                            Upcoming schedule loaded
                        </strong>

                        <p>
                            {fmt(live.events.length)}
                            {' '}
                            available matchups
                        </p>

                        <small>
                            New observations and subsequent
                            schedule changes appear below.
                        </small>
                    </div>
            }

            <div className="live-activity-filter">
                <label>
                    Show updates

                    <select
                        value={activityFilter}
                        onChange={event =>
                            setActivityFilter(
                                event.target.value
                            )
                        }
                    >
                        <option value="all">
                            All updates
                        </option>

                        <option value="current">
                            Current games and schedule
                        </option>

                        <option value="replay">
                            Historical replay
                        </option>
                    </select>
                </label>
            </div>

            {activity.length
                ? <div
                    className="live-activity-list"
                    aria-live="polite"
                >
                    {activity.slice(0, 30).map(item =>
                        <article
                            className="live-activity-item"
                            key={item.messageId}
                        >
                            <span className={
                                item.isReplay
                                    ? 'live-activity-dot replay'
                                    : item.type === 'score_change' ||
                                        item.type === 'final_score'
                                        ? 'live-activity-dot score'
                                        : 'live-activity-dot'
                            }/>

                            <div>
                                <strong>{item.title}</strong>

                                <p>{item.matchup}</p>

                                <small>
                                    {item.description}
                                </small>
                            </div>

                            <time>
                                {showDate(item.observedAt)}
                            </time>
                        </article>
                    )}
                </div>

                : <Notice>
                    No game updates have been
                    received for this category.
                </Notice>
            }
        </Panel>
        )}



        {selected &&
            <RecordModal
                key={
                    gameId ||
                    selected.entityId ||
                    selected.title
                }

                record={selectedRecord}
                title={selected.title}
                kind={selected.kind}

                status={
                    selected.kind === 'replay'
                        ? 'Historical game replay'

                        : selected.kind === 'event' &&
                            !selectedLiveRecord
                            ? 'This matchup is no longer in the available schedule.'

                            : ''
                }

                loading={Boolean(
                    gameId &&
                    (detail.loading || plays.loading)
                )}

                error={
                    gameId
                        ? detail.error ||
                            (detail.data?.detailed === false
                                ? 'Additional details unavailable'
                                : '')
                        : ''
                }

                plays={
                    gameId
                        ? plays.data?.data || []
                        : []
                }

                playsUnavailable={
                    Boolean(gameId && plays.error)
                }

                possiblyTruncated={
                    plays.data?.possiblyTruncated
                }

                onClose={() => setSelected(null)}
            />
        }
    </>;
}

function GameSearchCard({ game, onOpen }) {
    const winner = recordedGameWinner(game);

    const away = nameOr(
        game.away_team_name,
        game.away_team_code
    );

    const home = nameOr(
        game.home_team_name,
        game.home_team_code
    );

    return <article className="game-search-card">
        <div className="card-top">
            <span className="eyebrow">
                {formatGameDate(game.game_date)}
            </span>

            <Badge>
                {winner ? 'FINAL' : 'GAME RECORD'}
            </Badge>
        </div>

        <div className="game-search-score">
            <div className={
                winner?.side === 'away'
                    ? 'game-side game-winner'
                    : 'game-side'
            }>
                <small>AWAY</small>
                <strong>{away}</strong>

                <b>{game.away_runs ?? '—'}</b>

                {winner?.side === 'away' &&
                    <small className="winner-label">
                        Winner
                    </small>
                }
            </div>

            <span className="game-score-divider">:</span>

            <div className={
                winner?.side === 'home'
                    ? 'game-side game-winner'
                    : 'game-side'
            }>
                <small>HOME</small>
                <strong>{home}</strong>

                <b>{game.home_runs ?? '—'}</b>

                {winner?.side === 'home' &&
                    <small className="winner-label">
                        Winner
                    </small>
                }
            </div>
        </div>

        <div className="card-bottom">
            <span>
                {game.attendance == null
                    ? 'Attendance unavailable'
                    : `${fmt(game.attendance)} fans`}
            </span>

            <button
                type="button"
                className="text-button"
                onClick={() => onOpen(game)}
            >
                View details
            </button>
        </div>
    </article>;
}

function GameExplorer() {
    const [overview, getOverview] = useRequest();

    const [filters, setFilters] = useState({
        team: '',
        opponent: '',
        season: '',
        date: '',
        q: ''
    });

    const [request, setRequest] = useState({
        filters: {
            team: '',
            opponent: '',
            season: '',
            date: '',
            q: ''
        },
        page: 1
    });

    const [results, setResults] = useState({
        loading: true,
        data: null,
        error: ''
    });

    const [selected, setSelected] = useState(null);
    const pageSize = 24;

    useEffect(() => {
        void getOverview('/api/overview');
    }, []);

    const seasons = [
        ...(overview.data?.data?.seasons || [])
    ].sort((a, b) =>
        Number(b.season) - Number(a.season)
    );

    useEffect(() => {
        let active = true;
        const controller = new AbortController();

        const params = new URLSearchParams({
            page: String(request.page),
            limit: String(pageSize)
        });

        for (const [key, value] of
            Object.entries(request.filters)) {
            if (String(value).trim()) {
                params.set(key, String(value).trim());
            }
        }

        setResults({
            loading: true,
            data: null,
            error: ''
        });

        async function search() {
            try {
                const response = await fetchJson(
                    `/api/history/game-search?${params}`,
                    { signal: controller.signal }
                );

                if (!active) return;

                setResults({
                    loading: false,
                    data: response,
                    error: ''
                });

            } catch (error) {
                if (!active) return;

                setResults({
                    loading: false,
                    data: null,
                    error: error.message
                });
            }
        }

        void search();

        return () => {
            active = false;
            controller.abort();
        };

    }, [request]);

    function updateFilter(name, value) {
        setFilters(previous => ({
            ...previous,
            [name]: value
        }));
    }

    function submit(event) {
        event.preventDefault();

        setSelected(null);

        setRequest({
            filters: { ...filters },
            page: 1
        });
    }

    function resetFilters() {
        const empty = {
            team: '',
            opponent: '',
            season: '',
            date: '',
            q: ''
        };

        setFilters(empty);
        setSelected(null);
        setRequest({
            filters: empty,
            page: 1
        });
    }

    function navigatePage(page) {
        if (page < 1) return;

        setRequest(previous => ({
            ...previous,
            page
        }));
    }

    function openGame(record) {
        setSelected({
            record,
            loading: true,
            plays: [],
            error: '',
            playsUnavailable: false,
            possiblyTruncated: false
        });
    }

    const selectedId = selected?.record?.game_id;

    useEffect(() => {
        if (!selectedId) return;

        let active = true;
        const controller = new AbortController();
        const id = encodeURIComponent(selectedId);

        async function loadDetails() {
            const [detail, playResult] =
                await Promise.allSettled([
                    fetchJson(
                        `/api/history/games/${id}`,
                        { signal: controller.signal }
                    ),
                    fetchJson(
                        `/api/history/games/${id}/plays?limit=1000`,
                        { signal: controller.signal }
                    )
                ]);

            if (!active) return;

            setSelected(previous => {
                if (
                    !previous ||
                    previous.record?.game_id !== selectedId
                ) {
                    return previous;
                }

                const detailUnavailable =
                    detail.status !== 'fulfilled' ||
                    detail.value.detailed === false;

                return {
                    ...previous,

                    record: detail.status === 'fulfilled'
                        ? {
                            ...previous.record,
                            ...detail.value.data
                        }
                        : previous.record,

                    plays: playResult.status === 'fulfilled'
                        ? playResult.value.data || []
                        : [],

                    loading: false,

                    error: detailUnavailable
                        ? 'Additional game details unavailable'
                        : '',

                    playsUnavailable:
                        playResult.status !== 'fulfilled',

                    possiblyTruncated:
                        playResult.status === 'fulfilled' &&
                        playResult.value.possiblyTruncated === true
                };
            });
        }

        void loadDetails();

        return () => {
            active = false;
            controller.abort();
        };

    }, [selectedId]);

    const response = results.data;
    const games = response?.data || [];

    const dateSeasonConflict =
        filters.date &&
        filters.season &&
        filters.date.slice(0, 4) !== filters.season;

    return <>
        <Heading
            kicker="MLB HISTORY"
            title="Game Explorer"
            desc="Discover historical matchups, final scores,
                attendance and game details."
        />

        <Panel title="Find an MLB game">
            <form className="form-grid" onSubmit={submit}>
                <label>
                    Team
                    <input
                        value={filters.team}
                        maxLength={100}
                        onChange={e =>
                            updateFilter('team', e.target.value)
                        }
                        placeholder="New York Yankees"
                    />
                </label>

                <label>
                    Opponent
                    <input
                        value={filters.opponent}
                        maxLength={100}
                        onChange={e =>
                            updateFilter('opponent', e.target.value)
                        }
                        placeholder="Chicago White Sox"
                    />
                </label>

                <label>
                    Season
                    <select
                        value={filters.season}
                        onChange={e =>
                            updateFilter('season', e.target.value)
                        }
                    >
                        <option value="">All seasons</option>

                        {seasons.map(row =>
                            <option
                                key={row.season}
                                value={String(row.season)}
                            >
                                {row.season}
                            </option>
                        )}
                    </select>
                </label>

                <label>
                    Game date
                    <input
                        type="date"
                        value={filters.date}
                        min={filters.season
                            ? `${filters.season}-01-01`
                            : undefined}
                        max={filters.season
                            ? `${filters.season}-12-31`
                            : undefined}
                        onChange={e =>
                            updateFilter('date', e.target.value)
                        }
                    />
                </label>

                <label className="wide">
                    Game ID or additional keyword
                    <input
                        value={filters.q}
                        maxLength={100}
                        onChange={e =>
                            updateFilter('q', e.target.value)
                        }
                        placeholder="Optional"
                    />
                </label>

                {dateSeasonConflict &&
                    <Notice tone="warn">
                        Choose a date within the selected season.
                    </Notice>
                }

                <div className="wide game-filter-actions">
                    <button
                        type="submit"
                        disabled={Boolean(dateSeasonConflict)}
                    >
                        Search games
                    </button>

                    <button
                        type="button"
                        className="secondary-button"
                        onClick={resetFilters}
                    >
                        Clear filters
                    </button>
                </div>
            </form>
        </Panel>

        <Panel
            title="Game results"
            action={
                response?.ready !== false &&
                response?.total != null
                    ? <Badge>
                        {fmt(response.total)} games
                    </Badge>
                    : null
            }
        >
            {results.loading
                ? <Notice>Searching MLB games…</Notice>
                : results.error
                    ? <Notice tone="warn">
                        Game search is temporarily unavailable.
                        Check your filters and try again.
                    </Notice>
                    : response?.ready === false
                        ? <Notice tone="warn">
                            Historical game records are unavailable.
                        </Notice>
                        : games.length
                            ? <>
                                <div className="game-search-grid">
                                    {games.map(game =>
                                        <GameSearchCard
                                            key={game.game_id}
                                            game={game}
                                            onOpen={openGame}
                                        />
                                    )}
                                </div>

                                <div className="game-pagination">
                                    <button
                                        type="button"
                                        className="secondary-button"
                                        disabled={!response.hasPrevious}
                                        onClick={() =>
                                            navigatePage(
                                                response.page - 1
                                            )
                                        }
                                    >
                                        Previous
                                    </button>

                                    <span>
                                        Page {response.page} of
                                        {' '}
                                        {response.totalPages}
                                    </span>

                                    <button
                                        type="button"
                                        className="secondary-button"
                                        disabled={!response.hasNext}
                                        onClick={() =>
                                            navigatePage(
                                                response.page + 1
                                            )
                                        }
                                    >
                                        Next
                                    </button>
                                </div>
                            </>
                            : <Notice>
                                No matching games.
                                Try another team, opponent,
                                season or date.
                            </Notice>
            }
        </Panel>

        {selected &&
            <RecordModal
                key={selectedId}
                record={selected.record}
                kind="game"
                title={`${nameOr(
                    selected.record.away_team_name,
                    selected.record.away_team_code
                )} vs ${nameOr(
                    selected.record.home_team_name,
                    selected.record.home_team_code
                )}`}
                status="Historical MLB game"
                plays={selected.plays}
                loading={selected.loading}
                error={selected.error}
                playsUnavailable={selected.playsUnavailable}
                possiblyTruncated={selected.possiblyTruncated}
                onClose={() => setSelected(null)}
            />
        }
    </>;
}

function Explorer({ initialType = 'games', title = 'Game Explorer', compact = false }) {
    const [type, setType] = useState(initialType);
    const [query, setQuery] = useState('');
    const [date, setDate] = useState('2025-07-04');
    const [useDate, setUseDate] = useState(initialType === 'games');
    const [season, setSeason] = useState('2025');
    const [results, loadResults] = useRequest();
    const [detail, loadDetail] = useRequest();
    const [plays, loadPlays] = useRequest();
    const [selected, setSelected] = useState(null);
    async function submit(e) {
        e?.preventDefault();
        const params = new URLSearchParams({ type, limit: '24' });
        if (query.trim()) params.set('q', query.trim());
        if (useDate && type === 'games') params.set('date', date);
        if (type === 'teams') params.set('season', season);
        setSelected(null);
        await loadResults(`/api/history/search?${params}`);
    }
    async function open(row) {
        setSelected({ row, kind: type === 'games' ? 'game' : type === 'players' ? 'player' : 'team',
            title: type === 'games' ? `${nameOr(row.away_team_name,row.away_team_code)} vs ${nameOr(row.home_team_name,row.home_team_code)}`
                : type === 'players' ? row.name || row.player_id : `${row.team_name || row.lookup_team_id} · ${row.season}`,
            offline: results.data?.source === 'spark_gold_catalog_fallback' });
        if (results.data?.source === 'spark_gold_catalog_fallback') return;
        const path = type === 'games' ? `/api/history/games/${encodeURIComponent(row.game_id)}`
            : type === 'players' ? `/api/history/players/${encodeURIComponent(row.player_id)}`
                : `/api/history/team-season/${row.team_id_system}/${encodeURIComponent(row.lookup_team_id)}/${row.season}`;
        await loadDetail(path);
        if (type === 'games') await loadPlays(`/api/history/games/${encodeURIComponent(row.game_id)}/plays?limit=25`);
    }
    const rows = results.data?.data || [];
    const ready = results.data?.ready !== false;
    return <>
        {!compact && <Heading kicker="MLB HISTORY" title={title} desc="Find a game, team, or player by name, season, or matchup."/>}
        <Panel title="Search games and players" action={<Badge>MLB records</Badge>}>
            {results.data?.source === 'spark_gold_catalog_fallback' && <Notice>Showing available game summaries. Detailed play-by-play is temporarily unavailable.</Notice>}
            <form className="form-grid" onSubmit={submit}>
                <label>Search category<select value={type} onChange={e => { setType(e.target.value); setQuery(''); }}>
                    <option value="games">Games / matchups</option><option value="players">Players</option><option value="teams">Teams</option></select></label>
                <label className="wide">Name or keyword<input value={query} onChange={e => setQuery(e.target.value)}
                                                              placeholder={type === 'games' ? 'Chicago White Sox, Yankees, or game ID' : type === 'players' ? 'Player name (e.g. first or last)' : 'Team name or code'}/></label>
                {type === 'games' && <label className="check-label"><input type="checkbox" checked={useDate} onChange={e => setUseDate(e.target.checked)}/> Filter by game date</label>}
                {type === 'games' && useDate && <label>Game date<input type="date" value={date} onChange={e => setDate(e.target.value)}/></label>}
                {type === 'teams' && <label>Season<input value={season} maxLength={4} inputMode="numeric" onChange={e => setSeason(e.target.value)}/></label>}
                <div className="wide"><button type="submit">Search {type}</button></div>
            </form>
            {results.loading ? <Notice>Searching MLB records…</Notice> : results.error ? <Notice tone="error">Search is temporarily unavailable. Please try again shortly.</Notice> :
                !ready ? <Notice tone="warn">Game records are temporarily unavailable. Please try again later.</Notice> :
                    rows.length ? <div className="search-results">
                        {rows.map((row, i) => <div className="result-item" key={`${row.game_id || row.player_id || row.lookup_team_id}-${row.season || i}`}>
                            <div><strong>{type === 'games' ? `${nameOr(row.away_team_name, row.away_team_code)} vs ${nameOr(row.home_team_name,row.home_team_code)}` :
                                type === 'players' ? row.name || [row.first_name,row.last_name].filter(Boolean).join(' ') : row.team_name || row.lookup_team_id}</strong>
                                <small>{type === 'games' ? `${row.game_date} · ${row.away_runs ?? '–'}–${row.home_runs ?? '–'}` : type === 'players' ? 'Player profile' : `${row.season} season`}</small></div>
                            <button type="button" className="text-button" onClick={() => void open(row)}>{type === 'games' ? 'Game details' : type === 'players' ? 'Player profile' : 'Team details'}</button></div>)}</div> : results.data ? <Notice>No matching records. Try a different name, season or date.</Notice> :
                        <Notice>Choose a game date or enter a team or player name to start exploring.</Notice>}
        </Panel>
        {selected && <RecordModal record={selected.offline ? selected.row : (detail.data?.data || selected.row)} kind={selected.kind}
                                  title={selected.title} loading={!selected.offline && detail.loading} error={detail.error}
                                  status={selected.offline ? 'Full play-by-play is temporarily unavailable.' : ''}
                                  plays={!selected.offline && selected.kind === 'game' ? (plays.data?.data || []) : []} onClose={() => setSelected(null)}/>}
    </>;
}

const PLAYER_METRICS = [
    ['home_runs', 'Home runs'],
    ['hits', 'Hits'],
    ['pitching_strikeouts', 'Pitching strikeouts']
];

function profileName(row) {
    return row?.name ||
        row?.player_name ||
        [row?.first_name, row?.last_name]
            .filter(Boolean).join(' ') ||
        'Player profile';
}

function availableNumber(value) {
    return value !== null &&
        value !== undefined &&
        value !== '' &&
        Number.isFinite(Number(value));
}

function firstAvailable(record, keys) {
    for (const key of keys) {
        const value = record?.[key];

        if (value !== null &&
            value !== undefined &&
            value !== '') {
            return value;
        }
    }

    return null;
}

// Avoid stale responses when switching seasons,
// profiles, tabs or search result pages.
function useDirectoryRequest(route) {
    const [state, setState] = useState({
        loading: Boolean(route),
        data: null,
        error: ''
    });

    useEffect(() => {
        if (!route) {
            setState({
                loading: false,
                data: null,
                error: ''
            });
            return;
        }

        const controller = new AbortController();
        let active = true;

        setState({
            loading: true,
            data: null,
            error: ''
        });

        async function load() {
            try {
                const data = await fetchJson(route, {
                    signal: controller.signal
                });

                if (active) {
                    setState({
                        loading: false,
                        data,
                        error: ''
                    });
                }
            } catch (error) {
                if (active) {
                    setState({
                        loading: false,
                        data: null,
                        error: error.message
                    });
                }
            }
        }

        void load();

        return () => {
            active = false;
            controller.abort();
        };
    }, [route]);

    return state;
}

function ProfileStats({ items }) {
    const rows = items.filter(
        item => item.value != null &&
            item.value !== ''
    );

    if (!rows.length) return null;

    return <div className="profile-stats">
        {rows.map(item =>
            <div
                className="profile-stat"
                key={item.label}
            >
                <small>{item.label}</small>

                <strong>
                    {item.formatted ??
                        (availableNumber(item.value)
                            ? fmt(item.value)
                            : String(item.value))}
                </strong>
            </div>
        )}
    </div>;
}

function ProfileDialog({
    title,
    subtitle,
    children,
    onClose
}) {
    useEffect(() => {
        const handle = event => {
            if (event.key === 'Escape') {
                onClose();
            }
        };

        document.addEventListener(
            'keydown',
            handle
        );

        return () => document.removeEventListener(
            'keydown',
            handle
        );
    }, [onClose]);

    return <div
        className="record-overlay"
        onMouseDown={event => {
            if (event.target === event.currentTarget) {
                onClose();
            }
        }}
    >
        <section
            className="record-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={title}
        >
            <div className="record-dialog-header">
                <div>
                    <span className="kicker">
                        {subtitle}
                    </span>

                    <h2>{title}</h2>
                </div>

                <button
                    type="button"
                    className="secondary-button"
                    onClick={onClose}
                >
                    Close ×
                </button>
            </div>

            {children}
        </section>
    </div>;
}

function TeamProfile({
    team,
    season,
    onClose,
    onGame
}) {
    const code = team.team_code ||
        team.lookup_team_id;

    const profile = useDirectoryRequest(
        `/api/history/team-profile/${season}/${
            encodeURIComponent(code)
        }`
    );

    const gameParams = new URLSearchParams({
        team: String(code),
        season: String(season),
        limit: '6'
    });

    const games = useDirectoryRequest(
        `/api/history/game-search?${gameParams}`
    );

    const d = profile.data?.data || team;

    const wins = firstAvailable(d, [
        'wins',
        'W'
    ]);

    const losses = firstAvailable(d, [
        'losses',
        'L'
    ]);

    const denominator =
        availableNumber(wins) &&
        availableNumber(losses)
            ? Number(wins) + Number(losses)
            : null;

    const winRate = denominator > 0
        ? 100 * Number(wins) / denominator
        : null;

    const items = [
        {
            label: 'Games',
            value: firstAvailable(d, [
                'games', 'G'
            ])
        },
        {
            label: 'Wins',
            value: wins
        },
        {
            label: 'Losses',
            value: losses
        },
        {
            label: 'Winning percentage',
            value: winRate,
            formatted: winRate == null
                ? null
                : `${winRate.toFixed(1)}%`
        },
        {
            label: 'Runs scored',
            value: firstAvailable(d, [
                'runs_scored',
                'runs_for',
                'R'
            ])
        },
        {
            label: 'Runs allowed',
            value: firstAvailable(d, [
                'runs_allowed',
                'runs_against',
                'RA'
            ])
        },
        {
            label: 'Recorded attendance',
            value: firstAvailable(d, [
                'total_attendance',
                'attendance'
            ])
        },
        {
            label: 'Average attendance',
            value: availableNumber(
                d.average_attendance
            )
                ? Math.round(
                    Number(d.average_attendance)
                )
                : null
        }
    ];

    return <ProfileDialog
        title={d.team_name || team.team_name}
        subtitle={`TEAM PROFILE · ${season}`}
        onClose={onClose}
    >
        {profile.loading &&
            <Notice>Loading team statistics…</Notice>}

        {(profile.error ||
            profile.data?.detailed === false) &&
            <Notice tone="warn">
                Detailed season statistics are
                currently unavailable.
            </Notice>}

        <h3>{season} season overview</h3>

        <ProfileStats items={items}/>

        <h3>Recent games in {season}</h3>

        {games.loading
            ? <Notice>Loading game results…</Notice>
            : games.error
                ? <Notice tone="warn">
                    Game results are temporarily unavailable.
                </Notice>
                : games.data?.data?.length
                    ? <div className="profile-game-list">
                        {games.data.data.map(game =>
                            <GameSearchCard
                                key={game.game_id}
                                game={game}
                                onOpen={onGame}
                            />
                        )}
                    </div>
                    : <Notice>
                        No matching games are available.
                    </Notice>
        }
    </ProfileDialog>;
}

function PlayerProfile({
    player,
    initialSeason,
    seasons,
    onClose
}) {
    const [season, setSeason] =
        useState(String(initialSeason || ''));

    const id = player.player_id ||
        player.retro_player_id;

    const profile = useDirectoryRequest(
        `/api/history/player-profile/${
            encodeURIComponent(id)
        }?season=${encodeURIComponent(season)}`
    );

    const d = profile.data?.data || player;
    const stats = profile.data?.stats || {};

    const batting = [
        {
            label: 'Games',
            value: firstAvailable(stats, [
                'batting_games', 'games'
            ])
        },
        {
            label: 'At bats',
            value: firstAvailable(stats, [
                'at_bats', 'AB'
            ])
        },
        {
            label: 'Hits',
            value: firstAvailable(stats, [
                'hits', 'H'
            ])
        },
        {
            label: 'Home runs',
            value: firstAvailable(stats, [
                'home_runs', 'HR'
            ])
        },
        {
            label: 'Runs batted in',
            value: firstAvailable(stats, [
                'rbi', 'runs_batted_in', 'RBI'
            ])
        },
        {
            label: 'Runs scored',
            value: firstAvailable(stats, [
                'batting_runs', 'runs_scored', 'R'
            ])
        },
        {
            label: 'Stolen bases',
            value: firstAvailable(stats, [
                'stolen_bases', 'SB'
            ])
        }
    ];

    const hits = firstAvailable(stats, [
        'hits', 'H'
    ]);

    const atBats = firstAvailable(stats, [
        'at_bats', 'AB'
    ]);

    if (
        availableNumber(hits) &&
        availableNumber(atBats) &&
        Number(atBats) > 0
    ) {
        const average =
            Number(hits) / Number(atBats);

        batting.push({
            label: 'Batting average',
            value: average,
            formatted: average.toFixed(3)
                .replace(/^0/, '')
        });
    }

    const pitching = [
        {
            label: 'Pitching games',
            value: stats.pitching_games
        },
        {
            label: 'Pitching wins',
            value: stats.pitching_wins
        },
        {
            label: 'Pitching losses',
            value: stats.pitching_losses
        },
        {
            label: 'Pitching strikeouts',
            value: stats.pitching_strikeouts
        },
        {
            label: 'Saves',
            value: stats.saves
        },
        {
            label: 'Earned run average',
            value: availableNumber(stats.era)
                ? Number(stats.era)
                : null,
            formatted: availableNumber(stats.era)
                ? Number(stats.era).toFixed(2)
                : null
        }
    ];

    return <ProfileDialog
        title={profileName(d)}
        subtitle="PLAYER PROFILE"
        onClose={onClose}
    >
        <h3>Career information</h3>

        <ProfileStats items={[
            {
                label: 'MLB debut',
                value: d.debut || d.debut_date
            },
            {
                label: 'Last recorded MLB game',
                value: d.final_game
            },
            {
                label: 'Birth date',
                value: d.birth_date
            },
            {
                label: 'Bats',
                value: d.bats
            },
            {
                label: 'Throws',
                value: d.throws
            }
        ]}/>

        <div className="profile-season-control">
            <label>
                Season statistics

                <select
                    value={season}
                    onChange={event =>
                        setSeason(event.target.value)
                    }
                >
                    {seasons.map(year =>
                        <option
                            key={year}
                            value={year}
                        >
                            {year}
                        </option>
                    )}
                </select>
            </label>
        </div>

        {profile.loading &&
            <Notice>Loading player information…</Notice>}

        {profile.error &&
            <Notice tone="warn">
                Additional player information is
                temporarily unavailable.
            </Notice>}

        {!profile.loading &&
            !profile.error &&
            profile.data &&
            !profile.data.statsAvailable &&
            <Notice>
                {profile.data.statsUnavailable
                    ? 'Season statistics are temporarily unavailable.'
                    : 'No recorded statistics for this player in the selected season.'}
            </Notice>}

        {profile.data?.statsAvailable && <>
            {stats.team_name &&
                <p className="muted">
                    Team: {stats.team_name}
                </p>
            }

            {batting.some(item =>
                item.value != null
            ) && <>
                <h3>Batting statistics</h3>
                <ProfileStats items={batting}/>
            </>}

            {pitching.some(item =>
                item.value != null
            ) && <>
                <h3>Pitching statistics</h3>
                <ProfileStats items={pitching}/>
            </>}
        </>}
    </ProfileDialog>;
}

function DirectoryPagination({
    result,
    onPage
}) {
    if (!result?.totalPages ||
        result.totalPages <= 1) {
        return null;
    }

    return <div className="game-pagination">
        <button
            type="button"
            className="secondary-button"
            disabled={!result.hasPrevious}
            onClick={() =>
                onPage(result.page - 1)
            }
        >
            Previous
        </button>

        <span>
            Page {result.page} of {result.totalPages}
        </span>

        <button
            type="button"
            className="secondary-button"
            disabled={!result.hasNext}
            onClick={() =>
                onPage(result.page + 1)
            }
        >
            Next
        </button>
    </div>;
}

function Analytics() {
    const overview = useDirectoryRequest(
        '/api/overview'
    );

    const [tab, setTab] = useState('teams');
    const [season, setSeason] = useState('');
    const [metric, setMetric] =
        useState('home_runs');

    const [query, setQuery] = useState('');
    const [submitted, setSubmitted] =
        useState('');

    const [page, setPage] = useState(1);
    const [selected, setSelected] =
        useState(null);

    const [selectedGame, setSelectedGame] =
        useState(null);

    const years = [
        ...(overview.data?.data?.seasons || [])
    ].map(row => String(row.season))
        .sort((a, b) => Number(b) - Number(a));

    const selectedSeason = season ||
        String(
            overview.data?.data?.lastSeason ||
            years[0] || ''
        );

    const params = new URLSearchParams({
        q: submitted,
        page: String(page),
        limit: tab === 'teams' ? '50' : '24'
    });

    if (tab === 'teams' && selectedSeason) {
        params.set('season', selectedSeason);
    }

    const directoryRoute = tab === 'teams'
        ? selectedSeason
            ? `/api/history/teams?${params}`
            : null
        : tab === 'players'
            ? `/api/history/players?${params}`
            : null;

    const directory = useDirectoryRequest(
        directoryRoute
    );

    const leaderboard = useDirectoryRequest(
        tab === 'leaders' && selectedSeason
            ? `/api/history/leaderboard?season=${
                encodeURIComponent(selectedSeason)
            }&metric=${
                encodeURIComponent(metric)
            }&limit=20`
            : null
    );

    const metricName = PLAYER_METRICS.find(
        item => item[0] === metric
    )?.[1] || 'Statistic';

    function changeTab(value) {
        setTab(value);
        setQuery('');
        setSubmitted('');
        setPage(1);
        setSelected(null);
        setSelectedGame(null);
    }

    function search(event) {
        event.preventDefault();
        setPage(1);
        setSubmitted(query.trim());
    }

    const rows = directory.data?.data || [];
    const leaders = leaderboard.data?.data || [];

    const gameId = selectedGame?.game_id;

    const gameDetail = useDirectoryRequest(
        gameId
            ? `/api/history/games/${
                encodeURIComponent(gameId)
            }`
            : null
    );

    const gamePlays = useDirectoryRequest(
        gameId
            ? `/api/history/games/${
                encodeURIComponent(gameId)
            }/plays?limit=1000`
            : null
    );

    return <>
        <Heading
            kicker="MLB STATISTICS"
            title="Teams & Players"
            desc="Explore your favorite teams,
                player profiles and seasonal leaders."
        />

        <div
            className="analytics-tabs"
            role="group"
            aria-label="Statistics category"
        >
            {[
                ['teams', 'Teams'],
                ['players', 'Players'],
                ['leaders', 'Leaderboard']
            ].map(([value, label]) =>
                <button
                    type="button"
                    key={value}
                    aria-pressed={tab === value}
                    className={
                        tab === value
                            ? 'analytics-tab active'
                            : 'analytics-tab'
                    }
                    onClick={() => changeTab(value)}
                >
                    {label}
                </button>
            )}
        </div>

        <Panel title={
            tab === 'teams'
                ? 'Explore MLB teams'
                : tab === 'players'
                    ? 'Find a player'
                    : 'Season leaderboard'
        }>
            <form
                className="form-grid"
                onSubmit={search}
            >
                <label>
                    {tab === 'players'
                        ? 'Profile statistics season'
                        : 'Season'}

                    <select
                        value={selectedSeason}
                        disabled={!years.length}
                        onChange={event => {
                            setSeason(event.target.value);
                            setPage(1);
                            setSelected(null);
                        }}
                    >
                        {!years.length &&
                            <option value="">
                                Loading seasons…
                            </option>
                        }

                        {years.map(year =>
                            <option
                                key={year}
                                value={year}
                            >
                                {year}
                            </option>
                        )}
                    </select>
                </label>

                {tab === 'leaders'
                    ? <label>
                        Statistic

                        <select
                            value={metric}
                            onChange={event =>
                                setMetric(event.target.value)
                            }
                        >
                            {PLAYER_METRICS.map(
                                ([value, label]) =>
                                    <option
                                        key={value}
                                        value={value}
                                    >
                                        {label}
                                    </option>
                            )}
                        </select>
                    </label>

                    : <>
                        <label>
                            {tab === 'teams'
                                ? 'Team name'
                                : 'Player name'}

                            <input
                                maxLength={100}
                                value={query}
                                onChange={event =>
                                    setQuery(event.target.value)
                                }
                                placeholder={
                                    tab === 'teams'
                                        ? 'New York Yankees'
                                        : 'Aaron Judge'
                                }
                            />
                        </label>

                        <div className="wide game-filter-actions">
                            <button type="submit">
                                Search {tab}
                            </button>

                            <button
                                type="button"
                                className="secondary-button"
                                onClick={() => {
                                    setQuery('');
                                    setSubmitted('');
                                    setPage(1);
                                }}
                            >
                                Clear
                            </button>
                        </div>
                    </>
                }
            </form>

            {overview.error &&
                <Notice tone="warn">
                    Season information is temporarily
                    unavailable.
                </Notice>
            }

            {tab === 'players' &&
                <p className="muted">
                    Search the historical player directory.
                    The selected season determines which
                    statistics appear in each player profile.
                </p>
            }
        </Panel>

        {tab !== 'leaders' &&
            <Panel
                title={tab === 'teams'
                    ? `${selectedSeason} teams`
                    : 'Player directory'}
                action={
                    directory.data?.ready &&
                    <Badge>
                        {fmt(directory.data.total)}
                        {' '}
                        {tab}
                    </Badge>
                }
            >
                {directory.loading
                    ? <Notice>Loading {tab}…</Notice>
                    : directory.error ||
                        directory.data?.ready === false
                        ? <Notice tone="warn">
                            Records are temporarily unavailable.
                        </Notice>
                        : rows.length
                            ? <>
                                <div className="directory-grid">
                                    {rows.map((row, i) =>
                                        <article
                                            className="directory-card"
                                            key={
                                                row.canonical_team_id ||
                                                row.player_id ||
                                                i
                                            }
                                        >
                                            <div className="directory-identity">
                                                <span
                                                    className="directory-mark"
                                                    aria-hidden="true"
                                                >
                                                    {tab === 'teams'
                                                        ? row.team_code ||
                                                            'MLB'
                                                        : profileName(row)
                                                            .split(/\s+/)
                                                            .slice(0, 2)
                                                            .map(n => n[0])
                                                            .join('')
                                                    }
                                                </span>

                                                <div>
                                                    <h3>
                                                        {tab === 'teams'
                                                            ? row.team_name
                                                            : profileName(row)}
                                                    </h3>

                                                    <small>
                                                        {tab === 'teams'
                                                            ? `${row.season} season`
                                                            : 'MLB player'}
                                                    </small>
                                                </div>
                                            </div>

                                            <button
                                                type="button"
                                                className="text-button"
                                                onClick={() =>
                                                    setSelected({
                                                        kind: tab,
                                                        row
                                                    })
                                                }
                                            >
                                                {tab === 'teams'
                                                    ? 'Team profile'
                                                    : 'Player profile'}
                                            </button>
                                        </article>
                                    )}
                                </div>

                                <DirectoryPagination
                                    result={directory.data}
                                    onPage={setPage}
                                />
                            </>

                            : <Notice>
                                No matching records found.
                            </Notice>
                }
            </Panel>
        }

        {tab === 'leaders' &&
            <Panel
                title={`${selectedSeason} ${metricName.toLowerCase()} leaders`}
                action={<Badge>Season statistics</Badge>}
            >
                {leaderboard.loading
                    ? <Notice>Loading leaderboard…</Notice>
                    : leaderboard.error
                        ? <Notice tone="warn">
                            Leaderboard statistics are
                            temporarily unavailable.
                        </Notice>
                        : leaders.length
                            ? <div className="table-wrap">
                                <table>
                                    <thead>
                                        <tr>
                                            <th>Rank</th>
                                            <th>Player</th>
                                            <th>Season</th>
                                            <th>{metricName}</th>
                                            <th>Profile</th>
                                        </tr>
                                    </thead>

                                    <tbody>
                                        {leaders.map((row, i) =>
                                            <tr key={
                                                `${row.player_id}-${i}`
                                            }>
                                                <td>
                                                    {row.rank ?? i + 1}
                                                </td>

                                                <td>
                                                    <button
                                                        type="button"
                                                        className="text-button"
                                                        onClick={() =>
                                                            setSelected({
                                                                kind: 'players',
                                                                row
                                                            })
                                                        }
                                                    >
                                                        {profileName(row)}
                                                    </button>
                                                </td>

                                                <td>{row.season}</td>

                                                <td>
                                                    <strong>
                                                        {fmt(row.value)}
                                                    </strong>
                                                </td>

                                                <td>
                                                    <button
                                                        type="button"
                                                        className="secondary-button"
                                                        onClick={() =>
                                                            setSelected({
                                                                kind: 'players',
                                                                row
                                                            })
                                                        }
                                                    >
                                                        View
                                                    </button>
                                                </td>
                                            </tr>
                                        )}
                                    </tbody>
                                </table>
                            </div>
                            : <Notice>
                                No leaderboard records are
                                available for this season.
                            </Notice>
                }
            </Panel>
        }

        {selected?.kind === 'teams' &&
            !selectedGame &&
            <TeamProfile
                key={
                    selected.row.canonical_team_id ||
                    selected.row.team_code
                }
                team={selected.row}
                season={selectedSeason}
                onClose={() => setSelected(null)}
                onGame={setSelectedGame}
            />
        }

        {selected?.kind === 'players' &&
            <PlayerProfile
                key={selected.row.player_id}
                player={selected.row}
                initialSeason={selectedSeason}
                seasons={years}
                onClose={() => setSelected(null)}
            />
        }

        {selectedGame &&
            <RecordModal
                key={gameId}
                kind="game"
                record={{
                    ...selectedGame,
                    ...(gameDetail.data?.data || {})
                }}
                title={`${nameOr(
                    selectedGame.away_team_name,
                    selectedGame.away_team_code
                )} vs ${nameOr(
                    selectedGame.home_team_name,
                    selectedGame.home_team_code
                )}`}
                loading={
                    gameDetail.loading ||
                    gamePlays.loading
                }
                error={
                    gameDetail.error ||
                    (gameDetail.data?.detailed === false
                        ? 'Additional details unavailable'
                        : '')
                }
                plays={gamePlays.data?.data || []}
                playsUnavailable={
                    Boolean(gamePlays.error)
                }
                possiblyTruncated={
                    gamePlays.data?.possiblyTruncated
                }
                onClose={() => setSelectedGame(null)}
            />
        }
    </>;
}

function Predictions({ live }) {
    const [forecasts, loadForecasts] = useRequest();
    const [selectedEvent, setSelectedEvent] = useState('');
    useEffect(() => { void loadForecasts('/api/predictions'); }, []);
    const predictions = forecasts.data?.data || [];
    const events = live.events.map(x => x.data).filter(x => x?.eventId);
    const predictionById = new Map(predictions.map(p => [String(p.eventId), p]));
    const chosen = predictionById.get(selectedEvent);
    const eligibleIds = new Set(events.map(e => String(e.eventId)));

    const display = selectedEvent
        ? (chosen && eligibleIds.has(String(chosen.eventId))
            ? [chosen] : [])
        : predictions.filter(p =>
            eligibleIds.has(String(p.eventId))
        );
    return <>
        <Heading kicker="UPCOMING MATCHUPS" title="Game Predictions" desc="Explore estimated attendance and each team's chance to win an upcoming MLB matchup."/>
        <Panel title="Choose an upcoming game">
            {events.length ? <label className="forecast-picker"><span>Matchup</span>
                <select value={selectedEvent} onChange={e => setSelectedEvent(e.target.value)}>
                    <option value="">All available predictions</option>
                    {events.map(e => <option key={e.eventId} value={String(e.eventId)}>{e.name} · {e.localDate || 'Date to be confirmed'}</option>)}
                </select></label> : <Notice>Upcoming MLB matchups will appear here when the schedule is available.</Notice>}
        </Panel>
        {forecasts.loading && <Notice>Loading game predictions…</Notice>}
        {forecasts.error && <Notice tone="warn">Game predictions are temporarily unavailable.</Notice>}
        {display.length ? <div className="forecast-grid">{display.map(x => {
            const homeChance = Number(x.homeWinProbability);
            const awayChance = Number(x.awayWinProbability);
            const hasWin = x.homeWinProbability != null && x.awayWinProbability != null && Number.isFinite(homeChance) && Number.isFinite(awayChance) &&
                homeChance >= 0 && homeChance <= 1 && awayChance >= 0 && awayChance <= 1;
            return <article className="forecast-card forecast-matchup" key={x.eventId}>
                <small>{x.gameDate} · {x.venue || 'MLB stadium'}</small>
                <h2>{x.awayTeam || x.awayTeamCode} vs {x.homeTeam || x.homeTeamCode}</h2>
                <div className="forecast-result"><span>Predicted attendance</span>
                    <strong>{fmt(x.predictedAttendance)} <small>fans</small></strong></div>
                <h3>Estimated chance of winning</h3>
                {hasWin ? <div className="win-chances">
                    <div><span>{x.awayTeam || x.awayTeamCode}</span><b>{Math.round(awayChance * 100)}%</b></div>
                    <div className="win-bar"><span style={{width:`${Math.round(awayChance*100)}%`}}/></div>
                    <div><span>{x.homeTeam || x.homeTeamCode}</span><b>{Math.round(homeChance * 100)}%</b></div>
                </div> : <p className="muted">Win chances are not available for this matchup yet.</p>}
                {hasWin && <small className="muted">Win chances are estimates from past team results, not guaranteed outcomes.</small>}
            </article>;
        })}</div> : !forecasts.loading && !forecasts.error ? <Notice>
            {selectedEvent ? 'A prediction for this game is not available yet.' : 'No upcoming-game predictions have been published yet. Check back when the next matchups are ready.'}
        </Notice> : null}
    </>;
}
function Pipeline() {
    const [state, load] = useRequest();
    useEffect(() => { void load('/api/pipeline/status'); const t = setInterval(() => void load('/api/pipeline/status'), 20000); return () => clearInterval(t); }, []);
    const d = state.data;
    return <>
        <Heading kicker="LAMBDA ARCHITECTURE" title="Data Pipeline" desc="Operational metadata and application-observed activity. This page doesn't pretend local counters are YARN process counts." />
        {state.loading && !d && <Notice>Checking component status…</Notice>}{state.error && <Notice tone="error">{state.error}</Notice>}
        {d && <><div className="metric-grid">
            <Metric value={fmt(d.localStream?.providerGames)} label="Provider games in memory"/>
            <Metric value={fmt(d.localStream?.upcomingEvents)} label="Event records"/>
            <Metric value={fmt(d.localStream?.connectedSseClients)} label="SSE clients connected"/>
            <Metric value={fmt(d.localStream?.retainedFeedMessages)} label="Recent feed messages"/>
        </div>
            <div className="two-col"><Panel title="Historical serving snapshot">
                <DataStatus connected={d.historical?.connected} label={d.historical?.connected ? 'Connected' : 'Not connected'}/>
                <dl className="status-list"><dt>Snapshot</dt><dd>{d.historical?.snapshot || '—'}</dd><dt>Batch run</dt><dd>{d.historical?.batchRun || '—'}</dd>
                    <dt>Extended run</dt><dd>{d.historical?.extendedRun || '—'}</dd><dt>Activated</dt><dd>{d.historical?.updatedAt || '—'}</dd></dl>
                {d.historical?.error && <Notice tone="error">{d.historical.error}</Notice>}</Panel>
                <Panel title="Speed and provider status"><div className="health-rows">
                    <div><strong>Kafka</strong><span>{d.kafka?.configured ? 'Configured (not a broker health check)' : 'Local transport'}</span></div>
                    <div><strong>Ticketmaster</strong><span>{d.provider?.ticketmaster?.error || d.provider?.ticketmaster?.lastSuccess || 'Awaiting fetch'}</span></div>
                    <div><strong>SportStats</strong><span>{d.provider?.sportstats?.error || d.provider?.sportstats?.lastSuccess || 'Awaiting fetch'}</span></div>
                    <div><strong>YARN/Spark running jobs</strong><span>Not instrumented yet</span></div></div></Panel></div>
            <Panel title="Gold search catalogs"><div className="status-pills">{Object.entries(d.searchCatalogs || {}).map(([name, ready]) => <Badge key={name} kind={ready ? 'green' : 'gray'}>{name}: {ready ? 'indexed' : 'not exported'}</Badge>)}</div>
                <p className="muted">The Gold exporter creates read-only name-search indexes; it does not change existing HBase serving tables.</p></Panel>
            <Panel title="Fan feedback"><p>{d.feedback?.enabled ? 'Authenticated local-prototype feedback enabled' : 'Feedback writes disabled'} · {fmt(d.feedback?.responses)} distinct ratings</p>
                <p className="muted">Cognito access tokens are verified for writes. Production still needs durable per-user storage, moderation and rate limiting.</p></Panel></>}
    </>;
}

function Account({ auth, go }) {
    const [user, setUser] = useState({loading:false,data:null,error:''});
    useEffect(() => {
        if (!auth.token) return;
        let active = true;
        setUser({loading:true,data:null,error:''});
        fetchJson('/api/auth/me', {headers:{Authorization:`Bearer ${auth.token}`}})
            .then(data => { if (active) setUser({loading:false,data:data.user,error:''}); })
            .catch(e => { if (active) setUser({loading:false,data:null,error:e.message}); });
        return () => { active = false; };
    }, [auth.token]);
    return <>
        <Heading kicker="FAN ACCOUNT" title="My account" desc="Your account lets you share game ratings and reviews." />
        {auth.signedIn ? <Panel title="Signed-in fan" action={<Badge kind="green">Authenticated</Badge>}>
            {user.loading ? <Notice>Loading your profile…</Notice> :
                user.error ? <Notice tone="error">{user.error}</Notice> :
                    <p>Signed in as <strong>{user.data?.username || 'Fan'}</strong>. You can now review games.</p>}
            <div className="hero-actions"><button onClick={() => go('/live')}>Rate a game</button><button className="secondary-button" onClick={auth.logout}>Sign out</button></div>
        </Panel> : <Login auth={auth} go={go}/>}
    </>;
}
function Login({ auth, go }) {
    const [error, setError] = useState('');
    return <section className="login-scene" aria-label="SportFrenzy MLB fan sign in">
        <div className="login-card">
            <div className="kicker">SPORTFRENZY MLB • FAN ACCESS</div>
            <h1>Join the game.</h1>
            <p>Explore MLB games without an account. Sign in to rate matchups and share your game experience.</p>
            {auth.signedIn ? <><Notice>You're already signed in.</Notice><button onClick={() => go('/account')}>My account</button></>
                : auth.configured ? <button onClick={() => void auth.login().catch(e => setError(e.message))}>Continue to secure sign-in</button>
                    : <Notice tone="warn">Sign-in is not available yet. You can continue exploring MLB games without an account.</Notice>}
            {(error || auth.error) && <Notice tone="error">{error || auth.error}</Notice>}
            <p className="login-note">Secure account sign-in. Your password is never stored by SportFrenzy.</p>
            <button className="text-button" type="button" onClick={() => go('/')}>Continue browsing as guest</button>
        </div>
    </section>;
}

function App() {
    const [route, go] = useNavigation();
    const auth = useCognitoAuth();

    const profile = useFanProfile(auth);

    const [reviewGame, setReviewGame] =
        useState(null);

    function openReviewPage() {
        setReviewGame(null);
        go('/rate');
    }

    async function editReview(review) {
        try {
            const result = await accountRequest(
                '/api/history/games/' +
                    encodeURIComponent(review.entityId)
            );

            const game = result.data;

            if (!game?.game_id) {
                throw new Error(
                    'Game details are unavailable'
                );
            }

            setReviewGame(game);
            go('/rate');

        } catch (error) {
            window.alert(error.message);
        }
    }

    function accountNavigate(path) {
        if (path === '/rate') {
            openReviewPage();
        } else {
            go(path);
        }
    }

    const { data: live, connection } = useLiveStream();
    return <div className="site">
        <header className="site-header"><div className="nav-inner">
            <a className="brand" href="/" onClick={e => {e.preventDefault(); go('/');}} aria-label="SportFrenzy MLB home">
                <span className="brand-mark" aria-hidden="true">SF</span><span><b>SPORTFRENZY</b><small>MLB EDITION</small></span></a>
            <nav aria-label="Main navigation" className="nav-links">{NAV.map(([path,label]) => <a key={path} href={path} aria-current={route === path ? 'page' : undefined}
                                                                                                  onClick={e => {e.preventDefault();go(path);}}>{label}</a>)}</nav>
            <div className="header-account">
                <FanAccountMenu
                    auth={auth}
                    profile={profile}
                    go={accountNavigate}
                />
            </div>

        </div></header>
        <main className="content" id="main-content">
            {route === '/' && <Home live={live} go={go}/>}
            {route === '/live' && <Live live={live} auth={auth} go={go}/>}
            {route === '/games' && <GameExplorer/>}
            {route === '/analytics' && <Analytics/>}
            {route === '/predictions' && <Predictions live={live}/>}
            {route === '/pipeline' && <Pipeline/>}
            {route === '/login' && <Login auth={auth} go={go}/>}

            {route === '/account' &&
                <FanProfile
                    auth={auth}
                    profile={profile}
                    go={accountNavigate}
                />
            }

            {route === '/rate' &&
                <FanReviewPage
                    key={reviewGame?.game_id || 'new'}
                    auth={auth}
                    go={accountNavigate}
                    initialGame={reviewGame}
                />
            }

            {route === '/reviews' &&
                <FanReviews
                    auth={auth}
                    go={accountNavigate}
                    onEdit={editReview}
                />
            }

            {route === '/auth/callback' && <Notice>{auth.working ? 'Completing secure sign-in…' : 'Finalizing login…'}</Notice>}
            {!NAV.some(([path]) => path === route) && ![
    '/login',
    '/account',
    '/rate',
    '/reviews',
    '/auth/callback'
].includes(route) && <><Heading kicker="404" title="Page not found"/><button onClick={() => go('/')}>Return home</button></>}
        </main>
        <footer className="site-footer">
            <div><b>SportFrenzy MLB</b></div>
        </footer>
    </div>;
}
createRoot(document.getElementById('root')).render(<App/>);
