import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import CardMapping from './CardMapping.jsx';
import { ArrowDown, ArrowUp, ArrowUpDown, Info } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { bottomPref, cardsPref, countersPref, expPref, getLook, setLook, setMaaikeOff, speedPref, speedSecondsPref, useLook, useMaaikeGame } from '../lib/look.js';
import { Segmented } from '../screens/parts.jsx';

const SPEEDS = [15, 30, 60, 90, 120].map((s) => ({ value: String(s), label: `${s}s` }));
import { rememberName, rememberName2, savedName, savedName2 } from '../net/api.js';
import { NameField } from '../screens/parts.jsx';
import { historyStats, loadHistory } from '../lib/history.js';
import { GOOGLE_CLIENT_ID, ensureGuest, sessionToken, signIn, signOut, syncProfile, useAccount, useGuest } from '../lib/account.js';

/** One player's saved name: "Playing as X" with a Change link, or a text box while it is being changed. */
/** A name is saved as it is typed: there is no Save button, leaving Settings keeps whatever was typed last. */
function NameRow({ label, value, onSave, taken }) {
  const [draft, setDraft] = useState(null);
  const clash = draft != null && taken && draft.trim().toLowerCase() === taken.toLowerCase();
  const type = (v) => {
    setDraft(v);
    const name = v.trim();
    if (name && !(taken && name.toLowerCase() === taken.toLowerCase())) onSave(name);
  };
  const save = () => { if (!clash) setDraft(null); };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-semibold">{label}:</span>
        {draft == null ? (
          <span className="flex items-center gap-2 text-sm text-muted-foreground">
            {value ? <>Playing as <b className="text-foreground">{value}</b></> : 'No name yet'}
            <button type="button" className="underline hover:text-foreground" onClick={() => setDraft(value)}>Change</button>
          </span>
        ) : null}
      </div>
      {draft != null && <NameField autoFocus value={draft} onChange={type} onEnter={save} placeholder={label} />}
      {clash && <p className="text-sm text-amber-400">The two players need different names.</p>}
    </div>
  );
}

/** Player 1 is the name used in every mode; player 2 is only used for games on one device. */
function PlayerNames() {
  const [names, setNames] = useState(() => [savedName(), savedName2()]);
  return (
    <div className="space-y-3">
      <NameRow label="Player 1" value={names[0]} taken={names[1]} onSave={(n) => { rememberName(n); setNames([n, names[1]]); }} />
      <NameRow label="Player 2" value={names[1]} taken={names[0]} onSave={(n) => { rememberName2(n); setNames([names[0], n]); }} />
    </div>
  );
}

const MODE_LABEL = { ai: 'Against the computer', device: 'Local play', online: 'Online' };
const pct = (w, g) => (g ? `${Math.round((100 * w) / g)}%` : '–');

/** Google's own Sign in with Google button, loaded from Google when the profile is opened. */
function GoogleSignIn() {
  const ref = useRef(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    const show = () => {
      const id = window.google?.accounts?.id;
      if (!live || !ref.current || !id) return;
      id.initialize({ client_id: GOOGLE_CLIENT_ID, callback: (r) => signIn(r.credential).catch((e) => setError(e.message)), use_fedcm_for_button: true });
      id.renderButton(ref.current, { theme: 'filled_black', size: 'large', text: 'signin_with', shape: 'pill' });
    };
    if (window.google?.accounts?.id) show();
    else {
      let script = document.querySelector('script[data-gsi]');
      if (!script) {
        script = Object.assign(document.createElement('script'), { src: 'https://accounts.google.com/gsi/client', async: true });
        script.dataset.gsi = '1';
        document.head.appendChild(script);
      }
      script.addEventListener('load', show);
    }
    return () => { live = false; };
  }, []);
  return <div className="space-y-1"><div ref={ref} />{error && <p className="text-sm text-amber-400">{error}</p>}</div>;
}

const BOARD_COLS = [['people', 'People', 'against people'], ['ai', 'Computer', 'against the computer']];

