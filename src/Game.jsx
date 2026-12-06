import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import confetti from 'canvas-confetti';
import { Check, Copy, Maximize2, Minimize2, Loader2, ListChecks, History, ChevronDown, TriangleAlert, CircleCheck, Circle, Swords, ScrollText, RefreshCw, Hand, Bookmark, ShoppingCart } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { api, savedName, savedName2 } from './net/api.js';
import { botActions, playOutTurn } from './engine/bot.js';
import { perkText } from './engine/data.js';
import { createGame, reduce, cur, opp, plan, canPass, canReplenish, endOptions, validLine, selectedCard, resCap, roomLeft, kinds, limitCount, winReason } from './engine/engine.js';
import { JewelCard, CfCard, RoyalCard, CardBack } from './components/Cards.jsx';
import Player from './components/Player.jsx';
import Rules from './components/Rules.jsx';
import GameSettings from './components/GameSettings.jsx';
import GameLog from './components/GameLog.jsx';
import { applyView, bottomPref, classicCardFile, localBottomPref, isInfiniteName, isMaaikeName, setMaaikeGame, useLook } from './lib/look.js';
import { TokenArt, Scroll, Mini, CompleteIcon, Pic, PAL } from './components/Art.jsx';
import { computeLayout } from './layout.js';
import { clearSave, loadSave, writeSave } from './lib/saves.js';
import { recordMatch } from './lib/history.js';
import { syncProfile } from './lib/account.js';
import { Flights, diffFlights, takeSnapshot } from './motion.jsx';
import CoinFlip from './components/CoinFlip.jsx';

// The engine is deterministic, so the screen supplies the seed for each new game.
const newSeed = () => crypto.getRandomValues(new Uint32Array(1))[0];

// A card just dealt slides off the top of its deck into the empty place, turning over on the way.
function Dealt({ fresh, level, children }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const deck = el?.closest('.rowline')?.querySelector('.card.back');
    if (!fresh || !el || !deck) return undefined;
    const me = el.getBoundingClientRect();
    const from = deck.getBoundingClientRect();
    const k = me.width / (el.offsetWidth || 1); // the stage is scaled, and the move is measured inside it
    const anim = el.animate(
      [
        { transform: `translate(${(from.left - me.left) / k}px, ${(from.top - me.top) / k}px) perspective(800px) rotateY(180deg)` },
        { transform: 'translate(0px, 0px) perspective(800px) rotateY(0deg)' },
      ],
      { duration: 850, delay: 350, easing: 'cubic-bezier(0.3, 0.1, 0.25, 1)', fill: 'backwards' },
    );
    return () => anim.cancel();
  }, [fresh]);
  if (!fresh) return children;
  return (
    <div ref={ref} className="dealt">
      {children}
      <div className="dealtback"><CardBack level={level} /></div>
    </div>
  );
}

// The enlarged card grows out of the card that was clicked, wherever it sits on the screen.
function Magnified({ id, children }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const src = [...document.querySelectorAll(`[data-card-id="${id}"]`)].find((x) => !el?.contains(x));
    if (!el || !src) return undefined;
    const a = src.getBoundingClientRect();
    const b = el.getBoundingClientRect();
    if (!b.width) return undefined;
    const anim = el.animate(
      [
        { transform: `translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${a.width / b.width})`, opacity: 0.6 },
        { transform: 'translate(0px, 0px) scale(1)', opacity: 1 },
      ],
      { duration: 260, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)' },
    );
    return () => anim.cancel();
  }, [id]);
  return <div ref={ref} style={{ transformOrigin: 'top left' }}>{children}</div>;
}

function statusText(S) {
  const p = cur(S), pd = S.pending;
  if (S.toast) return S.toast;
  if (pd) {
    switch (pd.type) {
      case 'pick': return pd.plus ? `${p.name}: take up to 2 ${pd.color} tokens, or any 1 other non-gold token, from the board (highlighted), or press Skip.` : `${p.name}: take 1 ${pd.color} token from the board (highlighted).`;
      case 'multi': return `${p.name}: click up to ${pd.max} non-gold token${pd.max > 1 ? 's' : ''}${pd.rule === 'same' ? ' of one colour' : ''} on the board, then press Confirm.`;
      case 'steal': return `${p.name}: click one of ${opp(S).name}'s glowing tokens to steal it. Any token except gold can be stolen.`;
      case 'royal': return `${p.name}: click a royal card to see what it does, then press Claim royal.`;
      case 'discard': return `${p.name}: you hold ${limitCount(p)} tokens but may keep only 10. Click your tokens to return ${limitCount(p) - 10} to the bag${S.undo ? ', or press Undo move to choose a different move' : ''}.`;
      case 'wild': return `${p.name}: click one of your glowing colours for your wild card to copy.`;
      case 'freeReserve': return `${p.name}: reserve a card for free by clicking a card or a deck, or press Skip. No gold token comes with it.`;
      case 'freeCf': return `${p.name}: click a counterfeiter card or its deck to take it for free, or press Skip.`;
      case 'endabil': return `${p.name}: use one of your counterfeiter powers with the buttons on the board, or press Done to end your turn.`;
      case 'peek': return `${p.name}: choose 1 of these 3 cards to reserve.`;
      default: break;
    }
  }
  if (S.mode === 'priv') return `${p.name}: click any non-gold token to take it with your privilege.`;
  if (S.mode === 'priv2') return `${p.name}: counterfeiter bonus, click one more non-gold token.`;
  if (S.sel.length === 2 && !validLine(S, S.sel)) return `${p.name}: pick the token between these two to take 3 in a line, or choose different tokens.`;
  if (S.goldSel != null) return `${p.name}: gold token chosen. Click a card or a deck to reserve, then press Reserve card.`;
  if (canPass(S)) return `${p.name}: there is nothing to take, reserve or buy, and the board cannot be replenished, so press Pass.`;
  if (S.undo && !S.main) return `${p.name}: you hold ${limitCount(p)} tokens. Tokens over 10 are returned at the end of your turn, so follow with a buy, or press Undo privilege to take the privilege back.`;
  return null;
}

function Token({ kind, cls, onClick, size }) {
  return (
    <div className={`tok ${cls || ''}`} onClick={onClick} style={{ '--pick': PAL[kind].glow }}>
      <TokenArt kind={kind} size={size} />
    </div>
  );
}

const SectionLabel = ({ children, className }) => (
  <div className={cn('text-[11px] font-semibold uppercase tracking-widest text-muted-foreground', className)}>{children}</div>
);

// The window size, kept up to date. src/layout.js turns it into the layout.
function useViewport() {
  // clientWidth/Height follow the visible area exactly, including while a browser's device mode is being dragged smaller
  const read = () => ({ vw: document.documentElement.clientWidth || window.innerWidth, vh: document.documentElement.clientHeight || window.innerHeight });
  const [vp, setVp] = useState(read);
  useEffect(() => {
    const onResize = () => setVp((old) => { const n = read(); return n.vw === old.vw && n.vh === old.vh ? old : n; });
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    window.visualViewport?.addEventListener('resize', onResize);
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(onResize) : null;
    ro?.observe(document.documentElement);
    // Phones report the new size a moment after the rotation event, so read again once it has settled.
    const onRotate = () => { onResize(); [100, 300, 700].forEach((ms) => setTimeout(onResize, ms)); };
    window.addEventListener('orientationchange', onRotate);
    const mq = window.matchMedia?.('(orientation: portrait)');
    mq?.addEventListener?.('change', onRotate);
    window.screen?.orientation?.addEventListener?.('change', onRotate);
    onResize();
    return () => {
      window.removeEventListener('orientationchange', onRotate);
      mq?.removeEventListener?.('change', onRotate);
      window.screen?.orientation?.removeEventListener?.('change', onRotate);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
      window.visualViewport?.removeEventListener('resize', onResize);
      ro?.disconnect();
    };
  }, []);
  return vp;
}

