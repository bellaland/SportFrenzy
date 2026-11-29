import { validateUpdate } from './contract.js';
import { upcomingMatchups, upcomingSummary } from './providers.js';


function present(value) {
    return value !== null &&
        value !== undefined &&
        value !== '';
}

function gameName(data) {
    return data.name ||
        `${data.awayTeam || 'Away'} vs ${data.homeTeam || 'Home'}`;
}

function scoreText(data) {
    if (!present(data.awayScore) ||
        !present(data.homeScore)) {
        return null;
    }

    return `${data.awayScore}–${data.homeScore}`;
}

// A user-facing change record is derived from the source
// observation. The original Kafka envelope remains unchanged.
export function describeUpdate(message, previous = null) {
    const data = message.data || {};
    const old = previous?.data || {};
    const matchup = gameName({
        ...old,
        ...data
    });

    const make = (type, title, description) => ({
        type,
        title,
        description,
        matchup
    });

    if (message.kind === 'play') {
        const description =
            data.description ||
            data.source_event ||
            data.event ||
            'Historical play recorded';

        return make(
            'replay_play',
            present(data.inning)
                ? `Replay · Inning ${data.inning}`
                : 'Replay play',
            String(description)
        );
    }

    if (message.kind === 'event') {
        // The initial provider snapshot is not evidence
        // that the league announced these games today.
        if (
            message.initialObservation === true &&
            !previous
        ) {
            return null;
        }

        const status = String(
            data.status || ''
        ).toLowerCase();

        const date = data.localDate ||
            data.startAt ||
            'Date to be announced';

        // Do not describe ticket products as baseball games.
        if (
            /premium seating|pinstripe pass|parking|hospitality|vip package|season tickets|ticket package|suite package|fan experience/i
                .test(matchup) ||
            !/\s(?:vs\.?|v\.?|at)\s/i.test(matchup)
        ) {
            return null;
        }

        if (
            ['cancelled', 'canceled', 'postponed', 'rescheduled']
                .includes(status) &&
            (!previous || old.status !== data.status)
        ) {
            return make(
                'schedule_status',
                status === 'postponed'
                    ? 'Game postponed'
                    : status === 'rescheduled'
                        ? 'Game rescheduled'
                        : 'Game cancelled',
                date
            );
        }

        if (!previous) {
            if (![
                'onsale', 'offsale',
                'presale', 'scheduled'
            ].includes(status)) {
                return null;
            }

            return make(
                'new_event',
                'New matchup discovered',
                date
            );
        }

        if (
            old.startAt !== data.startAt ||
            old.localDate !== data.localDate
        ) {
            const priorDate = old.startAt ||
                old.localDate ||
                'Date unavailable';

            const nextDate = data.startAt ||
                data.localDate ||
                'Date unavailable';

            return make(
                'schedule_change',
                'Game schedule changed',
                `${priorDate} → ${nextDate}`
            );
        }

        if (old.venue !== data.venue) {
            return make(
                'venue_change',
                'Game venue changed',
                `${old.venue || 'TBA'} → ${data.venue || 'TBA'}`
            );
        }

        if (old.status !== data.status) {
            return make(
                'schedule_status',
                'Schedule status changed',
                status || 'Status unavailable'
            );
        }

        // Do not publish a fan notification for changes
        // to URL or other non-game metadata.
        return null;
    }

    const currentScore = scoreText(data);
    const oldScore = scoreText(old);

    const status = data.statusText ||
        data.status ||
        'Score reported';

    if (
        data.completed === true &&
        old.completed !== true
    ) {
        return make(
            'final_score',
            message.isReplay
                ? 'Replay final score'
                : 'Final score',
            currentScore || status
        );
    }

    if (previous && currentScore &&
        currentScore !== oldScore) {
        return make(
            'score_change',
            message.isReplay
                ? 'Replay score changed'
                : 'Score changed',
            oldScore
                ? `${oldScore} → ${currentScore}`
                : currentScore
        );
    }

    if (
        previous &&
        (
            old.statusText !== data.statusText ||
            old.status !== data.status
        )
    ) {
        return make(
            'game_status',
            message.isReplay
                ? 'Replay status changed'
                : 'Game status changed',
            String(status)
        );
    }

    if (!previous) {
        return make(
            'score_report',
            message.isReplay
                ? 'Replay scoreboard'
                : 'Game score reported',
            currentScore
                ? `${currentScore} · ${status}`
                : String(status)
        );
    }

    return null;
}

export class FeedStore {
    constructor({ limit = 250 } = {}) {
        this.limit = limit;
        this.feed = [];
        this.activity = [];
        this.replaySessionByGame = new Map();
        this.games = new Map();
        this.replayGames = new Map();
        this.events = new Map();
        this.clients = new Set();

        // Coalesce rapid incoming updates.
        this.broadcastTimer = null;
        this.broadcastDelayMs = 100;
        this.ids = new Set();
    }

