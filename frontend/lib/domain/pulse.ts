// Pulse — the directional signals shared by the company page and the watchlist views,
// plus the per-company data bundle they are derived from.
//
//   • buildSignals → one company's directional, forward-looking signals
//
// The event side (what happened, in readable form) lives in events.ts. No I/O, no JSX.
import { latestYoY, seriesFor, yearAgo, METRICS } from "./fundamentals";
import { fmtUSD, fmtPct, fmtDelta } from "../utils/format";
import { isRecent } from "../utils/window";
import { analyzeInsider } from "./insider";
import { derivePriceKpis } from "./prices";
import { deriveTechnicals } from "./technicals";
import type {
  FinancialFact, EarningsEvent, InsiderTransaction, InstitutionalHolding,
  BeneficialOwnership, SecuritiesOffering, LateFiling, CorporateEvent, DailyPrice,
} from "../types";

export type Direction = "bull" | "bear" | "neutral" | "flag";
export type Signal = { label: string; status: string; dir: Direction; detail: string; date?: string };

// Everything a company's pulse is derived from. All slices optional so callers
// can pass only what they fetched.
export type CompanyData = {
  facts?: FinancialFact[];
  earnings?: EarningsEvent[];
  insider?: InsiderTransaction[];
  holdings?: InstitutionalHolding[];
  beneficial?: BeneficialOwnership[];
  offers?: SecuritiesOffering[];
  lateF?: LateFiling[];
  events?: CorporateEvent[];
  prices?: DailyPrice[];
};

/** Bond sales don't dilute shareholders; everything else on the offerings feed can. */
export const isDilutive = (o: SecuritiesOffering): boolean => !/debt/i.test(o.offering_type ?? "");

/** "OfferingType.FIRM_COMMITMENT" → "Firm commitment" (unknown types fall back to the form). */
export function offeringLabel(o: SecuritiesOffering): string {
  const t = (o.offering_type ?? "").replace(/^OfferingType\./, "").replace(/_?OFFERING$/, "").replace(/_/g, " ").toLowerCase();
  return !t || t === "unknown" ? (o.form ?? "Securities") : t === "atm" ? "ATM" : t[0].toUpperCase() + t.slice(1);
}

/**
 * Offerings without the preliminary prospectus of a bond sale: it is filed days before
 * the final one, with no amount and no debt label, and would read as a share sale.
 */
export function distinctOfferings(offers: SecuritiesOffering[]): SecuritiesOffering[] {
  const debt = offers.filter((o) => !isDilutive(o) && o.filed_at).map((o) => new Date(o.filed_at!).getTime());
  return offers.filter((o) => !isDilutive(o) || !!o.amount || !o.filed_at
    || !debt.some((t) => { const gap = t - new Date(o.filed_at!).getTime(); return gap >= 0 && gap <= 7 * 86_400_000; }));
}

export const isRecentFiling = (iso: string | null | undefined): boolean =>
  isRecent(iso);

