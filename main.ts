// Momentum memecoin paper-trading bot for make.fun's pumpfun-replay/v2.
// Strategy, built from the dev dataset (2-3 Nov 2026, 1222 mints):
//   - Buy a young curve (age <= 3600 slots) only while it is actually
//     moving: price up >= 5% AND real SOL reserve up >= 15% over the last
//     150 slots. Most new curves bleed from the first trade on, so the
//     filter waits for proof of demand instead of sniping the creation.
//   - One 0.01 SOL trade per mint, ever; at most 5 open positions.
//     Small size keeps a losing trade cheap (fees alone are ~4.6% of a
//     0.01 SOL round trip) and keeps drawdown low.
//   - Exit on +100% take-profit, a 10% trailing stop from the peak price,
//     or 1800 slots after entry, whichever comes first.
//   - Deterministic: no clock, no environment, no Math.random. Every
//     decision is a pure function of the harness batches (the seed is
//     unused because the strategy needs no randomness).
import { runBot } from './vendor/makefun-bot.ts';
import type { Batch, BotState, Curve, OrderInput } from './vendor/makefun-bot.ts';

const WINDOW_SLOTS = 150; // momentum lookback, in slots
const MOM_PCT = 0.05; // price must rise >= 5% over the window
const RES_GROWTH = 0.15; // real SOL reserve must grow >= 15% over the window
const BUY_LAMPORTS = 10_000_000n; // 0.01 SOL per trade
const RESERVE_MIN = 1_000_000_000n; // only curves with >= 1.0 SOL real reserve
const TRAIL = 0.10; // trailing stop: sell 10% below the peak price
const TAKE_PROFIT = 1.0; // sell when the price doubles from the entry cost
const EXIT_AGE = 1800; // slots after entry, then close whatever is left
const MAX_AGE = 3600; // never buy a curve older than this (slots)
const HIST_KEEP = 4000; // slots of price history kept per curve
const BUY_SLIPPAGE_BPS = 1000; // 10% max slippage on a buy
const SELL_SLIPPAGE_BPS = 3000; // 30% max slippage on a sell
const MAX_OPEN = 5; // harness cap on open positions

interface Snap {
  slot: number;
  price: number; // lamports per token (virtual quote / virtual token)
  reserve: bigint; // real SOL reserve, lamports
}

interface CoinInfo {
  created: number; // slot of the CreateEvent batch
  hist: Snap[];
  entrySlot: number | null; // slot the bot bought, null until it does
}

// Price of a curve in lamports per token, or null when it cannot be priced.
function priceOf(curve: Curve): number | null {
  if (curve.virtual_token_reserves === 0n) return null;
  return Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
}

const info = new Map<string, CoinInfo>();
const traded = new Set<string>(); // mints bought once, never bought again
const peak = new Map<string, number>(); // highest price seen since entry

// Fold one batch of chain events into the per-curve price history.
// One snapshot per slot per curve (a curve can carry several events in one
// batch; they all price at the same post-batch reserves, so one entry is
// enough and keeps the history small).
function track(state: BotState, batch: Batch): void {
  for (const e of batch.events) {
    const mint = e.mint;
    if (e.event === 'CreateEvent') {
      info.set(mint, { created: batch.slot, hist: [], entrySlot: null });
    }
    const coin = info.get(mint);
    if (coin === undefined) continue;
    const curve = state.curves.get(mint);
    if (curve === undefined) continue;
    const price = priceOf(curve);
    if (price === null || !Number.isFinite(price) || price <= 0) continue;
    const hist = coin.hist;
    if (hist.length === 0 || hist[hist.length - 1].slot !== batch.slot) {
      hist.push({ slot: batch.slot, price, reserve: curve.real_quote_reserves });
    }
    while (hist.length > 0 && hist[0].slot < batch.slot - HIST_KEEP) hist.shift();
  }
}

