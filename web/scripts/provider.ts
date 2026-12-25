// Untung rugi penyedia dana kalau tiket dijual tiap hari sejak 2019: npm run provider
// Hasilnya dibahas di docs/PROVIDER.md.
import history from "./zec-history.json" with { type: "json" };
import { DAYS, MAX_PAYOUT, payout, premium } from "../src/price.ts";

const KEEP = 0.9; // sisanya potongan produk, FEE_PERCENT di PayungPool
const CAPITAL = MAX_PAYOUT * 2; // dana per tiket: cadangan paling banyak setengah dana
const FIRST = 90; // premi butuh 90 hari data
const POOL = 1000;
const PER_DAY = 2; // 8 rombongan tumpang tindih x 2 tiket = 16 tiket, muat di $1.000

export interface Round {
  day: string; // hari penjualan dibuka
  premium: number;
  cancelled: boolean; // harga bergerak lebih dari 10% selama penjualan
  start: number;
  end: number;
  payout: number;
  profit: number;
}

export const prices: readonly number[] = history.closes;
export const dayOf = (i: number) => new Date(Date.parse(history.from) + i * 86_400_000).toISOString().slice(0, 10);

/** Premi dipasang hari ke-t, penjualan sehari penuh, lalu perlindungan 7 hari. Urutannya sama dengan kontrak. */
export const rounds: readonly Round[] = Array.from({ length: prices.length - FIRST - 1 - DAYS }, (_, i) => {
  const t = FIRST + i;
  const start = prices[t + 1]!;
  const end = prices[t + 1 + DAYS]!;
  const cancelled = Math.abs(start / prices[t]! - 1) > 0.1;
  const price = premium(t, prices);
  const paid = cancelled ? 0 : payout(start, end);
  return { day: dayOf(t), premium: price, cancelled, start, end, payout: paid, profit: cancelled ? 0 : KEEP * price - paid };
});

const sum = (list: readonly Round[], f: (r: Round) => number) => list.reduce((a, r) => a + f(r), 0);

function pool(list: readonly Round[], tickets: number) {
  let total = 0, peak = 0, fall = 0;
  for (const r of list) {
    total += tickets * r.profit;
    peak = Math.max(peak, total);
    fall = Math.max(fall, peak - total);
  }
  return { total, fall };
}

export function summary(all: readonly Round[]) {
  const live = all.filter((r) => !r.cancelled);
  const mean = (f: (r: Round) => number) => sum(live, f) / live.length;
  const { total, fall } = pool(all, PER_DAY);
  return {
    rounds: all.length,
    cancelled: 1 - live.length / all.length,
    premium: mean((r) => r.premium),
    payout: mean((r) => r.payout),
    profit: mean((r) => r.profit),
    paying: mean((r) => Number(r.payout > 0)),
    breakEven: mean((r) => r.payout) / KEEP,
    /** Berapa kali lebih banyak tiket yang boleh laku di rombongan rugi sebelum untungnya habis. */
    skew: sum(live, (r) => Math.max(0, r.profit)) / sum(live, (r) => Math.max(0, -r.profit)),
    poolProfit: total,
    poolYearly: total / (all.length / 365) / POOL,
    poolFall: fall,
  };
}

/** Rombongan terburuk, satu untuk setiap jatuhnya harga. */
export function worst(count: number): Round[] {
  const picked: Round[] = [];
  for (const r of [...rounds].sort((a, b) => a.profit - b.profit)) {
    if (picked.length === count) break;
    if (picked.every((p) => Math.abs(Date.parse(p.day) - Date.parse(r.day)) > 10 * 86_400_000)) picked.push(r);
  }
  return picked;
}

if (process.argv[1]?.endsWith("provider.ts")) {
  const usd = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toFixed(2)}`;
  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
  const row = (period: string, list: readonly Round[]) => {
    const s = summary(list);
    return {
      period, rounds: s.rounds, cancelled: pct(s.cancelled), premium: usd(s.premium), payout: usd(s.payout),
      profit: usd(s.profit), "rounds that pay": pct(s.paying), "break-even premium": usd(s.breakEven),
      [`profit on $${POOL}`]: usd(s.poolProfit), "deepest fall": usd(s.poolFall),
    };
  };
  const years = [...new Set(rounds.map((r) => r.day.slice(0, 4)))];
  const priced = (from: number, to: number) => rounds.filter((r) => r.premium >= from && r.premium < to);
  console.log(`${rounds.length} rounds, opened ${rounds[0]!.day} to ${rounds.at(-1)!.day}. Averages are per ticket.\n`);
  console.table([
    row("all", rounds),
    row("last 365", rounds.slice(-365)),
    ...years.map((y) => row(y, rounds.filter((r) => r.day.startsWith(y)))),
    row("premium under $1", priced(0, 1)),
    row("premium $1 to $2", priced(1, 2)),
    row("premium $2 to $3", priced(2, 3)),
    row("premium $3 and up", priced(3, Infinity)),
  ]);
  console.log("\nWorst rounds, one per crash");
  console.table(worst(6).map((r) => ({
    opened: r.day, change: pct(r.end / r.start - 1), premium: usd(r.premium), payout: usd(r.payout), profit: usd(r.profit),
    "of the capital": pct(r.profit / CAPITAL),
  })));
  // Satu rombongan berisi 16 tiket setiap 8 hari, untuk delapan kemungkinan hari mulai.
  const falls = Array.from({ length: 8 }, (_, first) => pool(rounds.filter((_, i) => i % 8 === first), 8 * PER_DAY).fall);
  console.log(`One batch of 16 every 8 days: deepest fall ${usd(Math.min(...falls))} to ${usd(Math.max(...falls))}, depending on the first day.`);
  for (const [name, list] of [["all", rounds], ["last 365", rounds.slice(-365)]] as const) {
    const s = summary(list);
    console.log(`${name}: ${pct(s.poolYearly)} a year if every ticket sells, ${pct(s.poolYearly / 10)} if one in ten sells. ` +
      `Breaks even if losing rounds sell ${s.skew.toFixed(1)} times as many tickets.`);
  }
}