// A resumed game keeps its board but takes the name chosen when resuming.
const resumedGame = (session) => {
  const S = loadSave(session.mode)?.S;
  if (S && session.name) S.players[0].name = session.name;
  if (S && session.mode === 'device' && session.name2) S.players[1].name = session.name2;
  return S && markInfinite(S);
};

// If either player is named infinite-test, both have endless tokens, so a game can be played through to the end for testing.
const markInfinite = (S) => {
  const on = S.players.some((p) => isInfiniteName(p.name));
  S.players.forEach((p) => { p.infinite = on; });
  return S;
};

const freshGame = (session) => {
  const g = createGame(session.exp, newSeed(), null, { randomCards: session.randomCards, randomRoyals: session.randomRoyals, turnSeconds: session.turnSeconds });
  // The names saved now, so a name changed during a game carries over to the next one.
  const name = savedName() || session.name;
  const name2 = savedName2() || session.name2;
  if (name) g.players[0].name = name;
  if (session.mode === 'ai') g.players[1].name = 'Computer';
  if (session.mode === 'device' && name2 && name2.toLowerCase() !== (name || '').toLowerCase()) g.players[1].name = name2;
  return markInfinite(g);
};

/** Loads an online game from the server, then hands it to the board. */
export default function Game({ session, onExit, onRestart }) {
  const online = session.mode === 'online';
  const [init, setInit] = useState(() => (online ? null : { S: (session.resume && resumedGame(session)) || freshGame(session), rev: 0 }));
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (!online) return;
    api.getRoom(session.code).then((room) => (room?.S ? setInit({ S: room.S, rev: room.rev }) : setGone(room?.replaced ? 'replaced' : true)));
  }, [online, session.code, session.seat]);
  if (gone) {
    return (
      <div className="fixed inset-0 flex flex-col items-center justify-center gap-4 text-center">
        <p className="text-lg font-semibold">{gone === 'replaced' ? 'You joined this game from another device.' : 'This game no longer exists.'}</p>
        <Button onClick={onExit}>Back to home</Button>
      </div>
    );
  }
  if (!init) {
    return <div className="fixed inset-0 flex items-center justify-center"><Loader2 className="size-8 animate-spin text-muted-foreground" /></div>;
  }
  return <Board session={session} onExit={onExit} onRestart={onRestart} init={init} onReplaced={() => setGone('replaced')} />;
}

