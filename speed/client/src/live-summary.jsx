import React from 'react';

export function LiveScheduleSummary({
    events = [],
    historyGames = []
}) {
    const teams = new Set();

    const dates = events
        .map(row => {
            const data = row.data || row;

            for (const team of [
                data.homeTeam,
                data.awayTeam
            ]) {
                if (team) teams.add(team);
            }

            return data.localDate ||
                data.startAt?.slice(0, 10);
        })
        .filter(Boolean)
        .sort();

    const latest = historyGames
        .map(game => game.game_date)
        .filter(Boolean)
        .sort()
        .at(-1);

    return <section className="sf-update-summary">
        <h2>MLB schedule overview</h2>

        <div className="sf-update-metrics">
            <article>
                <small>Upcoming matchups</small>
                <strong>
                    {events.length
                        ? events.length.toLocaleString()
                        : '—'}
                </strong>
            </article>

            <article>
                <small>Participating teams</small>
                <strong>
                    {teams.size || '—'}
                </strong>
            </article>
        </div>

        {dates.length > 0 &&
            <div className="sf-update-detail">
                <strong>Upcoming games</strong>
                <span>
                    {dates[0]} – {dates.at(-1)}
                </span>
            </div>
        }

        {latest &&
            <div className="sf-update-detail">
                <strong>Latest recorded results</strong>
                <span>{latest}</span>
            </div>
        }

        {!events.length &&
            <p className="muted">
                Upcoming schedule is not available yet.
            </p>
        }
    </section>;
}
