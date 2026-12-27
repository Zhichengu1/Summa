"use client";
// Events tab — the latest results with growth and the stock's reaction, then the last
// month of events (8-K, insider, financing, ownership, reports), filterable by type.
import { SourceNote } from "../../components/SourceNote";
import { useMemo, useState } from "react";

import { EventTimeline } from "../../components/EventTimeline";
import { Icon } from "../../components/Icon";
import { Panel } from "../../components/Panel";
import { LoadingCatalysts } from "../../components/Skeletons";
import { GuidanceBadge } from "../../components/badges/GuidanceBadge";
import { buildEventLog, earningsHistory, secUrl, type EventCategory } from "../../lib/domain/events";
import { METRICS, trailing12m } from "../../lib/domain/fundamentals";
import { reactionAround } from "../../lib/domain/prices";
import { fmtDate, fmtDelta, fmtUSD } from "../../lib/utils/format";
import { isRecent } from "../../lib/utils/window";
import type { FinancialFact } from "../../lib/types";
import type { CompanyAux } from "./companyAux";

function Chg({ v }: { v: number | null }) {
  return v == null ? <span className="dimmed">—</span> : <span className={v >= 0 ? "pos" : "neg"}>{fmtDelta(v)}</span>;
}

export function CatalystsTab({ aux, facts, cik, ticker }: { cik: string; ticker: string; aux: CompanyAux; facts: FinancialFact[] }) {
  const [category, setCategory] = useState<EventCategory | "all">("all");
  const [importantOnly, setImportantOnly] = useState(true);

  const ttmRevenue = useMemo(() => trailing12m(facts, METRICS.revenue), [facts]);
  const results = useMemo(
    () => earningsHistory(aux.earnings, ttmRevenue).filter((r) => r.revenue != null || r.eps != null).slice(0, 1),
    [aux.earnings, ttmRevenue],
  );
  const hasGuidance = results.some((r) => r.guidance);
  const log = useMemo(
    () => buildEventLog(aux, { filings: aux.filings, ttmRevenue }).filter((e) => isRecent(e.date) && (!importantOnly || e.impact !== "low")),
    [aux, ttmRevenue, importantOnly],
  );
  const categories = useMemo(() => Array.from(new Set(log.map((e) => e.category))).sort(), [log]);
  const shown = category === "all" ? log : log.filter((e) => e.category === category);

  if (aux.loading) return <LoadingCatalysts />;

  return (
    <div className="dash">
      {results.length > 0 && (
        <Panel title="Latest results" sub="As announced; growth is against the same quarter a year earlier" flush source={<SourceNote of={["events", "prices"]} cik={cik} ticker={ticker} calc="Growth and price moves are calculated by Summa" />}>
          <div className="log-scroll">
            <table className="log">
              <thead>
                <tr>
                  <th className="log-date">Reported</th>
                  <th className="log-num">Revenue</th><th className="log-num">YoY</th>
                  <th className="log-num">Diluted EPS</th><th className="log-num">YoY</th>
                  <th className="log-num">1D after</th><th className="log-num">5D after</th>
                  {hasGuidance && <th>Guidance</th>}<th className="log-src">Source</th>
                </tr>
              </thead>
              <tbody>
                {results.map((r) => {
                  const move = reactionAround(aux.prices, r.date), url = secUrl(r.cik, r.accession);
                  return (
                    <tr key={r.accession}>
                      <td className="log-date">{fmtDate(r.date, { utc: true })}</td>
                      <td className="log-num strong">{r.revenue != null ? fmtUSD(r.revenue) : "—"}</td>
                      <td className="log-num"><Chg v={r.revYoY} /></td>
                      <td className="log-num strong">{r.eps != null ? `$${r.eps.toFixed(2)}` : "—"}</td>
                      <td className="log-num"><Chg v={r.epsYoY} /></td>
                      <td className="log-num"><Chg v={move.d1} /></td>
                      <td className="log-num"><Chg v={move.d5} /></td>
                      {hasGuidance && <td>{r.guidance ? <GuidanceBadge action={r.guidance} /> : <span className="dimmed">—</span>}</td>}
                      <td className="log-src">{url && <a href={url} target="_blank" rel="noopener noreferrer" aria-label="Open the release">SEC <Icon name="arrow-up-right" size={11} /></a>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      <div className="toggle-row" style={{ marginBottom: 0 }}>
        <button className={`chip${importantOnly ? " active" : ""}`} aria-pressed={importantOnly} title="Hide small insider sales, vote results and other routine items" onClick={() => setImportantOnly((v) => !v)}>Hide routine</button>
        <span className="chip-sep">|</span>
        <button className={`chip${category === "all" ? " active" : ""}`} onClick={() => setCategory("all")}>All types</button>
        {categories.map((c) => <button key={c} className={`chip${category === c ? " active" : ""}`} onClick={() => setCategory(category === c ? "all" : c)}>{c}</button>)}
      </div>
      <Panel title="Event log" sub="Last 30 days" count={shown.length} flush source={<SourceNote of={["filings", "prices"]} cik={cik} ticker={ticker} calc="Each event links to its filing" />}>
        <EventTimeline items={shown} prices={aux.prices} empty="No events in the last 30 days." />
      </Panel>
    </div>
  );
}
