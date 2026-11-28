import { validateUpdate } from './contract.js';
import { upcomingMatchups, upcomingSummary } from './providers.js';

export class FeedStore {
    constructor({ limit = 250 } = {}) {
        this.limit = limit;
        this.feed = [];
        this.games = new Map();
        this.replayGames = new Map();
        this.events = new Map();
        this.clients = new Set();
        this.ids = new Set();
    }
    ingest(raw) {
        const msg = validateUpdate(raw);
        if (this.ids.has(msg.messageId)) return false;
        const map = msg.kind === 'event' ? this.events : (msg.isReplay ? this.replayGames : this.games);
        if (msg.kind !== 'play') {
            const old = map.get(msg.entityId);
            // Drop older source revisions; don't rewrite history on out-of-order delivery.
            const oldTime = old?.sourceUpdatedAt ?? old?.observedAt;
            const nextTime = msg.sourceUpdatedAt ?? msg.observedAt;
            if (oldTime && Date.parse(nextTime) < Date.parse(oldTime)) return false;
            map.set(msg.entityId, msg);
        }
        this.feed.push(msg); this.ids.add(msg.messageId);
        if (this.feed.length > this.limit) {
            const removed = this.feed.shift();
            this.ids.delete(removed.messageId);
        }
        // Event changes can remove or replace previously scheduled games.
        // Publish the complete normalized snapshot for event revisions.
        const frame = msg.kind === 'event'
            ? `event: snapshot\ndata: ${JSON.stringify(this.snapshot())}\n\n`
            : `event: update\nid: ${msg.messageId}\ndata: ${JSON.stringify(msg)}\n\n`;
        for (const res of this.clients) {
            if (res.destroyed) this.clients.delete(res);
            else res.write(frame);
        }
        return true;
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
            feed: this.feed.filter(row =>
                row.kind !== 'event' ||
                visibleIds.has(row.entityId)
            )
        };
    }
    attach(res) {
        this.clients.add(res);
        res.write(`event: snapshot\ndata: ${JSON.stringify(this.snapshot())}\n\n`);
        return () => this.clients.delete(res);
    }
}

