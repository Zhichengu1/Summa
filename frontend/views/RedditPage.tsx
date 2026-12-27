"use client";
// Reddit Buzz — the daily most-discussed-stocks leaderboard from the big
// investing subreddits (reddit_trends: ApeWisdom ranks + Tradestie WSB
// sentiment, one snapshot per UTC day, ~30-day window). Watchlist stocks
// only; ranks are still positions among all stocks. Rows click through to the
// company page. A day-chip row flips between stored snapshots, and each ticker
// gets a mentions sparkline across the fetched window so a one-day spike reads
// differently from sustained chatter. Rows carry the ingest's persisted price
// context, so "value picks" — trending names deep below their 52-week high —
// are highlighted inline and filterable (mirrors the backend Discord screen).
// After the close the dip watch rewrites the day's prices with closing values
// and flags names that closed down hard (dip_rule) — marked inline and
// filterable via "Dips".
import { SourceNote } from "../components/SourceNote";
import { useEffect, useMemo, useState } from "react";

import { DataTable, type Column } from "../components/DataTable";
import { Icon } from "../components/Icon";
import { SearchField } from "../components/SearchField";
import { ViewSkeleton } from "../components/Skeletons";
import { Sparkline } from "../components/charts/Sparkline";
import { watchTickers } from "../lib/utils/tickers";
import { fetchRedditTrends } from "../lib/data/data";
import { fmtNum, fmtDate } from "../lib/utils/format";
import type { Company, RedditTrend } from "../lib/types";

// Mirrors the backend value screen (reddit_trends_ingest._find_value_picks):
// trending non-ETF name, not read bearish, real mention count, whose latest
// price sits at the bottom of its 52-week range — deep below the high or
// within a few percent of the low.
const VALUE_OFF_HIGH = -50;
const VALUE_NEAR_LOW = 10;
const VALUE_MIN_MENTIONS = 25;
function isValuePick(r: RedditTrend): boolean {
  if (r.is_etf || (r.mentions ?? 0) < VALUE_MIN_MENTIONS || /bear/i.test(r.sentiment ?? "")) return false;
  return (r.off_high_pct != null && r.off_high_pct <= VALUE_OFF_HIGH)
    || (r.off_low_pct != null && r.off_low_pct <= VALUE_NEAR_LOW);
}

// Hover text for the dip marker: which rule fired and the numbers behind it.
function dipTitle(r: RedditTrend): string {
  const day = r.day_pct != null ? `closed ${fmtNum(r.day_pct, 1)}% on the day` : "closed down";
  const five = r.ret_5d != null ? `, ${fmtNum(r.ret_5d, 1)}% over 5 sessions` : "";
  return r.dip_rule === "slide"
    ? `Dip — multi-day slide: ${day}${five}`
    : `Dip — ${day}${five}`;
}

function SentimentBadge({ sentiment }: { sentiment: string | null }) {
  if (!sentiment) return <span className="muted">—</span>;
  const bullish = /bull/i.test(sentiment);
  return (
    <span style={{
      background: bullish ? "rgba(34,197,94,0.16)" : "rgba(239,68,68,0.15)",
      color: bullish ? "#22c55e" : "#ef4444",
      padding: "2px 8px", borderRadius: 4, fontSize: 11, fontWeight: 700,
      letterSpacing: 0.3, whiteSpace: "nowrap",
    }}>
      {bullish ? "Bullish" : "Bearish"}
    </span>
  );
}

// Signed delta with direction color: climbing/growing green, fading red.
function Delta({ v, suffix = "" }: { v: number | null; suffix?: string }) {
  if (v == null || v === 0) return <span className="muted">–</span>;
  const up = v > 0;
  return (
    <span style={{ color: up ? "var(--pos)" : "var(--neg)", fontWeight: 600 }}>
      {up ? "▲" : "▼"} {fmtNum(Math.abs(v), 0)}{suffix}
    </span>
  );
}

