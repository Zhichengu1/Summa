// Period views — the same numbers laid out over time, so a change is visible at a
// glance: true single quarters for fundamentals, and day/week/month/quarter steps for
// the price. Pure transforms, no I/O.
import { METRICS, seriesFor, totalRevenueFacts, yoyGrowth, type Metric, type Point } from "./fundamentals";
import type { DailyPrice, FinancialFact, PeriodType } from "../types";

const DAY = 86_400_000;
const days = (a: string, b: string) => (new Date(b).getTime() - new Date(a).getTime()) / DAY;

const REPORTED = "summa_ReportedQuarter";
const EPS_TOLERANCE = 0.05;

// ─── Single quarters ────────────────────────────────────────────────────────────

/** Averages and balances: they describe a moment, so quarters can't be subtracted. */
const isPointInTime = (f: FinancialFact) =>
  /WeightedAverageNumber/.test(f.concept) || (/CashCashEquivalents|CashAndCashEquivalents/.test(f.concept) && !/IncreaseDecrease/.test(f.concept));

/**
 * The same facts with "quarterly" meaning ONE quarter. The warehouse holds the 10-Q's
 * fiscal year-to-date figures and no Q4, so Q2 and Q3 are the difference between two
 * year-to-date figures and Q4 is the full year minus nine months. A quarter that can't
 * be derived is left out, and so is a fiscal year whose revenue contradicts itself
 * (the source tagged different revenue lines in different filings).
 *
 * Where the warehouse has the filer's own three-month figure (`summa_ReportedQuarter…`),
 * that replaces the subtraction. EPS can't be subtracted when the share count moved, so a
 * derived EPS that disagrees with net income ÷ shares is left out.
 */
export function toSingleQuarters(all: FinancialFact[]): FinancialFact[] {
  const facts = all.filter((f) => !f.concept.startsWith(REPORTED));
  const reported = new Map(all.filter((f) => f.concept.startsWith(REPORTED) && f.value != null)
    .map((f) => [`${f.concept.slice(REPORTED.length)}|${f.period_end}`, f.value!]));
  const yearEnds = Array.from(new Set(facts.filter((f) => f.period_type === "annual" && f.statement === "income").map((f) => f.period_end))).sort();
  /** Fiscal-year start and quarter number (1-4) of a period end. */
  const locate = (end: string): { start: string; q: number } | null => {
    const start = yearEnds.filter((y) => days(y, end) > 20).at(-1);
    if (!start) return null;
    const q = Math.round(days(start, end) / 91.3);
    return q >= 1 && q <= 4 ? { start, q } : null;
  };

  const split = (rows: FinancialFact[]): FinancialFact[] => {
    const cum = new Map<string, FinancialFact>();   // fiscal-year start | quarter → cumulative row
    for (const f of rows) {
      const at = f.value == null ? null : locate(f.period_end);
      if (at && (f.period_type === "annual") === (at.q === 4)) cum.set(`${at.start}|${at.q}`, f);
    }
    return Array.from(cum.entries()).flatMap(([key, f]) => {
      const [start, q] = key.split("|");
      const kind = f.concept === concept ? "Revenue" : f.concept === "us-gaap_NetIncomeLoss" ? "NetIncome" : METRICS.epsDiluted.exact(f) ? "EPSDiluted" : null;
      const own = (r: FinancialFact | undefined) => (kind && r ? reported.get(`${kind}|${r.period_end}`) : undefined);
      if (q !== "4" && own(f) != null) return [{ ...f, period_type: "quarterly" as const, value: own(f)! }];
      if (q === "4" && kind) {
        const parts = ["1", "2", "3"].map((n) => own(cum.get(`${start}|${n}`)));
        if (parts.every((v) => v != null)) return [{ ...f, period_type: "quarterly" as const, value: f.value! - parts.reduce<number>((s, v) => s + v!, 0) }];
      }
      const prev = q === "1" ? 0 : cum.get(`${start}|${Number(q) - 1}`)?.value;
      const value = isPointInTime(f) ? f.value : prev == null ? null : f.value! - prev;
      return value == null ? [] : [{ ...f, period_type: "quarterly" as const, value }];
    });
  };

  const byConcept = new Map<string, FinancialFact[]>();
  const out: FinancialFact[] = [];
  // One concept for total revenue throughout, or a change of tag would break the chain.
  const total = totalRevenueFacts(facts), totals = new Set(total.values());
  const concept = Array.from(totals).sort((a, b) => b.period_end.localeCompare(a.period_end))[0]?.concept;
  for (const raw of facts) {
    const f = concept && totals.has(raw) ? { ...raw, concept } : raw;
    if (f.period_type === "annual") out.push(f);
    if (f.statement === "balance") out.push({ ...f, period_type: "quarterly" });
    else byConcept.set(`${f.statement}|${f.concept}`, [...(byConcept.get(`${f.statement}|${f.concept}`) ?? []), f]);
  }
  const derived = Array.from(byConcept.values()).flatMap(split);
  const on = (m: Metric) => new Map(seriesFor(derived, "income", "quarterly", m).map((p) => [p.period, p.value]));
  const income = on(METRICS.netIncome), shares = on(METRICS.sharesOutstanding);
  const quarters = derived.filter((f) => {
    if (!METRICS.epsDiluted.exact(f) || reported.has(`EPSDiluted|${f.period_end}`) || locate(f.period_end)?.q === 1) return true;
    const ni = income.get(f.period_end), sh = shares.get(f.period_end);
    return !!ni && !!sh && Math.abs(f.value! / (ni / sh) - 1) <= EPS_TOLERANCE;
  });

  const revenue = new Map<string, number[]>();
  for (const p of seriesFor(quarters, "income", "quarterly", METRICS.revenue)) {
    const at = locate(p.period);
    if (at) revenue.set(at.start, [...(revenue.get(at.start) ?? []), p.value]);
  }
  const unreliable = new Set(Array.from(revenue.entries()).filter(([, v]) => {
    const avg = v.reduce((s, x) => s + x, 0) / v.length;
    return v.some((x) => x < 0 || (avg > 250e6 && (x < avg * 0.25 || x > avg * 2.5)));
  }).map(([start]) => start));

  return [...out, ...quarters.filter((f) => f.statement !== "income" || !unreliable.has(locate(f.period_end)?.start ?? ""))];
}

