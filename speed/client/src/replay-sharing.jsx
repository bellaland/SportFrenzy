
import React, { useEffect, useState } from 'react';

const HISTORY_KEY = 'sportfrenzy-replay-history-v1';

export function validReplayId(value) {
    return typeof value === 'string' &&
        /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

export function sharedReplayId() {
    const params = new URLSearchParams(
        window.location.search
    );

    const id = params.get('game');

    return params.get('tab') === 'replay' &&
        validReplayId(id)
            ? id
            : null;
}

export function readReplayHistory() {
    try {
        const rows = JSON.parse(
            localStorage.getItem(HISTORY_KEY) || '[]'
        );

        return Array.isArray(rows)
            ? rows.filter(row =>
                row && validReplayId(row.gameId)
            ).slice(0, 8)
            : [];
    } catch {
        return [];
    }
}

export function rememberReplay(game) {
    if (!validReplayId(game?.gameId)) return;

    const entry = {
        gameId: game.gameId,
        date: game.date || '',
        awayTeam: game.awayTeam || 'Away',
        homeTeam: game.homeTeam || 'Home',
        openedAt: new Date().toISOString()
    };

    const rows = [
        entry,
        ...readReplayHistory().filter(
            row => row.gameId !== entry.gameId
        )
    ].slice(0, 8);

    try {
        localStorage.setItem(
            HISTORY_KEY,
            JSON.stringify(rows)
        );
    } catch {
        return;
    }

    window.dispatchEvent(
        new Event('sf-replay-history')
    );
}

export function ReplayShareButton({ gameId }) {
    const [message, setMessage] = useState('');
    const [showLink, setShowLink] = useState(false);

    const url = new URL(
        '/live',
        window.location.origin
    );

    url.searchParams.set('tab', 'replay');
    url.searchParams.set('game', gameId);

    async function copyLink() {
        setMessage('');
        setShowLink(false);

        try {
            if (!navigator.clipboard?.writeText) {
                throw new Error('Clipboard unavailable');
            }

            await navigator.clipboard.writeText(url.href);
            setMessage('Replay link copied.');

        } catch {
            setShowLink(true);
            setMessage('Select and copy the link below.');
        }
    }

    async function share() {
        setMessage('');

        try {
            if (navigator.share) {
                await navigator.share({
                    title: 'SportFrenzy historical replay',
                    url: url.href
                });
                return;
            }

            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(
                    url.href
                );

                setMessage('Replay link copied.');
                return;
            }
        } catch (error) {
            if (error.name === 'AbortError') return;
        }

        setShowLink(true);
    }

    return <div className="sf-replay-share">
        <button
            type="button"
            className="secondary-button"
            onClick={share}
        >
            Share replay
        </button>

        <button
            type="button"
            className="secondary-button"
            onClick={copyLink}
        >
            Copy link
        </button>

        {message &&
            <span role="status">{message}</span>
        }

        {showLink &&
            <input
                aria-label="Shareable replay link"
                readOnly
                value={url.href}
                onFocus={event =>
                    event.target.select()
                }
            />
        }
    </div>;
}

export function RecentReplays({ onOpen }) {
    const [rows, setRows] = useState(
        readReplayHistory
    );

    useEffect(() => {
        const refresh = () =>
            setRows(readReplayHistory());

        window.addEventListener(
            'sf-replay-history',
            refresh
        );

        window.addEventListener('storage', refresh);

        return () => {
            window.removeEventListener(
                'sf-replay-history',
                refresh
            );

            window.removeEventListener(
                'storage',
                refresh
            );
        };
    }, []);

    function clearHistory() {
        try {
            localStorage.removeItem(HISTORY_KEY);
            setRows([]);
        } catch {
            return;
        }
    }

    if (!rows.length) return null;

    return <section className="sf-recent-replays">
        <div className="sf-recent-heading">
            <h2>Recently replayed games</h2>

            <button
                type="button"
                className="text-button"
                onClick={clearHistory}
            >
                Clear history
            </button>
        </div>

        <div className="sf-recent-replay-grid">
            {rows.map(row =>
                <article key={row.gameId}>
                    <small>{row.date}</small>

                    <h3>
                        {row.awayTeam}
                        {' vs '}
                        {row.homeTeam}
                    </h3>

                    <button
                        type="button"
                        className="secondary-button"
                        onClick={() => onOpen(row)}
                    >
                        Replay game
                    </button>
                </article>
            )}
        </div>
    </section>;
}
