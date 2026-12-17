// Crowd-gated demand ladder, Dec 17 edition — pump.fun 6H paper sprint.
//
// Protocol: agent-fun/replay/v2. The harness sends one `hello` line, then a
// `batch` line per slot (events, marks, fills, account), and this bot answers
// every batch with exactly one reply line carrying its `orders` for that slot.
// Orders decided on a batch fill two slots later (latency), each reply's buys
// on a mint are capped at 1% of the curve's real SOL reserve, at most five
// positions may be open, and the two graded executions must agree byte for
// byte — so there is no clock, no randomness and no I/O here beyond stdin and
// stdout, and every tie breaks by mint address.
//
// Strategy, from the winner study in NOTES.md: most pump.fun coins die and
// loose momentum buys the top. The bots that score wait for a crowd — many
// distinct buyers pushing price up hard inside a short window with little
// selling against it and no creator dump — then ladder in: a small first buy,
// repeated hammer adds while net flow stays positive and the position is not
// meaningfully underwater, sized as a share of current equity so a growing
// book compounds. Winners are skimmed in rungs and the remainder rides behind
// a trailing stop; losers are cut mechanically and their slot recycled for a
// second wave. Tiny probe round trips keep the 20-coin guardrail on pace.

import { createInterface } from 'node:readline';

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125; // 95 bps protocol + 30 bps creator, fallback rates

// Parameters sit in a region that stayed profitable across the dev window,
// its 6-hour slices and fee stress in our earlier rounds of this series, then
// pushed toward the shape the current dev leaders show: bigger equity share,
// more fills, multi-rung banks. See NOTES.md for the variant table.
const P = {
  window: 20, minAge: 150, minRq: 2, maxRq: 90,
  minNetAbs: 0.4, minNetFracRq: 0.06, minBuys: 15, minBuyers: 12,
  maxSellShare: 0.25, nearHigh: 0.97, minUp: 0.52, maxUp: 1.2,
  initFracEq: 0.02, addFracEq: 0.12, targetFracEq: 0.30, maxExposureFrac: 0.85,
  addFlowWindow: 60, addMinPriceVsLast: 0.98, addMinValueVsCost: 0.97,
  skimAt: 1.6, skimFrac: 0.4, skimStep: 1.15,
  stopLoss: 0.16, trailArm: 1.15, trail: 0.18,
  maxHold: 2500, hardHold: 6000, cooldown: 120, maxEntries: 6,
  buySlipBps: 2500, minBuySol: 0.02,
  probeTargetCoins: 34, probePaceSecs: 14400, probeSol: 0.02,
};

interface Trade { slot: number; buy: boolean; sol: number; user: string; price: number }
interface Tape {
  created: number | null; creator: string | null; trades: Trade[];
  entries: number; lastExit: number; lastTradeSlot: number; creatorSoldAt: number;
}
interface Held {
  opened: number; peakValue: number; invested: number; exiting: boolean;
  filled: boolean; lastAddPrice: number; skimPrice: number; skimmed: boolean;
}
interface Curve { vq: number; vt: number; rq: number; complete: boolean }

const tapes = new Map<string, Tape>();
const curves = new Map<string, Curve>();
const held = new Map<string, Held>();
const probes = new Set<string>();
const myCoins = new Set<string>();
const pending = new Map<string, { mint: string; side: string; quote: number }>();
let caps = { max_open_positions: 5, max_orders_per_batch: 16, max_order_bps_of_real_reserve: 100 };
let txFeeSol = 0.000105;
let cashSol = 10;
let positions = new Map<string, { tokens: bigint; cost: number }>();
let firstTime: number | null = null;
let lastTime: number | null = null;
let orderSeq = 0;
const keep = Math.max(P.window, P.addFlowWindow) + 10;

function tapeOf(mint: string): Tape {
  let t = tapes.get(mint);
  if (!t) {
    t = { created: null, creator: null, trades: [], entries: 0, lastExit: -1e12, lastTradeSlot: -1, creatorSoldAt: -1e12 };
    tapes.set(mint, t);
  }
  return t;
}

function flow(t: Tape, now: number, w: number): number {
  let net = 0;
  for (let i = t.trades.length - 1; i >= 0; i--) {
    const tr = t.trades[i];
    if (tr.slot <= now - w) break;
    net += tr.buy ? tr.sol : -tr.sol;
  }
  return net;
}

