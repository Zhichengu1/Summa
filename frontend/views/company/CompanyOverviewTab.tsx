"use client";
// Company cockpit ("Overview" tab), in the order a holder reads it:
//   1. Price             — change over each look-back, a step timeline, the chart
//   2. Results           — true single quarters side by side
//   3. What happened     — a dated timeline, then valuation and health
//   4. Headlines beside the computed signals
// The deep dives (Fundamentals / Ownership / Catalysts / Filings) stay as tabs.
import { SourceNote } from "../../components/SourceNote";
import { isVetted, periodSources } from "../../lib/domain/sources";
import { useMemo } from "react";

import { EventTimeline } from "../../components/EventTimeline";
import { FactList, type Fact } from "../../components/FactList";
import { Icon } from "../../components/Icon";
import { NewsTable } from "../../components/NewsTable";
import { Panel, PanelLink } from "../../components/Panel";
import { PriceTimeline } from "../../components/PriceTimeline";
import { ResultsTable } from "../../components/ResultsTable";
import { SignalTable } from "../../components/SignalTable";
import { Scorecard } from "../../components/Scorecard";
import { PriceChart } from "../../components/charts/charts.lazy";
import { METRICS, trailing12m } from "../../lib/domain/fundamentals";
import { buildEventLog } from "../../lib/domain/events";
import { uniqueStories } from "../../lib/domain/headlines";
import { resultsOverTime, toSingleQuarters } from "../../lib/domain/periods";
import { buildSignals } from "../../lib/domain/pulse";
import { buildScorecard } from "../../lib/domain/scorecard";
import { derivePriceKpis } from "../../lib/domain/prices";
import { deriveValuation } from "../../lib/domain/valuation";
import { smaSeries, deriveTechnicals } from "../../lib/domain/technicals";
import { nextEarningsEstimate } from "../../lib/domain/catalysts";
import { fmtUSD, fmtNum, fmtDate, fmtDelta } from "../../lib/utils/format";
import { isRecent, RECENT_DAYS, SHOWN_PERIODS } from "../../lib/utils/window";
import type { CompanyTab, FinancialFact } from "../../lib/types";
import type { CompanyAux } from "./companyAux";

const MAX_INSIDER_ROWS = 3;
const tone = (v: number | null): Fact["tone"] => (v == null ? undefined : v >= 0 ? "pos" : "neg");