function Board({ session, onExit, onRestart, init, onReplaced }) {
  const lookMode = useLook();
  const vp = useViewport();
  const { exp } = session;
  const online = session.mode === 'online';
  const vsAi = session.mode === 'ai';
  const seat = online ? session.seat : vsAi ? 0 : null; // whose screen this is; null means both players share it
  const [S, setS] = useState(init.S);
  const hasMaaike = S.players.some((p) => isMaaikeName(p.name));
  useEffect(() => {
    setMaaikeGame(hasMaaike);
    return () => setMaaikeGame(false);
  }, [hasMaaike]);
  const Sref = useRef(init.S);
  const revRef = useRef(init.rev);
  const [copied, setCopied] = useState(false);
  const [coin, setCoin] = useState(null);

  const adopt = useCallback((next, rev) => { Sref.current = next; revRef.current = rev; setS(next); }, []);
  // Both players of an online game see the same look and card counters: whoever changes them changes them for both.
  useEffect(() => { if (online && S.view) applyView(S.view); }, [online, S.view?.look, S.view?.counters]); // eslint-disable-line react-hooks/exhaustive-deps
  // Online, every action goes to the server, which runs the rules and answers with the latest game.
  // Actions are sent one after another so the server always sees them in order.
  const queue = useRef(Promise.resolve());
  const send = useCallback((action) => {
    queue.current = queue.current.then(async () => {
      try {
        const res = await api.sendAction(session.code, revRef.current, action);
        if (res.S) adopt(res.message ? { ...res.S, toast: res.message } : res.S, res.rev);
      } catch { /* the connection dropped; the next poll catches up */ }
    });
  }, [session.code, adopt]);

  /** Every change to the game goes through here, so the rules about whose turn it is live in one place. */
  const dispatch = useCallback((a) => {
    const before = Sref.current;
    if (seat != null && !['resign', 'view', 'timeout', 'rename'].includes(a.type)) {
      const mine = before.awaitingFirst ? (a.type === 'chooseFirst' && (!online || seat === 0)) : before.cur === seat;
      if (!mine) return;
    }
    if (online) { send(a); return; }
    const next = reduce(before, a);
    if (next === before) return;
    Sref.current = next;
    setS(next);
  }, [seat, online, send]);

  // A name changed in Settings during a game is taken up by the game at once (online, the other screen sees it too),
  // and everything that depends on names follows: the Maaike version, the infinite test player.
  useEffect(() => {
    const onNames = () => {
      const now = Sref.current;
      if (online) {
        if (seat != null && savedName() && now.players[seat].name !== savedName()) dispatch({ type: 'rename', name: savedName() });
        return;
      }
      let next = now;
      if (savedName()) next = reduce(next, { type: 'rename', player: 0, name: savedName() });
      if (session.mode === 'device' && savedName2()) next = reduce(next, { type: 'rename', player: 1, name: savedName2() });
      if (next === now) return;
      markInfinite(next);
      Sref.current = next;
      setS(next);
    };
    window.addEventListener('sd:names', onNames);
    return () => window.removeEventListener('sd:names', onNames);
  }, [online, seat, session.mode, dispatch]);

  // Online: ask the server for the other player's moves every two seconds.
  useEffect(() => {
    if (!online) return undefined;
    const pull = async () => {
      const room = await api.getRoom(session.code);
      if (!room) return;
      if (room.replaced) { onReplaced(); return; }
      if (room.rev > revRef.current) adopt(room.S, room.rev);
    };
    pull();
    const id = setInterval(() => { pull(); }, 2000);
    return () => clearInterval(id);
  }, [online, session.code, adopt]);

  // Games that are not online are kept in the browser so they can be resumed from the home page.
  useEffect(() => {
    if (online) return;
    if (S.over) clearSave(session.mode); else writeSave(session, S);
  }, [S, online, session]);

  const botWaiting = useRef(false);
  const botMemory = useRef({}); // what the computer decided for this game, such as the hard player's goal
  const newGame = () => { botMemory.current = {}; adopt(freshGame(session), 0); };

  // Things that move between the board and a player's inventory fly there instead of jumping.
  const prevS = useRef(null);
  const snapshot = useRef({ cells: {}, cards: {} });
  const nextFlight = useRef(1);
  const [flights, setFlights] = useState([]);
  const [dealt, setDealt] = useState([]);
  useLayoutEffect(() => {
    const before = prevS.current;
    // Positions were measured at the last change; if the page has scrolled since, the flights start that much higher or lower.
    const scrolled = (scrollRef.current?.scrollTop ?? 0) - (snapshot.current.scrollTop ?? 0);
    if (before && before !== S && S.log.length >= before.log.length) {
      const found = diffFlights(before, S, snapshot.current).map((f) => ({ ...f, from: { ...f.from, top: f.from.top - scrolled } }));
      if (found.length) setFlights((list) => [...list, ...found.map((f) => ({ ...f, id: nextFlight.current++ }))]);
    }
    if (before && before !== S && S.log.length >= before.log.length) {
      const old = new Set([...before.pyr.flat(), ...before.crow].map((c) => c?.id));
      setDealt([...S.pyr.flat(), ...S.crow].filter((c) => c && !old.has(c.id)).map((c) => c.id));
    }
    prevS.current = S;
    snapshot.current = { ...takeSnapshot(), scrollTop: scrollRef.current?.scrollTop ?? 0 };
  }, [S]);
  const hiding = flights.filter((f) => f.type === 'refill').map((f) => f.cell);
  const landed = useCallback((id) => setFlights((list) => list.filter((f) => f.id !== id)), []);

  // Against the computer: it plays seat 1 after a short pause, once everything on screen has finished moving
  // (a replenished board fills one token at a time). It first shows what it has picked (tokens or a card
  // highlighted), then confirms the move a moment later.
  const animating = flights.length > 0;
  useEffect(() => {
    if (!vsAi || S.over || S.awaitingFirst || S.cur !== 1 || botWaiting.current) return undefined;
    // An animation held back (say, in a background tab) delays the computer by a few seconds at most.
    const t = setTimeout(() => {
      const acts = botActions(Sref.current, { difficulty: session.difficulty, memory: botMemory.current });
      if (!acts.length) return;
      let next = Sref.current;
      for (const a of acts.slice(0, -1)) next = reduce(next, a);
      const last = acts.at(-1);
      if (next === Sref.current) { next = reduce(next, last); Sref.current = next; setS(next); return; }
      Sref.current = next;
      setS(next);
      botWaiting.current = true;
      setTimeout(() => {
        botWaiting.current = false;
        if (Sref.current !== next) return; // the game was restarted or left in the meantime
        const done = reduce(next, last);
        Sref.current = done;
        setS(done);
      }, 1000);
    }, animating ? 6000 : 700);
    return () => clearTimeout(t);
  }, [S, vsAi, session.difficulty, animating]);

  const myTurn = seat == null || (S.awaitingFirst ? seat === 0 : S.cur === seat);
  const [showRules, setShowRules] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const [ask, setAsk] = useState(null);
  const [lastAsk, setLastAsk] = useState(null);
  const [picked, setPicked] = useState(null);
  const [royalPick, setRoyalPick] = useState(null);
  useEffect(() => { setRoyalPick(null); }, [S.pending?.type, S.royals.length]);
  // Clicking a card also shows what its perk does in the hint; clicking anywhere else, or moving on, clears it.
  const [inspect, setInspect] = useState(null);
  useEffect(() => { setInspect(null); }, [S.log.length]);
  const look = (card, fn) => () => { setInspect(card); fn?.(); };
  // A turn starts with the optional actions (replenish, use privileges), which can be used as often as allowed and in
  // any order, and moves on to the main action when skipped. Touching a token or a card counts as skipping.
  const [skipped, setSkipped] = useState(false);
  useEffect(() => { setSkipped(false); }, [S.cur, S.over, S.awaitingFirst]);
  const p = cur(S), pd = S.pending;
  // Going over ten tokens is allowed; the extra tokens are returned at the end of the turn.
  const canTakeTokens = S.board.some((c) => c && c !== 'gold');
  const canReserveGold = S.board.includes('gold') && p.res.length < resCap(p);
  const canPay = [...S.pyr.flat(), ...p.res, ...(S.exp ? S.crow : [])].some((c) => c && plan(S, p, c));
  // A privilege only takes a gem or pearl token from the board.
  const canUsePriv = (p.priv > 0 || S.mode === 'priv2') && canTakeTokens;
  // Skipping the optional step is only allowed when the player has a main action left to do.
  const mainPossible = canTakeTokens || canReserveGold || canPay;
  const noOptional = !canReplenish(S) && !canUsePriv;
  const past = skipped || noOptional; // the optional step is over, by choice or because there is nothing to choose
  const canGoBack = skipped && !noOptional; // skipped the optional step but could still take it
  const locked = !past && !S.mode && !S.pending && !S.awaitingFirst;
  const guard = (fn) => (locked ? () => { setSkipped(true); fn(); } : fn);
  // A card chosen during the other player's turn is remembered, and becomes the chosen card when this player's turn
  // starts, as if it had been clicked then: the optional step is skipped and Buy or Reserve is ready.
  const [early, setEarly] = useState(null);
  const cardAt = (a) => (a.src === 'pyr' ? S.pyr[a.l]?.[a.i] : a.src === 'res' ? S.players[seat ?? S.cur]?.res[a.i] : a.src === 'cf' ? S.crow[a.i] : null);
  const pdispatch = (a) => {
    if (a.type === 'card' && !myTurn && seat != null && !S.over) {
      const c = cardAt(a);
      if (c?.id) setEarly((e) => (e?.id === c.id ? null : { ...a, id: c.id }));
      return;
    }
    if (locked && a.type === 'card') setSkipped(true);
    dispatch(a);
  };
  useEffect(() => {
    if (!early || !myTurn || S.pending || S.main || S.awaitingFirst || S.over) return;
    setEarly(null);
    if (cardAt(early)?.id !== early.id) return; // it was taken or reserved in the meantime
    setSkipped(true);
    dispatch({ type: 'card', src: early.src, l: early.l, i: early.i });
  }, [early, myTurn, S]); // eslint-disable-line react-hooks/exhaustive-deps

  // Speed mode: each turn has a time limit. When it runs out, the computer plays the rest of the turn for that player.
  // Online the server checks the time itself, so either screen may ask; it asks again every few seconds until it is done.
  const limit = S.turnSeconds || 0;
  const [deadline, setDeadline] = useState(null);
  // The deadline belongs to one turn, so the moment a turn ends its expired deadline cannot end the next one too.
  useEffect(() => { setDeadline(limit && !S.over && !S.awaitingFirst ? { turn: S.turn, at: Date.now() + limit * 1000 } : null); }, [limit, S.turn, S.over, S.awaitingFirst]);
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    if (!deadline) return undefined;
    const id = setInterval(() => setClock(Date.now()), 250);
    return () => clearInterval(id);
  }, [deadline]);
  const secondsLeft = deadline && deadline.turn === S.turn ? Math.max(0, Math.ceil((deadline.at - clock) / 1000)) : null;
  const timeUp = secondsLeft === 0;
  useEffect(() => {
    if (!timeUp || (vsAi && S.cur === 1)) return undefined; // the computer plays its own turns
    if (!online) { adopt(playOutTurn(Sref.current), revRef.current); return undefined; }
    dispatch({ type: 'timeout' });
    const id = setInterval(() => dispatch({ type: 'timeout' }), 3000);
    return () => clearInterval(id);
  }, [timeUp, S.turn]); // eslint-disable-line react-hooks/exhaustive-deps
  // Layout numbers. The cards get the size their rows allow, the board takes what is left, and any
  // spare width goes to the players, the cards and the board in that order of need.
  const prompt = statusText(S);
  // A perk that steals also says whether the steal would happen right now.
  const me = S.players[seat ?? S.cur];
  const them = S.players[1 - (seat ?? S.cur)];
  const steals = inspect && (inspect.ability === 'steal' || inspect.ab === 'steal' || inspect.ab === 'xsteal');
  const stealNote = !steals ? '' : roomLeft(me) < 1 ? ' Your hand is full (10/10), so you would not get to steal unless paying frees room.' : !kinds(S).some((k) => them.tok[k] > 0) ? ' Your opponent has nothing to steal right now.' : ' Your opponent has tokens, so you would get to steal.';
  const perk = perkText(inspect) && perkText(inspect) + stealNote;
  // Tokens being taken and a card shown enlarged never appear together; a gold token chosen to reserve with is fine.
  const previewCard = S.sel.length || S.mode ? null : inspect;
  const [sbW, setSbW] = useState(0); // width of the page scrollbar, which takes room from the stacked layout
  const { mode, players, stripH, padX, k, w, h, sideW, cardsW, cardZoom, boardColW, cell } = computeLayout({ ...vp, vw: vp.vw - sbW, exp: S.exp });
  const strip = players === 'bottom';
  const place = (col) => (strip ? { gridRow: 1, gridColumn: col } : undefined);
  const tall = mode === 'tall';
  const scrollRef = useRef(null);
  // Turning a phone sideways switches to the layout that fits one screen and cannot scroll; a scroll position
  // kept from the tall layout would hide its top, so it starts from the top again.
  useLayoutEffect(() => {
    if (!tall && scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [tall]);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const next = el && tall ? el.offsetWidth - el.clientWidth : 0;
    if (next !== sbW) setSbW(next);
  });
  const stacked = tall && w < 760; // narrow screens put one player above the other, each across the full width
  const colW = 64;
  // The card rows are fitted to their box by measuring them: they shrink rather than get cut off, and grow to use the room.
  const cardsRef = useRef(null);
  const zKey = `${cardZoom}|${cardsW}|${S.exp}|${mode}|${Math.round(h)}|${Math.round(w)}|${S.royals.length}|${S.crow.length}`;
  const [zFix, setZFix] = useState({ key: zKey, s: 1 });
  const zs = zFix.key === zKey ? zFix.s : 1;
  useLayoutEffect(() => {
    const el = cardsRef.current;
    if (!el || mode === 'tall' || !el.lastElementChild) return;
    const box = el.getBoundingClientRect();
    const pad = parseFloat(getComputedStyle(el).paddingTop) * (box.width / (el.offsetWidth || 1)); // room kept for the glow
    const used = el.lastElementChild.getBoundingClientRect().bottom - box.top - pad;
    if (!box.height || !used) return;
    const widest = Math.max(...[...el.querySelectorAll('.rowline')].map((r) => r.scrollWidth * (box.width / el.clientWidth)));
    const byWidth = widest ? ((box.width - 2 * pad) / widest) : 1;
    const next = Math.min(zs * ((box.height - 2 * pad - 2) / used), zs * byWidth * 0.995, 1.35 / Math.max(cardZoom, 0.01) * cardZoom);
    const clamped = Math.max(0.45, Math.min(next, 1.5));
    if (Math.abs(clamped - zs) / zs > 0.008) setZFix({ key: zKey, s: clamped });
  }, [zKey, zs, S.pyr, S.royals.length, S.crow.length, mode, vp.vw, vp.vh]);
  const card = selectedCard(S);
  const act = (a) => () => dispatch(a);

  const idle = !S.main && !pd && myTurn;
  const canBuy = idle && card && !!plan(S, p, card);
  const reservableSel = !!S.selCard && (S.selCard.src === 'pyr' || S.selCard.src === 'deck') && p.res.length < resCap(p);
  const goldChosen = S.goldSel != null;
  const canRes = idle && goldChosen && reservableSel;
  const takeable = idle && validLine(S, S.sel);
  // The action in progress comes from what the player has chosen, or from the button they pressed.
  const action = S.sel.length ? 'take' : S.goldSel != null ? 'reserve' : S.mode ? 'priv' : picked || (card ? 'buy' : null);
  // Cards that can be bought glow throughout the player's turn, also while they are choosing tokens or reserving.
  const buying = idle;
  const plans = (c) => buying && !!plan(S, p, c);

  // Both players sit in one column left of the board, equal in height. Hovering one lets it take over the whole column.
  const [hovered, setHovered] = useState(null);
  const closedHand = useRef(null); // a hand closed with its button stays closed until the pointer leaves it
  // Hovering opens and leaving closes a hand only with a mouse: a finger lifting off a phone counts as the pointer
  // leaving the page, which would close a hand the moment a tap opened it. On a phone a tap opens a hand, and a tap
  // anywhere outside it closes it.
  const openRef = useRef(null);
  useEffect(() => {
    if (hovered == null) return undefined;
    const away = (e) => {
      if (!openRef.current || openRef.current.contains(e.target) || e.target.closest?.('[data-hand]')) return;
      closedHand.current = null;
      setHovered(null);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [hovered]);
  // While you must steal a token, the opponent's hand stays open so you can pick from it.
  // Against the computer and online, your own hand goes at the bottom (or the top, in Settings). In local play the
  // hands stay put unless Settings asks for the current player's hand at the bottom.
  const handsBottom = bottomPref.use();
  const localBottom = localBottomPref.use();
  const meIdx = seat ?? S.cur;
  const order = seat == null ? (localBottom ? [1 - meIdx, meIdx] : [0, 1]) : handsBottom ? [1 - meIdx, meIdx] : [meIdx, 1 - meIdx];
  const colRef = useRef(null);
  const boardColRef = useRef(null);
  const forcedHand = (pd?.type === 'steal' || pd?.type === 'wild') && myTurn;
  // Phones have no enlarged hand: the small hands show everything, steals and wild colours included.
  const shownHand = tall ? null : pd?.type === 'steal' && myTurn ? 1 - S.cur : pd?.type === 'wild' && myTurn ? S.cur : hovered;
  // On a phone the opened hand takes the place of that player's small hand below the board, so the board and the
  // other hand stay in view and the page just grows.
  // While stealing on a wider screen, the other player's hand covers only the board, so this player's own hand
  // (and what they are saving up for) stays in view. Its place is measured from the board column itself.
  const stealing = pd?.type === 'steal' && myTurn && !tall;
  const [stealBox, setStealBox] = useState(null);
  useLayoutEffect(() => {
    const col = colRef.current, board = boardColRef.current;
    if (!stealing || !col || !board) { if (stealBox) setStealBox(null); return; }
    const a = col.getBoundingClientRect(), b = board.getBoundingClientRect();
    const sc = a.width / (col.offsetWidth || 1);
    const next = { left: (b.left - a.left) / sc, top: (b.top - a.top) / sc, width: b.width / sc, height: b.height / sc };
    if (!stealBox || Object.keys(next).some((key) => Math.abs(next[key] - stealBox[key]) > 1)) setStealBox(next);
  });
  // The width the opened hand's columns share: the panel's width less its own padding and the hand's.
  const handWidth = tall ? w - 40 : stealing && stealBox ? stealBox.width - 32 : strip ? padX + boardColW + 12 : sideW + 12 + boardColW;
  const openHand = shownHand != null && (
    <div
      key="open"
      ref={openRef}
      className={cn(tall ? 'handboard relative col-span-2 p-4' : 'handboard absolute z-30 p-4', shownHand === S.cur && !S.awaitingFirst && 'outline outline-[3px] -outline-offset-3 outline-[#ffd25e]')}
      style={tall
        ? { backgroundColor: '#17403a' }
        : stealing && stealBox
          ? { ...stealBox, backgroundColor: '#17403a' }
          : strip
            ? { left: -10, bottom: -10, height: h, width: padX + boardColW + 22, backgroundColor: '#17403a' }
            : { left: -10, top: -10, height: 'calc(100% + 20px)', width: sideW + 12 + boardColW + 20, backgroundColor: '#17403a' }}
    >
      {/* Closing by hand works on touch screens too, where there is no hover to leave. */}
      {!forcedHand && <button type="button" aria-label="Close" title="Close" className="absolute right-2 top-2 z-10 rounded-md px-2 text-2xl leading-none text-white/80 hover:bg-white/10 hover:text-white" onClick={() => { closedHand.current = hovered; setHovered(null); }}>✕</button>}
      <div className="flex h-full flex-col" style={{ width: tall ? '100%' : stealing && stealBox ? stealBox.width - 32 : strip ? padX + boardColW : sideW + 12 + boardColW - 12 }}>
        <Player S={S} idx={shownHand} earlyId={early?.id} dispatch={pdispatch} onInspect={setInspect} colW={Math.floor((handWidth - 48 - (kinds(S).length) * 12) / (kinds(S).length + 1))} viewer={seat} buying={buying} zoomed wide />
        {/* On a phone the hint stays in its usual place under the board. */}
        {forcedHand && prompt && !tall && (
          <div className="hintbox mt-3 flex min-h-[90px] shrink-0 items-center px-8 py-5 font-bold leading-snug text-white" style={{ fontSize: cell * 0.155 }}>{prompt}</div>
        )}
      </div>
    </div>
  );
  const playersColumn = (
    <div ref={colRef} className={cn('relative min-h-0', tall ? (stacked ? 'order-2 flex flex-col gap-3' : 'order-2 grid grid-cols-2 gap-3') : strip ? 'grid grid-cols-2 gap-3' : 'flex flex-col gap-3')} style={strip ? { gridColumn: '1 / -1', gridRow: 2, height: stripH } : undefined} onPointerLeave={(e) => { if (e.pointerType !== 'mouse') return; closedHand.current = null; setHovered(null); }}>
      {order.map((i) => (tall && i === shownHand ? openHand : (
        <div key={i} data-hand className="flex min-h-0 flex-1 flex-col" style={stacked ? { minHeight: 150, flex: 'none' } : undefined} onClick={(e) => { if (!e.target.closest('[data-zone="res"], .wildpick')) { closedHand.current = null; setHovered(i); } }} onPointerOver={(e) => { if (e.pointerType !== 'mouse' || closedHand.current === i) return; closedHand.current = null; setHovered(e.target.closest('[data-zone="res"]') ? null : i); }}>
          <Player S={S} idx={i} earlyId={early?.id} dispatch={pdispatch} onInspect={setInspect} colW={colW} viewer={seat} buying={buying} summary horizontal={strip || stacked} compact={stacked} />
        </div>
      )))}
      {!tall && openHand}
    </div>
  );

  // Full screen, offered only where the browser allows it (not on iPhones). Inside the website's frame it covers the screen too.
  const canFull = typeof document !== 'undefined' && !!document.fullscreenEnabled;
  const [isFull, setIsFull] = useState(() => typeof document !== 'undefined' && !!document.fullscreenElement);
  useEffect(() => {
    const onChange = () => setIsFull(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);
  const toggleFull = () => {
    const p = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    p?.catch?.(() => { /* the browser refused; nothing changes */ });
  };

  // A finished game goes into this browser's match history (once, however often it is looked at afterwards).
  useEffect(() => { if (S.over) { recordMatch(S, session, seat); syncProfile(); } }, [S.over]); // eslint-disable-line react-hooks/exhaustive-deps

  // The game over message can be closed to look over the finished game, and opened again from the top bar.
  const [overOpen, setOverOpen] = useState(true);
  useEffect(() => { setOverOpen(true); }, [S.over]);
  const winner = S.players.find((x) => x.name === S.over);
  const winText = S.resigned == null && winner ? winReason(winner) : null;
  useEffect(() => {
    if (S.over) confetti({ particleCount: 160, spread: 85, origin: { y: 0.6 }, colors: ['#d9b15a', '#5b8bd6', '#4aa174', '#d8283a', '#ffffff'] });
  }, [S.over]);

  const openAsk = (a) => { setLastAsk(a); setAsk(a); };
  const restart = () => openAsk({ title: 'Start over?', msg: 'The current game will be lost.', yes: 'Start over', onYes: newGame });
  const leave = () => openAsk({ title: 'Leave this game?', msg: online ? 'You can come back with the game code while it still exists.' : 'The game is saved. You can resume it from the home page.', yes: 'Leave', onYes: onExit });
  const resign = () => openAsk({ title: 'Resign?', msg: 'The other player wins.', yes: 'Resign', onYes: () => dispatch({ type: 'resign', player: seat ?? S.cur }) });
  const copyCode = () => {
    try { navigator.clipboard.writeText(session.code); } catch { /* ignore */ }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const canComplete = { take: takeable, buy: canBuy, reserve: canRes, refill: idle && canReplenish(S), priv: false }[action];
  const complete = () => {
    const type = { take: 'take', buy: 'buy', reserve: 'reserve', refill: 'repl' }[action];
    setPicked(null);
    dispatch({ type });
  };
  const cancel = () => { setPicked(null); setSkipped(false); dispatch({ type: 'cancelAction' }); };
  const choose = (what) => {
    dispatch({ type: 'cancelAction' });
    if (what === 'priv') dispatch({ type: 'priv' });
    else setPicked(what);
    // Choosing to reserve picks up a gold token straight away, so it shows which one goes with the card.
    if (what === 'reserve' && S.board.includes('gold')) dispatch({ type: 'tok', i: S.board.indexOf('gold') });
  };
  const endOpts = pd?.type === 'endabil' ? endOptions(S) : [];
  // The end-of-turn counterfeiter powers sit on the board's buttons. When they do not all fit, the three peeks share one button.
  const [peekLevels, setPeekLevels] = useState(false);
  useEffect(() => { setPeekLevels(false); }, [pd?.type]);
  const endBtns = (() => {
    if (pd?.type !== 'endabil' || !myTurn) return [];
    const use = (o, label) => ({ label, title: o.t, onClick: act({ type: 'endabil', k: o.k }) });
    const peeks = endOpts.filter((o) => o.k.startsWith('peek')).map((o) => use(o, `Peek level ${Number(o.k.slice(4)) + 1}`));
    const others = endOpts.filter((o) => !o.k.startsWith('peek')).map((o) => use(o, { xturn: 'Extra turn', xsteal: 'Steal a token', royalbuy: 'Take a royal' }[o.k] ?? o.t));
    const done = { label: 'Done', onClick: act({ type: 'endDone' }), go: true };
    if (peekLevels) return [...peeks, { label: 'Back', onClick: () => setPeekLevels(false) }];
    if (others.length + peeks.length + 1 <= 5) return [...others, ...peeks, done];
    return [...others, { label: 'Peek', onClick: () => setPeekLevels(true) }, done];
  })();
  const selIdx = pd?.type === 'multi' ? pd.sel : S.goldSel != null ? [...S.sel, S.goldSel] : S.sel;
  const shownAsk = ask || lastAsk;

  // The buttons that sit in the slots along the bottom of the board.
  const extras = [
    pd?.type === 'multi' && { label: `Confirm ${pd.sel.length} token${pd.sel.length === 1 ? '' : 's'}`, onClick: act({ type: 'confirmMulti' }), go: true },
    (['freeReserve', 'freeCf'].includes(pd?.type) || (pd?.type === 'pick' && pd.plus)) && { label: 'Skip', onClick: act({ type: 'skip' }) },
    pd?.type === 'royal' && myTurn && { label: 'Claim royal', disabled: royalPick == null, onClick: act({ type: 'royal', i: royalPick }), go: true },
    pd?.type === 'discard' && S.undo && myTurn && { label: 'Undo move', onClick: act({ type: 'undo' }) },
    ...endBtns,
  ].filter(Boolean);
  // A take or a reservation that would leave the player over ten says on its button how many tokens must go back.
  const overAfter = (actions) => {
    const next = actions.reduce((s, a) => reduce(s, a), S);
    return next.pending?.type === 'discard' ? limitCount(cur(next)) - 10 : 0;
  };
  const over = (action === 'take' || action === 'reserve') && canComplete ? overAfter([{ type: action }]) : 0;
  const completeLabel = over ? `${action === 'take' ? 'Take' : 'Reserve'} and discard ${over}` : { take: S.sel.length === 1 ? 'Take token' : 'Take tokens', buy: 'Buy card', reserve: 'Reserve card', refill: 'Replenish' }[action];
  // Chosen tokens can also be taken with privileges instead, one each (a counterfeiter bonus may make one free),
  // which keeps the main action for later in the turn.
  const privTake = (() => {
    if (action !== 'take' || !idle || !S.sel.length || p.priv < 1) return null;
    let T = { ...S, sel: [] };
    const acts = [];
    const step = (a) => { acts.push(a); T = reduce(T, a); };
    for (const i of S.sel) {
      if (T.mode !== 'priv2') step({ type: 'priv' });
      step({ type: 'tok', i });
    }
    if (S.sel.some((i) => T.board[i] != null)) return null; // not enough privileges for all of them
    return { acts, spent: p.priv - cur(T).priv };
  })();
  // A chosen card that could also be reserved offers both: reserving takes a gold token from the board for it.
  const gold = S.board.indexOf('gold');
  const alsoReserve = action === 'buy' && idle && reservableSel && gold >= 0;
  const buttons = extras.length ? extras : action ? [
    ...(action !== 'priv' ? [{ label: completeLabel, disabled: !canComplete, onClick: complete, go: true }] : []),
    // Reserving needs a gold token, so the button only lights up once one is chosen (which makes the action a reserve).
    ...(alsoReserve ? [{ label: 'Reserve card', title: 'Choose a gold token on the board to reserve this card', disabled: true }] : []),
    ...(privTake ? [{ label: privTake.spent === 1 ? 'Use privilege' : `Use ${privTake.spent} privileges`, onClick: () => { setPicked(null); dispatch({ type: 'cancelAction' }); privTake.acts.forEach(dispatch); } }] : []),
    { label: 'Cancel', disabled: !idle, onClick: cancel },
  ] : canPass(S) ? [
    { label: 'Pass', disabled: !idle, onClick: act({ type: 'pass' }), go: true },
  ] : past ? [
    { label: 'Take', disabled: !(idle && canTakeTokens), onClick: () => choose('take') },
    { label: 'Reserve', disabled: !(idle && canReserveGold), onClick: () => choose('reserve') },
    { label: 'Buy', disabled: !(idle && canPay), onClick: () => choose('buy') },
    ...(canGoBack ? [{ label: 'Back', disabled: !idle, onClick: () => setSkipped(false) }] : []),
  ] : [
    { label: 'Replenish', disabled: !(idle && canReplenish(S)), onClick: () => choose('refill') },
    { label: 'Use privilege', disabled: !(idle && canUsePriv), onClick: () => choose('priv') },
    { label: 'Skip', disabled: !(idle && mainPossible), onClick: () => setSkipped(true) },
    ...(S.undo ? [{ label: 'Undo privilege', disabled: !idle, onClick: act({ type: 'undo' }) }] : []),
  ];
  const slots = ['', 'one', 'two', 'three', '', 'five'][buttons.length];
  // A label too long for its button gets smaller text instead of spilling out: it may take two lines, then shrinks.
  const labelSize = (label, go) => {
    const n = buttons.length || 1;
    const gap = cell * (n === 4 ? 0.0865 : 0.0962);
    const width = (cell * 3.173 - gap * (n - 1)) / n - cell * (go ? 0.32 : 0.1);
    const words = String(label).split(' ');
    let twoLines = label.length;
    for (let i = 1; i < words.length; i++) twoLines = Math.min(twoLines, Math.max(words.slice(0, i).join(' ').length, words.slice(i).join(' ').length));
    const oneLine = width / (0.58 * label.length);
    const wrapped = words.length > 1 ? Math.min(width / (0.58 * twoLines), (cell * 0.5 * 0.85) / 2.1) : 0;
    return Math.min(cell * 0.155, Math.max(oneLine, wrapped));
  };

  // On a phone, the free space at the right of the shop beside two of its rows, measured from the cards themselves.
  const [previewBox, setPreviewBox] = useState(null);
  useLayoutEffect(() => {
    const box = cardsRef.current;
    if (!tall || !previewCard || !box) { if (previewBox) setPreviewBox(null); return; }
    const rows = [...box.querySelectorAll(':scope > .rowline')];
    const pair = rows.slice(S.exp ? 1 : 0, S.exp ? 3 : 2);
    const lastRight = (row) => Math.max(0, ...[...row.children].map((c) => c.getBoundingClientRect().right));
    const origin = box.getBoundingClientRect();
    const scale = origin.width / (box.offsetWidth || 1);
    const card = rows.at(-1)?.querySelector('.card')?.getBoundingClientRect();
    if (pair.length < 2 || !card) { if (previewBox) setPreviewBox(null); return; }
    const gap = 12 * scale;
    // The space is as tall as two rows of cards and reaches the edge of the shop, so the enlarged card keeps its size
    // late in the game, when rows have run short and the royals may all be claimed.
    const pad = parseFloat(getComputedStyle(box).paddingRight) * scale;
    const right = origin.right - pad;
    const top = Math.min(...pair.map((r) => [...r.children].map((c) => c.getBoundingClientRect().top)).flat());
    const bottom = Math.min(origin.bottom - pad, top + 2 * card.height + gap + 18 * scale);
    const beside = rows.filter((r) => { const b = r.getBoundingClientRect(); return b.top < bottom && b.bottom > top; });
    const left = Math.max(...beside.map(lastRight)) + gap;
    const next = right - left < card.width * 0.9 ? null : {
      left: (left - origin.left) / scale, top: (top - origin.top) / scale, width: (right - left) / scale, height: (bottom - top) / scale,
    };
    const same = (a, b) => (!a && !b) || (a && b && ['left', 'top', 'width', 'height'].every((key) => Math.abs(a[key] - b[key]) < 1));
    if (!same(next, previewBox)) setPreviewBox(next);
  });

  // The enlarged picture of the card being looked at.
  const previewArt = (maxW, maxH) => {
    const printed = lookMode === 'classic' ? classicCardFile(previewCard) : null;
    if (previewCard.kind === 'cf' && printed) {
      // printed sideways: turn the upright picture back a quarter
      const sc = Math.min(2.6, maxH / 124, maxW / 189);
      return (
        <div style={{ position: 'relative', width: 189 * sc, height: 124 * sc }}>
          <img src={`/classic/${printed}`} alt="" draggable={false} style={{ position: 'absolute', width: 124 * sc, height: 189 * sc, left: ((189 - 124) / 2) * sc, top: ((124 - 189) / 2) * sc, transform: 'rotate(-90deg)', borderRadius: 10 * sc }} />
        </div>
      );
    }
    const sc = Math.min(2.6, maxH / 189, maxW / 124);
    const Big = previewCard.kind === 'cf' ? CfCard : previewCard.kind === 'royal' ? RoyalCard : JewelCard;
    return (
      <div style={{ width: 124 * sc, height: 189 * sc }}>
        <div style={{ width: 124, transform: `scale(${sc})`, transformOrigin: 'top left' }}><Big card={previewCard} /></div>
      </div>
    );
  };

  return (
    <>
      <div ref={scrollRef} className={cn('fixed inset-0', tall ? 'overflow-y-auto overflow-x-hidden overscroll-contain' : 'overflow-hidden')}>
        <div>
          <div className="stage relative flex flex-col gap-2 p-2.5" onClick={(e) => {
            if (!e.currentTarget.contains(e.target) || e.target.closest('[data-card-id], [data-keep]')) return;
            setInspect(null);
            // A tap on empty space also lets go of the chosen card, but not of chosen tokens.
            if (e.target.closest('button, .tok, .pile, .card, [data-hand], .handboard')) return;
            setEarly(null);
            if (S.selCard && !S.sel.length && idle) { setPicked(null); dispatch({ type: 'cancelAction' }); }
          }} style={tall ? { width: w, minHeight: h, zoom: k, '--cell': `${cell}px` } : { width: w, height: h, transform: `scale(${k})`, transformOrigin: '0 0', '--cell': `${cell}px` }}>
            <div data-keep className={cn('z-[46] flex items-center gap-1.5', tall ? 'justify-end' : 'absolute right-3 top-3')} > 
              {secondsLeft != null && <span title="Time left for this turn" className={cn('rounded-md px-2.5 py-1 text-sm font-bold tabular-nums text-white', secondsLeft <= 5 ? 'bg-red-600' : 'bg-black/30')}>⏱ {secondsLeft}s</span>}
              {S.over && !overOpen && <Button variant="ghost" className="h-10 px-3 text-sm text-white hover:bg-white/10 hover:text-white" onClick={() => setOverOpen(true)}>Game over</Button>}
              {canFull && <Button variant="ghost" className="h-10 gap-2 px-3 text-sm text-white hover:bg-white/10 hover:text-white" title={isFull ? 'Leave full screen' : 'Full screen'} aria-label={isFull ? 'Leave full screen' : 'Full screen'} onClick={toggleFull}>{isFull ? <Minimize2 className="size-5" /> : <Maximize2 className="size-5" />}</Button>}
              <Button variant="ghost" className="h-10 gap-2 px-3 text-sm text-white hover:bg-white/10 hover:text-white" onClick={() => setShowSettings(true)}><Pic name="settings" size={22} /> Settings</Button>
            </div>
            <div className={cn('grid gap-3', !tall && 'min-h-0 flex-1')} style={{ gridTemplateColumns: tall ? 'minmax(0,1fr)' : strip ? `${padX}px ${boardColW}px ${cardsW}px ${padX}px` : `${sideW}px minmax(0,1fr) ${cardsW}px`, gridTemplateRows: strip ? `minmax(0,1fr) ${stripH}px` : undefined }}>
              {playersColumn}
              {/* Middle: the board, with the selected card underneath */}
              <div ref={boardColRef} className={cn('flex min-h-0 flex-col items-center gap-3', tall && 'order-1')} style={place(2)}>
                <div className={cn('board-wrap', slots)}>
                  <div className="board">
                    {S.board.map((c, i) => {
                      // Tokens that can be taken right now glow in their own colour, like the colours a wild card may copy.
                      // A chosen card that could be reserved makes the gold tokens glow, since choosing one reserves it.
                      const chosen = selIdx.includes(i);
                      const glow = (can) => (can && myTurn && !chosen ? ' hl' : '');
                      let cls = chosen ? 'sel' : '';
                      if (pd?.type === 'pick') { const ok = c === pd.color || (pd.plus && c !== 'gold' && pd.left === 2); cls += ok ? glow(true) : ' dim'; }
                      else if (pd?.type === 'multi') cls += c === 'gold' ? ' dim' : glow(true);
                      else if (pd) cls += ' dim';
                      else if (c === 'gold') cls += glow(alsoReserve);
                      else cls += glow(idle && (S.mode || (picked === 'take' && !S.sel.length)));
                      return (
                        <div className={cn('cell', selIdx.includes(i) && 'picked')} data-cell={i} key={i}>
                          {c && <div className={hiding.includes(i) ? 'invisible' : undefined}><Token kind={c} cls={cls} size={Math.round(cell * 0.85)} onClick={guard(() => dispatch({ type: 'tok', i }))} /></div>}
                        </div>
                      );
                    })}
                  </div>
                  <div className={cn('boardbtns', slots)} style={{ fontSize: cell * 0.155 }}>
                    {buttons.map((b) => (
                      <button key={b.label} type="button" title={b.title} disabled={b.disabled} onClick={b.onClick} className={cn('woodbtn', b.go && 'go')} style={{ fontSize: labelSize(b.label, b.go && !b.disabled), ...(b.col ? { gridColumn: b.col } : {}) }}>
                        {b.go && !b.disabled && <CompleteIcon size={cell * 0.18} />}{b.label}
                      </button>
                    ))}
                  </div>
                  <div className="boardscrolls" title="Scrolls on the table">
                    {Array.from({ length: S.privBoard }, (_, i) => <Scroll key={i} size={Math.round(cell * 0.42)} />)}
                  </div>
                </div>

                {(perk || prompt) && (
                  <div className={cn('hintbox flex min-h-[76px] shrink-0 items-center px-8 py-4 font-bold leading-snug', S.toast && !perk ? 'text-amber-300' : 'text-white')} style={{ width: cell * 5.9615, fontSize: cell * 0.155 }}>
                    {perk ?? prompt}
                  </div>
                )}
              </div>

              {/* Right: all the cards */}
              {/* On a phone the enlarged card fills the empty space at the right of the shop (beside the royal or
                  counterfeiter row and the level 3 row), or sits above the shop when that space is too small. */}
              {tall && previewCard && !previewBox && <div className="order-3 flex justify-center"><Magnified key={previewCard.id} id={previewCard.id}>{previewArt(w * 0.5, vp.vh * 0.45 / k)}</Magnified></div>}
              <div data-zone="pyr" className={cn('compact-cards relative flex min-h-0 flex-col gap-3 overflow-hidden', tall ? 'order-3' : '-mt-0.5')} ref={cardsRef} style={{ '--z': cardZoom * zs, ...place(3) }}>
                <div className="rowline">
                  {/* The expansion keeps more royal cards face down; a counterfeiter power can bring them out. */}
                  {S.rdeck.length > 0 && <CardBack level="royal" count={S.rdeck.length} />}
                  {S.royals.map((r, i) => (
                    <RoyalCard key={r.id} card={r} glow={pd?.type === 'royal' && myTurn} selected={royalPick === i} onClick={look(r, () => pd?.type === 'royal' && myTurn && setRoyalPick(i))} />
                  ))}
                  {!S.royals.length && <span className="text-xs text-muted-foreground">All claimed</span>}
                </div>
                {S.exp && (
                  <div className="rowline">
                    {S.cdeck.length > 0 && <CardBack level="cf" label="CF" count={S.cdeck.length} onClick={guard(() => dispatch({ type: 'card', src: 'cdeck' }))} />}
                    {S.crow.map((c, i) => (
                      <Dealt key={c.id} fresh={dealt.includes(c.id)} level="cf">
                        <CfCard card={c} selected={(S.selCard?.src === 'cf' && S.selCard.i === i) || early?.id === c.id}
                          afford={plans(c) || pd?.type === 'freeCf'} onClick={look(c, () => pdispatch({ type: 'card', src: 'cf', i }))} />
                      </Dealt>
                    ))}
                  </div>
                )}
                {[2, 1, 0].map((l) => (
                  <div className="rowline" key={l}>
                    {S.decks[l].length > 0 && <CardBack level={l + 1} label={`L${l + 1}`} count={S.decks[l].length} onClick={guard(() => dispatch({ type: 'card', src: 'deck', l }))} />}
                    {S.pyr[l].map((c, i) => (
                      <Dealt key={c.id} fresh={dealt.includes(c.id)} level={l + 1}>
                        <JewelCard card={c} selected={(S.selCard?.src === 'pyr' && S.selCard.l === l && S.selCard.i === i) || early?.id === c.id}
                          afford={plans(c)} onClick={look(c, () => pdispatch({ type: 'card', src: 'pyr', l, i }))} />
                      </Dealt>
                    ))}
                  </div>
                ))}
                {/* Last in the shop, so the first row keeps its spacing when the enlarged card appears. */}
                {tall && previewCard && previewBox && (
                  <div className="pointer-events-none absolute z-20 flex items-center justify-center" style={{ ...previewBox, '--z': 1 }}>
                    <Magnified key={previewCard.id} id={previewCard.id}>{previewArt(previewBox.width, previewBox.height)}</Magnified>
                  </div>
                )}
                {pd?.type === 'peek' && (
                  <div className="rowline">
                    {/* Online, the player who is not peeking gets the three cards hidden, so they see their backs. */}
                    {pd.cards.map((c, i) => (c ? <JewelCard key={c.id} card={c} afford={myTurn} onClick={() => dispatch({ type: 'peekPick', i })} /> : <CardBack key={`peek${i}`} level={pd.l + 1} />))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {createPortal(<Flights flights={flights} onLanded={landed} scroller={scrollRef.current} />, document.body)}
      {previewCard && !tall && createPortal(
        <div className="pointer-events-none fixed right-3 z-[70]" style={{ top: 64 }}>
          <Magnified key={previewCard.id} id={previewCard.id}>
          {previewArt(vp.vw * 0.5, vp.vh * 0.5)}
          </Magnified>
        </div>,
        document.body,
      )}
      {showRules && <Rules exp={exp} onClose={() => setShowRules(false)} />}
      {showSettings && (
        <GameSettings
          title="Settings"
          inGame
          local={session.mode === 'device'}
          locked={online}
          current={{ exp: !!session.exp, randomCards: !!session.randomCards, randomRoyals: !!session.randomRoyals }}
          onRestart={(o) => { setShowSettings(false); onRestart(o); }}
          onViewChange={online ? (v) => dispatch({ type: 'view', ...v }) : undefined}
          onClose={() => setShowSettings(false)}
        >
          {online && (
            <div className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm">
              <span className="text-muted-foreground">Game code</span>
              <span className="font-bold tracking-[0.2em]">{session.code}</span>
              <button type="button" onClick={copyCode} className="text-muted-foreground hover:text-foreground" title="Copy the code">
                {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
              </button>
            </div>
          )}
          <div className="flex flex-col items-center gap-2">
            {[
              ['log', 'Log', () => setShowLog(true)],
              ['rules', 'Rules', () => setShowRules(true)],
              ...(online ? [] : [['start-over', 'Start over', restart]]),
              ['resign', 'Resign', resign],
              ['leave-game', 'Leave game', leave],
            ].map(([icon, label, run]) => (
              <Button key={label} variant="outline" className="gap-2" onClick={() => { setShowSettings(false); run(); }}><Pic name={icon} size={20} /> {label}</Button>
            ))}
          </div>
        </GameSettings>
      )}

      <Dialog open={showLog} onOpenChange={setShowLog}>
        <DialogContent className="sm:max-w-lg" aria-describedby={undefined}>
          <DialogHeader><DialogTitle>Game log</DialogTitle></DialogHeader>
          <GameLog S={S} />
        </DialogContent>
      </Dialog>

      <Dialog open={!!ask} onOpenChange={(o) => !o && setAsk(null)}>
        <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
          <DialogHeader><DialogTitle>{shownAsk?.title}</DialogTitle></DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAsk(null)}>Cancel</Button>
            <Button onClick={() => { const f = ask.onYes; setAsk(null); f(); }}>{shownAsk?.yes}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={S.awaitingFirst && !S.over} onOpenChange={() => {}}>
        <DialogContent className="sm:max-w-md" showCloseButton={false} aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>Who goes first?</DialogTitle>
            <p className="flex items-center gap-1.5 text-sm text-muted-foreground">The player who goes second gets a scroll.</p>
          </DialogHeader>
          {online && seat !== 0 ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Waiting for {S.players[0].name} to choose.</p>
          ) : coin ? (
            <CoinFlip winner={coin.winner} names={[S.players[0].name, S.players[1].name]} onDone={() => { const w = coin.winner; setCoin(null); dispatch({ type: 'chooseFirst', player: w }); }} />
          ) : (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                {[0, 1].map((i) => (
                  <Button key={i} variant="outline" className="h-auto py-4" onClick={() => dispatch({ type: 'chooseFirst', player: i })}>
                    <span className="text-base font-semibold">{S.players[i].name} goes first</span>
                  </Button>
                ))}
              </div>
              <Button variant="secondary" className="w-full" onClick={() => setCoin({ winner: crypto.getRandomValues(new Uint8Array(1))[0] & 1 })}>
                <Pic name="coin-gold-1" size={22} /> Flip a coin
              </Button>
            </div>
          )}
          {/* Nothing has been played yet, so leaving needs no question; an online game can still be rejoined. */}
          {!coin && <Button variant="outline" className="w-full gap-2" onClick={onExit}><Pic name="leave-game" size={20} /> Leave game</Button>}
        </DialogContent>
      </Dialog>

      <Dialog open={!!S.over && overOpen} onOpenChange={setOverOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Game over</DialogTitle>
            <DialogDescription>{S.resigned != null ? `${S.players[S.resigned].name} resigned. ` : ''}{S.over} wins{winText ? ` with ${winText}` : ''}!</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={onExit}>Back to home</Button>
            {!online && <Button onClick={newGame}>Play again</Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
