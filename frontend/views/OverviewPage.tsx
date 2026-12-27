"use client";
// Dashboard (the landing view) — the daily trend desk. Three questions, in order:
//   1. How healthy is my list?   → pulse strip (breadth above the 50/200-day averages)
//   2. What changed?             → Needs attention · Headlines · Earnings ahead
//   3. Where does each one stand? → the trend board (state, moves, distance to MAs)
// Each number appears once. Logic lives in lib/domain/trendState.ts; prices come from
// the precomputed company_summary rows, falling back to a client-side compute from raw
// prices only until that precompute is populated. See "Scaling" in CLAUDE.md.
import { useEffect, useMemo, useState } from "react";

import { CompanyPeek } from "../components/CompanyPeek";
import { DataTable, type Column } from "../components/DataTable";
import { Icon } from "../components/Icon";
import { Panel, PanelLink } from "../components/Panel";
import { CompanyMark } from "../components/badges/CompanyMark";
import { Sparkline } from "../components/charts/Sparkline";
import { fetchRecentPrices, fetchCompanySummaries } from "../lib/data/data";
import { nextEarningsEstimate } from "../lib/domain/catalysts";
import { cleanTitle, uniqueStories } from "../lib/domain/headlines";
import { isVetted } from "../lib/domain/sources";
import { SourceNote } from "../components/SourceNote";
import { derivePriceKpis } from "../lib/domain/prices";
import type { Direction } from "../lib/domain/pulse";
import { deriveTechnicals } from "../lib/domain/technicals";
import { TREND_STATES, attentionFor, readTrend, type AttentionItem, type TrendRead, type TrendState } from "../lib/domain/trendState";
import { usePeek } from "../lib/hooks/usePeek";
import { useWatchlistPulse } from "../lib/hooks/useWatchlistPulse";
import { fmtDate, fmtDelta, fmtPct, elapsed } from "../lib/utils/format";
import { safeHref } from "../lib/utils/url";
import type { Company, CompanySummary, CompanyTab, DailyPrice, Filing, MainView, NewsItem } from "../lib/types";

type NavView = Exclude<MainView, "company">;

const ATTENTION_LIMIT = 10;
const NEWS_MIN_IMPORTANCE = 5;   // the backend scorer's market-moving band
const NEWS_DAYS = 3;
const DIR_MARK: Record<Direction, string> = { bull: "▲", bear: "▼", flag: "◆", neutral: "●" };

