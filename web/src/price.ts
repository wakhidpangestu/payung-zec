// Hitungan yang sama dengan kontrak dan dokumen konsep. Tidak menyentuh layar, jadi gampang dites.
import daily from "./zec-daily.json" with { type: "json" };

export const COVER = 100;
export const FLOOR = 0.8;
export const MAX_PAYOUT = 30;
export const DAYS = 7;

export const closes: readonly number[] = daily.closes;
export const today = closes.length - 1;
export const spot = closes[today]!;

export function dateOf(index: number): Date {
  return new Date(Date.parse(daily.from) + index * 86_400_000);
}

/** Ganti rugi satu tiket, sama dengan payoutFor di PayungPool. */
export function payout(start: number, end: number): number {
  return Math.min(MAX_PAYOUT, Math.max(0, COVER * FLOOR - (COVER * end) / start));
}

function volatility(prices: readonly number[], at: number, days: number): number {
  const returns: number[] = [];
  for (let i = at - days + 1; i <= at; i++) returns.push(Math.log(prices[i]! / prices[i - 1]!));
  const mean = returns.reduce((a, b) => a + b, 0) / days;
  const variance = returns.reduce((a, b) => a + (b - mean) ** 2, 0) / (days - 1);
  return Math.sqrt(variance * 365);
}

function normalCdf(x: number): number {
  // Abramowitz-Stegun 7.1.26, galat di bawah 1,5e-7.
  const t = 1 / (1 + (0.3275911 * Math.abs(x)) / Math.SQRT2);
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp((-x * x) / 2);
  return x >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

function put(strike: number, sigma: number): number {
  const s = sigma * Math.sqrt(DAYS / 365);
  const d1 = (Math.log(1 / strike) + (s * s) / 2) / s;
  return strike * normalCdf(s - d1) - normalCdf(-d1);
}

/** Premi satu tiket kalau dijual pada hari ke-`at`. Memakai data sampai 90 hari sebelumnya. */
export function premium(at = today, prices = closes): number {
  const sigma = Math.max(volatility(prices, at, 30), volatility(prices, at, Math.min(90, at)), 0.8);
  const fair = COVER * (put(FLOOR, sigma) - put(FLOOR - MAX_PAYOUT / COVER, sigma));
  return Math.max(0.5, Math.ceil(fair * 1.25 * 100) / 100);
}

export interface Week {
  start: number;
  prices: readonly number[]; // hari 0 sampai 7
  payout: number;
}

export function week(start: number): Week {
  const prices = closes.slice(start, start + DAYS + 1);
  return { start, prices, payout: payout(prices[0]!, prices[DAYS]!) };
}

/** Setahun terakhir: satu minggu untuk setiap hari mulai. */
export const year: readonly Week[] = Array.from({ length: 365 }, (_, i) => week(today - DAYS - 364 + i));

const lowest = (w: Week) => Math.min(...w.prices) / w.prices[0]!;
const change = (w: Week) => Math.abs(w.prices[DAYS]! / w.prices[0]! - 1);

export const presets = {
  crash: year.find((w) => w.prices[0] === 609.69)!,
  calm: year.reduce((a, b) => (change(b) + 1 - lowest(b) < change(a) + 1 - lowest(a) ? b : a)),
  rebound: year.filter((w) => lowest(w) < FLOOR && w.payout === 0).reduce((a, b) => (lowest(b) < lowest(a) ? b : a)),
};
