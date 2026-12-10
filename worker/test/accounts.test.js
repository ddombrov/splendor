import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../src/handler.js';

let sqliteAvailable = true;
let createDb;
try { ({ createDb } = await import('./d1shim.js')); } catch { sqliteAvailable = false; }

const CLIENT = 'test-client.apps.googleusercontent.com';
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const enc = (obj) => b64url(new TextEncoder().encode(JSON.stringify(obj)));

/** Stands in for Google: a key pair whose public half the server is given, and ID tokens signed with it. */
let keys;
let publicJwk;
beforeAll(async () => {
  keys = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  publicJwk = { ...(await crypto.subtle.exportKey('jwk', keys.publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
});
const idToken = async (claims, signer = keys.privateKey) => {
  const head = enc({ alg: 'RS256', kid: 'test-key', typ: 'JWT' });
  const body = enc({ iss: 'https://accounts.google.com', aud: CLIENT, exp: Math.floor(Date.now() / 1000) + 600, ...claims });
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signer, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(sig)}`;
};

describe.skipIf(!sqliteAvailable)('accounts', () => {
  let env;
  const api = async (method, path, body, token) => {
    const headers = { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) };
    const res = await handle(new Request(`http://test${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }), env);
    return { status: res.status, body: await res.json() };
  };
  beforeEach(() => { env = { DB: createDb(), GOOGLE_CLIENT_ID: CLIENT, GOOGLE_TEST_KEYS: [publicJwk] }; });

  const match = (id, at, won) => ({ id, at, won, mode: 'ai', opponent: 'Computer'});

  it('signs in with a valid Google token and moves the guest profile into the new account', async () => {
    const guest = { names: ['Daniel', 'Maaike'], history: [match('a', 1, true)] };
    const res = await api('POST', '/api/auth/google', { credential: await idToken({ sub: 'g1', email: 'd@example.com', name: 'Daniel D' }), profile: guest });
    expect(res.status).toBe(200);
    expect(res.body.account).toEqual({ name: 'Daniel D', email: 'd@example.com' });
    expect(res.body.profile.history.map((m) => m.id)).toEqual(['a']);
    const me = await api('GET', '/api/me', null, res.body.token);
    expect(me.body.profile.names).toEqual(['Daniel', 'Maaike']);
  });

  it('refuses a token that is badly signed, for another app, or expired', async () => {
    const other = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
    for (const credential of [
      await idToken({ sub: 'g1' }, other.privateKey),
      await idToken({ sub: 'g1', aud: 'someone-else' }),
      await idToken({ sub: 'g1', exp: Math.floor(Date.now() / 1000) - 10 }),
      'not.a.token',
    ]) {
      expect((await api('POST', '/api/auth/google', { credential })).status).toBe(401);
    }
  });

  it('keeps every match from each device, and the latest device names, when signing in again and syncing', async () => {
    const first = await api('POST', '/api/auth/google', { credential: await idToken({ sub: 'g2' }), profile: { names: ['Dan', ''], history: [match('a', 1, true)] } });
    const second = await api('POST', '/api/auth/google', { credential: await idToken({ sub: 'g2' }), profile: { names: ['Other', 'Maaike'], history: [match('b', 2, false)] } });
    expect(second.body.profile.history.map((m) => m.id)).toEqual(['b', 'a']);
    expect(second.body.profile.names).toEqual(['Dan', 'Maaike']); // the account keeps its own names, gaps filled from the device
    const synced = await api('PUT', '/api/me/profile', { profile: { names: ['Daniel', 'Maaike'], history: [match('c', 3, true)] } }, first.body.token);
    expect(synced.body.profile.history.map((m) => m.id)).toEqual(['c', 'b', 'a']);
    expect(synced.body.profile.names[0]).toBe('Daniel');
  });

  it('puts a finished online game into both signed-in players’ accounts, without the browser', async () => {
    const a = (await api('POST', '/api/auth/google', { credential: await idToken({ sub: 'host' }) })).body.token;
    const b = (await api('POST', '/api/auth/google', { credential: await idToken({ sub: 'guest' }) })).body.token;
    const room = (await api('POST', '/api/rooms', { name: 'Daniel' }, a)).body;
    const guest = (await api('POST', `/api/rooms/${room.code}/join`, { name: 'Maaike' }, b)).body;
    await api('POST', `/api/rooms/${room.code}/action`, { token: room.token, baseRev: 0, action: { type: 'chooseFirst', player: 0 } }, a);
    await api('POST', `/api/rooms/${room.code}/action`, { token: room.token, baseRev: 1, action: { type: 'resign' } }, a);
    const host = (await api('GET', '/api/me', null, a)).body.profile.history;
    const other = (await api('GET', '/api/me', null, b)).body.profile.history;
    expect(host).toMatchObject([{ mode: 'online', opponent: 'Maaike', won: false }]);
    expect(other).toMatchObject([{ mode: 'online', opponent: 'Daniel', won: true }]);
    expect(guest.seat).toBe(1);
  });

  it('gives a game’s result to a player who signs in only after it ended', async () => {
    const room = (await api('POST', '/api/rooms', { name: 'Daniel' })).body;
    const guest = (await api('POST', `/api/rooms/${room.code}/join`, { name: 'Maaike' })).body;
    await api('POST', `/api/rooms/${room.code}/action`, { token: room.token, baseRev: 0, action: { type: 'chooseFirst', player: 0 } });
    await api('POST', `/api/rooms/${room.code}/action`, { token: room.token, baseRev: 1, action: { type: 'resign' } });
    const b = (await api('POST', '/api/auth/google', { credential: await idToken({ sub: 'late' }) })).body.token;
    await api('GET', `/api/rooms/${room.code}?token=${guest.token}`, null, b);
    expect((await api('GET', '/api/me', null, b)).body.profile.history).toMatchObject([{ won: true }]);
  });

  it('signs out, after which the session no longer works', async () => {
    const { body } = await api('POST', '/api/auth/google', { credential: await idToken({ sub: 'g3' }) });
    expect((await api('POST', '/api/auth/logout', {}, body.token)).status).toBe(200);
    expect((await api('GET', '/api/me', null, body.token)).status).toBe(401);
  });

  it('gives each guest its own guest name and counts its games on the leaderboard', async () => {
    const a = await api('POST', '/api/auth/guest', { profile: { names: ['Dan', ''], history: [match('a', 1, true), match('b', 2, false)] } });
    const b = await api('POST', '/api/auth/guest', { profile: {} });
    expect(a.body.account.guest).toMatch(/^guest\d{5}$/);
    expect(b.body.account.guest).not.toBe(a.body.account.guest);
    const board = (await api('GET', '/api/leaderboard', null, a.body.token)).body;
    // A guest with no games is not listed; a guest is shown by their guest name, not the name they play under.
    expect(board.top).toEqual([{ rank: 1, name: a.body.account.guest, guest: true, me: true, people: { games: 0, wins: 0 }, ai: { games: 2, wins: 1 } }]);
  });

  it('ranks by wins against the computer or against people, either way round, and leaves out local play', async () => {
    const local = { ...match('l1', 5, true), mode: 'device' };
    const online = (id, won) => ({ ...match(id, 6, won), mode: 'online' });
    await api('POST', '/api/auth/google', { credential: await idToken({ sub: 'p1', name: 'Ann Lee' }), profile: { history: [match('a', 1, true), match('b', 2, false), online('o1', true), online('o2', true)] } });
    await api('POST', '/api/auth/google', { credential: await idToken({ sub: 'p2', name: 'Bo Ray' }), profile: { names: ['Bobo', ''], history: [match('c', 3, true), local] } });
    await api('POST', '/api/auth/guest', { profile: { history: [match('d', 4, false), local, online('o3', true)] } });
    const board = async (q) => (await api('GET', `/api/leaderboard${q}`)).body.top.map((r) => [r.rank, r.name.replace(/\d+/, ''), r.ai.wins, r.ai.games, r.people.wins]);
    expect(await board('?sort=ai')).toEqual([[1, 'Bobo', 1, 1, 0], [2, 'Ann', 1, 2, 2], [3, 'guest', 0, 1, 1]]);
    expect(await board('?sort=ai&dir=asc')).toEqual([[3, 'guest', 0, 1, 1], [2, 'Ann', 1, 2, 2], [1, 'Bobo', 1, 1, 0]]);
    expect(await board('')).toEqual([[1, 'Ann', 1, 2, 2], [2, 'guest', 0, 1, 1], [3, 'Bobo', 1, 1, 0]]);
  });

  it('moves a guest’s games into the Google account on sign in, and takes the guest off the leaderboard', async () => {
    const g = (await api('POST', '/api/auth/guest', { profile: { history: [match('a', 1, true)] } })).body;
    const res = await api('POST', '/api/auth/google', { credential: await idToken({ sub: 'g9', name: 'Dee' }), profile: {}, guest: g.token });
    expect(res.body.movedFrom).toBe(g.account.guest);
    expect(res.body.profile.history.map((m) => m.id)).toEqual(['a']);
    expect((await api('GET', '/api/me', null, g.token)).status).toBe(401);
    expect((await api('GET', '/api/leaderboard?sort=ai', null, res.body.token)).body.top).toEqual([{ rank: 1, name: 'Dee', guest: false, me: true, people: { games: 0, wins: 0 }, ai: { games: 1, wins: 1 } }]);
  });

  it('shows a player outside the top of the list their own place', async () => {
    for (let i = 0; i < 101; i++) await api('POST', '/api/auth/guest', { profile: { history: [match(`w${i}`, i, true)] } });
    const me = (await api('POST', '/api/auth/guest', { profile: { history: [match('x', 1, false)] } })).body;
    const board = (await api('GET', '/api/leaderboard?sort=ai', null, me.token)).body;
    expect(board.top).toHaveLength(100);
    expect(board.me).toMatchObject({ rank: 102, me: true, ai: { games: 1, wins: 0 } });
  });
});