/**
 * Everyone with a game online or against the computer, with their wins and losses against people and against the
 * computer. A column's heading sorts by it, most wins first; choosing it again turns the list round.
 */
function Leaderboard() {
  const [sort, setSort] = useState({ key: 'people', asc: false });
  const [board, setBoard] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    const token = sessionToken();
    fetch(`/api/leaderboard?sort=${sort.key}&dir=${sort.asc ? 'asc' : 'desc'}`, { headers: token ? { authorization: `Bearer ${token}` } : {} })
      .then((r) => r.json())
      .then((d) => live && setBoard(d))
      .catch(() => live && setError('The leaderboard could not be loaded.'));
    return () => { live = false; };
  }, [sort]);
  const pick = (key) => setSort((s) => ({ key, asc: s.key === key ? !s.asc : false }));
  const cell = 'w-[4.25rem] shrink-0 text-right tabular-nums';
  const row = (r) => (
    <div key={`${r.rank}-${r.name}`} className={`flex items-center gap-1.5 rounded-md px-2 py-1.5 text-sm ${r.me ? 'bg-primary/20 font-bold' : ''}`}>
      <span className="w-6 shrink-0 text-right tabular-nums text-muted-foreground">{r.rank}</span>
      <span className="min-w-0 flex-1 truncate">{r.name}{r.me && ' (you)'}</span>
      {BOARD_COLS.map(([key]) => <span key={key} className={cell}>{r[key].wins}–{r[key].games - r[key].wins}</span>)}
    </div>
  );
  return error ? <p className="text-sm text-amber-400">{error}</p> : !board ? <p className="text-sm text-muted-foreground">Loading…</p> : !board.top.length ? <p className="text-sm text-muted-foreground">No games yet.</p> : (
    <div className="rounded-lg border border-white/15 bg-black/20 p-1">
      <div className="flex items-center gap-1.5 border-b border-white/10 px-2 pb-1.5 pt-1 text-xs text-muted-foreground">
        <span className="w-6 shrink-0" />
        <span className="min-w-0 flex-1">Player</span>
        {BOARD_COLS.map(([key, label, long]) => (
          <button key={key} type="button" title={`Sort by wins ${long}`} onClick={() => pick(key)} className={`${cell} flex items-center justify-end gap-0.5 whitespace-nowrap hover:text-foreground ${sort.key === key ? 'font-bold text-foreground' : ''}`}>
            {label}{sort.key === key ? (sort.asc ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />) : <ArrowUpDown className="size-3 opacity-50" />}
          </button>
        ))}
      </div>
      <div className="max-h-80 overflow-y-auto">{board.top.map(row)}</div>
      {board.me && !board.top.some((r) => r.me) && <div className="mt-1 border-t border-white/10 pt-1">{row(board.me)}</div>}
    </div>
  );
}

