/*
 * The player's match history and stats, kept in this browser. Each finished game is recorded once, seen from the
 * player's own seat: Player 1 in local play, their seat online or against the computer.
 */
const KEY = 'sd:history';
const MAX = 2000;

/** A short, stable hash of a game's long id (53 bits, base 36), so a long history stays small. */
function shortId(text) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** Keeps only what the history needs: the opponent, the date and the result. Older, longer entries are cut down. */
const slim = (m) => ({
  id: m.id.includes(':') ? shortId(m.id) : m.id,
  at: m.at,
  mode: m.mode,
  ...(m.mode === 'ai' ? { difficulty: m.difficulty ?? 'medium' } : {}),
  opponent: m.opponent,
  won: !!m.won,
});

export function loadHistory() {
  try { const v = JSON.parse(localStorage.getItem(KEY)); return Array.isArray(v) ? v.filter((m) => typeof m?.id === 'string').map(slim) : []; } catch { return []; }
}

export function saveHistory(list) {
  try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX))); } catch { /* storage is full or blocked */ }
}

/**
 * Joins two profiles ({ names: [player 1, player 2], history }): every match once, newest first, and the names of
 * `first` where it has them. Used to move a guest's profile into an account and to keep devices in step.
 */
export function mergeProfiles(first = {}, second = {}) {
  const names = [0, 1].map((i) => first.names?.[i] || second.names?.[i] || '');
  const seen = new Set();
  const history = [...(first.history ?? []), ...(second.history ?? [])]
    .filter((m) => m && typeof m.id === 'string')
    .map(slim)
    .filter((m) => !seen.has(m.id) && seen.add(m.id))
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
    .slice(0, MAX);
  return { names, history };
}

/** The finished game, told apart from every other by its mode, online code and final cards. */
const gameId = (S, session) => shortId(`${session.mode}:${session.code ?? ''}:${S.players.map((p) => p.cards.map((c) => c.id).join('.')).join('|')}`);

/** One finished game as the player in `seat` saw it. The game server builds the same entry for online games. */
export function matchEntry(S, session, seat, at = Date.now()) {
  const me = seat ?? 0;
  return slim({
    id: gameId(S, session),
    at,
    mode: session.mode,
    difficulty: session.difficulty,
    opponent: S.players[1 - me].name,
    won: S.over === S.players[me].name,
  });
}

export function recordMatch(S, session, seat) {
  if (!S.over) return;
  const entry = matchEntry(S, session, seat);
  const list = loadHistory();
  if (list.some((m) => m.id === entry.id)) return;
  list.unshift(entry);
  saveHistory(list);
}

/** Totals for the profile: games, wins and losses overall and by mode, and the record against each opponent. */
export function historyStats(list = loadHistory()) {
  const byMode = {};
  const opponents = {};
  for (const m of list) {
    const mode = (byMode[m.mode] ??= { games: 0, wins: 0 });
    mode.games++; if (m.won) mode.wins++;
    const key = m.mode === 'ai' ? `Computer (${m.difficulty})` : m.opponent;
    const o = (opponents[key] ??= { name: key, games: 0, wins: 0, last: 0 });
    o.games++; if (m.won) o.wins++; o.last = Math.max(o.last, m.at);
  }
  const wins = list.filter((m) => m.won).length;
  return { games: list.length, wins, losses: list.length - wins, byMode, opponents: Object.values(opponents).sort((a, b) => b.last - a.last) };
}
