from pathlib import Path
import re
import subprocess

root = Path("speed/client/src")
main = root / "main.jsx"
style = root / "style.css"
helper = root / "replay-sharing.jsx"

original_main = main.read_text()
original_style = style.read_text()
original_helper = (
    helper.read_text() if helper.exists() else None
)

s = original_main
css = original_style


def replace_once(source, old, new):
    assert source.count(old) == 1, (
        "Expected exactly one occurrence:\n" + old
    )
    return source.replace(old, new, 1)


# ==========================================
# 1. Replay sharing and history helpers
# ==========================================

helper_source = r"""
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
"""


# ==========================================
# 2. Import replay functionality
# ==========================================

if "from './replay-sharing.jsx'" not in s:
    s = """import {
    sharedReplayId,
    rememberReplay,
    ReplayShareButton,
    RecentReplays
} from './replay-sharing.jsx';

""" + s


# ==========================================
# 3. Initialize game from shared URL
# ==========================================

start = s.index("function HistoricalReplay()")
end = s.index("function HistoricalReplayPlayer(", start)

part = s[start:end]

if "useState(() => {" not in part or \
        "sharedReplayId()" not in part:

    part = replace_once(
        part,
        "const [game, setGame] = useState(null);",
        """const [game, setGame] = useState(() => {
        const id = sharedReplayId();

        return id ? { game_id: id } : null;
    });"""
    )

    print("UPDATED: Shared replay game selection")


# Default to the latest season with the existing
# historical play-by-play coverage.
old = """overview.data?.data?.lastSeason ||
            years[0] ||"""

new = """years.find(year => Number(year) <= 2025) ||
            years[0] ||"""

if old in part:
    part = replace_once(part, old, new)


# Keep the selected shared game visible even
# when it is not on the current search page.
if "Shared or recently replayed game" not in part:

    anchor = """{rows.map(row =>
                                        <option"""

    replacement = """{game?.game_id &&
                                    !rows.some(row =>
                                        row.game_id === game.game_id
                                    ) &&
                                    <option value={game.game_id}>
                                        Shared or recently replayed game
                                    </option>
                                }

                                    {rows.map(row =>
                                        <option"""

    part = replace_once(
        part,
        anchor,
        replacement
    )


# Add replay history below the player.
if "<RecentReplays" not in part:

    pos = part.rfind("</>;")

    assert pos >= 0

    part = part[:pos] + """
        <RecentReplays
            onOpen={row => {
                setGame({
                    game_id: row.gameId
                });
            }}
        />
    """ + part[pos:]

    print("UPDATED: Recently replayed games")

s = s[:start] + part + s[end:]


# ==========================================
# 4. Update existing replay player
# ==========================================

start = s.index("function HistoricalReplayPlayer(")

next_function = re.search(
    r"\nfunction \w+\(",
    s[start + 1:]
)

end = (
    start + 1 + next_function.start()
    if next_function
    else len(s)
)

player = s[start:end]

# Record a game only after playback has advanced.
# All hooks remain above conditional returns.
if "rememberReplay(replay.game)" not in player:

    anchor = "    function seek(value) {"

    player = replace_once(
        player,
        anchor,
        """    const replayStarted = cursor > 0;

    useEffect(() => {
        if (replayStarted &&
            replay?.ready &&
            total > 0) {
            rememberReplay(replay.game);
        }
    }, [replayStarted, replay, total]);

""" + anchor
    )

    print("UPDATED: Replay history recording")


# Share button appears only for usable replay data.
if "<ReplayShareButton" not in player:

    anchor = '        <div className="personal-replay-board">'

    player = replace_once(
        player,
        anchor,
        """        <ReplayShareButton gameId={gameId}/>

""" + anchor
    )

    print("UPDATED: Replay share button")


# Guard against an unexpected empty replay.
player = player.replace(
    "if (!replay?.ready) {",
    "if (!replay?.ready || !total) {",
    1
)

s = s[:start] + player + s[end:]


# ==========================================
# 5. Open Replay tab from shared URL
# ==========================================

start = s.index("function Live(")

next_function = re.search(
    r"\nfunction \w+\(",
    s[start + 1:]
)

end = (
    start + 1 + next_function.start()
    if next_function
    else len(s)
)

live = s[start:end]

if "sf-shared-replay-tab" not in live:

    pattern = (
        r"const\s+\[\s*tab\s*,\s*(\w+)\s*\]"
        r"\s*=\s*useState\("
    )

    match = re.search(pattern, live)

    assert match, "Live tab state not found"

    setter = match.group(1)

    # Insert after the complete tab-state declaration.
    declaration_end = live.index(
        ";",
        match.end()
    ) + 1

    effect = """

    // sf-shared-replay-tab
    useEffect(() => {
        const params = new URLSearchParams(
            window.location.search
        );

        if (params.get('tab') === 'replay') {
            SETTER('replay');
        }
    }, []);
""".replace("SETTER", setter)

    live = (
        live[:declaration_end]
        + effect
        + live[declaration_end:]
    )

    print("UPDATED: Shared replay tab navigation")

s = s[:start] + live + s[end:]


# ==========================================
# 6. Existing theme styling
# ==========================================

marker = "/* SportFrenzy replay sharing */"

if marker not in css:

    css += """

/* SportFrenzy replay sharing */

.sf-replay-share {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 12px;
    margin-bottom: 20px;
}

.sf-replay-share input {
    flex: 1 1 280px;
    min-width: 0;
    padding: 12px;
    border: 1px solid #cbd9eb;
    border-radius: 9px;
    background: #f7f9fc;
    color: #081f43;
}

.sf-recent-replays {
    padding: 24px;
    margin: 24px 0;
    background: #ffffff;
    border: 1px solid #d6e1ef;
    border-radius: 16px;
    color: #081f43;
}

.sf-recent-heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px;
    margin-bottom: 18px;
}

.sf-recent-heading h2 {
    margin: 0;
}

.sf-recent-replay-grid {
    display: grid;
    grid-template-columns:
        repeat(auto-fit, minmax(240px, 1fr));
    gap: 16px;
}

.sf-recent-replay-grid article {
    background: #ffffff;
    border: 1px solid #d6e1ef;
    border-radius: 12px;
    padding: 18px;
}

.sf-recent-replay-grid article small {
    color: #64748b;
}

.sf-recent-replay-grid article h3 {
    color: #081f43;
    font-size: 1rem;
    margin: 12px 0 18px;
}
"""


# ==========================================
# 7. Install with build rollback
# ==========================================

for path, original in [
    (main, original_main),
    (style, original_style)
]:
    backup = path.with_suffix(
        path.suffix + ".before-replay-sharing.bak"
    )

    if not backup.exists():
        backup.write_text(original)

try:
    main.write_text(s)
    style.write_text(css)
    helper.write_text(helper_source)

    subprocess.run(
        ["npm", "run", "build"],
        cwd="speed/client",
        check=True
    )

except Exception:
    main.write_text(original_main)
    style.write_text(original_style)

    if original_helper is None:
        helper.unlink(missing_ok=True)
    else:
        helper.write_text(original_helper)

    print("Build failed. Original files restored.")
    raise

print("SUCCESS: Replay sharing and history installed")
