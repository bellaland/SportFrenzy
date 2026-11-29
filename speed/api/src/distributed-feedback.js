import { createHmac, randomBytes, randomUUID, createCipheriv, createDecipheriv } from 'node:crypto';
import { kafkaClient, hasKafka } from './kafka.js';
import { feedbackViewRow, feedbackViewPrefix } from './hbase.js';

const fail = (status, message) => Object.assign(new Error(message), { status });
const enc = value => Buffer.from(value, 'utf8').toString('base64url');
const validEntity = value => typeof value === 'string' && /^[A-Za-z0-9:._|\-]{3,256}$/.test(value);
function key(name) {
    const raw = process.env[name] || '';
    if (!/^[a-f0-9]{64}$/i.test(raw)) throw fail(503, 'Distributed feedback key not configured');
    return Buffer.from(raw, 'hex');
}
function userKey(user) {
    if (!user?.sub) throw fail(401, 'Sign in required');
    const pool = process.env.COGNITO_USER_POOL_ID;
    if (!pool) throw fail(503, 'Sign-in not configured');
    return createHmac('sha256', key('FEEDBACK_HMAC_KEY')).update(JSON.stringify([pool,user.sub])).digest('hex');
}
function aad(r) { return Buffer.from(JSON.stringify([r.schemaVersion,r.id,r.entityId,r.userKey,r.rating,r.createdAt])); }
export function makeFeedbackRecord(value,user) {
    const { entityId,rating,comment='' } = value || {};
    if (!validEntity(entityId)) throw fail(400,'Invalid game ID');
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw fail(400,'Rating must be an integer from 1 to 5');
    if (typeof comment !== 'string' || comment.length > 280) throw fail(400,'Comment must be at most 280 characters');
    const record = {schemaVersion:'feedback-1.0',id:randomUUID(),entityId,userKey:userKey(user),rating,createdAt:new Date().toISOString()};
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm',key('FEEDBACK_ENCRYPTION_KEY'),nonce);
    cipher.setAAD(aad(record));
    const ciphertext = Buffer.concat([cipher.update(comment.trim(),'utf8'),cipher.final()]);
    record.encryptedComment = [nonce,ciphertext,cipher.getAuthTag()].map(b=>b.toString('base64url')).join('.');
    return record;
}
export function decodeFeedbackRecord(record,user) {
    if (record.userKey !== userKey(user)) throw fail(403,'Review not available');
    const [nonce,ciphertext,tag] = record.encryptedComment.split('.').map(s=>Buffer.from(s,'base64url'));
    const decipher = createDecipheriv('aes-256-gcm',key('FEEDBACK_ENCRYPTION_KEY'),nonce);
    decipher.setAAD(aad(record)); decipher.setAuthTag(tag);
    const comment = Buffer.concat([decipher.update(ciphertext),decipher.final()]).toString('utf8');
    return {id:record.id,entityId:record.entityId,rating:record.rating,comment,createdAt:record.createdAt};
}
export function distributedFeedbackEnabled() { return process.env.ENABLE_DISTRIBUTED_FEEDBACK === 'true'; }
export async function distributedSummary(entityId='') {
    if (entityId && !validEntity(entityId)) throw fail(400,'Invalid game ID');
    const row = await feedbackViewRow(`s|${entityId ? enc(entityId) : 'all'}`);
    if (!row) return {responses:0,averageRating:null,mode:'distributed_feedback'};
    return {responses:row.responses,averageRating:row.averageRating,mode:'distributed_feedback'};
}
export async function distributedPersonal(user,entityId='') {
    const prefix = `u|${userKey(user)}|`;
    if (entityId && !validEntity(entityId)) throw fail(400,'Invalid game ID');
    const rows = entityId ? [await feedbackViewRow(prefix+enc(entityId))].filter(Boolean) : await feedbackViewPrefix(prefix);
    return rows.map(row=>decodeFeedbackRecord(row,user)).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
}
export async function distributedSubmit(value,user) {
    if (process.env.FEEDBACK_SMOKE_READ === 'true') throw fail(503,'Feedback smoke reads are read-only');
    const topic = process.env.KAFKA_FEEDBACK_TOPIC;
    if (!hasKafka() || topic !== 'bellahe.sportfrenzy.feedback') throw fail(503,'Feedback producer not configured');
    const record = makeFeedbackRecord(value,user);
    const kafka = await kafkaClient();
    const producer = kafka.producer({allowAutoTopicCreation:false});
    try {
        await producer.connect();
        await producer.send({topic,acks:-1,messages:[{key:`${record.entityId}|${record.userKey}`,value:JSON.stringify(record)}]});
    } finally { await producer.disconnect().catch(()=>{}); }
    // Broker acknowledged, not yet persisted by Spark. Do not claim a saved review.
    return {pending:true,accepted:true,id:record.id};
}
