import {
    persistentSpeedRows,
    catalogMetadata
} from './hbase.js';

import {
    completedMlbGameIds,
    overviewCatalog
} from './catalog.js';

import { validateUpdate } from './contract.js';
import { describeUpdate } from './store.js';

export function persistentSpeedEnabled() {
    return process.env.ENABLE_PERSISTENT_SPEED === 'true';
}

export function supersededByBatch(message, completed) {
    if (message.isReplay) return false;

    // Only reconcile authoritative MLB identities.
    if (message.source !== 'mlb_stats_api') {
        return false;
    }

    const id =
        message.canonicalGameId ||
        message.data?.canonicalGameId;

    if (!id || !/^mlb_\d+$/.test(id)) {
        return false;
    }

    const mlbGameId = message.data?.mlbGameId;

    if (
        mlbGameId != null &&
        id !== `mlb_${mlbGameId}`
    ) {
        return false;
    }

    return completed.has(id);
}

export async function refreshPersistentSpeed(store) {

    const [games, events, metadata] =
        await Promise.all([
            persistentSpeedRows('games'),
            persistentSpeedRows('events'),
            catalogMetadata()
        ]);

    const overview = overviewCatalog();

    // Never reconcile against a stale local catalog.
    if (
        !overview?.batchRun ||
        overview.batchRun !== metadata.batchRun
    ) {
        throw new Error(
            'Historical catalog does not match active snapshot'
        );
    }

    const completed = completedMlbGameIds();

    const nextGames = new Map();
    const nextEvents = new Map();

    let superseded = 0;

    function process(rows, kind, destination) {

        for (const raw of rows) {

            const msg = validateUpdate(raw);

            if (
                msg.kind !== kind ||
                msg.isReplay
            ) {
                throw new Error(
                    `Invalid persistent ${kind} record`
                );
            }

            if (supersededByBatch(msg, completed)) {
                superseded++;
                continue;
            }

            destination.set(msg.entityId, msg);
        }
    }

    process(games, 'score', nextGames);
    process(events, 'event', nextEvents);

    const initialized =
        store.speedStatus?.lastSuccess != null;

    // Generate fan activity only for changes
    // observed after initial recovery.
    if (initialized) {

        for (const [previous, current] of [
            [store.games, nextGames],
            [store.events, nextEvents]
        ]) {

            for (const [id, message] of current) {

                const old = previous.get(id);

                if (old?.messageId === message.messageId) {
                    continue;
                }

                const description =
                    describeUpdate(message, old);

                store.feed.push(message);

                if (description) {
                    store.activity.push({
                        messageId: message.messageId,
                        entityId: id,
                        observedAt: message.observedAt,
                        isReplay: false,
                        sessionId: null,
                        ...description
                    });
                }
            }
        }

        store.feed = store.feed.slice(-store.limit);
        store.activity = store.activity.slice(-store.limit);
    }

    // Replace current state only after all
    // reads and validation have succeeded.
    store.games = nextGames;
    store.events = nextEvents;

    store.speedStatus = {
        enabled: true,
        connected: true,
        games: nextGames.size,
        events: nextEvents.size,
        superseded,
        batchRun: metadata.batchRun,
        snapshot: metadata.snapshot,
        lastSuccess: new Date().toISOString()
    };

    store.scheduleBroadcast();

    return store.speedStatus;
}

export async function startPersistentSpeed(store) {

    // Startup fails if the initial durable state
    // cannot be recovered.
    await refreshPersistentSpeed(store);

    console.log(
        'Persistent speed initialized:',
        JSON.stringify(store.speedStatus)
    );

    let busy = false;

    const timer = setInterval(async () => {

        if (busy) return;

        busy = true;

        try {
            await refreshPersistentSpeed(store);
        } catch (error) {

            // Preserve the last successfully read state.
            store.speedStatus = {
                ...store.speedStatus,
                connected: false,
                error: 'Persistent refresh unavailable'
            };

            console.error(
                'Persistent refresh failed:',
                error.message
            );

        } finally {
            busy = false;
        }

    }, 60000);

    timer.unref();

    return () => clearInterval(timer);
}
