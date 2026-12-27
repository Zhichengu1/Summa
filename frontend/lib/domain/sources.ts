// Where every number comes from. The one registry behind each "Source" line, the
// filing links under results, and the Data Guide's source table. If a dataset is not
// listed here it should not be on screen.
import { secUrl } from "./events";
import type { Filing, FinancialFact } from "../types";

/** How far a source can be trusted, most to least. */
export type SourceKind = "official" | "exchange" | "vendor" | "unverified";
export const KIND_LABEL: Record<SourceKind, string> = {
  official: "Official record", exchange: "Exchange data", vendor: "Data provider", unverified: "Unverified",
};

export type SourceCtx = { cik?: string; ticker?: string };
export type Source = { name: string; kind: SourceKind; covers: string; note: string; href: (c: SourceCtx) => string };

const edgar = (type: string, extra = "") => ({ cik }: SourceCtx) => cik
  ? `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${encodeURIComponent(cik)}&type=${type}&dateb=&owner=include&count=40${extra}`
  : "https://www.sec.gov/edgar/search/";

export const SOURCES = {
  prices: { name: "Yahoo Finance daily closes", kind: "vendor", covers: "Share prices, volume, averages, RSI",
    note: "End of day, not live. On Dec 27, 2026, 6,500 closes for 25 listed companies were compared with Nasdaq's own history; the largest gap was 0.13%.",
    href: ({ ticker }) => ticker ? `https://finance.yahoo.com/quote/${encodeURIComponent(ticker)}/history/` : "https://finance.yahoo.com/" },
  pricesCheck: { name: "Compare on Nasdaq", kind: "exchange", covers: "Independent check of share prices",
    note: "Linked beside prices so any close can be checked. Listed US stocks only.",
    href: ({ ticker }) => ticker ? `https://www.nasdaq.com/market-activity/stocks/${encodeURIComponent(ticker.toLowerCase())}/historical` : "https://www.nasdaq.com/market-activity/quotes/historical" },
  financials: { name: "SEC 10-Q and 10-K reports", kind: "official", covers: "Revenue, profit, EPS, balance sheet, cash flow",
    note: "The figures each company tagged in its own filing. The fourth quarter is the full year minus the first three, because companies do not report it on its own. A per-share figure that cannot be worked out reliably is left blank.", href: edgar("10-") },
  events: { name: "SEC 8-K reports", kind: "official", covers: "Results announcements and company events",
    note: "Each event links to its filing.", href: edgar("8-K") },
  filings: { name: "SEC EDGAR", kind: "official", covers: "Every filing listed in Summa", note: "Each row links to the document.", href: edgar("") },
  insiders: { name: "SEC Form 4", kind: "official", covers: "Insider trades", note: "Reported by the insider, normally within two business days.", href: edgar("4") },
  stakes: { name: "SEC Schedules 13D and 13G", kind: "official", covers: "Stakes above 5%", note: "Reported by the holder.", href: edgar("SC+13") },
  proposed: { name: "SEC Form 144", kind: "official", covers: "Planned insider sales", note: "A notice of intent, not a completed sale.", href: edgar("144") },
  holdings: { name: "SEC Form 13F", kind: "official", covers: "Institutional holdings", note: "Filed up to 45 days after quarter end. Only the institutions Summa tracks.",
    href: () => "https://www.sec.gov/data-research/sec-markets-data/form-13f-data-sets" },
  ipos: { name: "SEC S-1 and 424B filings", kind: "official", covers: "IPOs", note: "Each row opens its filing.", href: () => "https://www.sec.gov/edgar/search/" },
  secIndex: { name: "SEC company list", kind: "official", covers: "Company names and tickers", note: "The SEC's own ticker file.", href: () => "https://www.sec.gov/files/company_tickers.json" },
  news: { name: "Publishers, found through Google News", kind: "vendor", covers: "Company headlines",
    note: "The publisher is named on every row. Publishers outside Summa's recognized list are hidden unless you ask for them.", href: () => "https://news.google.com/" },
  marketNews: { name: "Federal Reserve, BEA, SEC, FDA, FTC, CFTC, White House, PR Newswire", kind: "official", covers: "Market news",
    note: "Straight from each agency's own feed. PR Newswire carries statements written by companies.", href: () => "https://www.federalreserve.gov/newsevents/pressreleases.htm" },
  congress: { name: "House and Senate trade disclosures, collected by Kadoa", kind: "official", covers: "Trades by members of Congress",
    note: "Official disclosures gathered by a third party. Individual trades link to the original document where one is provided. Amounts are ranges, so totals are estimates.",
    href: () => "https://www.kadoa.com/congress/trades" },
  cot: { name: "CFTC Commitments of Traders", kind: "official", covers: "Futures positioning", note: "Weekly; Tuesday's positions, published Friday.",
    href: () => "https://www.cftc.gov/MarketReports/CommitmentsofTraders/index.htm" },
  options: { name: "Cboe delayed quotes", kind: "exchange", covers: "Options prices and volatility", note: "Stopped: Cboe now blocks automated access. The last snapshot is from Nov 19, 2026.",
    href: ({ ticker }) => ticker ? `https://www.cboe.com/delayed_quotes/${encodeURIComponent(ticker.toLowerCase())}/quote_table` : "https://www.cboe.com/delayed_quotes/" },
  reddit: { name: "ApeWisdom counts of Reddit posts", kind: "unverified", covers: "Reddit mentions and mood",
    note: "Shows what people are talking about. The posts are anonymous and not checked, so this is not evidence about a company.", href: () => "https://apewisdom.io/" },
  wsbMood: { name: "Tradestie", kind: "unverified", covers: "Mood on r/wallstreetbets",
    note: "Tradestie's automatic reading of comments on one Reddit forum. Its free feed asks to be credited with this link.", href: () => "https://tradestie.com/" },
  boards: { name: "4chan Business & Finance board (/biz/)", kind: "unverified", covers: "Economy talk on message boards",
    note: "Anonymous posts, often jokes or promotion, and not checked. Each row links to its thread, which the board deletes after a while.", href: () => "https://boards.4chan.org/biz/" },
} satisfies Record<string, Source>;
export type SourceKey = keyof typeof SOURCES;