/** The profile: the account, names, stats, who has been played, and recent matches. */
function Profile() {
  const account = useAccount();
  const guest = useGuest();
  // A guest gets their guest name as soon as they look at their profile.
  useEffect(() => { if (!account) ensureGuest(); }, [account]);
  const list = loadHistory();
  const stats = historyStats(list);
  const box = 'rounded-lg border border-white/15 bg-black/20 p-3';
  return (
    <div className="space-y-4">
      {account ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            <p className="min-w-0 text-sm">Signed in as <b>{account.name || account.email}</b>{account.name && account.email ? <span className="block truncate text-muted-foreground">{account.email}</span> : null}</p>
            <Button size="sm" variant="outline" onClick={signOut}>Sign out</Button>
          </div>
          {account.movedFrom && <p className="text-sm text-emerald-400">The games and stats of {account.movedFrom} were moved into this account.</p>}
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">
            Playing as a guest{guest ? <>: <b className="text-foreground">{guest.guest}</b> on the leaderboard</> : ''}. Your stats are kept on this device only.
            Sign in with Google to move them into a permanent account that keeps them on every device.
          </p>
          <GoogleSignIn />
        </div>
      )}
      <PlayerNames />
      <div className="grid grid-cols-4 gap-2 text-center">
        {[['Games', stats.games], ['Wins', stats.wins], ['Losses', stats.losses], ['Win rate', pct(stats.wins, stats.games)]].map(([label, value]) => (
          <div key={label} className={box}><div className="text-xl font-extrabold">{value}</div><div className="text-xs text-muted-foreground">{label}</div></div>
        ))}
      </div>
      {Object.keys(stats.byMode).length > 0 && (
        <div className={box}>
          {Object.entries(stats.byMode).map(([mode, m]) => (
            <div key={mode} className="flex justify-between text-sm"><span>{MODE_LABEL[mode] ?? mode}</span><span>{m.wins}–{m.games - m.wins}</span></div>
          ))}
        </div>
      )}
      {stats.opponents.length > 0 && (
        <div>
          <div className="mb-1 text-sm font-semibold">Played against</div>
          <div className={`${box} max-h-36 space-y-1 overflow-y-auto`}>
            {stats.opponents.map((o) => <div key={o.name} className="flex justify-between gap-3 text-sm"><span className="truncate">{o.name}</span><span className="shrink-0">{o.wins}–{o.games - o.wins}</span></div>)}
          </div>
        </div>
      )}
      <div>
        <div className="mb-1 text-sm font-semibold">Recent matches</div>
        {list.length ? (
          <div className={`${box} max-h-48 space-y-2 overflow-y-auto`}>
            {list.slice(0, 30).map((m) => (
              <div key={m.id} className="text-sm">
                <div className="flex justify-between gap-3"><span className="truncate">vs {m.mode === 'ai' ? `Computer (${m.difficulty})` : m.opponent}</span><span className={m.won ? 'shrink-0 font-bold text-emerald-400' : 'shrink-0 font-bold text-rose-400'}>{m.won ? 'Won' : 'Lost'}</span></div>
                <div className="text-xs text-muted-foreground">{new Date(m.at).toLocaleDateString()} · {MODE_LABEL[m.mode] ?? m.mode}</div>
              </div>
            ))}
          </div>
        ) : <p className="text-sm text-muted-foreground">No finished games yet.</p>}
      </div>
    </div>
  );
}

const PREF = { exp: expPref, randomCards: cardsPref };

/**
 * The game options, the same list on the home page and inside a game. Looks change at once. Options that
 * change the cards in play start a new game when changed inside a game, and cannot change in an online one.
 */
