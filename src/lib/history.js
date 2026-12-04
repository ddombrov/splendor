import { winReason } from '../engine/engine.js';

/*
 * The player's match history and stats, kept in this browser. Each finished game is recorded once, seen from the
 * player's own seat: Player 1 in local play, their seat online or against the computer.
 */
const KEY = 'sd:history';
const MAX = 200;

export function loadHistory() {
  try { const v = JSON.parse(localStorage.getItem(KEY)); return Array.isArray(v) ? v : []; } catch { return []; }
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
    .filter((m) => m && typeof m.id === 'string' && !seen.has(m.id) && seen.add(m.id))
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
    .slice(0, MAX);
  return { names, history };
}

/** The finished game, told apart from every other by its mode, online code and final cards. */
const gameId = (S, session) => `${session.mode}:${session.code ?? ''}:${S.players.map((p) => p.cards.map((c) => c.id).join('.')).join('|')}`;

/** One finished game as the player in `seat` saw it. The game server builds the same entry for online games. */
export function matchEntry(S, session, seat, at = Date.now()) {
  const me = seat ?? 0;
  const you = S.players[me];
  const them = S.players[1 - me];
  const winner = S.players.find((p) => p.name === S.over);
  return {
    id: gameId(S, session),
    at,
    mode: session.mode,
    difficulty: session.mode === 'ai' ? session.difficulty ?? 'medium' : null,
    exp: !!S.exp,
    you: you.name,
    opponent: them.name,
    won: S.over === you.name,
    resigned: S.resigned != null,
    reason: S.resigned == null && winner ? winReason(winner) : null,
  };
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
