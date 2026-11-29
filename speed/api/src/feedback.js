import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';

const defaultFile = fileURLToPath(new URL('../data/feedback-auth.ndjson', import.meta.url));
const bySession = new Map();
const lastSubmission = new Map();
let initialized = false;
function key(record) { return `${record.userKey || record.sessionId}|${record.entityId}`; }
function filePath() { return process.env.FEEDBACK_FILE || defaultFile; }
function read() {
    if (initialized) return;
    initialized = true;
    try {
        for (const line of fs.readFileSync(filePath(), 'utf8').split(/\r?\n/).filter(Boolean)) {
            const row = JSON.parse(line);
            bySession.set(key(row), row);
        }
    } catch (err) { if (err.code !== 'ENOENT') throw err; }
}
export function localFeedbackEnabled() {
    return process.env.ENABLE_LOCAL_FEEDBACK === 'true' && process.env.NODE_ENV !== 'production';
}
export function feedbackSummary(entityId) {
    read();
    const ratings = [...bySession.values()].filter(x => !entityId || x.entityId === entityId);
    return { responses: ratings.length, averageRating: ratings.length ?
            Number((ratings.reduce((s, x) => s + x.rating, 0) / ratings.length).toFixed(2)) : null,
        mode: 'authenticated_local_prototype' };
}
export function submitFeedback(value, verifiedUser) {
    if (!localFeedbackEnabled()) { const e = new Error('Local feedback is disabled'); e.status = 403; throw e; }
    read();
    if (!verifiedUser?.sub) throw Object.assign(new Error('Sign in required'), { status: 401 });
    const userKey = createHash('sha256').update(verifiedUser.sub).digest('hex');
    const { entityId, rating, comment = '' } = value ?? {};
    if (typeof entityId !== 'string' || !/^[A-Za-z0-9:._|\-]{3,256}$/.test(entityId))
        throw Object.assign(new Error('Invalid game or event ID'), { status: 400 });
    if (!Number.isInteger(rating) || rating < 1 || rating > 5)
        throw Object.assign(new Error('Rating must be an integer from 1 to 5'), { status: 400 });
    if (typeof comment !== 'string' || comment.length > 280)
        throw Object.assign(new Error('Comment must be at most 280 characters'), { status: 400 });
    const k = `${userKey}|${entityId}`;
    const now = Date.now();
    if (now - (lastSubmission.get(k) || 0) < 5000)
        throw Object.assign(new Error('Please wait before updating your rating'), { status: 429 });
    const record = { id: randomUUID(), entityId, userKey, rating, comment: comment.trim(), createdAt: new Date().toISOString() };
    fs.mkdirSync(path.dirname(filePath()), { recursive: true, mode: 0o700 });
    fs.appendFileSync(filePath(), `${JSON.stringify(record)}\n`, { mode: 0o600 });
    bySession.set(k, record);
    lastSubmission.set(k, now);
    return {
        ...feedbackSummary(entityId),
        myReview: personalFeedback(
            verifiedUser,
            entityId
        )[0] || null
    };
}


export function personalFeedback(
    verifiedUser,
    entityId = ''
) {
    if (!verifiedUser?.sub) {
        throw Object.assign(
            new Error('Sign in required'),
            { status: 401 }
        );
    }

    read();

    const userKey = createHash('sha256')
        .update(verifiedUser.sub)
        .digest('hex');

    return [...bySession.values()]
        .filter(row =>
            row.userKey === userKey &&
            (!entityId || row.entityId === entityId)
        )
        .sort((a, b) =>
            String(b.createdAt).localeCompare(
                String(a.createdAt)
            )
        )
        .map(row => ({
            id: row.id,
            entityId: row.entityId,
            rating: row.rating,
            comment: row.comment,
            createdAt: row.createdAt
        }));
}
