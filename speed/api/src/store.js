import { validateUpdate } from './contract.js';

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
        const frame = `event: update\nid: ${msg.messageId}\ndata: ${JSON.stringify(msg)}\n\n`;
        for (const res of this.clients) {
            if (res.destroyed) this.clients.delete(res);
            else res.write(frame);
        }
        return true;
    }
    snapshot() {
        return { games: [...this.games.values()], replayGames: [...this.replayGames.values()],
            events: [...this.events.values()], feed: [...this.feed] };
    }
    attach(res) {
        this.clients.add(res);
        res.write(`event: snapshot\ndata: ${JSON.stringify(this.snapshot())}\n\n`);
        return () => this.clients.delete(res);
    }
}