/** Distill the data domains into directional, forward-looking signals. */
export function buildSignals(d: CompanyData): Signal[] {
  const out: Signal[] = [];
  const facts = d.facts ?? [];

  // Guidance direction — the most forward-looking single field we have.
  const guided = (d.earnings ?? []).find((e) => e.guidance_action);
  if (guided?.guidance_action) {
    const g = guided.guidance_action;
    out.push({
      label: "Guidance", status: g[0].toUpperCase() + g.slice(1),
      dir: g === "raised" ? "bull" : g === "lowered" || g === "withdrawn" ? "bear" : "neutral",
      detail: "Management's latest forward guidance action",
      date: guided.reported_date ?? guided.filed_at ?? undefined,
    });
  }

  // Revenue momentum — fiscal year to date vs. the same period a year ago.
  const rev = seriesFor(facts, "income", "quarterly", METRICS.revenue);
  const revG = latestYoY(rev);
  if (revG != null) {
    out.push({
      label: "Revenue Momentum", status: `${fmtDelta(revG)} YoY`,
      dir: revG >= 0 ? "bull" : "bear", detail: "Fiscal year-to-date revenue vs. the same period a year ago",
      date: rev[rev.length - 1].period,
    });
  }

  // Net-margin trend — year to date vs. the same period a year ago.
  const ni = seriesFor(facts, "income", "quarterly", METRICS.netIncome);
  if (rev.length && ni.length) {
    const m = (r?: number, n?: number) => (r && n != null ? (n / r) * 100 : null);
    const cur  = m(rev.at(-1)?.value, ni.at(-1)?.value);
    const prev = m(yearAgo(rev)?.value, yearAgo(ni)?.value);
    if (cur != null && prev != null) {
      const dlt = cur - prev;
      out.push({
        label: "Net Margin", status: `${fmtPct(cur)} (${dlt >= 0 ? "+" : ""}${dlt.toFixed(1)}pt)`,
        dir: dlt >= 0 ? "bull" : "bear", detail: "Year-to-date profitability vs. a year ago",
        date: rev.at(-1)?.period,
      });
    }
  }

  // Insider conviction — open-market buys/sells only (grants, option exercises,
  // and tax-withholding sales are excluded as non-discretionary). Cluster buying
  // (≥3 distinct insiders buying) is the strongest single insider tell.
  const ins = analyzeInsider(d.insider ?? []);
  const insDate = (d.insider ?? [])
    .map((t) => t.transaction_date ?? t.filed_at)
    .filter((x): x is string => !!x)
    .sort()
    .at(-1);
  if (ins.clusterBuy) {
    out.push({
      label: "Insider Cluster Buy", status: `${ins.distinctBuyers} insiders buying`,
      dir: "bull",
      detail: `${ins.distinctBuyers} distinct insiders bought ${fmtUSD(ins.buyValue)} on the open market (30 days)`,
      date: insDate,
    });
  } else if (ins.anyOpenMarket) {
    const buying = ins.netOpenMarket >= 0;
    out.push({
      label: "Insider Flow · 30d", status: buying ? "Net buying" : "Net selling",
      dir: buying ? "bull" : "bear",
      detail: `${fmtUSD(ins.netOpenMarket, { sign: true })} net open-market · ${ins.distinctBuyers} buyer${ins.distinctBuyers === 1 ? "" : "s"} / ${ins.distinctSellers} seller${ins.distinctSellers === 1 ? "" : "s"}`,
      date: insDate,
    });
  } else if (ins.routineValue > 0) {
    out.push({
      label: "Insider Flow · 30d", status: "Routine only",
      dir: "neutral",
      detail: "Only grants / option exercises / tax sales — no open-market conviction trades",
      date: insDate,
    });
  }

  // Institutional flow — total reported value, latest quarter vs. prior.
  const byQ = new Map<string, number>();
  for (const h of d.holdings ?? []) if (h.value != null) byQ.set(h.period_of_report, (byQ.get(h.period_of_report) ?? 0) + h.value);
  const quarters = Array.from(byQ.keys()).sort((a, b) => b.localeCompare(a));
  if (quarters.length > 1) {
    const cur = byQ.get(quarters[0]) ?? 0, prev = byQ.get(quarters[1]) ?? 0;
    if (prev > 0) {
      const g = ((cur - prev) / prev) * 100;
      out.push({
        label: "Institutional Flow", status: g >= 0 ? "Accumulating" : "Distributing",
        dir: g >= 0 ? "bull" : "bear", detail: `${fmtDelta(g)} reported value QoQ (13F, lagged)`,
        date: quarters[0],
      });
    }
  }

  // Activist watch — a 13D filed in the last month.
  const activists = (d.beneficial ?? []).filter((b) => b.is_activist && isRecentFiling(b.filed_at));
  if (activists.length) out.push({
    label: "Activist Watch", status: "Active", dir: "flag",
    detail: "An activist disclosed a 5%+ stake in the last 30 days",
    date: activists.map((b) => b.filed_at).filter((x): x is string => !!x).sort().at(-1),
  });

  // Dilution risk — securities offerings in the last month.
  const recentOffers = distinctOfferings(d.offers ?? []).filter((o) => isDilutive(o) && isRecent(o.filed_at));
  if (recentOffers.length) {
    const amt = recentOffers.reduce((s, o) => s + (o.amount ?? 0), 0);
    out.push({
      label: "Dilution Risk", status: "Elevated", dir: "bear",
      detail: `${recentOffers.length} offering${recentOffers.length > 1 ? "s" : ""}${amt ? ` · ${fmtUSD(amt)}` : ""} in the last 30 days`,
      date: recentOffers.map((o) => o.filed_at).filter((x): x is string => !!x).sort().at(-1),
    });
  }

  // Filing integrity — late notices are a classic distress tell.
  const lateF = (d.lateF ?? []).filter((l) => isRecentFiling(l.filed_at));
  if (lateF.length) out.push({
    label: "Filing Integrity", status: "Late filing", dir: "flag",
    detail: `${lateF.length} late-filing notice${lateF.length > 1 ? "s" : ""} in the last 30 days`,
    date: lateF.map((l) => l.filed_at).filter((x): x is string => !!x).sort().at(-1),
  });

  // Price context — where the stock sits vs. its trailing 52-week high (EOD).
  if ((d.prices ?? []).length > 1) {
    const k = derivePriceKpis(d.prices ?? []);
    if (k.pctOffHigh != null && k.last != null) {
      const near = k.pctOffHigh > -3;          // within 3% of the high
      const deep = k.pctOffHigh < -25;         // >25% off the high
      out.push({
        label: "Price vs 52-wk High",
        status: near ? "At/near high" : deep ? "Deep pullback" : `${k.pctOffHigh.toFixed(0)}% off high`,
        dir: near ? "bull" : deep ? "bear" : "neutral",
        detail: `Last ${fmtUSD(k.last)} · ${k.pctOffHigh.toFixed(1)}% from 52-wk high${k.ret1M != null ? ` · ${fmtDelta(k.ret1M)} in a month` : ""}`,
        date: k.asOf ?? undefined,
      });
    }

    // Technical price action — moving-average trend, momentum, and volume.
    const tech = deriveTechnicals(d.prices ?? []);
    if (tech.cross) out.push({
      label: tech.cross === "golden" ? "Golden Cross" : "Death Cross",
      status: tech.cross === "golden" ? "50d above 200d" : "50d below 200d",
      dir: tech.cross === "golden" ? "bull" : "bear",
      detail: tech.cross === "golden"
        ? "The 50-day average just crossed above the 200-day — a classic uptrend signal."
        : "The 50-day average just crossed below the 200-day — a classic downtrend signal.",
      date: tech.asOf ?? undefined,
    });
    if (tech.new52wHigh) out.push({
      label: "52-wk Breakout", status: "New 52-wk high", dir: "bull",
      detail: "Closed at a fresh 52-week high — price momentum at the top of its range.",
      date: tech.asOf ?? undefined,
    });
    else if (tech.new52wLow) out.push({
      label: "52-wk Low", status: "New 52-wk low", dir: "bear",
      detail: "Closed at a fresh 52-week low — price momentum at the bottom of its range.",
      date: tech.asOf ?? undefined,
    });
    if (tech.rsi14 != null && (tech.rsi14 >= 70 || tech.rsi14 <= 30)) out.push({
      label: "RSI", status: tech.rsi14 >= 70 ? `Overbought (${tech.rsi14.toFixed(0)})` : `Oversold (${tech.rsi14.toFixed(0)})`,
      dir: tech.rsi14 >= 70 ? "bear" : "bull",
      detail: tech.rsi14 >= 70
        ? "14-day RSI above 70 — the stock may be overextended to the upside."
        : "14-day RSI below 30 — the stock may be oversold.",
      date: tech.asOf ?? undefined,
    });
    if (tech.volSpike != null && tech.volSpike >= 2) out.push({
      label: "Volume Spike", status: `${tech.volSpike.toFixed(1)}× avg`, dir: "flag",
      detail: `Latest session traded ${tech.volSpike.toFixed(1)}× the 30-day average volume — unusual activity worth a look.`,
      date: tech.asOf ?? undefined,
    });
  }

  return out;
}

// ─── Watchlist-wide aggregation ─────────────────────────────────────────────────

export type WatchEntry = { cik: string; ticker: string; name: string; data: CompanyData };