    ingest(raw) {
        const msg = validateUpdate(raw);

        if (this.ids.has(msg.messageId)) {
            return false;
        }

        const map = msg.kind === 'event'
            ? this.events
            : msg.isReplay
                ? this.replayGames
                : this.games;

        const existing = map.get(msg.entityId);

        const newReplaySession =
            msg.isReplay &&
            Boolean(msg.sessionId) &&
            this.replaySessionByGame.get(msg.entityId)
                !== msg.sessionId;

        const previous = newReplaySession
            ? null
            : existing;

        // Protect current state from older source revisions.
        if (msg.kind !== 'play') {
            const oldTime =
                previous?.sourceUpdatedAt ??
                previous?.observedAt;

            const nextTime =
                msg.sourceUpdatedAt ??
                msg.observedAt;

            if (
                oldTime &&
                Date.parse(nextTime) <
                    Date.parse(oldTime)
            ) {
                return false;
            }

            map.set(msg.entityId, msg);
        }

        if (
            msg.isReplay &&
            msg.kind !== 'event'
        ) {
            if (msg.sessionId) {
                this.replaySessionByGame.set(
                    msg.entityId,
                    msg.sessionId
                );
            }

            if (msg.kind === 'play') {
                const oldData =
                    previous?.data || {};

                // Merge only score fields actually supplied
                // by the historical replay source.
                const nextData = {
                    ...oldData
                };

                for (const key of [
                    'homeTeam',
                    'awayTeam',
                    'homeScore',
                    'awayScore',
                    'inning',
                    'halfInning',
                    'half_inning',
                    'status',
                    'statusText',
                    'completed',
                    'startAt'
                ]) {
                    if (present(msg.data[key])) {
                        nextData[key] = msg.data[key];
                    }
                }

                nextData.lastPlay =
                    msg.data.description ||
                    msg.data.source_event ||
                    msg.data.event ||
                    'Recorded play';

                if (newReplaySession &&
                    nextData.completed == null) {
                    nextData.completed = false;
                }

                map.set(msg.entityId, {
                    ...msg,
                    kind: 'score',
                    data: nextData
                });
            }
        }

        this.feed.push(msg);
        this.ids.add(msg.messageId);

        if (this.feed.length > this.limit) {
            const removed = this.feed.shift();
            this.ids.delete(removed.messageId);
        }

        const description =
            describeUpdate(msg, previous);

        if (description) {
            this.activity.push({
                messageId: msg.messageId,
                entityId: msg.entityId,
                observedAt: msg.observedAt,
                isReplay: msg.isReplay,
                sessionId: msg.sessionId,
                ...description
            });

            if (this.activity.length > this.limit) {
                this.activity.shift();
            }
        }

        // A consistent snapshot includes the latest replay
        // scoreboard, filtered upcoming schedule and activity.
        this.scheduleBroadcast();

        return true;
    }

    scheduleBroadcast() {
        if (!this.clients.size ||
            this.broadcastTimer !== null) {
            return;
        }

        this.broadcastTimer = setTimeout(() => {
            this.broadcastTimer = null;
            this.broadcastSnapshot();
        }, this.broadcastDelayMs);

        this.broadcastTimer.unref?.();
    }

    canWriteSnapshot(res) {
        return !res.destroyed &&
            !res.writableEnded &&
            !res.writableNeedDrain;
    }

    snapshotFrame() {
        return `event: snapshot\ndata: ${
            JSON.stringify(this.snapshot())
        }\n\n`;
    }

    sendSnapshot(res) {
        if (!this.canWriteSnapshot(res)) {
            return false;
        }

        return res.write(this.snapshotFrame());
    }

    broadcastSnapshot() {
        for (const res of this.clients) {
            if (res.destroyed ||
                res.writableEnded) {
                this.clients.delete(res);
            }
        }

        const ready = [...this.clients]
            .filter(res => this.canWriteSnapshot(res));

        if (!ready.length) return;

        // Serialize once for all connected clients.
        const frame = this.snapshotFrame();

        for (const res of ready) {
            res.write(frame);
        }
    }

    upcomingEvents(now = new Date()) {
        return upcomingMatchups(this.events.values(), now);
    }

    upcomingOverview(now = new Date()) {
        return upcomingSummary(this.events.values(), now);
    }

    snapshot() {
        const events = this.upcomingEvents();
        const visibleIds = new Set(events.map(row => row.entityId));

        return {
            games: [...this.games.values()],
            replayGames: [...this.replayGames.values()],
            events,
            activity: [...this.activity].reverse(),
            feed: this.feed.filter(row =>
                row.kind !== 'event' ||
                visibleIds.has(row.entityId)
            )
        };
    }
    attach(res) {
        this.clients.add(res);
        this.sendSnapshot(res);

        return () => {
            this.clients.delete(res);

            if (!this.clients.size &&
                this.broadcastTimer !== null) {
                clearTimeout(this.broadcastTimer);
                this.broadcastTimer = null;
            }
        };
    }
}

