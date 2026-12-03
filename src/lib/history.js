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

/** The finished game, told apart from every other by its mode, online code and final cards. */
const gameId = (S, session) => `${session.mode}:${session.code ?? ''}:${S.players.map((p) => p.cards.map((c) => c.id).join('.')).join('|')}`;

export function recordMatch(S, session, seat) {
  if (!S.over) return;
  const me = seat ?? 0;
  const you = S.players[me];
  const them = S.players[1 - me];
  const id = gameId(S, session);
  const list = loadHistory();
  if (list.some((m) => m.id === id)) return;
  const winner = S.players.find((p) => p.name === S.over);
  list.unshift({
    id,
    at: Date.now(),
    mode: session.mode,
    difficulty: session.mode === 'ai' ? session.difficulty ?? 'medium' : null,
    exp: !!S.exp,
    you: you.name,
    opponent: them.name,
    won: S.over === you.name,
    resigned: S.resigned != null,
    reason: S.resigned == null && winner ? winReason(winner) : null,
  });
  try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX))); } catch { /* storage is full or blocked */ }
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
