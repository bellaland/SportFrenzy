import { timingSafeEqual } from 'node:crypto';
import { runWithGatewayIdentity } from './auth.js';
import serverless from 'serverless-http';
import { createApp } from './app.js';
import { refreshPersistentSpeed } from './persistent-speed.js';

const {server,store} = createApp();
const wrapped = serverless(server);
let refreshed = 0;
const needSpeed = path => ['/api/live/snapshot','/api/live/games','/api/live/activity','/api/events','/api/feed','/api/overview','/api/speed/status','/api/pipeline/status','/api/replay/games'].includes(path);
export async function handler(event,context) {
    const expected = Buffer.from(process.env.ORIGIN_VERIFY_SECRET || '');
    const received = Buffer.from(event.headers?.['x-origin-verify'] || '');
    if (expected.length < 32 || received.length !== expected.length || !timingSafeEqual(received, expected)) {
        return {statusCode:403,headers:{'content-type':'application/json'},body:'{"error":"Forbidden"}'};
    }

    const path = event.rawPath || event.path || '/';
    const method = event.requestContext?.http?.method || event.httpMethod;
    if (path === '/api/stream') return {statusCode:404,headers:{'content-type':'application/json'},body:'{"error":"Use live snapshot polling"}'};
    if (method !== 'OPTIONS' && (needSpeed(path) || (path === '/api/feedback' && method === 'POST'))) {
        if (!refreshed || Date.now()-refreshed >= 60000) {
            try { await refreshPersistentSpeed(store); refreshed=Date.now(); }
            catch { return {statusCode:503,headers:{'content-type':'application/json'},body:'{"error":"Persistent data temporarily unavailable"}'}; }
        }
    }
    return runWithGatewayIdentity(event.requestContext?.authorizer?.jwt?.claims, () => wrapped(event,context));
}