// Mints with a sell order still in flight (its fill has not arrived yet).
function pendingSellMints(state: BotState): Set<string> {
  const out = new Set<string>();
  for (const p of state.pending.values()) {
    if (p.order.side === 'sell') out.add(p.order.mint);
  }
  return out;
}

// Sell every held position whose exit rule fired. Returns the sell orders.
function exits(state: BotState, batch: Batch): OrderInput[] {
  const orders: OrderInput[] = [];
  const inFlight = pendingSellMints(state);
  for (const [mint, holding] of state.positions) {
    if (inFlight.has(mint)) continue; // a sell is already on its way
    const coin = info.get(mint);
    const curve = state.curves.get(mint);
    if (coin === undefined || curve === undefined) continue;
    const price = priceOf(curve);
    if (price === null || holding.token_amount === 0n) continue;
    const entry = Number(holding.cost_lamports) / Number(holding.token_amount);
    const prevPeak = peak.get(mint) ?? entry;
    const newPeak = Math.max(prevPeak, price);
    peak.set(mint, newPeak);
    let fire = false;
    if (price >= entry * (1 + TAKE_PROFIT)) fire = true;
    else if (price <= newPeak * (1 - TRAIL)) fire = true;
    else if (coin.entrySlot !== null && batch.slot - coin.entrySlot >= EXIT_AGE) fire = true;
    if (fire) {
      orders.push({
        side: 'sell',
        mint,
        token_amount: holding.token_amount,
        max_slippage_bps: SELL_SLIPPAGE_BPS,
      });
    }
  }
  return orders;
}

// Find fresh momentum candidates and buy the strongest ones first.
// `buysSent` counts buy orders already placed in this reply (sells do not
// consume a position slot: the position they close is still counted in
// committedPositionCount until its fill arrives).
function entries(state: BotState, batch: Batch, buysSent: number): OrderInput[] {
  const orders: OrderInput[] = [];
  if (state.committedPositionCount() + buysSent >= MAX_OPEN) return orders;
  const cands: { mint: string; price: number; reserve: bigint; mom: number }[] = [];
  for (const [mint, coin] of info) {
    if (state.positions.has(mint) || traded.has(mint)) continue;
    const curve = state.curves.get(mint);
    if (curve === undefined || curve.complete) continue;
    if (batch.slot - coin.created > MAX_AGE) continue;
    const hist = coin.hist;
    if (hist.length < 2) continue;
    let old: Snap | null = null;
    for (const s of hist) {
      if (s.slot >= batch.slot - WINDOW_SLOTS) {
        old = s;
        break;
      }
    }
    if (old === null) continue;
    const last = hist[hist.length - 1];
    if (last.reserve < RESERVE_MIN) continue;
    if (old.reserve <= 0n || old.price <= 0) continue;
    if (last.price < old.price * (1 + MOM_PCT)) continue;
    if (Number(last.reserve) < Number(old.reserve) * (1 + RES_GROWTH)) continue;
    cands.push({ mint, price: last.price, reserve: last.reserve, mom: last.price / old.price - 1 });
  }
  // Strongest momentum first; mint breaks ties so the order is deterministic.
  cands.sort((a, b) => (b.mom - a.mom) || (a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0));
  for (const c of cands) {
    if (state.committedPositionCount() + buysSent + orders.length >= MAX_OPEN) break;
    const cap = state.maxBuyLamports(c.mint);
    const size = cap < BUY_LAMPORTS ? cap : BUY_LAMPORTS;
    if (size < 10_000_000n) continue; // a round trip must be >= 0.01 SOL
    orders.push({
      side: 'buy',
      mint: c.mint,
      quote_lamports: size,
      max_slippage_bps: BUY_SLIPPAGE_BPS,
    });
    traded.add(c.mint);
    const coin = info.get(c.mint);
    if (coin !== undefined) coin.entrySlot = batch.slot;
    peak.set(c.mint, c.price);
  }
  return orders;
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    track(state, batch);
    const sells = exits(state, batch);
    const buys = entries(state, batch, 0);
    return [...sells, ...buys];
  },
});
