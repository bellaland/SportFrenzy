import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { authConfiguration, verifyAccessToken } from '../src/auth.js';
import { createApp } from '../src/app.js';

const env = { AWS_REGION: 'us-east-2', COGNITO_USER_POOL_ID: 'us-east-2_example123', COGNITO_CLIENT_ID: 'testclient9876' };
const issuer = `https://cognito-idp.${env.AWS_REGION}.amazonaws.com/${env.COGNITO_USER_POOL_ID}`;
const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url');

test('auth is opt-in and requires a valid Cognito configuration', () => {
    assert.equal(authConfiguration({}).enabled, false);
    assert.equal(authConfiguration(env).enabled, true);
    assert.equal(authConfiguration({ ...env, COGNITO_USER_POOL_ID: 'arbitrary' }).enabled, false);
});

test('Cognito access JWT verifies signature, audience/client and expiry', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: 'jwk' }), use: 'sig', kid: 'test+key/example=', alg: 'RS256' };
    const previousFetch = globalThis.fetch;
    globalThis.fetch = async url => {
        assert.equal(String(url), `${issuer}/.well-known/jwks.json`);
        return { ok: true, json: async () => ({ keys: [jwk] }) };
    };
    function makeToken(payload, overrides = {}) {
        const msg = `${encode({ alg: 'RS256', kid: 'test+key/example=', typ: 'JWT', ...overrides })}.${encode(payload)}`;
        return `${msg}.${sign('RSA-SHA256', Buffer.from(msg), privateKey).toString('base64url')}`;
    }
    const claims = { iss: issuer, token_use: 'access', client_id: env.COGNITO_CLIENT_ID, sub: 'real-user',
        exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000) - 30 };
    try {
        const token = makeToken(claims);
        assert.equal((await verifyAccessToken(token, env)).sub, 'real-user');
        await assert.rejects(() => verifyAccessToken(makeToken({ ...claims, client_id: 'other-client' }), env), /claims do not match/);
        await assert.rejects(() => verifyAccessToken(makeToken({ ...claims, exp: 1000 }), env), /expired/);
        await assert.rejects(() => verifyAccessToken(makeToken(claims, { alg: 'none' }), env), /Unsupported token/);
        await assert.rejects(() => verifyAccessToken(`${token.slice(0,-6)}abcdef`, env), /Invalid token signature/);
    } finally { globalThis.fetch = previousFetch; }
});

test('anonymous guests can read health, but cannot submit fan feedback', async () => {
    const { server } = createApp();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const host = `http://127.0.0.1:${server.address().port}`;
    try {
        assert.equal((await (await fetch(`${host}/api/health`)).json()).status, 'ok');
        const feedback = await fetch(`${host}/api/feedback`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ entityId: 'demo:game', rating: 5, comment: 'Great' })
        });
        assert.equal(feedback.status, 401);
        const me = await fetch(`${host}/api/auth/me`);
        assert.equal(me.status, 401);
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
});

test('signed-in fan can write loopback feedback; caller cannot spoof account identity', async () => {
    const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { createUpdate } = await import('../src/contract.js');
    const { FeedStore } = await import('../src/store.js');
    const tmp = mkdtempSync(join(tmpdir(), 'sportfrenzy-auth-test-'));
    const authEnv = { ...env, COGNITO_USER_POOL_ID: 'us-east-2_other456',
        ENABLE_LOCAL_FEEDBACK: 'true', FEEDBACK_FILE: join(tmp, 'feedback.ndjson') };
    const baseIssuer = `https://cognito-idp.${authEnv.AWS_REGION}.amazonaws.com/${authEnv.COGNITO_USER_POOL_ID}`;
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'feedback+key/example=', use: 'sig', alg: 'RS256' };
    const msg = `${encode({alg:'RS256', kid:'feedback+key/example='})}.${encode({
        iss: baseIssuer, token_use: 'access', client_id: authEnv.COGNITO_CLIENT_ID,
        sub: 'verified-fan-id', exp: Math.floor(Date.now() / 1000) + 3600
    })}`;
    const token = `${msg}.${sign('RSA-SHA256', Buffer.from(msg), privateKey).toString('base64url')}`;
    const backup = Object.fromEntries(Object.keys(authEnv).map(k => [k, process.env[k]]));
    const originalFetch = globalThis.fetch;
    Object.assign(process.env, authEnv);
    globalThis.fetch = async (url, opts) => String(url) === `${baseIssuer}/.well-known/jwks.json`
        ? { ok: true, json: async () => ({keys:[jwk]}) }
        : originalFetch(url, opts);
    const store = new FeedStore();
    store.ingest(createUpdate({
        kind: 'score',
        source: 'sportstats',
        entityId: 'demo:test',
        isReplay: false,
        data: {
            homeTeam: 'Home',
            awayTeam: 'Away',
            homeScore: 1,
            awayScore: 0,
            status: 'finished',
            statusText: 'Finished',
            completed: true
        }
    }));
    const { server } = createApp({store});
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
        const host = `http://127.0.0.1:${server.address().port}`;
        const response = await fetch(`${host}/api/feedback`, { method:'POST',
            headers: { 'Content-Type':'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ entityId:'demo:test', rating:5, comment:'Go team!',
                sessionId:'client-impersonation', userKey:'attacker-chosen-id' }) });
        assert.equal(response.status, 201, await response.text().catch(() => ''));
        const saved = JSON.parse(readFileSync(authEnv.FEEDBACK_FILE, 'utf8').trim());
        assert.equal(saved.entityId, 'demo:test');
        assert.match(saved.userKey, /^[0-9a-f]{64}$/);
        assert.notEqual(saved.userKey, 'attacker-chosen-id');
        assert.equal(Object.hasOwn(saved, 'sessionId'), false);

        // Guests cannot retrieve personal reviews.
        const anonymous = await fetch(
            `${host}/api/feedback/me`
        );

        assert.equal(anonymous.status, 401);

        // Authenticated users can retrieve
        // their own submitted review.
        const personal = await fetch(
            `${host}/api/feedback/me`,
            {
                headers: {
                    Authorization: `Bearer ${token}`
                }
            }
        );

        assert.equal(personal.status, 200);

        const reviews = await personal.json();

        assert.equal(reviews.data.length, 1);
        assert.equal(reviews.data[0].rating, 5);
        assert.equal(reviews.data[0].comment, 'Go team!');
        assert.equal(reviews.data[0].entityId, 'demo:test');

        assert.equal(
            Object.hasOwn(reviews.data[0], 'userKey'),
            false
        );

        // Upcoming events must not accept reviews.
        store.ingest(createUpdate({
            kind: 'event',
            source: 'ticketmaster',
            entityId: 'demo:upcoming',
            data: {
                eventId: 'demo:upcoming',
                name: 'Away vs Home',
                status: 'scheduled'
            }
        }));

        const future = await fetch(
            `${host}/api/feedback`,
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`
                },
                body: JSON.stringify({
                    entityId: 'demo:upcoming',
                    rating: 5,
                    comment: 'Not played yet'
                })
            }
        );

        assert.equal(future.status, 404);

    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        globalThis.fetch = originalFetch;
        for (const [k, v] of Object.entries(backup)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
        rmSync(tmp, {recursive:true,force:true});
    }
});