// ─── Results over time ──────────────────────────────────────────────────────────

export type ResultRow = {
  label: string; fmt: "usd" | "eps" | "pct" | "delta";
  values: (number | null)[];
  /** A change of the row above, not a figure of its own. */
  sub?: boolean;
};
export type ResultsMatrix = { periods: string[]; rows: ResultRow[] };

/** Key results by period, oldest first. For quarters pass toSingleQuarters(facts). */
export function resultsOverTime(facts: FinancialFact[], type: PeriodType, count: number): ResultsMatrix {
  const get = (st: FinancialFact["statement"], m: Metric) => seriesFor(facts, st, type, m);
  const rev = get("income", METRICS.revenue), eps = get("income", METRICS.epsDiluted), ni = get("income", METRICS.netIncome);
  const periods = Array.from(new Set([...rev, ...eps, ...ni].map((p) => p.period))).sort().slice(-count);
  const on = (s: Point[]) => { const m = new Map(s.map((p) => [p.period, p.value])); return periods.map((p) => m.get(p) ?? null); };
  const growth = (s: Point[]) => { const g = yoyGrowth(s); return on(s.flatMap((p, i) => (g[i] == null ? [] : [{ period: p.period, value: g[i]! }]))); };
  const revenue = on(rev);
  const margin = (s: Point[]) => on(s).map((v, i) => (v != null && revenue[i] ? (v / revenue[i]!) * 100 : null));
  const ocf = on(get("cashflow", METRICS.operatingCF)), capex = on(get("cashflow", METRICS.capex));

  const rows: ResultRow[] = [
    { label: "Revenue", fmt: "usd", values: revenue },
    { label: "Change vs year ago", fmt: "delta", values: growth(rev), sub: true },
    { label: "Net income", fmt: "usd", values: on(ni) },
    { label: "Change vs year ago", fmt: "delta", values: growth(ni), sub: true },
    { label: "Earnings per share", fmt: "eps", values: on(eps) },
    { label: "Change vs year ago", fmt: "delta", values: growth(eps), sub: true },
    { label: "Gross margin", fmt: "pct", values: margin(get("income", METRICS.grossProfit)) },
    { label: "Operating margin", fmt: "pct", values: margin(get("income", METRICS.operatingIncome)) },
    { label: "Net margin", fmt: "pct", values: margin(ni) },
    { label: "Free cash flow", fmt: "usd", values: ocf.map((v, i) => (v != null && capex[i] != null ? v - Math.abs(capex[i]!) : null)) },
    { label: "Cash", fmt: "usd", values: on(get("balance", METRICS.cash)) },
    { label: "Long-term debt", fmt: "usd", values: on(get("balance", METRICS.longTermDebt)) },
  ];
  return { periods, rows: rows.filter((r) => r.values.some((v) => v != null)) };
}

// ─── Price over time ────────────────────────────────────────────────────────────

export type PriceStep = "day" | "week" | "month" | "quarter";
export type StepChange = { key: string; label: string; close: number; chg: number };

const fmt = (iso: string, o: Intl.DateTimeFormatOptions) => new Date(iso).toLocaleDateString("en-US", { timeZone: "UTC", ...o });

function bucket(date: string, step: PriceStep): { key: string; label: string } {
  const d = new Date(date);
  if (step === "day") return { key: date, label: fmt(date, { month: "short", day: "numeric" }) };
  if (step === "week") {
    const monday = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10);
    return { key: monday, label: fmt(monday, { month: "short", day: "numeric" }) };
  }
  const y = date.slice(0, 4), yy = `'${date.slice(2, 4)}`;
  if (step === "month") return { key: date.slice(0, 7), label: `${fmt(date, { month: "short" })} ${yy}` };
  const q = Math.floor(d.getUTCMonth() / 3) + 1;
  return { key: `${y}Q${q}`, label: `Q${q} ${yy}` };
}

/** Close-to-close change for each of the last `count` steps, oldest first. */
export function priceSteps(prices: DailyPrice[], step: PriceStep, count = 12): StepChange[] {
  const ends: { key: string; label: string; close: number }[] = [];
  for (const p of prices) {
    if (p.close == null) continue;
    const b = bucket(p.date.slice(0, 10), step), last = ends[ends.length - 1];
    if (last?.key === b.key) last.close = p.close; else ends.push({ ...b, close: p.close });
  }
  return ends.flatMap((e, i) => (i > 0 && ends[i - 1].close ? [{ ...e, chg: (e.close / ends[i - 1].close - 1) * 100 }] : [])).slice(-count);
}
