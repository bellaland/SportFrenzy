import { browserFeedback, browserFeedbackEnabled } from './browser-feedback.js';
import React, {
    useEffect,
    useState
} from 'react';

const API = import.meta.env.VITE_API_BASE ||
    'http://127.0.0.1:4000';


async function fetchWithTimeout(url, options = {}) {
    const signal = options.signal
        ? AbortSignal.any([
            options.signal,
            AbortSignal.timeout(15000)
        ])
        : AbortSignal.timeout(15000);

    try {
        return await fetch(url, {
            ...options,
            signal
        });
    } catch (error) {
        if (error.name === 'TimeoutError') {
            throw new Error(
                'The request timed out. Please try again.'
            );
        }

        throw error;
    }
}

export async function accountRequest(
    route,
    token,
    options = {}
) {
    if (
        browserFeedbackEnabled &&
        /^\/api\/feedback(?:\/|\?|$)/.test(route)
    ) {
        return browserFeedback(
            route,
            token,
            options,
            async accessToken => {
                const result = await accountRequest(
                    '/api/auth/me',
                    accessToken
                );
                return result.user;
            }
        );
    }

    const headers = {
        ...(options.headers || {})
    };

    if (token) {
        headers.Authorization = `Bearer ${token}`;
    }

    const response = await fetchWithTimeout(
        `${API}${route}`,
        {
            ...options,
            headers
        }
    );

    const result = await response.json();

    if (!response.ok) {
        throw new Error(
            result.error || 'Request failed'
        );
    }

    return result;
}


function fanDisplayName(identity, user) {
    // Use profile claims only for presentation,
    // and only for the same authenticated account.
    const claims =
        identity?.sub === user?.sub
            ? identity
            : {};

    const uuid =
        /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

    const candidates = [
        claims.name,
        claims.preferred_username,
        claims.given_name,
        claims.email,
        user?.username
    ];

    return candidates.find(value =>
        typeof value === 'string' &&
        value.trim() &&
        !uuid.test(value.trim())
    )?.trim() || 'MLB Fan';
}

export function useFanProfile(auth) {
    const [state, setState] = useState({
        token: null,
        user: null,
        loading: false,
        error: ''
    });

    useEffect(() => {
        let active = true;

        if (!auth.signedIn || !auth.token) {
            setState({
                token: null,
                user: null,
                loading: false,
                error: ''
            });

            return;
        }

        const token = auth.token;

        setState({
            token,
            user: null,
            loading: true,
            error: ''
        });

        accountRequest(
            '/api/auth/me',
            token
        ).then(result => {
            if (active) {
                setState({
                    token,
                    user: {
                        ...result.user,
                        username: fanDisplayName(
                            auth.identity,
                            result.user
                        )
                    },
                    loading: false,
                    error: ''
                });
            }
        }).catch(error => {
            if (active) {
                setState({
                    token,
                    user: null,
                    loading: false,
                    error: error.message
                });
            }
        });

        return () => {
            active = false;
        };
    }, [auth.signedIn, auth.token]);

    // Never briefly show a previously signed-in user's name.
    if (!auth.signedIn || state.token !== auth.token) {
        return {
            user: null,
            loading: Boolean(auth.signedIn),
            error: ''
        };
    }

    return state;
}

export function FanAccountMenu({
    auth,
    profile,
    go
}) {
    const [open, setOpen] = useState(false);

    useEffect(() => {
        setOpen(false);
    }, [auth.signedIn, auth.token]);

    useEffect(() => {
        if (!open) return;

        function onKey(event) {
            if (event.key === 'Escape') {
                setOpen(false);
            }
        }

        window.addEventListener('keydown', onKey);

        return () =>
            window.removeEventListener(
                'keydown',
                onKey
            );
    }, [open]);

    function navigate(route) {
        setOpen(false);
        go(route);
    }

    if (!auth.signedIn) {
        return <a
            href="/login"
            onClick={event => {
                event.preventDefault();
                go('/login');
            }}
        >
            Sign in
        </a>;
    }

    const username =
        profile.user?.username ||
        (profile.loading ? 'Loading…' : 'Fan');

    return <div className="fan-account-menu">
        <button
            type="button"
            className="fan-username"
            onClick={() => setOpen(value => !value)}
            aria-expanded={open}
            aria-controls="fan-account-actions"
        >
            <span className="fan-avatar">
                {username.charAt(0).toUpperCase()}
            </span>

            <span>{username}</span>

            <span aria-hidden="true">⌄</span>
        </button>

        {open && <div
            id="fan-account-actions"
            className="fan-account-actions"
        >
            <button
                onClick={() => navigate('/account')}
            >
                Profile
            </button>

            <button
                onClick={() => navigate('/reviews')}
            >
                My reviews
            </button>

            <button
                onClick={() => navigate('/rate')}
            >
                Rate a game
            </button>

            <button
                onClick={() => {
                    setOpen(false);
                    auth.logout();
                }}
            >
                Sign out
            </button>
        </div>}
    </div>;
}

