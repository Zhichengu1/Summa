// Health Scorecard — turns the raw per-company data into a plain-English read a
// non-analyst can act on: a grade per dimension a shareholder cares about, an
// overall verdict, and a sentence or two of summary. Derived entirely from data
// the cockpit already fetched — no extra Supabase load. (The Scorecard component
// in components/Scorecard.tsx renders the result of buildScorecard.)

import { latestYoY, seriesFor, yearAgo, METRICS } from "./fundamentals";
import { analyzeInsider } from "./insider";
import { distinctOfferings, isDilutive, isRecentFiling } from "./pulse";
import { fmtUSD, fmtPct, fmtDelta } from "../utils/format";
import type {
  FinancialFact, InsiderTransaction, SecuritiesOffering, LateFiling, CorporateEvent,
} from "../types";

export type Grade = "strong" | "good" | "mixed" | "weak" | "na";
export type ScoreDim = { label: string; grade: Grade; detail: string; term?: string };
export type ScorecardResult = { dims: ScoreDim[]; overall: Grade; summary: string };

export const GRADE_RANK:  Record<Grade, number> = { strong: 2, good: 1, na: 0, mixed: -1, weak: -2 };
export const GRADE_LABEL: Record<Grade, string> = { strong: "Strong", good: "Good", mixed: "Mixed", weak: "Weak", na: "—" };