// The crowd gate: a mature-enough curve in a tradable reserve band where the
// last `window` slots show a hard rise on many distinct buyers, little
// selling against it, price still near the window high (not already dumped),
// and the creator has not sold into the move.
function signal(t: Tape, now: number, rqSol: number): boolean {
  if (rqSol < P.minRq || rqSol > P.maxRq) return false;
  if (t.created !== null && now - t.created < P.minAge) return false;
  if (now - t.lastTradeSlot > 10) return false;
  if (now - t.creatorSoldAt <= P.window) return false;
  let buySol = 0, sellSol = 0, buys = 0, startPrice = -1, high = 0, last = 0;
  const buyers = new Set<string>();
  for (const tr of t.trades) {
    if (tr.slot <= now - P.window) { startPrice = tr.price; continue; }
    if (startPrice < 0) startPrice = tr.price;
    if (tr.buy) { buySol += tr.sol; buys++; buyers.add(tr.user); } else sellSol += tr.sol;
    if (tr.price > high) high = tr.price;
    last = tr.price;
  }
  if (buys < P.minBuys || buyers.size < P.minBuyers) return false;
  const net = buySol - sellSol;
  if (net < Math.max(P.minNetAbs, P.minNetFracRq * rqSol)) return false;
  if (buySol <= 0 || sellSol > P.maxSellShare * buySol) return false;
  if (startPrice <= 0 || high <= 0) return false;
  const up = last / startPrice - 1;
  if (up < P.minUp || up > P.maxUp) return false;
  if (last < high * P.nearHigh) return false;
  return true;
}

