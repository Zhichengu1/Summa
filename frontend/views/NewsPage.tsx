"use client";
// News — headlines as a dense wire, in two scopes:
//   • "My stocks" (default): per-company headlines (the `news` prop)
//   • "Market": the curated, market-wide market_news feed
// Both stream in live. company_news is owned by the root Page (for the nav badge);
// market_news is fetched + subscribed here.
import { useEffect, useMemo, useState } from "react";

import { NewsTable } from "../components/NewsTable";
import { Panel } from "../components/Panel";
import { SearchField } from "../components/SearchField";
import { fetchMarketNews, subscribeMarketNews } from "../lib/data/data";
import { uniqueStories } from "../lib/domain/headlines";
import { isVetted } from "../lib/domain/sources";
import { SourceNote } from "../components/SourceNote";
import type { NewsItem, MarketNews } from "../lib/types";

type Scope = "watchlist" | "market";

// "Important" = a real catalyst (Minor tier and up); below this is generic/latest news.
const IMPORTANT_MIN = 4;

// Recency windows — the feed is about knowing BEFORE the move, so it defaults to
// the freshest window; a week is the longest.
const AGE_CHOICES: { label: string; days: number }[] = [
  { label: "24h", days: 1 },
  { label: "3d", days: 3 },
  { label: "7d", days: 7 },
];
const DEFAULT_MAX_AGE_DAYS = 3;

export function NewsPage({ news, onCompany }: { news: NewsItem[]; onCompany: (cik: string) => void }) {
  const [scope, setScope] = useState<Scope>("watchlist");
  const [market, setMarket] = useState<MarketNews[]>([]);
  const [q, setQ] = useState("");
  const [importantOnly, setImportantOnly] = useState(true);
  const [vettedOnly, setVettedOnly] = useState(true);
  const [maxAgeDays, setMaxAgeDays] = useState(DEFAULT_MAX_AGE_DAYS);

  // Curated market feed: fetch once + keep live.
  useEffect(() => { fetchMarketNews(200).then(setMarket); }, []);
  useEffect(() => subscribeMarketNews((incoming) => {
    setMarket((prev) => {
      if (prev.some((p) => p.guid === incoming.guid)) return prev;
      return [incoming, ...prev]
        .sort((a, b) => (b.published_at ?? "").localeCompare(a.published_at ?? ""))
        .slice(0, 200);
    });
  }), []);

  const shown = useMemo(() => {
    // Items missing a date can't prove they're fresh, so a recency window hides them.
    const cutoff = Date.now() - maxAgeDays * 86_400_000;
    const t = q.trim().toLowerCase();
    const keep = (n: NewsItem | MarketNews) =>
      !!n.published_at && new Date(n.published_at).getTime() >= cutoff
      && (!importantOnly || (n.importance ?? 0) >= IMPORTANT_MIN)
      && (!vettedOnly || isVetted(n))
      && (!t || `${"ticker" in n ? `${n.ticker} ${n.company_name}` : ""} ${n.title} ${n.source} ${n.category}`.toLowerCase().includes(t));
    return scope === "market" ? uniqueStories(market.filter(keep)) : uniqueStories(news.filter(keep));
  }, [scope, market, news, q, importantOnly, vettedOnly, maxAgeDays]);

  return (
    <div>
      <div className="page-head">
        <h1 className="page-title">News</h1>
        <div className="page-sub">{scope === "market" ? "Regulators, the Fed, economic data and press releases" : "Headlines about the companies you follow"} · updates live</div>
      </div>
      <div className="toggle-row">
        <button className={`chip${scope === "watchlist" ? " active" : ""}`} onClick={() => setScope("watchlist")}>My stocks</button>
        <button className={`chip${scope === "market" ? " active" : ""}`} onClick={() => setScope("market")}>Market</button>
        <span className="chip-sep">|</span>
        <SearchField value={q} onChange={setQ} placeholder="Ticker, topic or keyword…" width={220} />
        <button className={`chip${importantOnly ? " active" : ""}`} aria-pressed={importantOnly} title="Earnings, deals, analyst, regulatory and legal headlines" onClick={() => setImportantOnly((v) => !v)}>Important only</button>
        <button className={`chip${vettedOnly ? " active" : ""}`} aria-pressed={vettedOnly} title="Hide publishers outside Summa's recognized list" onClick={() => setVettedOnly((v) => !v)}>Recognized publishers</button>
        <span className="chip-sep">|</span>
        {AGE_CHOICES.map((c) => (
          <button key={c.label} className={`chip${maxAgeDays === c.days ? " active" : ""}`} onClick={() => setMaxAgeDays(c.days)}>{c.label}</button>
        ))}
      </div>
      <Panel title={scope === "market" ? "Market" : "My stocks"} count={shown.length} flush source={<SourceNote of={[scope === "market" ? "marketNews" : "news"]} calc="Topic labels are assigned by Summa from keywords" />}>
        {shown.length === 0
          ? <div className="panel-empty">No headlines match. Try a longer period or turn off Important only.</div>
          : <NewsTable items={shown} onCompany={scope === "watchlist" ? onCompany : undefined} />}
      </Panel>
    </div>
  );
}
