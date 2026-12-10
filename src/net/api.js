/*
 * The browser's connection to the game server (the Worker in /worker). Every function returns plain
 * data and throws an Error with a `reason` when the server refuses. A tab remembers its seat in each
 * game in sessionStorage, so two tabs of one browser can be two different players.
 */
const SEAT = (code) => `sd:seat:${code}`;
// The latest online game is also kept across visits, so a player who left it by accident can rejoin from the home page.
const LAST = 'sd:last-online';
const readLast = () => { try { return JSON.parse(localStorage.getItem(LAST)); } catch { return null; } };
const forgetLast = (code) => { try { if (readLast()?.code === code) localStorage.removeItem(LAST); } catch { /* ignore */ } };

const readSeat = (code) => {
  try {
    const here = JSON.parse(sessionStorage.getItem(SEAT(code)));
    if (here) return here;
  } catch { /* fall through */ }
  const last = readLast();
  return last?.code === code ? { seat: last.seat, token: last.token } : null;
};
// `kind` says which home page button the game came from: 'online' for a game with friends, 'quick' for online play.
const saveSeat = (code, seat, token, kind = 'online') => {
  try { sessionStorage.setItem(SEAT(code), JSON.stringify({ seat, token })); } catch { /* ignore */ }
  try { localStorage.setItem(LAST, JSON.stringify({ code, seat, token, kind })); } catch { /* ignore */ }
};

// The player's session (signed in or guest) goes with every request, so the server can put online results into their account.
const accountToken = () => {
  for (const key of ['sd:account', 'sd:guest']) { try { const t = JSON.parse(localStorage.getItem(key))?.token; if (t) return t; } catch { /* blocked */ } }
  return null;
};

async function request(method, path, body) {
  const token = accountToken();
  const headers = { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) };
  const res = await fetch(`/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok && !data.ok === false) throw Object.assign(new Error(data.error?.message || 'The server could not be reached.'), { reason: data.error?.reason || 'network' });
  if (data.error) throw Object.assign(new Error(data.error.message), { reason: data.error.reason, names: data.error.names });
  return data;
}

const NAME = 'sd:name';
/** The name this browser last played under, so it does not have to be typed again. */
export const savedName = () => { try { return localStorage.getItem(NAME) || ''; } catch { return ''; } };
// A changed name is announced, so a game in progress can take it up straight away.
const announce = () => { try { window.dispatchEvent(new Event('sd:names')); } catch { /* not in a browser */ } };
export const rememberName = (n) => { try { if (n && n !== savedName()) { localStorage.setItem(NAME, n); announce(); } } catch { /* ignore */ } };
/** The second player's name for games on one device. It is kept even while other modes are played. */
export const savedName2 = () => { try { return localStorage.getItem('sd:name2') || ''; } catch { return ''; } };
export const rememberName2 = (n) => { try { if (n && n !== savedName2()) { localStorage.setItem('sd:name2', n); announce(); } } catch { /* ignore */ } };

export const api = {
  /** Start an online game and take the first seat. */
  async createRoom({ exp, source, name, randomCards, randomRoyals, turnSeconds }) {
    rememberName(name);
    const { code, seat, token } = await request('POST', '/rooms', { exp, source, name, randomCards, randomRoyals, turnSeconds });
    saveSeat(code, seat, token);
    return { code, seat };
  },

  /** Join with a code. Fails with notfound, taken (name in use) or full; a full error carries the two names. */
  async joinRoom(code, name) {
    const { seat, token } = await request('POST', `/rooms/${code}/join`, { name });
    rememberName(name);
    saveSeat(code, seat, token);
    return { code, seat };
  },

  /** Take over one of the two seats of a full game, for a player who lost theirs. */
  async claimSeat(code, seat) {
    const res = await request('POST', `/rooms/${code}/claim`, { seat });
    saveSeat(code, res.seat, res.token);
    return { code, seat: res.seat };
  },

  /** The game as this tab's player may see it, null when it no longer exists, or { replaced } when someone else took the seat. */
  async getRoom(code) {
    const mine = readSeat(code);
    if (!mine) return null;
    try { return await request('GET', `/rooms/${code}?token=${mine.token}`); } catch (e) {
      if (e.reason === 'notfound') return null;
      if (e.reason === 'forbidden') return { replaced: true };
      throw e;
    }
  },

  /** Send an action. Returns the server's answer, which always carries the latest game. */
  async sendAction(code, baseRev, action) {
    const mine = readSeat(code);
    return request('POST', `/rooms/${code}/action`, { token: mine?.token, baseRev, action });
  },

  async deleteRoom(code) {
    const mine = readSeat(code);
    try { await request('DELETE', `/rooms/${code}`, { token: mine?.token }); } catch { /* it may already be gone */ }
    try { sessionStorage.removeItem(SEAT(code)); } catch { /* ignore */ }
    forgetLast(code);
  },

  /** The latest online game this browser played, while it still exists and is not finished; otherwise null. */
  async lastGame() {
    const last = readLast();
    if (!last?.code) return null;
    let room;
    try { room = await this.getRoom(last.code); } catch { return null; } // offline: offer nothing rather than forget it
    if (!room?.S || room.replaced || room.S.over) { forgetLast(last.code); return null; }
    return { code: last.code, seat: last.seat, kind: last.kind ?? 'online', names: room.S.players.map((p) => p.name) };
  },

  /** Quick match: join the waiting line. Returns a ticket to poll. */
  async quickJoin(name, exp) {
    rememberName(name);
    return (await request('POST', '/quick', { name, exp: !!exp })).ticket;
  },

  /** Has this ticket been paired yet? */
  async quickStatus(ticket) {
    const res = await request('GET', `/quick/${ticket}`);
    if (res.gone) return { gone: true };
    if (!res.code) return null;
    saveSeat(res.code, res.seat, res.token, 'quick');
    return { code: res.code, seat: res.seat };
  },

  async quickLeave(ticket) {
    try { await request('DELETE', `/quick/${ticket}`); } catch { /* ignore */ }
  },

  /** Sends what went wrong when the game screen crashes, so it lands in the server's log. */
  async report(details) {
    await request('POST', '/report', { details: String(details).slice(0, 200_000) });
  },
};
