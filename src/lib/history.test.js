import { beforeEach, describe, expect, it } from 'vitest';
import { createGame } from '../engine/engine.js';
import { historyStats, loadHistory, recordMatch } from './history.js';

const store = {};
globalThis.localStorage = {
  getItem: (k) => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: (k) => { delete store[k]; },
};

const finished = (winner) => {
  const S = createGame(false, 4, 0);
  S.players[0].name = 'Daniel';
  S.players[1].name = 'Maaike';
  S.over = winner;
  return S;
};

describe('match history', () => {
  beforeEach(() => { for (const k of Object.keys(store)) delete store[k]; });

  it('records a finished game once, from the player’s own seat', () => {
    const S = finished('Maaike');
    recordMatch(S, { mode: 'online', code: '12345' }, 1);
    recordMatch(S, { mode: 'online', code: '12345' }, 1);
    const list = loadHistory();
    expect(list).toHaveLength(1);
    expect(list[0]).toEqual({ id: expect.any(String), at: expect.any(Number), mode: 'online', opponent: 'Daniel', won: true });
  });

  it('adds up wins and the record against each opponent', () => {
    recordMatch(finished('Daniel'), { mode: 'device' }, null);
    recordMatch(finished('Computer'), { mode: 'ai', difficulty: 'hard', code: 'x' }, 0);
    const stats = historyStats();
    expect([stats.games, stats.wins, stats.losses]).toEqual([2, 1, 1]);
    expect(stats.opponents.map((o) => o.name).sort()).toEqual(['Computer (hard)', 'Maaike']);
  });
});
