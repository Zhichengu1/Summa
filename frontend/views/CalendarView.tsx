"use client";
// Calendar — what is coming (estimated reports) and what happened, by day, across the
// watchlist. Built on the shared event log, so a filing reads the same here as on the
// company page.
import { SourceNote } from "../components/SourceNote";
import { useMemo, useState } from "react";

import { EventTimeline } from "../components/EventTimeline";
import { Panel } from "../components/Panel";
import { TabSkeleton } from "../components/Skeletons";
import { nextEarningsEstimate } from "../lib/domain/catalysts";
import { buildWatchlistLog, type EventCategory } from "../lib/domain/events";
import { useWatchlistPulse } from "../lib/hooks/useWatchlistPulse";
import { fmtDate } from "../lib/utils/format";
import type { Company } from "../lib/types";

const DAYS = 30;

export function CalendarView({ companies, onCompany }: { companies: Company[]; onCompany: (cik: string) => void }) {
  const { entries, loading } = useWatchlistPulse(companies);
  const [category, setCategory] = useState<EventCategory | "all">("all");
  const [importantOnly, setImportantOnly] = useState(true);

  const upcoming = useMemo(() => entries
    .flatMap((e) => {
      const est = nextEarningsEstimate((e.data.earnings ?? []).map((x) => x.reported_date ?? x.filed_at));
      return est && est.daysAway >= 0 && est.daysAway <= DAYS ? [{ ...e, ...est }] : [];
    })
    .sort((a, b) => a.daysAway - b.daysAway), [entries]);

  const log = useMemo(() => {
    const cutoff = Date.now() - DAYS * 86_400_000;
    return buildWatchlistLog(entries).filter((e) => new Date(e.date).getTime() >= cutoff && (!importantOnly || e.impact !== "low"));
  }, [entries, importantOnly]);
  const categories = useMemo(() => Array.from(new Set(log.map((e) => e.category))).sort(), [log]);
  const shown = category === "all" ? log : log.filter((e) => e.category === category);

  return (
    <div>
      <div className="page-head">
        <h1 className="page-title">Calendar</h1>
        <div className="page-sub">Reports coming up, and what happened in the last {DAYS} days</div>
      </div>
      {loading ? <TabSkeleton /> : (
        <div className="dash">
          <Panel title="Expected reports" count={upcoming.length} sub="Next 30 days, estimated from past reporting dates" flush source={<SourceNote of={["events"]} calc="Dates are Summa's estimate, not announced by the company" />}>
            {upcoming.length === 0 ? <div className="panel-empty">No report expected in the next 30 days.</div> : (
              <div className="up-grid">
                {upcoming.map((e) => (
                  <button key={e.cik} className="up-item" onClick={() => onCompany(e.cik)} title={e.name}>
                    <span className="up-tkr">{e.ticker}</span>
                    <span className="up-date">~{fmtDate(e.estDate, { utc: true })}</span>
                    <span className="up-days">{e.daysAway === 0 ? "today" : `${e.daysAway}d`}</span>
                  </button>
                ))}
              </div>
            )}
          </Panel>
          <div className="toggle-row" style={{ marginBottom: 0 }}>
            <button className={`chip${importantOnly ? " active" : ""}`} aria-pressed={importantOnly} title="Hide small insider sales, vote results and other routine items" onClick={() => setImportantOnly((v) => !v)}>Hide routine</button>
            <span className="chip-sep">|</span>
            <button className={`chip${category === "all" ? " active" : ""}`} onClick={() => setCategory("all")}>All types</button>
            {categories.map((c) => <button key={c} className={`chip${category === c ? " active" : ""}`} onClick={() => setCategory(category === c ? "all" : c)}>{c}</button>)}
          </div>
          <Panel title="What happened" count={shown.length} flush source={<SourceNote of={["filings"]} calc="Each event links to its filing" />}>
            <EventTimeline items={shown} onCompany={onCompany} empty="No events of this type." />
          </Panel>
        </div>
      )}
    </div>
  );
}