const fmtPrice = (v: number) =>
  `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function PulseStat({ value, label, title, tone }: {
  value: React.ReactNode; label: string; title: string; tone?: "accent" | "pos" | "neg";
}) {
  return (
    <span className="pulse-stat" title={title}>
      <span className={`pulse-value${tone ? ` tone-${tone}` : ""}`}>{value}</span>
      <span className="pulse-label">{label}</span>
    </span>
  );
}

function TrendBadge({ state }: { state: TrendState | null }) {
  const s = TREND_STATES.find((x) => x.key === state);
  if (!s) return <span className="dimmed" title="Needs 200 sessions of price history">Too new</span>;
  return <span className={`pill dir-${s.dir}`} title={s.desc}><span className="pill-status">{s.label}</span></span>;
}

/** Signed percentage cell; an unknown value stays a dash and sorts last. */
function Pct({ v, chip = false }: { v: number | null | undefined; chip?: boolean }) {
  if (v == null) return <span className="dimmed">—</span>;
  return <span className={`${chip ? "chg" : "dt-num"} ${v >= 0 ? "pos" : "neg"}`}>{fmtDelta(v)}</span>;
}

function Rows({ n, h }: { n: number; h: number }) {
  return <div className="srow-skel">{Array.from({ length: n }, (_, i) => <div key={i} className="skeleton" style={{ height: h }} />)}</div>;
}

export function OverviewPage({
  companies, filings, news, onCompany, isNew, onNavigate,
}: {
  companies: Company[]; filings: Filing[]; news: NewsItem[];
  onCompany: (cik: string, tab?: CompanyTab) => void;
  isNew?: (iso: string | null | undefined) => boolean;
  onNavigate?: (view: NavView) => void;
}) {
  const [trends, setTrends] = useState<Record<string, TrendRead>>({});
  const [summaryMap, setSummaryMap] = useState<Map<string, CompanySummary>>(new Map());
  const [pricesLoading, setPricesLoading] = useState(true);
  const [stateFilter, setStateFilter] = useState<TrendState | "all">("all");
  const [showAll, setShowAll] = useState(false);

  const ciks = useMemo(() => companies.map((c) => c.cik), [companies]);
  const cikKey = ciks.join(",");
  useEffect(() => {
    if (!ciks.length) { setTrends({}); setPricesLoading(false); return; }
    let cancelled = false;
    setPricesLoading(true);
    const cikSet = new Set(ciks);
    const done = (out: Record<string, TrendRead>) => { if (!cancelled) { setTrends(out); setPricesLoading(false); } };

    const computeFromRawPrices = () => fetchRecentPrices(ciks, 370).then((rows) => {
      const by = new Map<string, DailyPrice[]>();
      for (const r of rows) { const a = by.get(r.cik) ?? []; a.push(r); by.set(r.cik, a); }
      const out: Record<string, TrendRead> = {};
      for (const [cik, prc] of by) {
        const k = derivePriceKpis(prc), t = deriveTechnicals(prc);
        const closes = prc.map((p) => p.close).filter((x): x is number => x != null);
        const prev = closes[closes.length - 2];
        out[cik] = readTrend({
          last: k.last, chg1d: k.last != null && prev ? ((k.last - prev) / prev) * 100 : null, offHigh: k.pctOffHigh,
          pct50: t.pctFrom50, pct200: t.pctFrom200, rsi: t.rsi14, volX: t.volSpike,
          cross: t.cross, high52: t.new52wHigh, low52: t.new52wLow, spark: closes.slice(-60), asOf: t.asOf,
        });
      }
      done(out);
    });

    fetchCompanySummaries(companies.map((c) => c.cik)).then((all) => {
      if (cancelled) return;
      const scoped = all.filter((s) => cikSet.has(s.cik));
      if (scoped.length === 0) { void computeFromRawPrices(); return; }   // precompute not populated yet
      setSummaryMap(new Map(scoped.map((s) => [s.cik, s])));
      done(Object.fromEntries(scoped.map((s) => [s.cik, readTrend({
        last: s.last_close, chg1d: s.chg_1d, offHigh: s.pct_off_high,
        pct50: s.pct_from_50, pct200: s.pct_from_200, rsi: s.rsi14, volX: s.vol_spike,
        cross: s.ma_cross, high52: !!s.new_52w_high, low52: !!s.new_52w_low, spark: s.spark ?? [], asOf: s.as_of,
      })])));
    });
    return () => { cancelled = true; };
  }, [cikKey]);  // eslint-disable-line react-hooks/exhaustive-deps

  const pulse = useWatchlistPulse(companies);

  // Estimated next report per company, from its own cadence (always labelled "~").
  const earnings = useMemo(() => {
    const m = new Map<string, { estDate: string; daysAway: number }>();
    for (const e of pulse.entries) {
      const est = nextEarningsEstimate((e.data.earnings ?? []).map((x) => x.reported_date ?? x.filed_at));
      if (est && est.daysAway >= -10 && est.daysAway <= 75) m.set(e.cik, est);
    }
    return m;
  }, [pulse.entries]);
  const earningsAhead = useMemo(
    () => pulse.entries
      .flatMap((e) => { const est = earnings.get(e.cik); return est ? [{ ...e, ...est }] : []; })
      .sort((a, b) => a.daysAway - b.daysAway).slice(0, 6),
    [pulse.entries, earnings],
  );

  const attention = useMemo(() => {
    const score = (items: AttentionItem[]) => items.reduce((s, i) => s + i.weight, 0);
    return pulse.entries
      .map((e) => ({ ...e, items: attentionFor(trends[e.cik], e.data, earnings.get(e.cik)?.daysAway ?? null) }))
      .filter((r) => r.items.length > 0)
      .sort((a, b) => score(b.items) - score(a.items) || a.ticker.localeCompare(b.ticker));
  }, [pulse.entries, trends, earnings]);

  // Market-moving headlines only, one per company and story, most important first.
  const headlines = useMemo(() => {
    const mine = new Set(ciks), seen = new Set<string>();
    const cutoff = Date.now() - NEWS_DAYS * 86_400_000;
    return uniqueStories(news
      .filter((n) => mine.has(n.cik) && isVetted(n) && !!n.title && (n.importance ?? 0) >= NEWS_MIN_IMPORTANCE
        && !!n.published_at && new Date(n.published_at).getTime() >= cutoff)
      .sort((a, b) => (b.importance ?? 0) - (a.importance ?? 0) || (b.published_at ?? "").localeCompare(a.published_at ?? "")))
      .map((n) => ({ ...n, title: cleanTitle(n.title, n.source) }))
      .filter((n) => {
        if (seen.has(n.cik) || seen.has(n.title)) return false;
        seen.add(n.cik); seen.add(n.title);
        return true;
      })
      .slice(0, 6);
  }, [news, ciks]);

  const glance = useMemo(() => {
    const reads = companies.map((c) => trends[c.cik]).filter((t): t is TrendRead => !!t);
    const share = (k: "pct50" | "pct200") => {
      const v = reads.map((t) => t[k]).filter((x): x is number => x != null);
      return v.length ? { above: v.filter((x) => x >= 0).length, of: v.length } : null;
    };
    const moves = reads.map((t) => t.chg1d).filter((x): x is number => x != null);
    const count: Record<TrendState, number> = { up: 0, pullback: 0, recovering: 0, down: 0 };
    for (const t of reads) if (t.state) count[t.state]++;
    return {
      up: moves.filter((v) => v > 0).length, down: moves.filter((v) => v < 0).length,
      avg: moves.length ? moves.reduce((s, v) => s + v, 0) / moves.length : null,
      a50: share("pct50"), a200: share("pct200"), count,
      asOf: reads.map((t) => t.asOf).filter((x): x is string => !!x).sort().at(-1) ?? null,
    };
  }, [companies, trends]);

  const boardRows = useMemo(
    () => (stateFilter === "all" ? companies : companies.filter((c) => trends[c.cik]?.state === stateFilter)),
    [companies, trends, stateFilter],
  );

  const cnt30 = useMemo(() => {
    const cutoff = Date.now() - 30 * 86_400_000;
    const m = new Map<string, number>();
    for (const f of filings) if (f.filed_at && new Date(f.filed_at).getTime() > cutoff) m.set(f.cik, (m.get(f.cik) ?? 0) + 1);
    return m;
  }, [filings]);

  // Hover peek: attention rows and board rows open the same company card.
  const pk = usePeek({ side: "right" });
  const peekCompany = pk.peek ? companies.find((c) => c.cik === pk.peek!.cik) ?? null : null;
  const open = (cik: string, tab?: CompanyTab) => { pk.close(); onCompany(cik, tab); };

  const pctCol = (key: string, header: string, get: (t: TrendRead) => number | null, chip = false, className?: string): Column<Company> => ({
    key, header, align: "right", className,
    value: (c) => { const t = trends[c.cik]; return t ? get(t) : null; },
    render: (c) => { const t = trends[c.cik]; return <Pct v={t ? get(t) : null} chip={chip} />; },
  });

  const cols: Column<Company>[] = [
    {
      key: "ticker", header: "Company", width: "220px",
      value: (c) => `${c.ticker ?? ""} ${c.name ?? ""}`,
      render: (c) => (
        <div className="co-cell">
          <CompanyMark ticker={c.ticker ?? "?"} size={26} />
          <div className="co-cell-text">
            <span className="co-cell-tkr">{c.ticker}</span>
            <span className="co-cell-name">{c.name}</span>
          </div>
        </div>
      ),
    },
    {
      key: "state", header: "Trend", width: "112px",
      value: (c) => { const i = TREND_STATES.findIndex((s) => s.key === trends[c.cik]?.state); return i < 0 ? null : TREND_STATES.length - i; },
      render: (c) => <TrendBadge state={trends[c.cik]?.state ?? null} />,
    },
    {
      key: "last", header: "Last", align: "right",
      value: (c) => trends[c.cik]?.last ?? null,
      render: (c) => { const v = trends[c.cik]?.last; return v != null ? <span className="dt-num strong">{fmtPrice(v)}</span> : <span className="dimmed">—</span>; },
    },
    pctCol("chg1d", "1D", (t) => t.chg1d, true),
    pctCol("chg5d", "5D", (t) => t.chg5d),
    pctCol("chg1m", "1M", (t) => t.chg1m),
    {
      key: "spark", header: "1-month", width: "96px", className: "col-opt",
      value: () => "",
      render: (c) => { const s = trends[c.cik]?.spark; return s && s.length > 1 ? <Sparkline values={s.slice(-22)} width={80} height={22} /> : <span className="dimmed">—</span>; },
    },
    pctCol("pct50", "vs 50d", (t) => t.pct50),
    pctCol("pct200", "vs 200d", (t) => t.pct200),
    {
      key: "rsi", header: "RSI", align: "right",
      value: (c) => { const t = trends[c.cik]; return t?.traded ? t.rsi : null; },
      render: (c) => {
        const t = trends[c.cik];
        if (!t?.traded || t.rsi == null) return <span className="dimmed">—</span>;
        const hot = t.rsi >= 70 || t.rsi <= 30;
        return <span className={`dt-num${hot ? " rsi-hot" : " muted"}`} title={t.rsi >= 70 ? "Overbought" : t.rsi <= 30 ? "Oversold" : "Neutral"}>{t.rsi.toFixed(0)}</span>;
      },
    },
    {
      key: "offhi", header: "Off high", align: "right", className: "col-opt",
      value: (c) => trends[c.cik]?.offHigh ?? null,
      render: (c) => <span className="dt-num muted">{fmtPct(trends[c.cik]?.offHigh)}</span>,
    },
    {
      key: "earn", header: "Earnings", align: "right", className: "col-opt",
      value: (c) => earnings.get(c.cik)?.daysAway ?? null,
      render: (c) => {
        const e = earnings.get(c.cik);
        return e ? <span className="dt-num muted" title={`Estimated ${fmtDate(e.estDate, { utc: true })}`}>{e.daysAway < 0 ? "due" : `~${e.daysAway}d`}</span> : <span className="dimmed">—</span>;
      },
    },
  ];

  // First-run / empty watchlist: explain the app instead of showing empty panels.
  if (companies.length === 0) {
    return (
      <div>
        <div className="page-head">
          <h1 className="page-title">Welcome to Summa</h1>
          <div className="page-sub">Add the stocks you own or follow to see their trend and what changed each day.</div>
        </div>
        <button className="btn-primary" onClick={() => onNavigate?.("search")}><Icon name="search" size={14} /> Find a company</button>
      </div>
    );
  }

  const loading = pricesLoading || pulse.loading;
  const visible = showAll ? attention : attention.slice(0, ATTENTION_LIMIT);
  const soon = earningsAhead.filter((e) => e.daysAway >= 0 && e.daysAway <= 14).length;

  return (
    <div className="dash">
      <header className="dash-head">
        <div>
          <h1 className="page-title">Today</h1>
          <div className="page-sub">{glance.asOf ? `Prices as of the ${fmtDate(glance.asOf, { utc: true })} close` : "Waiting for the first closing prices"}</div>
        </div>
        <button className="btn-ghost" onClick={() => onNavigate?.("search")}><Icon name="plus" size={14} strokeWidth={2.25} /> Add company</button>
      </header>

      <div className="pulse-strip">
        <PulseStat
          value={<><span className="pos">▲ {glance.up}</span> <span className="neg">▼ {glance.down}</span></>}
          label="last session" title="Companies that closed up vs down in the last session"
        />
        <PulseStat
          value={fmtDelta(glance.avg)} tone={glance.avg == null ? undefined : glance.avg >= 0 ? "pos" : "neg"}
          label="average move" title="Average 1-day change across your watchlist, equal-weighted"
        />
        <PulseStat value={glance.a50 ? `${glance.a50.above} / ${glance.a50.of}` : "—"} label="above 50-day" title="Short-term breadth: companies above their 50-day average" />
        <PulseStat value={glance.a200 ? `${glance.a200.above} / ${glance.a200.of}` : "—"} label="above 200-day" title="Long-term breadth: companies above their 200-day average" />
        <PulseStat value={loading ? "…" : attention.length} tone={attention.length ? "accent" : undefined} label="need attention" title="Companies with a price event, a fresh catalyst or a report coming up" />
        <PulseStat value={pulse.loading ? "…" : soon} label="report in 14 days" title="Estimated from each company's own reporting cadence" />
      </div>

      <div className="dash-row2">
        <Panel title="Needs attention" count={loading ? undefined : attention.length} sub="Last session, last 7 days of filings, reports within 14 days" flush source={<SourceNote of={["prices", "events", "insiders", "filings"]} calc="Flags are worked out by Summa; open a company for the filing behind each one" />}>
          {loading ? <Rows n={6} h={44} /> : attention.length === 0 ? (
            <div className="panel-empty">Nothing changed that needs a look. No price events, new catalysts or reports due.</div>
          ) : (
            <div className="srow-list">
              {visible.map((r) => (
                <button
                  key={r.cik} className="att-row" onClick={() => open(r.cik)}
                  onMouseEnter={(e) => pk.enter(r.cik, e.currentTarget, false, { x: e.clientX, y: e.clientY })} onMouseLeave={pk.leave}
                >
                  <span className="att-tkr">{r.ticker}</span>
                  <Pct v={trends[r.cik]?.chg1d} chip />
                  <span className="srow-pills">
                    {r.items.map((s) => (
                      <span key={s.label} className={`pill dir-${s.dir}`} title={s.detail}>
                        <span className="pill-mark" aria-hidden>{DIR_MARK[s.dir]}</span>
                        <span className="pill-status">{s.label}</span>
                      </span>
                    ))}
                  </span>
                </button>
              ))}
              {attention.length > ATTENTION_LIMIT && (
                <button className="panel-more" onClick={() => setShowAll((v) => !v)}>
                  {showAll ? "Show fewer" : `Show all ${attention.length}`}
                </button>
              )}
            </div>
          )}
        </Panel>

        <div className="dash-stack">
          <Panel
            title="Headlines" sub={`Most important, last ${NEWS_DAYS} days`} flush source={<SourceNote of={["news"]} />}
            actions={<PanelLink onClick={() => onNavigate?.("news")} title="Open the news feed">All news <Icon name="arrow-right" size={12} /></PanelLink>}
          >
            {headlines.length === 0 ? (
              <div className="panel-empty">No market-moving headlines for your companies.</div>
            ) : (
              <div className="mini-list">
                {headlines.map((n) => {
                  const href = safeHref(n.link);
                  return (
                    <div key={`${n.cik}:${n.guid}`} className="mini-row head-row">
                      <button className="mini-tkr as-btn" onClick={() => open(n.cik, "news")} title="Open this company's news">{n.ticker}</button>
                      {href
                        ? <a className="mini-name" href={href} target="_blank" rel="noopener noreferrer" title={n.title ?? ""}>{n.title}</a>
                        : <span className="mini-name" title={n.title ?? ""}>{n.title}</span>}
                      <span className="mini-age">{isNew?.(n.published_at) && <span className="new-dot">NEW</span>}{n.source} · {elapsed(n.published_at)}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </Panel>

          <Panel title="Earnings ahead" sub="Estimated from reporting cadence" flush source={<SourceNote of={["events"]} calc="Dates are Summa's estimate, not announced by the company" />}>
            {pulse.loading ? <Rows n={3} h={34} /> : earningsAhead.length === 0 ? (
              <div className="panel-empty">No report expected in the next 10 weeks.</div>
            ) : (
              <div className="mini-list">
                {earningsAhead.map((e) => (
                  <button key={e.cik} className="mini-row ahead-row" onClick={() => open(e.cik, "catalysts")}>
                    <span className={`ahead-days${e.daysAway < 0 ? " overdue" : e.daysAway <= 7 ? " soon" : ""}`}>
                      {e.daysAway < 0 ? "due" : e.daysAway === 0 ? "today" : `${e.daysAway}d`}
                    </span>
                    <span className="mini-tkr">{e.ticker}</span>
                    <span className="mini-name">{e.name}</span>
                    <span className="mini-age">~{fmtDate(e.estDate, { utc: true })}</span>
                  </button>
                ))}
              </div>
            )}
          </Panel>
        </div>
      </div>

      <Panel
        title="Trend board" count={boardRows.length} flush className="board" source={<SourceNote of={["prices"]} calc="Averages and trend labels are calculated by Summa" asOf={glance.asOf} maxAgeDays={5} />}
        sub="Last close vs the 50-day and 200-day averages"
        actions={
          <div className="seg" role="group" aria-label="Filter by trend">
            <button className={`seg-btn${stateFilter === "all" ? " active" : ""}`} aria-pressed={stateFilter === "all"} onClick={() => setStateFilter("all")}>All</button>
            {TREND_STATES.map((s) => (
              <button
                key={s.key} className={`seg-btn dir-${s.dir}${stateFilter === s.key ? " active" : ""}`} title={s.desc}
                aria-pressed={stateFilter === s.key}
                onClick={() => setStateFilter(stateFilter === s.key ? "all" : s.key)}
              >{s.label} {glance.count[s.key]}</button>
            ))}
          </div>
        }
      >
        {pricesLoading ? <Rows n={8} h={36} /> : (
          <DataTable
            columns={cols} rows={boardRows} rowKey={(c) => c.cik}
            onRowClick={(c) => open(c.cik)}
            onRowEnter={(c, el, now) => pk.enter(c.cik, el, now)} onRowLeave={pk.leave}
            initialSort={{ key: "pct200", dir: "desc" }}
            empty="No companies in this trend." flush dense
          />
        )}
      </Panel>

      {pk.peek && peekCompany && (
        <CompanyPeek
          company={peekCompany} summary={summaryMap.get(peekCompany.cik)}
          filings30={cnt30.get(peekCompany.cik) ?? 0} pending={false}
          top={pk.peek.top} left={pk.peek.left}
          onOpen={open} onMouseEnter={pk.hold} onMouseLeave={pk.leave}
        />
      )}
    </div>
  );
}
