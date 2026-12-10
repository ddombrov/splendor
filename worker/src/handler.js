/*
 * The game server. It owns every game: browsers send ACTIONS, this runs the same rules engine the
 * browser uses, and only legal results are stored. Each player is sent a view with the other
 * player's hidden information removed.
 *
 * It uses only standard web APIs plus a D1-style database (prepare, bind, run, first, all), so it
 * runs on Cloudflare and in tests.
 */
import { createGame, reduce } from '../../src/engine/engine.js';
import { playOutTurn } from '../../src/engine/bot.js';
import { accountOf, handleAccounts, recordOnlineGame } from './accounts.js';

const WEEK = 7 * 24 * 60 * 60 * 1000;
const QUEUE_WAIT = 70 * 1000; // a waiting ticket older than this is dropped

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const fail = (status, reason, message) => json({ error: { reason, message } }, status);
const hex = (bytes) => [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
const newSeed = () => crypto.getRandomValues(new Uint32Array(1))[0];
const nulls = (list) => list.map(() => null);
/** A player's name as typed: trimmed, single spaces, at most 20 characters. */
const cleanName = (n) => (typeof n === 'string' ? n.replace(/\s+/g, ' ').trim().slice(0, 20) : '');
const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();
const sameGame = (a, b) => JSON.stringify({ ...a, toast: null }) === JSON.stringify({ ...b, toast: null });

/** The game as one player may see it: no opponent reserve, no deck or bag contents, no random state. */
export function viewFor(S, seat) {
  const V = JSON.parse(JSON.stringify(S));
  V.rng = 0;
  V.bag = nulls(V.bag);
  V.decks = V.decks.map(nulls);
  V.cdeck = nulls(V.cdeck);
  V.rdeck = nulls(V.rdeck);
  V.players[1 - seat].res = V.players[1 - seat].res.map((c, i) => ({ id: `hidden-${i}`, level: c.level, hidden: true }));
  if (V.pending?.type === 'peek' && V.cur !== seat) V.pending.cards = nulls(V.pending.cards);
  if (V.undo) V.undo = true; // the saved position holds hidden cards; the player only needs to know undo is possible
  return V;
}

const roomView = (row, seat) => ({
  code: row.code,
  rev: row.rev,
  exp: !!row.exp,
  source: row.source,
  S: viewFor(JSON.parse(row.state), seat),
  active: [row.active0, row.active1],
  seated: !!row.seat1,
});

const getRoom = (db, code) => db.prepare('SELECT * FROM rooms WHERE code = ?').bind(code).first();

const seatOf = (row, token) => (token && row.seat0 === token ? 0 : token && row.seat1 && row.seat1 === token ? 1 : null);

/** Makes a game under a fresh 5-digit code. */
async function createRoom(db, { exp, source, paired, names = [], options = {} }) {
  for (let tries = 0; tries < 60; tries++) {
    const code = String(Math.floor(Math.random() * 100000)).padStart(5, '0');
    const now = Date.now();
    const tokens = [hex(16), paired ? hex(16) : null];
    const game = createGame(!!exp, newSeed(), null, options);
    names.forEach((n, i) => { if (n) game.players[i].name = n; });
    try {
      await db.prepare('INSERT INTO rooms (code, exp, source, rev, state, seat0, seat1, active0, active1, created, last_move) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)')
        .bind(code, exp ? 1 : 0, source, JSON.stringify(game), tokens[0], tokens[1], now, paired ? now : 0, now, now).run();
      return { code, tokens };
    } catch (e) {
      if (!/UNIQUE|constraint/i.test(String(e?.message ?? e))) throw e;
    }
  }
  throw new Error('no free game code');
}

/** Notes who sits in a seat of an online game, and roughly where from, once per seat. */
async function recordPlayer(db, request, code, seat, name) {
  const cf = request.cf ?? {};
  await db.prepare('INSERT OR IGNORE INTO players (code, seat, name, city, region, country, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(code, seat, name || null, cf.city ?? null, cf.region ?? null, cf.country ?? null, Date.now()).run();
}

/**
 * Links the signed-in account sending a request (if any) to its seat, so the game's result reaches that account.
 * Returns true when the seat was newly linked.
 */
async function linkSeat(db, request, code, seat) {
  const account = await accountOf(db, request);
  if (!account) return false;
  await db.prepare('INSERT OR IGNORE INTO players (code, seat, at) VALUES (?, ?, ?)').bind(code, seat, Date.now()).run();
  const res = await db.prepare('UPDATE players SET account = ? WHERE code = ? AND seat = ? AND (account IS NULL OR account != ?)').bind(account, code, seat, account).run();
  return res.meta.changes === 1;
}

async function readJson(request) {
  try { return await request.json(); } catch { return {}; }
}

export async function handle(request, env) {
  const db = env.DB;
  const url = new URL(request.url);
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  if (parts[0] !== 'api') return fail(404, 'notfound', 'Not found.');
  const method = request.method;

  // ---------- accounts (Sign in with Google, guests) and the leaderboard ----------
  if (parts[1] === 'auth' || parts[1] === 'me' || parts[1] === 'leaderboard') {
    const res = await handleAccounts(request, env, parts);
    if (res) return res;
  }

  // ---------- rooms ----------
  if (parts[1] === 'rooms') {
    if (method === 'POST' && parts.length === 2) {
      const body = await readJson(request);
      const source = body.source === 'official' ? 'official' : 'random';
      const { code, tokens } = await createRoom(db, { exp: !!body.exp, source, paired: false, names: [cleanName(body.name)], options: { randomCards: !!body.randomCards, randomRoyals: !!body.randomRoyals, turnSeconds: body.turnSeconds } });
      await recordPlayer(db, request, code, 0, cleanName(body.name));
      await linkSeat(db, request, code, 0);
      return json({ code, seat: 0, token: tokens[0] });
    }

    const code = parts[2];
    if (!/^\d{5}$/.test(code || '')) return fail(404, 'notfound', 'No game has that code.');

    if (method === 'POST' && parts[3] === 'join') {
      const body = await readJson(request);
      const row = await getRoom(db, code);
      if (!row) return fail(404, 'notfound', 'No game has that code.');
      const S = JSON.parse(row.state);
      const names = S.players.map((p) => p.name);
      // A full game cannot be joined, but a player who lost their seat can take one back (see claim).
      if (row.seat1) return json({ error: { reason: 'full', message: 'That game is already full.', names } }, 409);
      const name = cleanName(body.name);
      if (!name) return fail(400, 'needname', 'Choose a name to join.');
      if (sameName(name, names[0])) return fail(409, 'taken', 'That name is taken, pick another.');
      const token = hex(16);
      const res = await db.prepare('UPDATE rooms SET seat1 = ?, active1 = ? WHERE code = ? AND seat1 IS NULL').bind(token, Date.now(), code).run();
      if (res.meta.changes !== 1) return fail(409, 'full', 'That game is already full.');
      S.players[1].name = name;
      await db.prepare('UPDATE rooms SET state = ? WHERE code = ?').bind(JSON.stringify(S), code).run();
      await recordPlayer(db, request, code, 1, name);
      await linkSeat(db, request, code, 1);
      return json({ code, seat: 1, token });
    }

    // Take over a seat in a full game. The old holder's token stops working, so it is whoever asked last.
    if (method === 'POST' && parts[3] === 'claim') {
      const body = await readJson(request);
      const row = await getRoom(db, code);
      if (!row) return fail(404, 'notfound', 'No game has that code.');
      if (!row.seat1) return fail(409, 'open', 'That game is still waiting for a second player.');
      if (body.seat !== 0 && body.seat !== 1) return fail(400, 'bad', 'Pick a player.');
      const token = hex(16);
      await db.prepare(`UPDATE rooms SET seat${body.seat} = ?, active${body.seat} = ? WHERE code = ?`).bind(token, Date.now(), code).run();
      await linkSeat(db, request, code, body.seat);
      return json({ code, seat: body.seat, token });
    }

    if (method === 'GET' && parts.length === 3) {
      const row = await getRoom(db, code);
      if (!row) return fail(404, 'notfound', 'That game no longer exists.');
      const seat = seatOf(row, url.searchParams.get('token'));
      if (seat == null) return fail(403, 'forbidden', 'You are not in that game.');
      await db.prepare(`UPDATE rooms SET active${seat} = ? WHERE code = ?`).bind(Date.now(), code).run();
      // A player who signs in during a game (or after it ended) still gets its result.
      if (await linkSeat(db, request, code, seat)) {
        const state = JSON.parse(row.state);
        if (state.over) await recordOnlineGame(db, code, state);
      }
      return json(roomView({ ...row, [`active${seat}`]: Date.now() }, seat));
    }

    if (method === 'POST' && parts[3] === 'action') {
      const body = await readJson(request);
      const row = await getRoom(db, code);
      if (!row) return fail(404, 'notfound', 'That game no longer exists.');
      const seat = seatOf(row, body.token);
      if (seat == null) return fail(403, 'forbidden', 'You are not in that game.');
      const S = JSON.parse(row.state);
      const action = body.action;
      const stale = () => json({ ok: false, reason: 'stale', ...roomView(row, seat) });

      if (typeof action?.type !== 'string' || action.type === 'new') return fail(400, 'bad', 'That is not an action.');
      if (body.baseRev !== row.rev) return stale();
      if (S.over) return json({ ok: false, reason: 'over', ...roomView(row, seat) });

      const mine = S.awaitingFirst ? seat === 0 && action.type === 'chooseFirst' : S.cur === seat;
      const resign = action.type === 'resign';
      const view = action.type === 'view'; // the shared look can be changed by either player at any time
      const rename = action.type === 'rename'; // and each player may rename themselves at any time
      // Speed mode: once a turn's time is up (checked here, with a little slack), either player may have it played out.
      const timeout = action.type === 'timeout';
      if (timeout && (!S.turnSeconds || S.awaitingFirst || Date.now() < (S.turnAt ?? row.last_move) + S.turnSeconds * 1000 - 3000)) {
        return json({ ok: false, reason: 'early', ...roomView(row, seat) });
      }
      if (!mine && !resign && !view && !timeout && !rename) return json({ ok: false, reason: 'not-your-turn', ...roomView(row, seat) });
      const safe = resign ? { type: 'resign', player: seat } : view ? { type: 'view', look: action.look, counters: action.counters } : timeout ? { type: 'timeout' }
        : rename ? { type: 'rename', player: seat, name: cleanName(action.name) } : action;

      let next;
      try { next = timeout ? playOutTurn(S) : reduce(S, safe); } catch { return json({ ok: false, reason: 'illegal', ...roomView(row, seat) }); }
      // The server keeps when each turn started, so the time limit is the same for both players.
      if (next.turn !== S.turn || (S.awaitingFirst && !next.awaitingFirst)) next.turnAt = Date.now();
      // The engine answers a refused move with a copy that only carries a message, so compare the games
      // without the message: if nothing else changed, the move was not allowed.
      if (sameGame(S, next)) return json({ ok: false, reason: 'illegal', message: next.toast || undefined, ...roomView(row, seat) });

      const now = Date.now();
      const res = await db.prepare(`UPDATE rooms SET state = ?, rev = rev + 1, last_move = ?, active${seat} = ? WHERE code = ? AND rev = ?`)
        .bind(JSON.stringify(next), now, now, code, row.rev).run();
      if (res.meta.changes !== 1) return stale();
      await db.prepare('INSERT INTO moves (room, rev, seat, action, at) VALUES (?, ?, ?, ?, ?)').bind(code, row.rev + 1, seat, JSON.stringify(safe), now).run();
      await linkSeat(db, request, code, seat);
      // The game just ended: its result goes into each signed-in player's history on the server.
      if (!S.over && next.over) await recordOnlineGame(db, code, next);
      return json({ ok: true, ...roomView({ ...row, state: JSON.stringify(next), rev: row.rev + 1, [`active${seat}`]: now }, seat) });
    }

    if (method === 'DELETE' && parts.length === 3) {
      const body = await readJson(request);
      const row = await getRoom(db, code);
      if (!row) return json({ ok: true });
      if (seatOf(row, body.token) !== 0) return fail(403, 'forbidden', 'Only the host can cancel a game.');
      if (row.seat1) return fail(409, 'started', 'Someone has already joined.');
      await db.prepare('DELETE FROM rooms WHERE code = ?').bind(code).run();
      return json({ ok: true });
    }
  }

  // ---------- crash reports from the game screen, kept in the Worker's log ----------
  if (parts[1] === 'report' && method === 'POST') {
    const { details } = await readJson(request);
    console.error('client crash', String(details ?? '').slice(0, 200_000));
    return json({ ok: true });
  }

  // ---------- quick match ----------
  if (parts[1] === 'quick') {
    if (method === 'POST' && parts.length === 2) {
      const now = Date.now();
      await db.prepare('DELETE FROM queue WHERE code IS NULL AND at < ?').bind(now - QUEUE_WAIT).run();
      await db.prepare('DELETE FROM queue WHERE code IS NOT NULL AND at < ?').bind(now - 10 * 60 * 1000).run();
      const ticket = hex(8);
      const body = await readJson(request);
      const name = cleanName(body.name);
      // Players are only paired with someone who wants the same game: with or without the Counterfeiters expansion.
      const exp = body.exp ? 1 : 0;
      const waiting = await db.prepare('SELECT ticket, name FROM queue WHERE code IS NULL AND exp = ? ORDER BY at LIMIT 1').bind(exp).first();
      // claim the waiting ticket so two newcomers cannot both pair with it
      const claimed = waiting && (await db.prepare("UPDATE queue SET code = 'pending' WHERE ticket = ? AND code IS NULL").bind(waiting.ticket).run()).meta.changes === 1;
      if (claimed) {
        const { code, tokens } = await createRoom(db, { exp: !!exp, source: 'random', paired: true, names: [waiting.name || '', name && waiting.name && sameName(name, waiting.name) ? `${name} (2)` : name] });
        await db.prepare('UPDATE queue SET code = ?, seat = 0, token = ? WHERE ticket = ?').bind(code, tokens[0], waiting.ticket).run();
        await db.prepare('INSERT INTO queue (ticket, at, code, seat, token, exp) VALUES (?, ?, ?, 1, ?, ?)').bind(ticket, now, code, tokens[1], exp).run();
      } else {
        await db.prepare('INSERT INTO queue (ticket, at, name, exp) VALUES (?, ?, ?, ?)').bind(ticket, now, name, exp).run();
      }
      return json({ ticket });
    }
    const ticket = parts[2];
    if (method === 'GET' && ticket) {
      const row = await db.prepare('SELECT * FROM queue WHERE ticket = ?').bind(ticket).first();
      if (!row) return json({ gone: true });
      if (!row.code || row.code === 'pending') {
        // Checking keeps the ticket fresh, so a player who keeps waiting is never dropped from the queue.
        await db.prepare('UPDATE queue SET at = ? WHERE ticket = ? AND code IS NULL').bind(Date.now(), ticket).run();
        return json({ waiting: true });
      }
      await db.prepare('DELETE FROM queue WHERE ticket = ?').bind(ticket).run();
      // Each quick match player is noted when they learn their game, from their own connection.
      const room = await getRoom(db, row.code);
      const named = room ? JSON.parse(room.state).players[row.seat]?.name : null;
      await recordPlayer(db, request, row.code, row.seat, named);
      await linkSeat(db, request, row.code, row.seat);
      return json({ code: row.code, seat: row.seat, token: row.token });
    }
    if (method === 'DELETE' && ticket) {
      await db.prepare('DELETE FROM queue WHERE ticket = ? AND code IS NULL').bind(ticket).run();
      return json({ ok: true });
    }
  }

  return fail(404, 'notfound', 'Not found.');
}

/** The weekly job: delete games with no action for seven days, and old quick match tickets. */
export async function cleanup(env, now = Date.now()) {
  const db = env.DB;
  const cutoff = now - WEEK;
  await db.prepare('DELETE FROM moves WHERE room IN (SELECT code FROM rooms WHERE last_move < ?)').bind(cutoff).run();
  const rooms = await db.prepare('DELETE FROM rooms WHERE last_move < ?').bind(cutoff).run();
  const queue = await db.prepare('DELETE FROM queue WHERE at < ?').bind(now - 10 * 60 * 1000).run();
  return { rooms: rooms.meta.changes, tickets: queue.meta.changes };
}
