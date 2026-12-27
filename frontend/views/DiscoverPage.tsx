"use client";
// Discover — stocks not on the watchlist that are getting attention, and why each one is here.
import { useEffect, useMemo, useState } from "react";

import { Panel } from "../components/Panel";
import { ViewSkeleton } from "../components/Skeletons";
import { SourceNote } from "../components/SourceNote";
import { fetchCongressBuys, fetchDiscoverNews, fetchPricedOfferings, fetchRedditBoard } from "../lib/data/data";
import { discoverTicker, findNew, newOfferings, type RedditMention } from "../lib/domain/discover";
import { loadSecIndex } from "../lib/domain/secIndex";
import { fmtDate, fmtUSD } from "../lib/utils/format";
import { watchTickers } from "../lib/utils/tickers";
import { safeHref } from "../lib/utils/url";
import type { Company, CongressBuy, Ipo, MarketNews } from "../lib/types";

const SHOWN = 40;
type Loaded = { reddit: RedditMention[]; congress: CongressBuy[]; news: MarketNews[]; offerings: Ipo[]; names: Map<string, string> };

export function DiscoverPage({ companies, onTrack }: { companies: Company[]; onTrack: (ticker: string) => void }) {
  const [data, setData] = useState<Loaded | null>(null);
  const [multi, setMulti] = useState(false);

  useEffect(() => {
    let live = true;
    Promise.all([fetchRedditBoard(), fetchCongressBuys(), fetchDiscoverNews(), fetchPricedOfferings(), loadSecIndex()])
      .then(([reddit, congress, news, offerings, index]) => {
        if (live) setData({ reddit, congress, news, offerings, names: new Map(index.map((c) => [c.ticker.toUpperCase(), c.name])) });
      });
    return () => { live = false; };
  }, []);

  const watched = useMemo(() => new Set(watchTickers(companies).map((t) => t.replace(/\./g, "-"))), [companies]);
  const found = useMemo(() => (data ? findNew({ ...data, watched }) : []), [data, watched]);
  const offerings = useMemo(() => newOfferings(data?.offerings ?? [], watched), [data, watched]);
  const rows = (multi ? found.filter((d) => d.places > 1) : found).slice(0, SHOWN);

  if (!data) return <ViewSkeleton title="Discover" />;
  const hasNews = data.news.some((n) => discoverTicker(n.guid));

  return (
    <div>
      <div className="page-head">
        <h1 className="page-title">Discover</h1>
        <div className="page-sub">Stocks not on your watchlist that are getting attention. A place to start looking, not a recommendation.</div>
      </div>
      <div style={{ display: "grid", gap: 28 }}>
        <Panel title="Getting attention" count={rows.length} sub="Stocks found in the most places come first" flush
          actions={<button className="panel-link" aria-pressed={multi} onClick={() => setMulti(!multi)}>{multi ? "Show all" : "Only stocks found in two or more places"}</button>}
          source={<SourceNote of={["reddit", "congress", "news"]} calc="Summa matches headlines to companies by name, so check the headline before acting" />}>
          {rows.length === 0 ? <div className="panel-empty">Nothing stands out right now.</div> : (
            <div className="log-scroll">
              <table className="log">
                <thead><tr><th>Stock</th><th>Reddit, last 24h</th><th>Congress buyers, 30 days</th><th>Latest headline, 7 days</th><th /></tr></thead>
                <tbody>
                  {rows.map((d) => {
                    const n = d.headlines[0], href = safeHref(n?.link);
                    return (
                      <tr key={d.ticker}>
                        <td><div className="log-head">{d.ticker}</div><div className="log-detail">{d.name}</div></td>
                        <td>{d.reddit ? <>{d.reddit.mentions} mentions<div className="log-detail">{d.reddit.before == null ? "climbing the ranking" : d.reddit.before <= 0 ? "none the day before" : `${d.reddit.before} the day before`}</div></> : "—"}</td>
                        <td title={d.buyers.join(", ")}>{d.buyers.length ? <>{d.buyers.length} members<div className="log-detail">{d.buyers.slice(0, 2).join(", ")}{d.buyers.length > 2 ? ` and ${d.buyers.length - 2} more` : ""}</div></> : "—"}</td>
                        <td>{n ? <>{href ? <a href={href} target="_blank" rel="noopener noreferrer">{n.title}</a> : n.title}<div className="log-detail">{n.source} · {fmtDate(n.published_at)}{d.headlines.length > 1 ? ` · ${d.headlines.length - 1} more` : ""}</div></> : "—"}</td>
                        <td className="log-src"><button className="panel-link" title={`Add ${d.ticker} to your watchlist`} onClick={() => onTrack(d.ticker)}>Track</button></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {!hasNews && <div className="log-detail" style={{ padding: "8px 0" }}>Headlines for new stocks appear after the next news update.</div>}
        </Panel>
        <Panel title="New share offerings" count={offerings.length} sub="Priced in the last 30 days, $10M or more" flush
          source={<SourceNote of={["ipos"]} calc="Includes first listings and companies selling more shares" />}>
          {offerings.length === 0 ? <div className="panel-empty">None in the last 30 days.</div> : (
            <div className="log-scroll">
              <table className="log">
                <thead><tr><th>Priced</th><th>Company</th><th>Type</th><th className="log-num">Price</th><th className="log-num">Raised</th><th>Source</th></tr></thead>
                <tbody>
                  {offerings.map((r) => {
                    const href = safeHref(r.filing_url);
                    return (
                      <tr key={r.accession_number}>
                        <td className="log-date">{fmtDate(r.filed_at)}</td>
                        <td><div className="log-head">{r.ticker}</div><div className="log-detail">{r.company_name}</div></td>
                        <td>{r.offering_type === "Ipo" ? "First listing" : "Share sale"}</td>
                        <td className="log-num">${r.price?.toFixed(2)}</td>
                        <td className="log-num strong">{fmtUSD(r.proceeds)}</td>
                        <td className="log-src">{href && <a href={href} target="_blank" rel="noopener noreferrer">SEC</a>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}
