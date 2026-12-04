/*
 * Accounts through Sign in with Google. The browser gets a signed ID token from Google; this checks Google's
 * signature, the audience (our client ID) and the expiry, then keeps one account per Google user and a session
 * token for the browser. Only the Google account ID, email, name and the player's profile (names and match history)
 * are stored: no password and nothing else from Google.
 */
import { matchEntry, mergeProfiles } from '../../src/lib/history.js';

const GOOGLE_KEYS = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];
const MAX_PROFILE = 400_000; // characters of profile JSON kept per account

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const fail = (status, reason, message) => json({ error: { reason, message } }, status);
const hex = (bytes) => [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
const b64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), (c) => c.charCodeAt(0));
const readJson = async (request) => { try { return await request.json(); } catch { return {}; } };

let cachedKeys = null; // Google's signing keys, kept for an hour
async function googleKeys(env) {
  if (env.GOOGLE_TEST_KEYS) return env.GOOGLE_TEST_KEYS; // tests sign their own tokens
  if (cachedKeys && cachedKeys.until > Date.now()) return cachedKeys.keys;
  const res = await fetch(GOOGLE_KEYS);
  const { keys } = await res.json();
  cachedKeys = { keys, until: Date.now() + 60 * 60 * 1000 };
  return keys;
}

/** The checked contents of a Google ID token, or null if it is not a valid token for this game. */
export async function verifyGoogleToken(token, env) {
  const [h, p, sig] = String(token ?? '').split('.');
  if (!h || !p || !sig) return null;
  let header, claims;
  try {
    header = JSON.parse(new TextDecoder().decode(b64url(h)));
    claims = JSON.parse(new TextDecoder().decode(b64url(p)));
  } catch { return null; }
  if (header.alg !== 'RS256') return null;
  const jwk = (await googleKeys(env)).find((k) => k.kid === header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64url(sig), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) return null;
  const now = Date.now() / 1000;
  if (!ISSUERS.includes(claims.iss) || claims.aud !== env.GOOGLE_CLIENT_ID || !(claims.exp > now) || !claims.sub) return null;
  return claims;
}

const readProfile = (row) => { try { return JSON.parse(row?.profile || '{}'); } catch { return {}; } };
const fitProfile = (profile) => {
  const p = mergeProfiles(profile, {});
  while (JSON.stringify(p).length > MAX_PROFILE && p.history.length) p.history.pop();
  return p;
};

async function sessionAccount(db, request) {
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const row = await db.prepare('SELECT a.* FROM sessions s JOIN accounts a ON a.id = s.account WHERE s.token = ?').bind(token).first();
  if (row) await db.prepare('UPDATE sessions SET seen = ? WHERE token = ?').bind(Date.now(), token).run();
  return row ? { row, token } : null;
}

const accountView = (row) => ({ name: row.name, email: row.email });

/** The account a request was sent from (its Bearer session token), or null for a guest. */
export async function accountOf(db, request) {
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const row = await db.prepare('SELECT account FROM sessions WHERE token = ?').bind(token).first();
  return row?.account ?? null;
}

/**
 * When an online game ends, it goes into the match history of every signed-in player who sat in it, whatever
 * happens to their browser. The entry is the one their own screen would record, so it is never counted twice.
 */
export async function recordOnlineGame(db, code, S) {
  const { results = [] } = await db.prepare('SELECT seat, account FROM players WHERE code = ? AND account IS NOT NULL').bind(code).all();
  for (const { seat, account } of results) {
    const row = await db.prepare('SELECT profile FROM accounts WHERE id = ?').bind(account).first();
    if (!row) continue;
    const profile = fitProfile(mergeProfiles(readProfile(row), { history: [matchEntry(S, { mode: 'online', code }, seat)] }));
    await db.prepare('UPDATE accounts SET profile = ?, updated = ? WHERE id = ?').bind(JSON.stringify(profile), Date.now(), account).run();
  }
}

/** Handles /api/auth/... and /api/me/...; returns null for any other path. */
export async function handleAccounts(request, env, parts) {
  const db = env.DB;
  const method = request.method;

  // Sign in: the guest's profile on this device is merged into the account; on a new account it becomes the account's.
  if (parts[1] === 'auth' && parts[2] === 'google' && method === 'POST') {
    if (!env.GOOGLE_CLIENT_ID) return fail(503, 'unavailable', 'Sign in is not set up.');
    const body = await readJson(request);
    const claims = await verifyGoogleToken(body.credential, env);
    if (!claims) return fail(401, 'badtoken', 'Google could not confirm this sign in.');
    const now = Date.now();
    const existing = await db.prepare('SELECT * FROM accounts WHERE id = ?').bind(claims.sub).first();
    const profile = fitProfile(mergeProfiles(readProfile(existing), body.profile ?? {}));
    const name = String(claims.name ?? '').slice(0, 80) || null;
    const email = String(claims.email ?? '').slice(0, 200) || null;
    if (existing) {
      await db.prepare('UPDATE accounts SET email = ?, name = ?, profile = ?, updated = ? WHERE id = ?').bind(email, name, JSON.stringify(profile), now, claims.sub).run();
    } else {
      await db.prepare('INSERT INTO accounts (id, email, name, profile, created, updated) VALUES (?, ?, ?, ?, ?, ?)').bind(claims.sub, email, name, JSON.stringify(profile), now, now).run();
    }
    const token = hex(24);
    await db.prepare('INSERT INTO sessions (token, account, created, seen) VALUES (?, ?, ?, ?)').bind(token, claims.sub, now, now).run();
    return json({ token, account: { name, email }, profile });
  }

  if (parts[1] === 'auth' && parts[2] === 'logout' && method === 'POST') {
    const me = await sessionAccount(db, request);
    if (me) await db.prepare('DELETE FROM sessions WHERE token = ?').bind(me.token).run();
    return json({ ok: true });
  }

  if (parts[1] === 'me') {
    const me = await sessionAccount(db, request);
    if (!me) return fail(401, 'signedout', 'Not signed in.');
    if (method === 'GET' && parts.length === 2) return json({ account: accountView(me.row), profile: readProfile(me.row) });
    // Keeping devices in step: this device's names win, and matches from both are kept.
    if (method === 'PUT' && parts[2] === 'profile') {
      const body = await readJson(request);
      const profile = fitProfile(mergeProfiles(body.profile ?? {}, readProfile(me.row)));
      await db.prepare('UPDATE accounts SET profile = ?, updated = ? WHERE id = ?').bind(JSON.stringify(profile), Date.now(), me.row.id).run();
      return json({ account: accountView(me.row), profile });
    }
  }
  return null;
}