/** Grade a company across six shareholder dimensions and produce an overall verdict. */
export function buildScorecard(d: {
  facts: FinancialFact[]; insider: InsiderTransaction[];
  offers: SecuritiesOffering[]; lateF: LateFiling[]; events: CorporateEvent[];
}): ScorecardResult {
  const Q = "quarterly" as const;
  const rev   = seriesFor(d.facts, "income",   Q, METRICS.revenue);
  const ni    = seriesFor(d.facts, "income",   Q, METRICS.netIncome);
  const cash  = seriesFor(d.facts, "balance",  Q, METRICS.cash);
  const debt  = seriesFor(d.facts, "balance",  Q, METRICS.longTermDebt);
  const ocf   = seriesFor(d.facts, "cashflow", Q, METRICS.operatingCF);
  const capex = seriesFor(d.facts, "cashflow", Q, METRICS.capex);
  const last = (p: { value: number }[]) => (p.length ? p[p.length - 1].value : null);

  const dims: ScoreDim[] = [];

  // Revenue growth (YoY)
  {
    const g = latestYoY(rev);
    if (g != null) {
      dims.push({
        label: "Revenue Growth", term: "YoY",
        grade: g >= 15 ? "strong" : g >= 5 ? "good" : g >= 0 ? "mixed" : "weak",
        detail: `${fmtDelta(g)} year-over-year`,
      });
    } else dims.push({ label: "Revenue Growth", grade: "na", detail: "Not enough history", term: "YoY" });
  }

  // Profitability (net margin)
  {
    const r = last(rev), n = last(ni);
    if (r && n != null) {
      const m = (n / r) * 100;
      dims.push({
        label: "Profitability", term: "Net Margin",
        grade: m >= 15 ? "strong" : m >= 5 ? "good" : m > 0 ? "mixed" : "weak",
        detail: `${fmtPct(m)} net margin`,
      });
    } else dims.push({ label: "Profitability", grade: "na", detail: "No earnings data", term: "Net Margin" });
  }

  // Balance sheet (cash vs long-term debt)
  {
    const c = last(cash);
    if (c != null) {
      // Debt must be from the same date as the cash; a missing line is not zero debt.
      const dbt = debt.find((p) => p.period === cash[cash.length - 1].period)?.value ?? null;
      const ratio = dbt == null ? null : dbt > 0 ? c / dbt : Infinity;
      dims.push({
        label: "Balance Sheet", term: "Long-Term Debt",
        grade: ratio == null ? "na" : ratio >= 1.5 ? "strong" : ratio >= 0.8 ? "good" : ratio >= 0.4 ? "mixed" : "weak",
        detail: dbt == null ? `${fmtUSD(c)} cash; long-term debt not reported separately` : dbt > 0 ? `${fmtUSD(c)} cash vs ${fmtUSD(dbt)} debt` : `${fmtUSD(c)} cash, minimal debt`,
      });
    } else dims.push({ label: "Balance Sheet", grade: "na", detail: "No balance-sheet data" });
  }

  // Cash generation (free cash flow)
  {
    const o = last(ocf);
    const spent = capex.find((p) => p.period === ocf[ocf.length - 1]?.period)?.value ?? null;
    if (o != null && spent == null) {
      dims.push({ label: "Cash Generation", term: "Free Cash Flow", grade: "na", detail: `${fmtUSD(o)} operating cash; capital spending not reported separately` });
    } else if (o != null) {
      const fcf = o - Math.abs(spent ?? 0);
      const prevO = yearAgo(ocf)?.value ?? null, prevFcf = prevO != null ? prevO - Math.abs(yearAgo(capex)?.value ?? 0) : null;
      const grade: Grade = fcf <= 0 ? "weak" : (prevFcf != null && fcf > prevFcf ? "strong" : "good");
      dims.push({ label: "Cash Generation", term: "Free Cash Flow", grade, detail: `${fmtUSD(fcf)} free cash flow` });
    } else dims.push({ label: "Cash Generation", grade: "na", detail: "No cash-flow data", term: "Free Cash Flow" });
  }

  // Insider sentiment (last 30 days) — open-market conviction only. Cluster
  // buying is the strongest tell; routine grants/options/tax sales don't count.
  {
    const ins = analyzeInsider(d.insider);
    if (ins.clusterBuy) {
      dims.push({ label: "Insider Sentiment", term: "Cluster buying", grade: "strong",
        detail: `Cluster buy — ${ins.distinctBuyers} insiders bought ${fmtUSD(ins.buyValue)} open-market` });
    } else if (ins.anyOpenMarket) {
      const net = ins.netOpenMarket;
      dims.push({ label: "Insider Sentiment", term: "Open-market buy",
        grade: net > 0 ? "good" : net < 0 ? "weak" : "mixed",
        detail: net >= 0 ? `Net open-market buying (${fmtUSD(net, { sign: true })})` : `Net open-market selling (${fmtUSD(net, { sign: true })})` });
    } else if (ins.routineValue > 0) {
      dims.push({ label: "Insider Sentiment", term: "Insider", grade: "mixed",
        detail: "Routine grants / options only — no open-market trades" });
    } else {
      dims.push({ label: "Insider Sentiment", grade: "na", detail: "No insider trades in the last 30 days", term: "Insider" });
    }
  }

  // Risk flags (late filings, restatements, dilution)
  {
    const restate = d.events.some((e) => e.event_class === "restatement" && isRecentFiling(e.event_date ?? e.filed_at));
    const recentOffers = distinctOfferings(d.offers).filter((o) => isDilutive(o) && isRecentFiling(o.filed_at));
    const late = d.lateF.some((l) => isRecentFiling(l.filed_at));
    const grade: Grade = (late || restate) ? "weak" : recentOffers.length ? "mixed" : "strong";
    const detail = late ? "Late-filing notice in the last 30 days"
      : restate ? "Financial restatement in the last 30 days"
      : recentOffers.length ? `${recentOffers.length} securities offering${recentOffers.length > 1 ? "s" : ""} (dilution) in the last 30 days`
      : "Nothing filed in the last 30 days";
    dims.push({ label: "Risk Flags", grade, detail, term: "NT 10-K" });
  }

  // Overall = average of graded dimensions.
  const graded = dims.filter((x) => x.grade !== "na");
  const avg = graded.length ? graded.reduce((s, x) => s + GRADE_RANK[x.grade], 0) / graded.length : 0;
  const overall: Grade = !graded.length ? "na" : avg >= 1.1 ? "strong" : avg >= 0.3 ? "good" : avg >= -0.6 ? "mixed" : "weak";

  // Plain-English summary.
  const wins = dims.filter((x) => x.grade === "strong" || x.grade === "good").map((x) => x.label.toLowerCase());
  const worries = dims.filter((x) => x.grade === "weak" || x.grade === "mixed");
  const verdict = { strong: "looks financially healthy", good: "is in reasonable shape", mixed: "is a mixed picture", weak: "shows signs of strain", na: "can't be assessed yet" }[overall];
  let summary = `On the numbers it has reported, this company ${verdict}.`;
  if (wins.length) summary += ` Strengths: ${wins.slice(0, 3).join(", ")}.`;
  if (worries.length) summary += ` Watch: ${worries.map((w) => `${w.label.toLowerCase()} (${w.detail.toLowerCase()})`).slice(0, 2).join("; ")}.`;
  summary += " Not investment advice — a read of the filings, not the share price.";

  return { dims, overall, summary };
}