// ─── Filing behind each period ──────────────────────────────────────────────────

export type PeriodSource = { form: "10-Q" | "10-K"; href: string; exact: boolean };

/**
 * The filing each reported period came from. Summa keeps filings for 90 days, so older
 * periods link to the company's EDGAR list ending just after that report was due.
 * Pass facts as reported: derived quarters lose which periods were annual reports.
 */
export function periodSources(facts: FinancialFact[], filings: Filing[], cik: string): Record<string, PeriodSource> {
  const annual = new Set(facts.filter((f) => f.period_type === "annual").map((f) => f.period_end));
  const out: Record<string, PeriodSource> = {};
  for (const period of Array.from(new Set(facts.map((f) => f.period_end)))) {
    const form = annual.has(period) ? "10-K" : "10-Q";
    const hit = filings.find((f) => f.form_type === form && f.period_of_report?.slice(0, 10) === period.slice(0, 10));
    const direct = hit ? hit.filing_url ?? secUrl(cik, hit.accession_number) : null;
    const due = new Date(new Date(period).getTime() + (form === "10-K" ? 100 : 60) * 86_400_000).toISOString().slice(0, 10).replace(/-/g, "");
    out[period] = direct ? { form, href: direct, exact: true } : {
      form, exact: false,
      href: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${encodeURIComponent(cik)}&type=${form}&dateb=${due}&owner=include&count=10`,
    };
  }
  return out;
}

// ─── News publishers ────────────────────────────────────────────────────────────

export type PublisherKind = "official" | "release" | "newsroom" | "portal" | "other";
export const PUBLISHER_NOTE: Record<PublisherKind, string> = {
  official: "official", release: "company release", newsroom: "", portal: "republished", other: "not vetted",
};
const norm = (s: string) => s.toLowerCase().replace(/^the /, "").replace(/\.com$/, "").replace(/[^a-z0-9]+/g, " ").trim();
const OFFICIAL = new Set(["sec", "federal reserve", "fed speeches", "fed testimony", "bea", "fda", "ftc", "cftc", "white house"]);
const RELEASE = new Set(["pr newswire", "business wire", "businesswire", "globenewswire", "accesswire", "newsfile"]);
const NEWSROOM = new Set(["reuters", "bloomberg", "associated press", "ap news", "wall street journal", "wsj", "financial times", "cnbc", "marketwatch",
  "barron s", "new york times", "washington post", "bbc", "economist", "fortune", "axios", "globe and mail", "guardian", "nikkei asia", "politico",
  "business insider", "investor s business daily", "morningstar", "npr", "cbs news", "abc news", "nbc news", "cnn", "usa today", "los angeles times", "techcrunch", "verge"]);

/** What kind of publisher this is. Portals (Yahoo Finance, Nasdaq) mostly republish others' work. */
export function publisherKind(source: string | null | undefined): PublisherKind {
  const s = norm(source ?? "");
  if (OFFICIAL.has(s)) return "official";
  if (RELEASE.has(s)) return "release";
  if (NEWSROOM.has(s)) return "newsroom";
  return s === "nasdaq" || /^yahoo finance( [a-z]+)?$/.test(s) ? "portal" : "other";
}
export const isVetted = (n: { source?: string | null }): boolean => publisherKind(n.source) !== "other";