export default function GameSettings({ onClose, inGame = false, current, locked = false, onRestart, onViewChange, title = 'Game settings', children }) {
  const look = useLook();
  const maaikeGame = useMaaikeGame();
  const counters = countersPref.use();
  const bottom = bottomPref.use();
  const speed = speedPref.use();
  const speedSeconds = speedSecondsPref.use();
  const stored = { exp: expPref.use(), randomCards: cardsPref.use() };
  const shown = inGame ? current : stored;
  const classic = look === 'classic';
  const [pending, setPending] = useState(null);
  const [view, setView] = useState(null); // null for the settings, 'profile' or 'leaderboard'
  const account = useAccount();
  const guest = useGuest();
  // Names typed here reach the account once Settings closes, not on every key.
  useEffect(() => () => { syncProfile(); }, []);
  const [maaikeMapping, setMaaikeMapping] = useState(false);

  const rows = [
    { key: 'exp', title: 'Counterfeiters expansion', game: true },
    { key: 'look', title: 'Original look' },
    ...(inGame && maaikeGame ? [{ key: 'maaike', title: 'Maaike version' }] : []),
    { key: 'counters', title: 'Card counters' },
    { key: 'bottom', title: 'Your hand at the bottom' },
    // Speed mode is chosen before a game starts, like the expansion.
    ...(inGame ? [] : [{ key: 'speed', title: 'Speed mode' }]),
  ];
  const value = (r) => (r.key === 'look' ? classic : r.key === 'maaike' ? look === 'maaike' : r.key === 'counters' ? counters : r.key === 'bottom' ? bottom : r.key === 'speed' ? speed : r.needsModern && noRandom ? false : !!shown[r.key]);
  const noRandom = classic || !!shown.exp; // every card of the expansion and the original look is printed
  const disabled = (r) => (r.game && inGame && locked) || (r.needsModern && noRandom);
  const note = (r) => (r.game && inGame && locked ? null : r.text); // a setting fixed for an online game is just greyed out
  const change = (r, on) => {
    if (r.key === 'look') { setLook(on ? 'classic' : 'modern'); if (on && maaikeGame) setMaaikeOff(true); }
    else if (r.key === 'maaike') setMaaikeOff(!on);
    else if (r.key === 'counters') countersPref.set(on);
    else if (r.key === 'bottom') bottomPref.set(on);
    else if (r.key === 'speed') speedPref.set(on);
    else if (inGame) setPending({ key: r.key, on });
    else PREF[r.key].set(on);
    // In an online game the look and the card counters are shared, so the other player sees the change too.
    if (['look', 'maaike', 'counters'].includes(r.key)) onViewChange?.({ look: getLook(), counters: countersPref.get() });
  };
  const confirm = () => {
    PREF[pending.key].set(pending.on);
    const next = { exp: current.exp, randomCards: current.randomCards, [pending.key]: pending.on };
    if (next.exp || classic) next.randomCards = false;
    onRestart({ ...next, randomRoyals: next.randomCards });
  };

  // The Maaike version's mapping opens over the game: a new tab would not know a Maaike game is being played, since
  // the game may be inside another site's frame, whose storage a separate tab cannot see.
  if (maaikeMapping) return createPortal(<CardMapping right="maaike" onClose={() => setMaaikeMapping(false)} />, document.body);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{pending ? 'Start a new game?' : view === 'profile' ? 'Profile' : view === 'leaderboard' ? 'Leaderboard' : title}</DialogTitle>
        </DialogHeader>
        {view === 'leaderboard' ? (
          <>
            <Leaderboard />
            <DialogFooter><Button onClick={() => setView(null)}>Back</Button></DialogFooter>
          </>
        ) : view === 'profile' ? (
          <>
            <Profile />
            <DialogFooter><Button onClick={() => setView(null)}>Back</Button></DialogFooter>
          </>
        ) : pending ? (
          <DialogFooter>
            <Button variant="outline" onClick={() => setPending(null)}>Keep playing</Button>
            <Button onClick={confirm}>New game</Button>
          </DialogFooter>
        ) : (
          <>
            <div className="space-y-4">
              <Button variant="outline" className="w-full justify-between" onClick={() => setView('profile')}>
                <span>Profile</span><span className="truncate text-muted-foreground">{account?.name || savedName() || guest?.guest || 'Guest'}</span>
              </Button>
              <Button variant="outline" className="w-full justify-start" onClick={() => setView('leaderboard')}>Leaderboard</Button>
              {rows.map((r) => (
                <label key={r.key} className={`flex items-center justify-between gap-4 ${disabled(r) ? 'opacity-50' : 'cursor-pointer'}`}>
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5 font-semibold">{r.title}{(r.key === 'look' || r.key === 'maaike') && <button type="button" title="See card mapping" className="text-muted-foreground hover:text-foreground" onClick={(e) => { e.preventDefault(); if (r.key === 'maaike') setMaaikeMapping(true); else window.open('/?mapping=1', '_blank'); }}><Info className="size-4" /></button>}</span>
                    {note(r) && <span className="block text-sm text-muted-foreground">{note(r)}</span>}
                  </span>
                  <Switch className="shrink-0" checked={value(r)} disabled={disabled(r)} onCheckedChange={(on) => change(r, on)} />
                </label>
              ))}
              {!inGame && speed && <Segmented value={String(speedSeconds)} onChange={(v) => speedSecondsPref.set(Number(v))} options={SPEEDS} />}
            </div>
            <div className="flex flex-col items-center gap-2 [&_button]:w-52 [&_button]:justify-center">
              {children}
            </div>
            <DialogFooter><Button onClick={onClose}>Done</Button></DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