function Stars({
    value,
    onChange,
    disabled = false
}) {
    return <div
        className="fan-stars"
        aria-label="Game rating"
    >
        {[1, 2, 3, 4, 5].map(n =>
            <button
                type="button"
                key={n}
                disabled={disabled}
                className={
                    n <= value
                        ? 'star-selected'
                        : ''
                }
                aria-label={`Rate ${n} out of 5`}
                aria-pressed={value === n}
                onClick={() => onChange(n)}
            >
                ★
            </button>
        )}

        <span>{value ? `${value}/5` : 'Not rated'}</span>
    </div>;
}

function gameName(game) {
    return `${
        game.away_team_name ||
        game.away_team_code
    } vs ${
        game.home_team_name ||
        game.home_team_code
    }`;
}

export function FanReviewPage({
    auth,
    go,
    initialGame = null
}) {
    const [query, setQuery] = useState('');
    const [season, setSeason] = useState('');
    const [date, setDate] = useState('');
    const [page, setPage] = useState(1);

    const [games, setGames] = useState([]);
    const [total, setTotal] = useState(0);

    const [selected, setSelected] =
        useState(initialGame);

    const [rating, setRating] = useState(0);
    const [comment, setComment] = useState('');
    const [summary, setSummary] = useState(null);

    const [existing, setExisting] = useState(false);
    const [loading, setLoading] = useState(false);
    const [reviewLoading, setReviewLoading] =
        useState(false);

    const [saving, setSaving] = useState(false);
    const [message, setMessage] = useState('');
    const [error, setError] = useState('');
    const [reviewError, setReviewError] =
        useState('');

    useEffect(() => {
        const controller = new AbortController();

        const timer = setTimeout(async () => {
            setLoading(true);
            setError('');

            try {
                const params = new URLSearchParams({
                    q: query,
                    season,
                    date,
                    page: String(page),
                    limit: '12'
                });

                const result = await accountRequest(
                    `/api/history/game-search?${params}`,
                    null,
                    { signal: controller.signal }
                );

                const rows = (result.data || [])
                    .filter(game =>
                        game.completed_result !== false &&
                        game.home_runs != null &&
                        game.away_runs != null
                    );

                setGames(rows);

                setTotal(
                    result.total ??
                    result.pagination?.total ??
                    rows.length
                );

            } catch (err) {
                if (err.name !== 'AbortError') {
                    setError(err.message);
                }
            } finally {
                if (!controller.signal.aborted) {
                    setLoading(false);
                }
            }
        }, 300);

        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [query, season, date, page]);

    useEffect(() => {
        let active = true;

        setRating(0);
        setComment('');
        setSummary(null);
        setExisting(false);
        setMessage('');
        setReviewError('');

        if (!selected?.game_id) {
            setReviewLoading(false);
            return;
        }

        setReviewLoading(true);

        const id = encodeURIComponent(
            selected.game_id
        );

        async function load() {
            try {
                const aggregate = await accountRequest(
                    `/api/feedback/summary?entityId=${id}`, auth.token
                );

                const mine = auth.token
                    ? await accountRequest(
                        `/api/feedback/me?entityId=${id}`,
                        auth.token
                    )
                    : { data: [] };

                if (!active) return;

                setSummary(aggregate);

                const review = mine.data?.[0];

                if (review) {
                    setExisting(true);
                    setRating(review.rating);
                    setComment(review.comment || '');
                }

            } catch (err) {
                if (active) {
                    setReviewError(err.message);
                }
            } finally {
                if (active) {
                    setReviewLoading(false);
                }
            }
        }

        void load();

        return () => {
            active = false;
        };
    }, [selected?.game_id, auth.token]);

    async function submit(event) {
        event.preventDefault();

        if (!auth.signedIn || !auth.token) {
            go('/login');
            return;
        }

        if (!selected?.game_id || !rating) return;

        setSaving(true);
        setReviewError('');
        setMessage('');

        try {
            const result = await accountRequest(
                '/api/feedback',
                auth.token,
                {
                    method: 'POST',

                    headers: {
                        'Content-Type': 'application/json'
                    },

                    body: JSON.stringify({
                        entityId: selected.game_id,
                        rating,
                        comment,
                        ...(browserFeedbackEnabled ? {
                            gameName: gameName(selected),
                            gameDate: selected.game_date
                        } : {})
                    })
                }
            );

            if (result.pending) {
                setMessage('Review submitted. It will appear in My Reviews after processing.');
            } else {
                setSummary(result);
                setExisting(true);
                setMessage(browserFeedbackEnabled
                    ? 'Your review is saved on this browser.'
                    : 'Thank you! Your game review has been saved.');
            }

        } catch (err) {
            setReviewError(err.message);

        } finally {
            setSaving(false);
        }
    }

    return <section className="fan-review-page">
        <div className="fan-page-heading">
            <div className="kicker">FAN EXPERIENCE</div>
            <h1>Rate &amp; Comment</h1>
                {browserFeedbackEnabled &&
                    <p className="muted">
                        Demo mode: reviews are stored on this
                        browser only. Avoid sharing private
                        or sensitive information.
                    </p>
                }

            <p>
                Find a completed MLB game and share
                your experience.
            </p>
        </div>

        {!auth.signedIn &&
            <div className="fan-panel">
                <p>Sign in to leave your own game review.</p>

                <button onClick={() => go('/login')}>
                    Sign in
                </button>
            </div>
        }


        <div className="fan-review-workspace">
        <div className="fan-panel fan-game-browser">
            <h2>Find a game</h2>

            <div className="fan-search-filters">
                <label>
                    Team or matchup

                    <input
                        value={query}
                        placeholder="Search teams"
                        onChange={event => {
                            setQuery(event.target.value);
                            setPage(1);
                        }}
                    />
                </label>

                <label>
                    Season

                    <input
                        type="number"
                        min="1897"
                        max={new Date().getFullYear()}
                        value={season}
                        placeholder="All seasons"
                        onChange={event => {
                            setSeason(event.target.value);
                            setPage(1);
                        }}
                    />
                </label>

                <label>
                    Game date

                    <input
                        type="date"
                        value={date}
                        onChange={event => {
                            setDate(event.target.value);
                            setPage(1);
                        }}
                    />
                </label>
            </div>

            {loading && <p>Finding games…</p>}

            {error &&
                <p role="alert" className="fan-error">
                    {error}
                </p>
            }

            {!loading && !error &&
                <div className="fan-game-options">
                    {games.map(game =>
                        <button
                            type="button"
                            disabled={saving}
                            className={
                                selected?.game_id === game.game_id
                                    ? 'fan-game-option selected'
                                    : 'fan-game-option'
                            }
                            key={game.game_id}
                            onClick={() => setSelected(game)}
                        >
                            <span>{game.game_date}</span>

                            <strong>{gameName(game)}</strong>

                            <b>
                                {game.away_runs}
                                {' – '}
                                {game.home_runs}
                            </b>
                        </button>
                    )}

                    {!games.length &&
                        <p>No completed games on this page.</p>
                    }
                </div>
            }

            <div className="fan-pagination">
                <button
                    className="secondary-button"
                    disabled={page <= 1 || loading}
                    onClick={() => setPage(page - 1)}
                >
                    Previous
                </button>

                <span>Page {page}</span>

                <button
                    className="secondary-button"
                    disabled={page * 12 >= total || loading}
                    onClick={() => setPage(page + 1)}
                >
                    Next
                </button>
            </div>
        </div>

        {selected && <div className="fan-panel">
            <h2>{gameName(selected)}</h2>

            <p>{selected.game_date}</p>

            <strong className="fan-final-score">
                {selected.away_runs} – {selected.home_runs}
            </strong>

            <div className="fan-rating-summary">
                <span>{browserFeedbackEnabled
                    ? 'Your rating on this device'
                    : 'Overall fan rating'}</span>

                <strong>
                    {summary?.averageRating != null
                        ? `${summary.averageRating}/5`
                        : 'Not rated yet'}
                </strong>

                <span>
                    {summary?.responses || 0} reviews
                </span>
            </div>

            <form onSubmit={submit}>
                <h3>
                    {existing
                        ? 'Update your review'
                        : 'Your rating'}
                </h3>

                <Stars
                    value={rating}
                    onChange={setRating}
                    disabled={
                        !auth.signedIn ||
                        reviewLoading ||
                        saving
                    }
                />

                <label className="fan-comment">
                    Comment (optional)

                    <textarea
                        value={comment}
                        maxLength={280}
                        disabled={
                            !auth.signedIn ||
                            reviewLoading ||
                            saving
                        }
                        placeholder="Share your game experience"
                        onChange={event =>
                            setComment(event.target.value)
                        }
                    />
                </label>

                <small>{comment.length}/280 characters</small>

                <div className="fan-actions">
                    <button
                        type="submit"
                        disabled={
                            !auth.signedIn ||
                            !rating ||
                            reviewLoading ||
                            saving
                        }
                    >
                        {saving
                            ? 'Saving…'
                            : existing
                                ? 'Update review'
                                : 'Submit review'}
                    </button>

                    {auth.signedIn &&
                        <button
                            type="button"
                            className="secondary-button"
                            disabled={saving}
                            onClick={() => go('/reviews')}
                        >
                            My reviews
                        </button>
                    }
                </div>

                {message &&
                    <p role="status">{message}</p>
                }

                {reviewError &&
                    <p role="alert" className="fan-error">
                        {reviewError}
                    </p>
                }
            </form>
        </div>}

        {!selected && <div className="fan-panel">
            <h2>Your game review</h2>
            <p className="muted">
                Select a completed game from the
                list to leave a rating and comment.
            </p>
        </div>}
        </div>
    </section>;
}

export function FanReviews({
    auth,
    go,
    onEdit
}) {
    const [rows, setRows] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');

    useEffect(() => {
        let active = true;

        setRows([]);
        setLoading(Boolean(auth.token));

        if (!auth.token) return;

        accountRequest(
            '/api/feedback/me',
            auth.token
        ).then(result => {
            if (active) {
                setRows(result.data || []);
                setError('');
            }
        }).catch(err => {
            if (active) setError(err.message);
        }).finally(() => {
            if (active) setLoading(false);
        });

        return () => {
            active = false;
        };
    }, [auth.token]);

    if (!auth.signedIn) {
        return <div className="fan-panel">
            <h1>My reviews</h1>

            <p>Sign in to view your game reviews.</p>

            <button onClick={() => go('/login')}>
                Sign in
            </button>
        </div>;
    }

    return <section>
        <div className="fan-page-heading">
            <div className="kicker">FAN EXPERIENCE</div>

            <h1>My reviews</h1>

            <p>
                View and update your game ratings
                and comments.
            </p>
        </div>

        {loading && <p>Loading reviews…</p>}

        {error && <p role="alert">{error}</p>}

        {!loading && !error && !rows.length &&
            <div className="fan-panel">
                <p>You haven't reviewed any games yet.</p>

                <button onClick={() => go('/rate')}>
                    Rate your first game
                </button>
            </div>
        }

        {!loading && rows.map(row =>
            <article
                key={row.entityId}
                className="fan-panel fan-review-card"
            >
                <small>
                    {row.gameDate || 'Game date unavailable'}
                </small>

                <h2>
                    {row.gameName ||
                        'Previously reviewed game'}
                </h2>

                <div className="fan-saved-stars">
                    {'★'.repeat(row.rating)}
                    {'☆'.repeat(5 - row.rating)}
                    {' '}
                    {row.rating}/5
                </div>

                <p>{row.comment || 'No comment'}</p>

                <p className="muted">
                    {browserFeedbackEnabled
                        ? 'Your saved rating:'
                        : 'Overall fan rating:'}{' '}
                    {row.summary?.averageRating ?? '—'}/5
                    {' · '}
                    {row.summary?.responses || 0} reviews
                </p>

                <button
                    className="secondary-button"
                    onClick={() => onEdit(row)}
                >
                    Edit review
                </button>
            </article>
        )}

        <button onClick={() => go('/rate')}>
            Rate another game
        </button>
    </section>;
}

export function FanProfile({
    auth,
    profile,
    go
}) {
    if (!auth.signedIn) {
        return <div className="fan-panel">
            <h1>Welcome to SportFrenzy</h1>

            <button onClick={() => go('/login')}>
                Sign in
            </button>
        </div>;
    }

    return <section>
        <div className="fan-page-heading">
            <div className="kicker">
                SPORTFRENZY FAN
            </div>

            <h1>
                Welcome{profile.user?.username
                    ? `, ${profile.user.username}`
                    : ''}
            </h1>

            <p>
                Explore baseball, discover predictions,
                and share your game experiences.
            </p>
        </div>

        <div className="fan-profile-grid">


            <article className="fan-panel">
                <h2>Rate a game</h2>

                <p>
                    Share your rating and comments
                    about a completed game.
                </p>

                <button onClick={() => go('/rate')}>
                    Rate and comment
                </button>
            </article>

            <article className="fan-panel">
                <h2>My reviews</h2>

                <p>
                    View and update the game reviews
                    you've submitted.
                </p>

                <button onClick={() => go('/reviews')}>
                    View reviews
                </button>
            </article>
        </div>

        <button
            className="secondary-button"
            onClick={auth.logout}
        >
            Sign out
        </button>
    </section>;
}
