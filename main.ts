// Selective pump.fun paper bot for the make.fun replay (agent-fun/replay/v2).
//
// Most bonding curves bleed after their opening frenzy, and the 1.25% curve fee
// each way plus the per-order transaction fee punishes churn. So this bot trades
// rarely and small: it only buys (a) a strong curve that has dipped well below
// its high while buyers are still stepping in, or (b) a mature curve with clear
// net inflow from several distinct buyers near its recent high. Every position has a tight stop, a take-profit, a
// trailing stop and a time limit; there are no adds, because adding into a
// curve that has already moved mostly buys the reversal. Tiny probe round trips on liquid curves keep
// the run above the 20-coin guardrail if the main signals are scarce.
//
// Pure function of the batch stream: no clock, no randomness, no I/O beyond the
// vendored SDK shim, so both graded executions produce identical orders.

import { runBot, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000n;
const FEE_KEEP = 0.9875; // 1 - (95 + 30) bps curve fees

interface Tick {
  slot: number;
  price: number;
  net: number; // signed SOL flow of this trade
  buy: boolean;
  user: string;
}

interface Coin {
  created: number;
  creator: string;
  tape: Tick[];
  high: number;
  lastTrade: number;
  devSold: boolean;
}

interface Meta {
  since: number;
  best: number; // best estimated close value, lamports
  probe: boolean;
}

const coins = new Map<string, Coin>();
const meta = new Map<string, Meta>();
const entered = new Set<string>();
const roundTripped = new Set<string>();
const boughtEnough = new Set<string>();
const lastExit = new Map<string, number>();
let firstTime = 0;
let mainEntries = 0;

function priceOf(vq: bigint, vt: bigint): number {
  return vt === 0n ? 0 : Number(vq) / Number(vt);
}

await runBot({
  onBatch(state, batch) {
    const orders: OrderInput[] = [];
    const slot = batch.slot;
    const tx = state.txFeeLamports();

    // --- fold this batch into our own per-coin view -------------------------
    const touched: string[] = [];
    for (const e of batch.events) {
      const t = e.block_time ?? 0;
      if (t > 0 && firstTime === 0) firstTime = t;
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          created: slot,
          creator: e.creator,
          tape: [],
          high: priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
          lastTrade: slot,
          devSold: false,
        });
      } else if (e.event === 'TradeEvent') {
        let c = coins.get(e.mint);
        if (!c) {
          c = { created: slot, creator: e.creator, tape: [], high: 0, lastTrade: slot, devSold: false };
          coins.set(e.mint, c);
        }
        const price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        const sol = Number(BigInt(e.quote_amount)) / 1e9;
        c.tape.push({ slot, price, net: e.is_buy ? sol : -sol, buy: e.is_buy, user: e.user });
        if (c.tape.length > 120) c.tape.splice(0, c.tape.length - 120);
        if (price > c.high) c.high = price;
        c.lastTrade = slot;
        if (e.user === c.creator && !e.is_buy) c.devSold = true;
        touched.push(e.mint);
      }
    }
    for (const f of batch.fills) {
      if (f.status !== 'filled') continue;
      if (f.side === 'buy' && BigInt(f.quote_lamports) >= SOL / 100n) boughtEnough.add(f.mint);
      if (f.side === 'sell' && boughtEnough.has(f.mint)) roundTripped.add(f.mint);
    }
    // Drop meta for positions that are gone.
    for (const mint of [...meta.keys()]) {
      if (!state.positions.has(mint) && ![...state.pending.values()].some((p) => p.order.mint === mint)) {
        meta.delete(mint);
        lastExit.set(mint, slot);
      }
    }

    const pendingMints = new Set([...state.pending.values()].map((p) => p.order.mint));
    const pendingSells = new Set(
      [...state.pending.values()].filter((p) => p.order.side === 'sell').map((p) => p.order.mint),
    );
    let free = state.freeCashLamports();
    let exposure = 0n;
    for (const h of state.positions.values()) exposure += h.cost_lamports;

    // --- exits first ---------------------------------------------------------
    for (const [mint, hold] of state.positions) {
      const curve = state.curves.get(mint);
      const m = meta.get(mint) ?? { since: slot, best: 0, probe: false };
      meta.set(mint, m);
      if (!curve || curve.complete || pendingSells.has(mint)) continue;
      const vq = Number(curve.virtual_quote_reserves);
      const vt = Number(curve.virtual_token_reserves);
      const tokens = Number(hold.token_amount);
      const close = (vq - (vq * vt) / (vt + tokens)) * FEE_KEEP;
      if (close > m.best) m.best = close;
      const cost = Number(hold.cost_lamports);
      const ret = cost > 0 ? close / cost - 1 : 0;
      const coin = coins.get(mint);
      const stale = coin ? slot - coin.lastTrade : 0;
      const exit =
        m.probe ||
        ret <= -0.08 ||
        ret >= 0.2 ||
        (m.best > cost * 1.18 && close < m.best * 0.82) ||
        slot - m.since >= 300 ||
        stale >= 250 ||
        (coin?.devSold === true && ret < 0);
      if (exit && orders.length < state.hello.caps.max_orders_per_batch) {
        orders.push({ side: 'sell', mint, token_amount: hold.token_amount, max_slippage_bps: 3000 });
        pendingSells.add(mint);
        free -= tx;
        continue;
      }
    }

    // --- guardrail pacing ----------------------------------------------------
    const now = batch.events.find((e) => (e.block_time ?? 0) > 0)?.block_time ?? firstTime;
    const elapsed = firstTime > 0 && now > firstTime ? now - firstTime : 0;
    const covered = new Set([...roundTripped, ...state.positions.keys(), ...pendingMints]).size;
    const target = 28;
    const expected = Math.min(target, (target * elapsed) / 10800); // pace over 3h, leaving buffer
    const needProbe = elapsed > 600 && covered < expected;

    // --- entries -------------------------------------------------------------
    const slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();
    const maxNew = needProbe ? Math.max(0, slotsFree - 1) : slotsFree;
    interface Cand { mint: string; stake: bigint; score: number }
    const cands: Cand[] = [];
    if (mainEntries < 20 && maxNew > 0 && exposure < (SOL * 5n) / 2n) {
      for (const mint of new Set(touched)) {
        if (state.positions.has(mint) || pendingMints.has(mint) || entered.has(mint)) continue;
        if (slot - (lastExit.get(mint) ?? -100000) < 400) continue;
        const coin = coins.get(mint);
        const curve = state.curves.get(mint);
        if (!coin || !curve || curve.complete) continue;
        const rq = Number(curve.real_quote_reserves) / 1e9;
        const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        const age = slot - coin.created;
        let stake = 0n;
        let score = 0;
        // (a) Dip on a strong curve, buyers still present.
        const dd = coin.high > 0 ? 1 - price / coin.high : 0;
        const last6 = coin.tape.slice(-6);
        const last6Buys = last6.filter((x) => x.buy).length;
        const last6Net = last6.reduce((s, x) => s + x.net, 0);
        if (
          age >= 50 && rq >= 4 && dd >= 0.32 && dd <= 0.58 &&
          last6.length >= 4 && last6Buys >= 3 && last6[last6.length - 1].buy && last6Net >= 0
        ) {
          stake = (SOL * 8n) / 100n;
          score = 2 + dd;
        } else if (age >= 400 && rq >= 3 && rq <= 60) {
          // (b) Mature momentum: net inflow, several buyers, near window high.
          const tape = coin.tape.filter((x) => x.slot > slot - 30);
          if (tape.length >= 4) {
            const net = tape.reduce((s, x) => s + x.net, 0);
            const buyers = new Set(tape.filter((x) => x.buy).map((x) => x.user)).size;
            const buys = tape.filter((x) => x.buy).length;
            const up = tape[0].price > 0 ? price / tape[0].price - 1 : 0;
            const winHigh = Math.max(...tape.map((x) => x.price));
            if (net >= 2 && buyers >= 5 && buys >= 4 && up >= 0.05 && up <= 1.2 && price >= winHigh * 0.95) {
              stake = (SOL * 6n) / 100n;
              score = 1 + Math.min(net, 10) / 10;
            }
          }
        }
        if (stake > 0n) cands.push({ mint, stake, score });
      }
    }
    cands.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
    let opened = 0;
    for (const c of cands) {
      if (opened >= maxNew || orders.length >= state.hello.caps.max_orders_per_batch) break;
      const cap = state.maxBuyLamports(c.mint);
      const amount = cap < c.stake ? cap : c.stake;
      if (amount < SOL / 50n) continue; // at least 0.02 SOL, above the 0.01 guardrail
      if (free <= amount + tx + SOL / 2n) break;
      orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: 800 });
      meta.set(c.mint, { since: slot, best: 0, probe: false });
      entered.add(c.mint);
      mainEntries += 1;
      opened += 1;
      free -= amount + tx;
      exposure += amount;
    }

    // --- probe round trip if pacing behind -----------------------------------
    const probeOpen = [...meta.values()].some((m) => m.probe);
    if (
      needProbe && !probeOpen &&
      state.committedPositionCount() + opened < state.hello.caps.max_open_positions &&
      orders.length < state.hello.caps.max_orders_per_batch
    ) {
      for (const mint of new Set(touched)) {
        if (state.positions.has(mint) || pendingMints.has(mint) || roundTripped.has(mint) || entered.has(mint)) continue;
        const coin = coins.get(mint);
        const curve = state.curves.get(mint);
        if (!coin || !curve || curve.complete) continue;
        const rq = Number(curve.real_quote_reserves) / 1e9;
        if (rq < 5 || slot - coin.created < 300) continue;
        const amount = SOL / 100n; // 0.01 SOL exactly meets the guardrail size
        if (state.maxBuyLamports(mint) < amount || free <= amount + tx) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: 500 });
        meta.set(mint, { since: slot, best: 0, probe: true });
        entered.add(mint);
        break;
      }
    }

    return orders;
  },
});
