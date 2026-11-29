import { AsyncLocalStorage } from 'node:async_hooks';
import { createPublicKey, verify as cryptoVerify } from 'node:crypto';

let keyCache = { url: '', expireAt: 0, keys: [] };
const b64url = value => Buffer.from(value, 'base64url');
const fail = (code, message) => Object.assign(new Error(message), { status: code });

export function authConfiguration(env = process.env) {
    const region = env.AWS_REGION || '';
    const pool = env.COGNITO_USER_POOL_ID || '';
    const clientId = env.COGNITO_CLIENT_ID || '';
    const enabled = /^[a-z]{2}(?:-[a-z]+)+-\d$/.test(region) &&
        new RegExp(`^${region}_[A-Za-z0-9]+$`).test(pool) &&
        /^[A-Za-z0-9]+$/.test(clientId);
    return { enabled, region, pool, clientId };
}

async function jwksFor(issuer) {
    const url = `${issuer}/.well-known/jwks.json`;
    if (keyCache.url === url && Date.now() < keyCache.expireAt) return keyCache.keys;
    const response = await fetch(url, { signal: AbortSignal.timeout(7000), redirect: 'error' });
    if (!response.ok) throw fail(503, `Could not load Cognito signing keys (HTTP ${response.status})`);
    const json = await response.json();
    if (!Array.isArray(json.keys)) throw fail(503, 'Invalid Cognito signing key response');
    keyCache = { url, keys: json.keys, expireAt: Date.now() + 10 * 60 * 1000 };
    return keyCache.keys;
}

export async function verifyAccessToken(token, env = process.env) {
    const cfg = authConfiguration(env);
    if (!cfg.enabled) throw fail(503, 'Sign-in has not been configured on the backend');
    if (!token || token.length > 15000) throw fail(401, 'Missing access token');
    const parts = token.split('.');
    if (parts.length !== 3) throw fail(401, 'Invalid access token');
    let header; let payload;
    try {
        header = JSON.parse(b64url(parts[0]).toString('utf8'));
        payload = JSON.parse(b64url(parts[1]).toString('utf8'));
    } catch { throw fail(401, 'Malformed access token'); }
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !/^[A-Za-z0-9_+/=-]{1,128}$/.test(header.kid))
        throw fail(401, 'Unsupported token signing key');
    const issuer = `https://cognito-idp.${cfg.region}.amazonaws.com/${cfg.pool}`;
    if (payload.iss !== issuer || payload.token_use !== 'access' || payload.client_id !== cfg.clientId ||
        !payload.sub || typeof payload.sub !== 'string' ||
        (payload.aud && payload.aud !== cfg.clientId))
        throw fail(401, 'Access token claims do not match this application');
    const now = Math.floor(Date.now() / 1000);
    if (!Number.isInteger(payload.exp) || payload.exp <= now ||
        (payload.nbf != null && (!Number.isInteger(payload.nbf) || payload.nbf > now + 30)) ||
        (payload.iat != null && (!Number.isInteger(payload.iat) || payload.iat > now + 30)))
        throw fail(401, 'Access token is expired or not yet valid');
    const keys = await jwksFor(issuer);
    const jwk = keys.find(k => k.kid === header.kid && k.kty === 'RSA' && k.use === 'sig' && (!k.alg || k.alg === 'RS256'));
    if (!jwk) throw fail(401, 'Unrecognized token signing key');
    let valid = false;
    try {
        const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
        valid = cryptoVerify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), publicKey, b64url(parts[2]));
    } catch { throw fail(401, 'Could not verify token signature'); }
    if (!valid) throw fail(401, 'Invalid token signature');
    return { sub: payload.sub, scope: payload.scope || '', username: payload.username || 'Fan', exp: payload.exp };
}

const gatewayIdentity = new AsyncLocalStorage();
export function runWithGatewayIdentity(claims, callback) {
    return gatewayIdentity.run(claims || null, callback);
}
export async function requireUser(req, env = process.env) {
    if (env.TRUST_GATEWAY_IDENTITY === 'true') {
        const c = gatewayIdentity.getStore();
        const cfg = authConfiguration(env);
        if (!cfg.enabled || !c || c.token_use !== 'access' ||
            c.iss !== `https://cognito-idp.${cfg.region}.amazonaws.com/${cfg.pool}` ||
            c.client_id !== cfg.clientId || !c.sub || Number(c.exp) <= Date.now()/1000 ||
            !Number.isFinite(Number(c.exp))) throw fail(401, 'Sign in to continue');
        return { sub: c.sub, scope: c.scope || '', username: c.username || 'Fan', exp: Number(c.exp) };
    }
    const bearer = req.headers.authorization;
    if (!bearer || !/^Bearer\s+[^\s]+$/i.test(bearer)) throw fail(401, 'Sign in to continue');
    return verifyAccessToken(bearer.replace(/^Bearer\s+/i, ''), env);
}

