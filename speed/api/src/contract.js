import { createHash, randomUUID } from 'node:crypto';

export const TOPICS = Object.freeze({
    score: process.env.KAFKA_SCORE_TOPIC || 'sportfrenzy.sportstats.scores',
    event: process.env.KAFKA_EVENT_TOPIC || 'sportfrenzy.ticketmaster.events',
    play: process.env.KAFKA_REPLAY_TOPIC || 'sportfrenzy.retrosheet.replay'
});
export const KINDS = new Set(['score', 'event', 'play']);
export const SOURCES = new Set(['sportstats', 'ticketmaster', 'retrosheet_replay', 'demo', 'mlb_stats_api']);

function isValidIso(value) {
    return typeof value === 'string' && Number.isFinite(Date.parse(value));
}
export function stableHash(value) {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
export function createUpdate({ kind, source, entityId, data, sourceUpdatedAt = null,
                                 occurredAt = null, isReplay = false, sessionId = null }) {
    if (!KINDS.has(kind)) throw new Error('Unsupported kind');
    if (!SOURCES.has(source)) throw new Error('Unsupported source');
    if (typeof entityId !== 'string' || entityId.length < 3 || entityId.length > 256) throw new Error('Invalid entityId');
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid data');
    if (sourceUpdatedAt !== null && !isValidIso(sourceUpdatedAt)) sourceUpdatedAt = null;
    if (occurredAt !== null && !isValidIso(occurredAt)) occurredAt = null;
    const observedAt = new Date().toISOString();
    const messageId = stableHash({ kind, source, entityId, data, sourceUpdatedAt, isReplay, sessionId });
    return {
        schemaVersion: '1.0', messageId, kind, source, entityId,
        canonicalGameId: null, // matching between providers is NOT assumed
        isReplay: Boolean(isReplay), sessionId, sourceUpdatedAt,
        occurredAt, observedAt, data
    };
}
export function validateUpdate(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Event must be an object');
    if (value.schemaVersion !== '1.0') throw new Error('Unsupported schemaVersion');
    if (typeof value.messageId !== 'string' || !/^[a-f0-9]{64}$/.test(value.messageId)) throw new Error('Invalid messageId');
    if (!KINDS.has(value.kind) || !SOURCES.has(value.source)) throw new Error('Invalid kind/source');
    if (typeof value.entityId !== 'string' || value.entityId.length > 256 || !value.entityId) throw new Error('Invalid entityId');
    if (typeof value.isReplay !== 'boolean' || !isValidIso(value.observedAt)) throw new Error('Invalid replay/observedAt');
    if (value.sourceUpdatedAt !== null && !isValidIso(value.sourceUpdatedAt)) throw new Error('Invalid sourceUpdatedAt');
    if (value.occurredAt !== null && !isValidIso(value.occurredAt)) throw new Error('Invalid occurredAt');
    if (!value.data || typeof value.data !== 'object' || Array.isArray(value.data)) throw new Error('Invalid payload');
    return value;
}
export function newSessionId() { return randomUUID(); }