export function RedditPage({ companies, onCompany }: {
  companies: Company[];
  onCompany: (cik: string) => void;
}) {
  const [rows, setRows] = useState<RedditTrend[]>([]);
  const [loading, setLoading] = useState(true);
  const [day, setDay] = useState<string | null>(null);   // null → latest
  const [valueOnly, setValueOnly] = useState(false);
  const [dipsOnly, setDipsOnly] = useState(false);
  const [q, setQ] = useState("");

  const tickerKey = useMemo(() => watchTickers(companies).join(), [companies]);
  useEffect(() => {
    let live = true;
    fetchRedditTrends(tickerKey ? tickerKey.split(",") : [])
      .then((r) => { if (live) { setRows(r); setLoading(false); } });
    return () => { live = false; };
  }, [tickerKey]);

  // Watchlist ticker → cik, for stars + click-through to the company page.
  const watchByTicker = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of companies) if (c.ticker) m.set(c.ticker.toUpperCase(), c.cik);
    return m;
  }, [companies]);

  // Snapshot days present in the window, newest first (rows arrive pre-sorted).
  const days = useMemo(
    () => Array.from(new Set(rows.map((r) => r.trend_date))),
    [rows],
  );
  const activeDay = day ?? days[0] ?? null;

  // Per-ticker mentions across the fetched window, oldest→newest, for sparklines.
  const history = useMemo(() => {
    const byTicker = new Map<string, Map<string, number>>();
    for (const r of rows) {
      if (r.mentions == null) continue;
      let m = byTicker.get(r.ticker);
      if (!m) { m = new Map(); byTicker.set(r.ticker, m); }
      m.set(r.trend_date, r.mentions);
    }
    const asc = [...days].sort();
    const out = new Map<string, number[]>();
    for (const [t, m] of byTicker) {
      const series = asc.filter((d) => m.has(d)).map((d) => m.get(d)!);
      if (series.length >= 2) out.set(t, series);
    }
    return out;
  }, [rows, days]);

  const displayed = useMemo(() => {
    let r = rows.filter((x) => x.trend_date === activeDay);
    if (valueOnly) r = r.filter(isValuePick);
    if (dipsOnly) r = r.filter((x) => !!x.dip_rule);
    if (q.trim()) {
      const n = q.toLowerCase();
      r = r.filter((x) =>
        x.ticker.toLowerCase().includes(n) || (x.name ?? "").toLowerCase().includes(n)
        || (x.industry ?? "").toLowerCase().includes(n) || (x.sector ?? "").toLowerCase().includes(n));
    }
    return r;
  }, [rows, activeDay, valueOnly, dipsOnly, q]);
  const dipCount = useMemo(
    () => rows.filter((x) => x.trend_date === activeDay && x.dip_rule).length,
    [rows, activeDay],
  );

  const cols: Column<RedditTrend>[] = [
    { key: "rank", header: "#", width: "44px", align: "right", value: (r) => r.rank ?? 9_999,
      render: (r) => (
        <span style={{
          fontWeight: 700,
          color: r.rank != null && r.rank <= 3 ? "var(--accent)" : "var(--fg-3)",
        }}>{r.rank ?? "—"}</span>
      ) },
    { key: "ticker", header: "Ticker", width: "104px", value: (r) => r.ticker,
      render: (r) => (
        <span style={{ color: "var(--accent)", fontWeight: 700, whiteSpace: "nowrap" }}>
          {r.ticker}{watchByTicker.has(r.ticker) && (
            <span className="row-flag flag-watch" title="On your watchlist"><Icon name="star" size={11} /></span>
          )}{isValuePick(r) && (
            <span className="row-flag flag-gem" title={`Value pick: trending at the bottom of its 52-week range (${fmtNum(Math.abs(r.off_high_pct ?? 0), 0)}% below the high${r.off_low_pct != null ? `, ${fmtNum(r.off_low_pct, 0)}% above the low` : ""})`}><Icon name="gem" size={12} /></span>
          )}{r.dip_rule && (
            <span className="row-flag flag-dip" title={dipTitle(r)}><Icon name="alert" size={12} /></span>
          )}
        </span>
      ) },
    { key: "name", header: "Company", value: (r) => r.name ?? "",
      render: (r) => <span className={r.name ? undefined : "muted"}>{r.name ?? "—"}</span> },
    { key: "industry", header: "Industry", width: "170px", value: (r) => r.industry ?? "",
      render: (r) => r.industry ? (
        <span className="muted" title={r.sector ? `Sector: ${r.sector}` : undefined}
          style={{ fontSize: 12, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", display: "block", maxWidth: 160 }}>
          {r.is_etf ? "ETF / index" : r.industry}
        </span>
      ) : <span className="muted">{r.is_etf ? "ETF / index" : "—"}</span> },
    { key: "mentions", header: "Mentions", width: "96px", align: "right",
      value: (r) => r.mentions ?? -1,
      render: (r) => <span style={{ fontWeight: 700 }}>{r.mentions != null ? fmtNum(r.mentions, 0) : "—"}</span> },
    { key: "mchange", header: "Δ 24h", width: "86px", align: "right",
      value: (r) => r.mentions_change ?? 0,
      render: (r) => <Delta v={r.mentions_change} /> },
    { key: "rchange", header: "Rank Δ", width: "80px", align: "right",
      value: (r) => r.rank_change ?? 0,
      render: (r) => <Delta v={r.rank_change} /> },
    { key: "upvotes", header: "Upvotes", width: "90px", align: "right",
      value: (r) => r.upvotes ?? -1,
      render: (r) => <span className="muted">{r.upvotes != null ? fmtNum(r.upvotes, 0) : "—"}</span> },
    { key: "price", header: "Price", width: "112px", align: "right",
      value: (r) => r.last_price ?? -1,
      render: (r) => r.last_price == null ? <span className="muted">—</span> : (
        <span style={{ whiteSpace: "nowrap" }}>
          <span style={{ fontWeight: 600 }}>${fmtNum(r.last_price, 2)}</span>
          {r.day_pct != null && (
            <span style={{ marginLeft: 6, fontSize: 11, color: r.day_pct >= 0 ? "var(--pos)" : "var(--neg)" }}>
              {r.day_pct >= 0 ? "▲" : "▼"}{fmtNum(Math.abs(r.day_pct), 1)}%
            </span>
          )}
        </span>
      ) },
    { key: "offhigh", header: "vs 52w high", width: "104px", align: "right",
      value: (r) => r.off_high_pct ?? 1,
      render: (r) => {
        if (r.off_high_pct == null) return <span className="muted">—</span>;
        const deep = r.off_high_pct <= VALUE_OFF_HIGH;
        const title = r.off_low_pct != null
          ? `${fmtNum(r.off_low_pct, 0)}% above its 52-week low` : undefined;
        return (
          <span title={title} style={{
            fontWeight: deep ? 700 : 500,
            color: deep ? "#f59e0b" : r.off_high_pct >= -5 ? "var(--pos)" : "var(--fg-3)",
          }}>
            {r.off_high_pct >= -5 ? "near high" : `−${fmtNum(Math.abs(r.off_high_pct), 0)}%`}
          </span>
        );
      } },
    { key: "sentiment", header: "WSB mood", width: "104px", value: (r) => r.sentiment ?? "",
      render: (r) => <SentimentBadge sentiment={r.sentiment} /> },
    { key: "spark", header: `Mentions · ${days.length}d`, width: "104px", value: () => null,
      render: (r) => {
        const s = history.get(r.ticker);
        return s ? <Sparkline values={s} /> : <span className="muted">·</span>;
      } },
  ];

  if (loading) {
    return (
      <ViewSkeleton title="Reddit Buzz" />
    );
  }

  return (
    <div>
      <div className="page-head">
        <h1 className="page-title">Reddit Buzz</h1>
        <div className="page-sub">
          Your watchlist stocks among the most discussed across r/wallstreetbets, r/stocks, r/investing &amp; co ·
          daily snapshot {activeDay ? `for ${fmtDate(activeDay, { utc: true })}` : ""} ·
          chatter is sentiment, not signal
        </div>
      </div>
      <SourceNote of={["reddit", "wsbMood", "prices"]} asOf={activeDay} />
      <div className="toggle-row">
        <SearchField value={q} onChange={setQ} placeholder="Search ticker or company…" width={220} />
        {days.slice(0, 7).map((d) => (
          <button key={d} className={`chip${activeDay === d ? " active" : ""}`} onClick={() => setDay(d)}>
            {d === days[0] ? "Latest" : fmtDate(d, { utc: true })}
          </button>
        ))}
        <span style={{ width: 1, alignSelf: "stretch", background: "var(--border)", margin: "0 4px" }} />
        <button className={`chip${valueOnly ? " active" : ""}`}
          title={`Trending non-ETF names ≥${Math.abs(VALUE_OFF_HIGH)}% below their 52-week high or within ${VALUE_NEAR_LOW}% of their 52-week low (not read bearish)`}
          onClick={() => setValueOnly((v) => !v)}>
          Value picks
        </button>
        <button className={`chip${dipsOnly ? " active" : ""}`}
          title="Names that closed down hard: ≤ −4% on the day, or ≤ −10% over 5 sessions on a red day (written after the close)"
          onClick={() => setDipsOnly((v) => !v)}>
          Dips{dipCount ? ` · ${dipCount}` : ""}
        </button>
      </div>
      <DataTable
        columns={cols} rows={displayed} rowKey={(r) => `${r.trend_date}:${r.ticker}`}
        filterable={false}
        initialSort={{ key: "rank", dir: "asc" }}
        empty={rows.length === 0
          ? "None of your watchlist stocks were among the most discussed in the last 10 days."
          : dipsOnly && dipCount === 0
            ? "No dips flagged for this day. The dip watch runs after the US close."
            : "No tickers match."}
        maxHeight="calc(100vh - 240px)"
        onRowClick={(r) => {
          const cik = watchByTicker.get(r.ticker);
          if (cik) onCompany(cik);
        }}
      />
    </div>
  );
}
