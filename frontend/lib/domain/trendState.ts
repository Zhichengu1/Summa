// Trend state + daily attention list — the pure logic behind the dashboard.
//
//   • readTrend     → one company's trend, from where its last close sits against
//                     the 50- and 200-day averages, plus the short-term moves
//   • attentionFor  → what actually CHANGED for that company (this session's price
//                     events, the last week's catalysts, a report coming up)
//
// Deliberately factual: a state is a description of price vs its averages, never a
// buy/sell call. Everything is derived from the company_summary row (its `spark` is
// the last 60 closes) and the watchlist pulse slices, so nothing here fetches.
import { buildEventLog } from "./events";
import type { CompanyData, Direction } from "./pulse";
import { fmtDelta } from "../utils/format";

export type TrendState = "up" | "pullback" | "recovering" | "down";

/** Strongest first — the order the board's filter and legend use. */
export const TREND_STATES: { key: TrendState; label: string; dir: Direction; desc: string }[] = [
  { key: "up",         label: "Uptrend",    dir: "bull",    desc: "Above both the 50-day and 200-day average" },
  { key: "pullback",   label: "Pullback",   dir: "flag",    desc: "Below the 50-day but still above the 200-day average" },
  { key: "recovering", label: "Recovering", dir: "neutral", desc: "Back above the 50-day but still below the 200-day average" },
  { key: "down",       label: "Downtrend",  dir: "bear",    desc: "Below both the 50-day and 200-day average" },
];

export type TrendInput = {
  last: number | null; chg1d: number | null; offHigh: number | null;
  pct50: number | null; pct200: number | null;
  rsi: number | null; volX: number | null;
  cross: "golden" | "death" | null; high52: boolean; low52: boolean;
  spark: number[]; asOf: string | null;
};

export type TrendRead = TrendInput & {
  state: TrendState | null;                  // null until 200 sessions of history exist
  chg5d: number | null; chg1m: number | null;
  ma50: "reclaimed" | "lost" | null;         // closed across the 50-day THIS session
  traded: boolean;                           // false = no volume, so RSI etc. mean nothing
};

/** % change over the last `n` sessions of an ascending close series. */
export function changeOver(closes: number[], n: number): number | null {
  const then = closes[closes.length - 1 - n];
  return then ? ((closes[closes.length - 1] - then) / then) * 100 : null;
}

/** Did the latest close cross its 50-day average (vs the session before)? */
function cross50(closes: number[]): TrendRead["ma50"] {
  const n = closes.length;
  if (n < 51) return null;
  const avg = (end: number) => closes.slice(end - 50, end).reduce((s, v) => s + v, 0) / 50;
  const above = closes[n - 1] > avg(n), wasAbove = closes[n - 2] > avg(n - 1);
  return above === wasAbove ? null : above ? "reclaimed" : "lost";
}

export function readTrend(t: TrendInput): TrendRead {
  const { pct50, pct200 } = t;
  const state: TrendState | null = pct50 == null || pct200 == null ? null
    : pct200 >= 0 ? (pct50 >= 0 ? "up" : "pullback")
    : pct50 >= 0 ? "recovering" : "down";
  return {
    ...t, state,
    chg5d: changeOver(t.spark, 5), chg1m: changeOver(t.spark, 21),
    ma50: cross50(t.spark), traded: t.volX !== 0,
  };
}

// ─── What needs a look ──────────────────────────────────────────────────────────

export type AttentionItem = { label: string; dir: Direction; detail: string; weight: number };

const BIG_MOVE_PCT = 4;      // same threshold as the backend dip watch
const CATALYST_DAYS = 7;
const EARNINGS_DAYS = 14;

/** Price events from the latest session; standing conditions (RSI) weigh least. */
function priceItems(t: TrendRead): AttentionItem[] {
  if (!t.traded) return [];
  const out: AttentionItem[] = [];
  const add = (label: string, dir: Direction, detail: string, weight: number) => out.push({ label, dir, detail, weight });
  if (t.cross === "golden") add("Golden cross", "bull", "50-day average crossed above the 200-day in the last 5 sessions", 4);
  if (t.cross === "death") add("Death cross", "bear", "50-day average crossed below the 200-day in the last 5 sessions", 4);
  if (t.ma50 === "lost") add("Lost 50-day", "bear", "Closed below the 50-day average after closing above it the session before", 3);
  if (t.ma50 === "reclaimed") add("Reclaimed 50-day", "bull", "Closed above the 50-day average after closing below it the session before", 3);
  if (t.high52) add("52-wk high", "bull", "Highest close of the last 52 weeks", 3);
  if (t.low52) add("52-wk low", "bear", "Lowest close of the last 52 weeks", 3);
  if (t.chg1d != null && Math.abs(t.chg1d) >= BIG_MOVE_PCT) {
    add(`${fmtDelta(t.chg1d)} day`, t.chg1d > 0 ? "bull" : "bear", `Moved ${BIG_MOVE_PCT}% or more in the last session`, 3);
  }
  if (t.volX != null && t.volX >= 2) add(`Volume ${t.volX.toFixed(1)}×`, "flag", "Traded at least twice its 30-day average volume", 2);
  if (t.rsi != null && t.rsi >= 70) add(`RSI ${t.rsi.toFixed(0)} overbought`, "flag", "14-day RSI at or above 70: the run may be stretched", 1);
  if (t.rsi != null && t.rsi <= 30) add(`RSI ${t.rsi.toFixed(0)} oversold`, "flag", "14-day RSI at or below 30: the drop may be stretched", 1);
  return out;
}

/** Events from the last week, newest per kind. Routine items and insider sales are noise here. */
function catalystItems(d: CompanyData, now: number): AttentionItem[] {
  const seen = new Set<string>();
  const out: AttentionItem[] = [];
  for (const e of buildEventLog(d)) {
    const age = now - new Date(e.date).getTime();
    if (!(age >= 0 && age <= CATALYST_DAYS * 86_400_000)) continue;
    if (e.impact === "low" || (e.category === "Insider" && e.dir !== "bull") || seen.has(e.short)) continue;
    seen.add(e.short);
    out.push({ label: e.short, dir: e.dir, detail: [e.headline, e.detail].filter(Boolean).join(". "), weight: e.impact === "high" ? 4 : 2 });
  }
  return out;
}

/** Everything worth a look for one company today, most important first. */
export function attentionFor(
  t: TrendRead | undefined, d: CompanyData, earningsInDays: number | null, now = Date.now(),
): AttentionItem[] {
  const out = [...(t ? priceItems(t) : []), ...catalystItems(d, now)];
  if (earningsInDays != null && earningsInDays >= 0 && earningsInDays <= EARNINGS_DAYS) {
    out.push({
      label: earningsInDays === 0 ? "Earnings ~today" : `Earnings ~${earningsInDays}d`, dir: "flag",
      detail: "Next report, estimated from the company's own reporting cadence", weight: 3,
    });
  }
  return out.sort((a, b) => b.weight - a.weight);
}