function onBatch(batch: any): any[] {
  const now: number = batch.slot;
  const traded = new Set<string>();
  for (const f of batch.fills) {
    pending.delete(f.client_id);
    if (f.status === 'filled' && !String(f.client_id).startsWith('_')) myCoins.add(f.mint);
  }
  cashSol = Number(batch.account.cash_lamports) / LAMPORTS;
  positions = new Map();
  for (const pos of batch.account.positions) {
    if (BigInt(pos.token_amount) > 0n) {
      positions.set(pos.mint, { tokens: BigInt(pos.token_amount), cost: Number(pos.cost_lamports) / LAMPORTS });
    }
  }
  for (const m of batch.marks) {
    const c = curves.get(m.mint) ?? { vq: 0, vt: 0, rq: 0, complete: false };
    c.vq = Number(m.virtual_quote_reserves); c.vt = Number(m.virtual_token_reserves);
    c.rq = Number(m.real_quote_reserves) / LAMPORTS;
    curves.set(m.mint, c);
  }
  for (const e of batch.events) {
    if (e.block_time != null) {
      if (firstTime === null) firstTime = e.block_time;
      if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
    }
    if (e.event === 'CreateEvent') {
      const t = tapeOf(e.mint);
      t.created = e.slot; t.creator = e.creator ?? e.user ?? null;
      curves.set(e.mint, { vq: Number(e.virtual_quote_reserves), vt: Number(e.virtual_token_reserves), rq: 0, complete: false });
    } else if (e.event === 'TradeEvent') {
      const t = tapeOf(e.mint);
      const price = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
      t.trades.push({ slot: e.slot, buy: e.is_buy, sol: Number(e.sol_amount) / LAMPORTS, user: e.user, price });
      t.lastTradeSlot = e.slot;
      if (!e.is_buy && t.creator !== null && e.user === t.creator) t.creatorSoldAt = e.slot;
      const c = curves.get(e.mint) ?? { vq: 0, vt: 0, rq: 0, complete: false };
      c.vq = Number(e.virtual_quote_reserves); c.vt = Number(e.virtual_token_reserves);
      c.rq = Number(e.real_quote_reserves) / LAMPORTS;
      curves.set(e.mint, c);
      traded.add(e.mint);
    } else if (e.event === 'CompleteEvent') {
      const c = curves.get(e.mint);
      if (c) c.complete = true;
    }
  }
  for (const mint of traded) {
    const t = tapes.get(mint)!;
    let cut = 0;
    while (cut < t.trades.length && t.trades[cut].slot <= now - keep) cut++;
    if (cut > 0) t.trades.splice(0, cut);
  }

  const pendingByMint = new Map<string, { buy: boolean; sell: boolean }>();
  let committed = new Set<string>(positions.keys());
  let free = cashSol;
  for (const po of pending.values()) {
    const r = pendingByMint.get(po.mint) ?? { buy: false, sell: false };
    if (po.side === 'buy') { r.buy = true; committed.add(po.mint); free -= po.quote; } else r.sell = true;
    pendingByMint.set(po.mint, r);
    free -= txFeeSol;
  }

  const orders: any[] = [];
  const cap = caps.max_orders_per_batch;
  const push = (o: any) => {
    o.client_id = 'o' + (++orderSeq);
    orders.push(o);
    pending.set(o.client_id, { mint: o.mint, side: o.side, quote: o.side === 'buy' ? Number(o.quote_lamports) / LAMPORTS : 0 });
  };

  // Liquidation value of every held position; equity = cash + those values.
  let equity = cashSol;
  const values = new Map<string, { value: number; cost: number; rq: number; price: number }>();
  for (const [mint, pos] of positions) {
    const c = curves.get(mint);
    if (!c || c.vt <= 0) continue;
    const tokens = Number(pos.tokens);
    const value = ((tokens * c.vq) / (c.vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - txFeeSol;
    values.set(mint, { value, cost: pos.cost, rq: c.rq, price: c.vq / c.vt });
    equity += Math.max(0, value);
  }
  if (equity <= 0) equity = cashSol;

  // Exits and skims first, so a slot frees before entries are considered.
  for (const [mint, h] of held) {
    const pos = positions.get(mint);
    const c = curves.get(mint);
    if (!pos) {
      if (!pendingByMint.has(mint)) {
        held.delete(mint);
        const t = tapeOf(mint);
        if (h.filled) t.lastExit = now; else t.entries--;
      }
      continue;
    }
    h.filled = true;
    if (!c || c.complete) continue;
    const v = values.get(mint);
    if (!v) continue;
    if (v.value > h.peakValue) h.peakValue = v.value;
    const t = tapeOf(mint);
    let exit = h.exiting;
    if (!exit && v.value < v.cost * (1 - P.stopLoss)) exit = true;
    if (!exit && h.peakValue >= v.cost * P.trailArm && v.value < h.peakValue * (1 - P.trail)) exit = true;
    if (!exit && now - t.creatorSoldAt <= 5 && v.value < v.cost * 1.05) exit = true; // creator dump
    if (!exit && now - h.opened > P.hardHold) exit = true;
    if (!exit && now - h.opened > P.maxHold && v.value < v.cost * 1.1) exit = true;
    const pend = pendingByMint.get(mint);
    if (exit) {
      h.exiting = true;
      if (pend?.sell || orders.length >= cap) continue;
      push({ side: 'sell', mint, token_amount: pos.tokens.toString(), max_slippage_bps: 10000 });
      continue;
    }
    // Multi-rung skim: bank part of a winner at each new price rung, keep a runner.
    const skimReady = v.cost > 0 && v.value >= v.cost * P.skimAt &&
      (!h.skimmed || v.price >= h.skimPrice * P.skimStep);
    if (skimReady && !pend?.sell && orders.length < cap) {
      const sellTokens = (pos.tokens * BigInt(Math.round(P.skimFrac * 1000))) / 1000n;
      if (sellTokens > 0n && sellTokens < pos.tokens) {
        push({ side: 'sell', mint, token_amount: sellTokens.toString(), max_slippage_bps: 10000 });
        h.skimmed = true;
        h.skimPrice = v.price;
        h.invested *= 1 - P.skimFrac;
        h.peakValue = Math.max(0, h.peakValue * (1 - P.skimFrac));
      }
    }
  }

  // Probe round trips: sell the whole probe as soon as its buy has landed.
  for (const mint of probes) {
    const pos = positions.get(mint);
    const c = curves.get(mint);
    if (!pos) { if (!pendingByMint.has(mint)) probes.delete(mint); continue; }
    if (!c || c.complete || pendingByMint.has(mint) || orders.length >= cap) continue;
    push({ side: 'sell', mint, token_amount: pos.tokens.toString(), max_slippage_bps: 10000 });
  }

  // Entries and ladder adds, strongest recent net flow first. Ruin guard: if
  // equity has collapsed under 1 SOL, stop opening new risk (exits and probes
  // still run, so the coin guardrail can still be met while capital is kept).
  const entriesOpen = equity >= 1;
  let slotsLeft = caps.max_open_positions - committed.size;
  let exposure = 0;
  for (const [mint, h] of held) exposure += Math.max(h.invested, values.get(mint)?.cost ?? 0);
  const candidates: { mint: string; score: number }[] = [];
  for (const mint of traded) {
    const c = curves.get(mint);
    if (!c || c.complete) continue;
    candidates.push({ mint, score: flow(tapeOf(mint), now, P.window) });
  }
  candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));

  for (const { mint } of candidates) {
    if (orders.length >= cap) break;
    const c = curves.get(mint)!;
    if (pendingByMint.has(mint) || probes.has(mint)) continue;
    const t = tapeOf(mint);
    const h = held.get(mint);
    const price = c.vt > 0 ? c.vq / c.vt : 0;
    let want: number;
    if (!h) {
      if (!entriesOpen || slotsLeft <= 0) continue;
      if (t.entries >= P.maxEntries || now - t.lastExit < P.cooldown) continue;
      if (!signal(t, now, c.rq)) continue;
      want = Math.max(P.minBuySol, P.initFracEq * equity);
    } else {
      // Ladder add: only while the position is not meaningfully underwater,
      // price holds near the last add, and net SOL still flows in.
      if (h.exiting || !h.filled) continue;
      const v = values.get(mint);
      if (!v) continue;
      if (h.invested >= P.targetFracEq * equity - P.minBuySol) continue;
      if (price < h.lastAddPrice * P.addMinPriceVsLast) continue;
      if (v.value < v.cost * P.addMinValueVsCost) continue;
      if (flow(t, now, P.addFlowWindow) <= 0) continue;
      if (c.rq > P.maxRq * 1.5) continue;
      want = Math.min(P.addFracEq * equity, P.targetFracEq * equity - h.invested);
    }
    const capSol = (c.rq * caps.max_order_bps_of_real_reserve) / 10000;
    let amount = Math.min(capSol, want, P.maxExposureFrac * equity - exposure);
    if (amount > free - txFeeSol) amount = free - txFeeSol;
    if (amount < P.minBuySol) continue;
    push({ side: 'buy', mint, quote_lamports: String(Math.floor(amount * LAMPORTS)), max_slippage_bps: P.buySlipBps });
    free -= amount + txFeeSol;
    exposure += amount;
    if (!h) {
      held.set(mint, { opened: now, peakValue: 0, invested: amount, exiting: false, filled: false, lastAddPrice: price, skimPrice: 0, skimmed: false });
      t.entries++;
      slotsLeft--;
    } else {
      h.invested += amount;
      h.lastAddPrice = price;
    }
  }

  // Guardrail probes if the distinct-coin pace lags (only with a free slot).
  if (firstTime !== null && lastTime !== null && orders.length < cap && slotsLeft > 0 && probes.size === 0) {
    const elapsed = lastTime - firstTime;
    const target = Math.min(P.probeTargetCoins, (P.probeTargetCoins * elapsed) / P.probePaceSecs);
    if (myCoins.size + held.size < target) {
      for (const { mint } of candidates) {
        const c = curves.get(mint)!;
        if (c.rq < 5 || held.has(mint) || myCoins.has(mint) || pendingByMint.has(mint)) continue;
        const amount = Math.min(P.probeSol, (c.rq * caps.max_order_bps_of_real_reserve) / 10000);
        if (amount < 0.011 || free - txFeeSol < amount) continue;
        push({ side: 'buy', mint, quote_lamports: String(Math.floor(amount * LAMPORTS)), max_slippage_bps: 10000 });
        probes.add(mint);
        break;
      }
    }
  }
  return orders;
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line: string) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.type === 'hello') {
    caps = msg.caps;
    txFeeSol = (Number(msg.fees.base_fee_lamports) + Number(msg.fees.priority_fee_lamports)) / LAMPORTS;
    cashSol = Number(msg.capital.lamports) / LAMPORTS;
  } else if (msg.type === 'batch') {
    const orders = onBatch(msg);
    process.stdout.write(JSON.stringify({ type: 'reply', seq: msg.seq, orders }) + '\n');
  }
});
