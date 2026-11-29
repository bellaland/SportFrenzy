import { useEffect, useState } from 'react';

const domain = (import.meta.env.VITE_COGNITO_DOMAIN || '').trim().replace(/\/$/, '');
const clientId = (import.meta.env.VITE_COGNITO_CLIENT_ID || '').trim();
const callback = (import.meta.env.VITE_COGNITO_REDIRECT_URI || `${location.origin}/auth/callback`).trim();
const STORE = 'sfmlb-cognito-session';
const TX = 'sfmlb-cognito-pkce';

export const isAuthConfigured = /^https:\/\/[a-z0-9.-]+$/i.test(domain) && !!clientId &&
    /^https?:\/\//.test(callback);
const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = length => encode(crypto.getRandomValues(new Uint8Array(length)));
const validSession = session => session && session.accessToken && session.expiresAt > Date.now() + 15000;

function saved() {
    try { const session = JSON.parse(sessionStorage.getItem(STORE) || 'null'); return validSession(session) ? session : null; }
    catch { return null; }
}

export async function beginCognitoLogin() {
    if (!isAuthConfigured) throw new Error('Cognito sign-in is not configured. Set client/.env values first.');
    const verifier = random(32);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    const state = random(24);
    sessionStorage.setItem(TX, JSON.stringify({ verifier, state, createdAt: Date.now() }));
    const params = new URLSearchParams({
        response_type: 'code', client_id: clientId, redirect_uri: callback,
        scope: 'openid email profile', code_challenge_method: 'S256',
        code_challenge: encode(digest), state
    });
    location.assign(`${domain}/oauth2/authorize?${params}`);
}

async function completeCallback() {
    const url = new URL(location.href);
    const error = url.searchParams.get('error');
    if (error) throw new Error(url.searchParams.get('error_description') || error);
    const code = url.searchParams.get('code');
    const actualState = url.searchParams.get('state');
    let tx;
    try { tx = JSON.parse(sessionStorage.getItem(TX) || 'null'); }
    finally { sessionStorage.removeItem(TX); }
    if (!code || !tx?.state || actualState !== tx.state || !tx.verifier ||
        Date.now() - tx.createdAt > 10 * 60 * 1000)
        throw new Error('Sign-in callback state is invalid or expired. Please try again.');
    const response = await fetch(`${domain}/oauth2/token`, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId,
            code, redirect_uri: callback, code_verifier: tx.verifier })
    });
    if (!response.ok) throw new Error(`Cognito code exchange failed (HTTP ${response.status})`);
    const tokens = await response.json();
    if (!tokens.access_token || !tokens.id_token || !Number.isFinite(Number(tokens.expires_in)))
        throw new Error('Cognito response did not include an access and ID token');
    const session = { accessToken: tokens.access_token, idToken: tokens.id_token,
        expiresAt: Date.now() + Number(tokens.expires_in) * 1000 };
    sessionStorage.setItem(STORE, JSON.stringify(session));
    return session;
}


function displayProfile(token) {
    try {
        const encoded = token.split('.')[1]
            .replace(/-/g, '+')
            .replace(/_/g, '/');

        const bytes = Uint8Array.from(
            atob(encoded),
            c => c.charCodeAt(0)
        );

        return JSON.parse(
            new TextDecoder().decode(bytes)
        );
    } catch {
        return null;
    }
}

export function useCognitoAuth() {
    const [session, setSession] = useState(saved);
    const [error, setError] = useState('');
    const [working, setWorking] = useState(location.pathname === '/auth/callback');
    useEffect(() => {
        if (location.pathname !== '/auth/callback') return;
        let active = true;
        completeCallback().then(s => {
            if (!active) return;
            setSession(s); setWorking(false);
            history.replaceState({}, '', '/account');
            window.dispatchEvent(new PopStateEvent('popstate'));
        }).catch(e => {
            if (!active) return;
            setError(e.message); setWorking(false);
            history.replaceState({}, '', '/login');
            window.dispatchEvent(new PopStateEvent('popstate'));
        });
        return () => { active = false; };
    }, []);
    function logout() {
        sessionStorage.removeItem(STORE);
        sessionStorage.removeItem(TX);
        setSession(null);
        const logoutUrl = import.meta.env.VITE_COGNITO_LOGOUT_URI || location.origin;
        if (isAuthConfigured) location.assign(`${domain}/logout?${new URLSearchParams({ client_id: clientId, logout_uri: logoutUrl })}`);
    }
    return { configured: isAuthConfigured, signedIn: Boolean(validSession(session)),
        token: validSession(session) ? session.accessToken : null,
        identity: validSession(session)
            ? displayProfile(session.idToken)
            : null,
        working, error, login: beginCognitoLogin, logout };
}