export function CompanyOverviewTab({
  cik, ticker, facts, loading, aux, onTab,
}: { cik: string; ticker: string; facts: FinancialFact[]; loading: boolean; aux: CompanyAux; onTab: (t: CompanyTab) => void }) {
  const { earnings, events, insider, holdings, beneficial, offers, lateF, prices } = aux;
  const loadingAux = aux.loading;

  const quarters = useMemo(() => toSingleQuarters(facts), [facts]);
  // Foreign filers report once a year, so fall back to their annual figures.
  const { results, resultType } = useMemo(() => {
    const q = resultsOverTime(quarters, "quarterly", SHOWN_PERIODS);
    return q.periods.length ? { results: q, resultType: "quarterly" as const }
      : { results: resultsOverTime(quarters, "annual", SHOWN_PERIODS), resultType: "annual" as const };
  }, [quarters]);

  const sources = useMemo(() => periodSources(facts, aux.filings, cik), [facts, aux.filings, cik]);
  const log = useMemo(() => buildEventLog(aux, { filings: aux.filings, ttmRevenue: trailing12m(facts, METRICS.revenue) }).filter((e) => isRecent(e.date)), [aux, facts]);
  const keyEvents = useMemo(() => {
    // Insider trades are capped so they can't crowd out results and company news.
    let insider = 0;
    return log
      .filter((e) => e.impact !== "low")
      .filter((e) => e.category !== "Insider" || ++insider <= MAX_INSIDER_ROWS)
      .slice(0, 10);
  }, [log]);
  const headlines = useMemo(() => uniqueStories(aux.news.filter((n) => isVetted(n) && (n.importance ?? 0) >= 4)).slice(0, 8), [aux.news]);
  const signals = useMemo(() => buildSignals({ facts, earnings, insider, holdings, beneficial, offers, lateF, prices }), [facts, earnings, insider, holdings, beneficial, offers, lateF, prices]);
  const scorecard = useMemo(() => buildScorecard({ facts: quarters, insider, offers, lateF, events }), [quarters, insider, offers, lateF, events]);

  const priceKpis = useMemo(() => derivePriceKpis(prices), [prices]);
  const valuation = useMemo(() => deriveValuation(facts, prices), [facts, prices]);
  const priceSma  = useMemo(() => {
    // Averages are worked out on the full history, then only the last month is drawn.
    const all = smaSeries(prices), last = all.at(-1)?.x;
    if (!last) return [];
    const from = new Date(Date.parse(last) - RECENT_DAYS * 86_400_000).toISOString().slice(0, 10);
    return all.filter((p) => p.x >= from);
  }, [prices]);
  const month = useMemo(() => {
    const c = priceSma.map((p) => p.Close);
    return c.length ? { low: Math.min(...c), high: Math.max(...c) } : null;
  }, [priceSma]);
  const tech      = useMemo(() => deriveTechnicals(prices), [prices]);

  // Estimate of when the next report lands, from past reporting dates.
  const earnDates = useMemo(() => earnings.map((e) => e.reported_date ?? e.filed_at), [earnings]);
  const nextEarn = useMemo(() => nextEarningsEstimate(earnDates), [earnDates]);

  // Event markers on the price chart: each material event sits on the last close
  // on or before its date, colored by direction.
  const priceMarkers = useMemo(() => {
    if (priceSma.length < 2) return [];
    const dirColor: Record<string, string> = { bull: "#22c55e", bear: "#ef4444", flag: "#f59e0b", neutral: "#60a5fa" };
    const out: { x: string; y: number; color: string }[] = [];
    for (const e of log.filter((x) => x.impact !== "low" && x.category !== "Report").slice(0, 24)) {
      const day = e.date.slice(0, 10);
      let bar: { x: string; Close: number } | null = null;
      for (const p of priceSma) { if (p.x <= day) bar = p; else break; }
      if (bar) out.push({ x: bar.x, y: bar.Close, color: dirColor[e.dir] });
    }
    return out;
  }, [priceSma, log]);

  const priceFacts: Fact[] = [
    { label: "30-day range (closes)", value: month ? `$${month.low.toFixed(2)} to $${month.high.toFixed(2)}` : "—" },
    { label: "From 30-day high", value: month && priceKpis.last != null ? fmtDelta((priceKpis.last / month.high - 1) * 100) : "—" },
    { label: "Against 50-day average", value: fmtDelta(tech.pctFrom50), tone: tone(tech.pctFrom50), term: "vs 50-day MA" },
    { label: "Against 200-day average", value: fmtDelta(tech.pctFrom200), tone: tone(tech.pctFrom200), term: "vs 200-day MA",
      note: tech.cross ? (tech.cross === "golden" ? "golden cross" : "death cross") : undefined },
    { label: "RSI, 14-day", value: tech.rsi14 == null ? "—" : tech.rsi14.toFixed(0), term: "RSI",
      note: tech.rsi14 == null ? undefined : tech.rsi14 >= 70 ? "overbought" : tech.rsi14 <= 30 ? "oversold" : "neutral" },
    { label: "Volume against 30-day average", value: tech.volSpike == null ? "—" : `${tech.volSpike.toFixed(1)}×`, term: "Volume Spike" },
    { label: "Typical daily range", value: tech.atrPct == null ? "—" : `${tech.atrPct.toFixed(1)}%`, term: "ATR" },
  ];
  const valueFacts: Fact[] = [
    { label: "Market cap", value: fmtUSD(valuation.marketCap), term: "Market Cap" },
    { label: "Price / earnings", value: fmtNum(valuation.peTTM, 1), term: "P/E (TTM)", note: valuation.epsTTM != null ? `12-month EPS $${valuation.epsTTM.toFixed(2)}` : undefined },
    { label: "Price / sales", value: fmtNum(valuation.psTTM, 1), term: "P/S (TTM)", note: valuation.revenueTTM != null ? `12-month revenue ${fmtUSD(valuation.revenueTTM)}` : undefined },
    ...(nextEarn ? [{ label: "Next results, estimated", value: fmtDate(nextEarn.estDate, { utc: true }), term: "Next Earnings (est.)", note: nextEarn.daysAway >= 0 ? `in ${nextEarn.daysAway} days` : "overdue" }] : []),
  ];

  return (
    <div className="cockpit">
      <Panel title="Price" sub={priceKpis.asOf ? `Closing prices to ${fmtDate(priceKpis.asOf, { utc: true })}` : undefined} flush source={<SourceNote of={["prices","pricesCheck"]} cik={cik} ticker={ticker} calc="Averages, RSI and changes are calculated by Summa" asOf={priceKpis.asOf} maxAgeDays={5} />}>
        {loadingAux ? <div className="skeleton" style={{ height: 300 }} />
          : priceKpis.last == null ? <div className="panel-empty">No price history yet.</div>
          : (
            <>
              <PriceTimeline prices={prices} />
              {priceSma.length > 1 && (
                <div className="chart-flat">
                  <PriceChart
                    data={priceSma} markers={priceMarkers}
                    title="Share price, last 30 days"
                    info="End-of-day close with 50-day and 200-day moving averages. Dots mark material events, colored by direction. Click a legend item to toggle a line."
                  />
                </div>
              )}
              <FactList facts={priceFacts} />
            </>
          )}
      </Panel>

      <Panel
        title="Latest results" sub={resultType === "quarterly" ? "The latest quarter beside the one before" : "The latest year beside the one before"} flush source={<SourceNote of={["financials"]} cik={cik} ticker={ticker} calc="Growth, margins and free cash flow are calculated by Summa" />}
        actions={<PanelLink onClick={() => onTab("fundamentals")} title="Open the full statements">Full statements <Icon name="arrow-right" size={12} /></PanelLink>}
      >
        {loading ? <div className="skeleton" style={{ height: 260 }} />
          : results.periods.length === 0 ? <div className="panel-empty">No results available.</div>
          : <ResultsTable data={results} type={resultType} sources={sources} />}
      </Panel>

      <Panel
        title="What happened" sub="Last 30 days, material events only" flush source={<SourceNote of={["filings","prices"]} cik={cik} ticker={ticker} calc="Each event links to its filing" />}
        actions={<PanelLink onClick={() => onTab("catalysts")} title="Open the full event log">All events <Icon name="arrow-right" size={12} /></PanelLink>}
      >
        {loadingAux ? <div className="skeleton" style={{ height: 240 }} />
          : <EventTimeline items={keyEvents} prices={prices} empty="No material events in the last 30 days." />}
      </Panel>

      <div className="ckpt-split even">
        <Panel title="Valuation and next results" flush source={<SourceNote of={["financials","prices"]} cik={cik} ticker={ticker} calc="Ratios and the next results date are Summa calculations; the date is an estimate" />}>
          {loadingAux || loading ? <div className="skeleton" style={{ height: 150 }} /> : <FactList facts={valueFacts} />}
        </Panel>
        <Panel title="Health check" sub={results.periods.length ? `${resultType === "quarterly" ? "Quarter" : "Year"} ended ${fmtDate(results.periods[results.periods.length - 1], { utc: true })}` : undefined} flush source={<SourceNote of={["financials","insiders","events"]} cik={cik} ticker={ticker} calc="Grades are Summa's own rules, not a rating agency's" />}>
          {loadingAux || loading ? <div className="skeleton" style={{ height: 150 }} /> : <Scorecard card={scorecard} />}
        </Panel>
      </div>

      <div className="ckpt-split">
        <Panel
          title="Headlines" sub="Important only" flush source={<SourceNote of={["news"]} cik={cik} ticker={ticker} />}
          actions={<PanelLink onClick={() => onTab("news")} title="Open all company news">All news <Icon name="arrow-right" size={12} /></PanelLink>}
        >
          {loadingAux ? <div className="skeleton" style={{ height: 200 }} />
            : headlines.length === 0 ? <div className="panel-empty">No important headlines recently.</div>
            : <NewsTable items={headlines} />}
        </Panel>
        <Panel title="Signals" sub="Computed from filings and prices" flush source={<SourceNote of={["filings","prices"]} cik={cik} ticker={ticker} calc="Signals are calculated by Summa" />}>
          {loadingAux ? <div className="skeleton" style={{ height: 200 }} />
            : signals.length === 0 ? <div className="panel-empty">Not enough history to derive signals.</div>
            : <SignalTable signals={signals} />}
        </Panel>
      </div>
    </div>
  );
}
