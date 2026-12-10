/*
 * Accounts through Sign in with Google, and guest accounts. The browser gets a signed ID token from Google; this checks Google's
 * signature, the audience (our client ID) and the expiry, then keeps one account per Google user and a session
 * token for the browser. Only the Google account ID, email, name and the player's profile (names and match history)
 * are stored: no password and nothing else from Google. A guest's account has none of those: only a name such as
 * guest12345, unique among guests, and the profile, so its games count on the leaderboard.
 */
import { matchEntry, mergeProfiles } from '../../src/lib/history.js';

const GOOGLE_KEYS = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];
const MAX_PROFILE = 400_000; // characters of profile JSON kept per account
const BOARD_SIZE = 100; // players listed on the leaderboard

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

/** The leaderboard counts games online and against the computer: in local play one person plays both sides. */
export function rankStats(profile) {
  const counted = (profile.history ?? []).filter((m) => m.mode !== 'device');
  return { games: counted.length, wins: counted.filter((m) => m.won).length };
}

/** Stores a profile with the leaderboard numbers and name that come from it. */
async function saveProfile(db, id, profile) {
  const { games, wins } = rankStats(profile);
  const player = String(profile.names?.[0] ?? '').slice(0, 20) || null;
  await db.prepare('UPDATE accounts SET profile = ?, player = ?, games = ?, wins = ?, updated = ? WHERE id = ?')
    .bind(JSON.stringify(profile), player, games, wins, Date.now(), id).run();
}

/** A new guest account under a free name: guest and five digits. */
async function createGuest(db, profile) {
  for (let tries = 0; tries < 50; tries++) {
    const guest = `guest${String(Math.floor(Math.random() * 100000)).padStart(5, '0')}`;
    const id = `guest:${hex(12)}`;
    const now = Date.now();
    try {
      await db.prepare('INSERT INTO accounts (id, guest, created, updated) VALUES (?, ?, ?, ?)').bind(id, guest, now, now).run();
    } catch (e) {
      if (/UNIQUE|constraint/i.test(String(e?.message ?? e))) continue;
      throw e;
    }
    await saveProfile(db, id, profile);
    return { id, guest };
  }
  throw new Error('no free guest name');
}

const newSession = async (db, account) => {
  const token = hex(24);
  const now = Date.now();
  await db.prepare('INSERT INTO sessions (token, account, created, seen) VALUES (?, ?, ?, ?)').bind(token, account, now, now).run();
  return token;
};

/** The name the leaderboard shows: a guest's guest name, otherwise the player's own name or their Google first name. */
const boardName = (row) => row.guest || row.player || String(row.name ?? '').split(' ')[0] || 'Player';

async function sessionAccount(db, request) {
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const row = await db.prepare('SELECT a.* FROM sessions s JOIN accounts a ON a.id = s.account WHERE s.token = ?').bind(token).first();
  if (row) await db.prepare('UPDATE sessions SET seen = ? WHERE token = ?').bind(Date.now(), token).run();
  return row ? { row, token } : null;
}

const accountView = (row) => (row.guest ? { guest: row.guest } : { name: row.name, email: row.email });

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
    await saveProfile(db, account, profile);
  }
}

/** Handles /api/auth/..., /api/me/... and /api/leaderboard; returns null for any other path. */
export async function handleAccounts(request, env, parts) {
  const db = env.DB;
  const method = request.method;

  // A guest's account, made the first time this browser has something to keep.
  if (parts[1] === 'auth' && parts[2] === 'guest' && method === 'POST') {
    const body = await readJson(request);
    const profile = fitProfile(body.profile ?? {});
    const { id, guest } = await createGuest(db, profile);
    return json({ token: await newSession(db, id), account: { guest }, profile });
  }

  // Sign in: the profile on this device, and the guest account it played under, are merged into the Google account
  // (on a new account they become the account's). The guest account is then removed, so its games count only once.
  if (parts[1] === 'auth' && parts[2] === 'google' && method === 'POST') {
    if (!env.GOOGLE_CLIENT_ID) return fail(503, 'unavailable', 'Sign in is not set up.');
    const body = await readJson(request);
    const claims = await verifyGoogleToken(body.credential, env);
    if (!claims) return fail(401, 'badtoken', 'Google could not confirm this sign in.');
    const now = Date.now();
    const existing = await db.prepare('SELECT * FROM accounts WHERE id = ?').bind(claims.sub).first();
    const guestRow = body.guest
      ? await db.prepare('SELECT a.* FROM sessions s JOIN accounts a ON a.id = s.account WHERE s.token = ? AND a.guest IS NOT NULL').bind(String(body.guest)).first()
      : null;
    const profile = fitProfile(mergeProfiles(mergeProfiles(readProfile(existing), body.profile ?? {}), readProfile(guestRow)));
    const name = String(claims.name ?? '').slice(0, 80) || null;
    const email = String(claims.email ?? '').slice(0, 200) || null;
    if (existing) {
      await db.prepare('UPDATE accounts SET email = ?, name = ? WHERE id = ?').bind(email, name, claims.sub).run();
    } else {
      await db.prepare('INSERT INTO accounts (id, email, name, created, updated) VALUES (?, ?, ?, ?, ?)').bind(claims.sub, email, name, now, now).run();
    }
    await saveProfile(db, claims.sub, profile);
    if (guestRow) {
      // Online games still being played in the guest's seats now report to the Google account.
      await db.prepare('UPDATE players SET account = ? WHERE account = ?').bind(claims.sub, guestRow.id).run();
      await db.prepare('DELETE FROM sessions WHERE account = ?').bind(guestRow.id).run();
      await db.prepare('DELETE FROM accounts WHERE id = ?').bind(guestRow.id).run();
    }
    return json({ token: await newSession(db, claims.sub), account: { name, email }, profile, movedFrom: guestRow?.guest ?? null });
  }

  // The leaderboard: every account with a counted game, guests and Google accounts alike, most wins first. A player
  // outside the top of the list is sent their own place as well.
  if (parts[1] === 'leaderboard' && method === 'GET') {
    const order = 'ORDER BY wins DESC, games ASC, created ASC';
    const { results = [] } = await db.prepare(`SELECT id, guest, player, name, games, wins FROM accounts WHERE games > 0 ${order} LIMIT ${BOARD_SIZE}`).all();
    const meId = await accountOf(db, request);
    const row = (r, rank) => ({ rank, name: boardName(r), guest: !!r.guest, games: r.games, wins: r.wins, me: r.id === meId });
    const top = results.map((r, i) => row(r, i + 1));
    let me = top.find((r) => r.me) ?? null;
    if (!me && meId) {
      const mine = await db.prepare('SELECT id, guest, player, name, games, wins, created FROM accounts WHERE id = ? AND games > 0').bind(meId).first();
      if (mine) {
        const ahead = await db.prepare('SELECT COUNT(*) AS n FROM accounts WHERE games > 0 AND (wins > ? OR (wins = ? AND games < ?) OR (wins = ? AND games = ? AND created < ?))')
          .bind(mine.wins, mine.wins, mine.games, mine.wins, mine.games, mine.created).first();
        me = row(mine, (ahead?.n ?? 0) + 1);
      }
    }
    return json({ top, me });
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
      await saveProfile(db, me.row.id, profile);
      return json({ account: accountView(me.row), profile });
    }
  }
  return null;
}
