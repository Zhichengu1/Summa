// Stocks that are NOT on the watchlist and are getting attention: rising on Reddit, bought
// by several members of Congress, or in the headlines. Pure. A place to start looking, not advice.
import { memberKey } from "./congress";
import { isVetted } from "./sources";
import type { CongressBuy, Ipo, MarketNews, RedditTrend } from "../types";

export type RedditMention = Pick<RedditTrend, "trend_date" | "ticker" | "name" | "rank" | "mentions" | "rank_change" | "mentions_change" | "is_etf">;
export type Headline = MarketNews & { ticker: string };
export type Discovery = {
  ticker: string; name: string;
  reddit: { mentions: number; before: number | null } | null;
  buyers: string[];
  headlines: Headline[];
  /** How many of the three places it showed up in. */
  places: number;
};

// Tickers that are also everyday words, so mention counts for them mean little.
const WORDS = new Set("A ALL ANY API ARE BE BIG CAN CEO DD EU EVER FOR GO GOOD HAS HE IP IT LOVE LOW MAN NEW NEXT NOW ON ONE OPEN OR OUT PLAY PR REAL SEE SO TP TWO UP WELL YOU".split(" "));
const MIN_MENTIONS = 10, GROWTH = 1.5, RANK_JUMP = 15, MIN_BUYERS = 2, MIN_BUYERS_ALONE = 3;
const FUND = /\b(etf|etn|funds?|spdr|ishares|proshares)\b|trust, series/i;
const key = (t: string) => t.toUpperCase().replace(/\./g, "-");

/** The backend stores the matched ticker in the guid: "discover:<TICKER>:<hash>". */
export function discoverTicker(guid: string): string | null {
  const [kind, ticker] = guid.split(":");
  return kind === "discover" && ticker ? key(ticker) : null;
}

export function findNew(o: {
  reddit: RedditMention[]; congress: CongressBuy[]; news: MarketNews[];
  watched: Set<string>; names: Map<string, string>;
}): Discovery[] {
  const by = new Map<string, Discovery>();
  // Only companies in the SEC list, so treasury bills and crypto stay out; funds are dropped by name.
  const slot = (raw: string): Discovery | null => {
    const t = key(raw), name = o.names.get(t);
    if (!name || FUND.test(name) || o.watched.has(t)) return null;
    let d = by.get(t);
    if (!d) by.set(t, d = { ticker: t, name, reddit: null, buyers: [], headlines: [], places: 0 });
    return d;
  };

  const latest = o.reddit.reduce((m, r) => (r.trend_date > m ? r.trend_date : m), "");
  for (const r of o.reddit) {
    if (r.trend_date !== latest || r.is_etf || WORDS.has(key(r.ticker)) || (r.mentions ?? 0) < MIN_MENTIONS) continue;
    const mentions = r.mentions ?? 0;
    const before = r.mentions_change == null ? null : mentions - r.mentions_change;
    const rising = (before != null && mentions >= GROWTH * Math.max(before, 1)) || (r.rank_change ?? 0) >= RANK_JUMP;
    const d = rising ? slot(r.ticker) : null;
    if (d) d.reddit = { mentions, before };
  }

  const buyers = new Map<string, Map<string, string>>();
  for (const t of o.congress) {
    const people = buyers.get(key(t.ticker)) ?? new Map<string, string>();
    people.set(memberKey(t), t.filer_name ?? "Unnamed member");
    buyers.set(key(t.ticker), people);
  }
  for (const [t, people] of buyers) {
    const d = people.size >= MIN_BUYERS ? slot(t) : null;
    if (d) d.buyers = [...people.values()].sort();
  }

  for (const n of o.news) {
    const t = isVetted(n) ? discoverTicker(n.guid) : null;
    const d = t ? slot(t) : null;
    if (d && t) d.headlines.push({ ...n, ticker: t });
  }

  for (const d of by.values()) {
    d.headlines.sort((a, b) => (b.published_at ?? "").localeCompare(a.published_at ?? ""));
    d.places = Number(!!d.reddit) + Number(d.buyers.length > 0) + Number(d.headlines.length > 0);
  }
  // Two buyers is common, so on its own it takes three.
  const rows = [...by.values()].filter((d) => d.places > 1 || !d.buyers.length || d.buyers.length >= MIN_BUYERS_ALONE);
  return rows.sort((a, b) => b.places - a.places || b.buyers.length - a.buyers.length
    || (b.reddit?.mentions ?? 0) - (a.reddit?.mentions ?? 0) || b.headlines.length - a.headlines.length || a.ticker.localeCompare(b.ticker));
}

/** Priced offerings big enough to matter; resales, blank-cheque companies and misread prices are left out. */
export function newOfferings(rows: Ipo[], watched: Set<string>): Ipo[] {
  return rows.filter((r) => !!r.ticker && !watched.has(key(r.ticker)) && !r.is_spac && r.offering_type !== "Pipe Resale"
    && (r.proceeds ?? 0) >= 10_000_000 && r.price != null && r.price <= 500);
}
