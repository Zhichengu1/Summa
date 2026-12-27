// Data access layer — the only place that talks to Supabase.
import { supabase } from "./supabase";
import { cached } from "./cache";
import type { RedditMention } from "../domain/discover";
import { FACT_DAYS, isoDaysAgo, NEWS_WINDOW_DAYS, RECENT_DAYS } from "../utils/window";
import { CORE_WATCHLIST } from "./watchlist";
import type {
  Company, FinancialFact, Filing,
  InsiderTransaction, InstitutionalHolding, ManagerPortfolio,
  CorporateEvent, EarningsEvent, LateFiling, SecuritiesOffering,
  BeneficialOwnership, ProposedSale, DailyPrice,
  CompanyProfileRow, CompanyThemeRow, EntityRow, CompanySummary, Ipo, NewsItem, MarketNews,
  RedditTrend, BoardThread, CongressBuy, CongressTrade, CotReport, OptionsSnapshot, ThemeTrend,
} from "../types";

// Whole-table read, paged in 1000-row chunks. Any "fetch every row" query must use
// this — a bare .select() caps at PostgREST's default row limit and silently drops
// rows as the watchlist grows (companies > ~1000, themes > ~250). Returns [] on error.
async function selectAllPaged<T>(
  table: string, columns: string, order?: { col: string; asc?: boolean },
  gte?: { col: string; value: string },
  scope?: { col: string; values: string[]; or?: string },   // only rows whose col is in values (or that match `or`)
): Promise<T[]> {
  const PAGE = 1000;
  const out: T[] = [];
  for (let start = 0; ; start += PAGE) {
    let q = supabase.from(table).select(columns).range(start, start + PAGE - 1);
    if (gte) q = q.gte(gte.col, gte.value);
    if (scope) {
      const list = `(${scope.values.map((v) => `"${v}"`).join(",")})`;
      q = scope.or ? q.or(`${scope.col}.in.${list},${scope.or}`) : q.in(scope.col, scope.values);
    }
    if (order) q = q.order(order.col, { ascending: order.asc ?? true });
    const { data, error } = await q;
    if (error || !data || data.length === 0) break;
    out.push(...(data as T[]));
    if (data.length < PAGE) break;
  }
  return out;
}

// `.in()` lists travel in the URL, so long ones are split.
function chunks<T>(list: T[], size = 150): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

const SUMMARY_COLS = "cik, ticker, last_close, as_of, chg_1d, ret_ytd, pct_off_high, rsi14, pct_from_50, pct_from_200, ma_cross, vol_spike, new_52w_high, new_52w_low, spark, filings_30d, last_filing_form, last_filing_at, net_insider_90d, cluster_buy";

// One small precomputed row per company (company_summary), paged so the read scales
// to any watchlist size. Replaces fetching every company's full price history
// client-side (which capped out ~80 companies). Returns [] so callers fall back.
// `ciks` limits the read to the watchlist; omit it only where a page needs every company.
export async function fetchCompanySummaries(ciks?: string[]): Promise<CompanySummary[]> {
  if (ciks) {
    if (!ciks.length) return [];
    const list = [...ciks].sort();
    return cached(`company_summary:${list.join()}`, 5 * 60_000, async () => {
      const parts = await Promise.all(chunks(list).map((c) => supabase
        .from("company_summary").select(SUMMARY_COLS).in("cik", c)));
      const bad = parts.find((p) => p.error);
      if (bad?.error) throw bad.error;
      return parts.flatMap((p) => (p.data ?? []) as unknown as CompanySummary[]);
    }).catch(() => []);
  }
  // Cached: the root shell (dock prices) and the dashboard both read this on the
  // same load — one request serves both, and revisits inside 5 min are free.
  return cached("company_summary", 5 * 60_000, () => selectAllPaged<CompanySummary>(
    "company_summary", SUMMARY_COLS,
  ));
}

// Active IPO pipeline — one row per IPO-lifecycle filing (S-1/F-1, 424B, RW),
// global/market-wide (not watchlist-scoped). Paged so it scales; newest first.
// The IPOs view groups these by issuer client-side.
export async function fetchIpos(): Promise<Ipo[]> {
  return selectAllPaged<Ipo>(
    "ipos",
    "cik, accession_number, company_name, ticker, form, status, is_spac, price, shares, proceeds, offering_type, filing_url, filed_at",
    { col: "filed_at", asc: false },
  );
}

// Congressional stock-trade disclosures (congress_trades), global/market-wide.
// A bounded recency window on the transaction date, paged so it scales; the
// Congress view aggregates consensus buys/sells client-side from these rows.
//
// Egress: this table is the largest thing the frontend reads (~0.6 KB/row, ~1.6k rows
// in 120 days), so it is cached for 30 min (the backend refreshes it ~daily) and read
// only by the Congress page. 60 days: the 30 shown plus the 30 before, for the comparison.
const CONGRESS_TTL = 30 * 60_000;
const CONGRESS_MAX_LAG = 75;   // days from trade to disclosure
const CONGRESS_FULL_COLS = "id, chamber, party, state, office, filer_id, filer_name, ticker, asset_name, side, transaction_date, filing_date, is_late, owner, amount_low, amount_high, amount_label, doc_url, ret_since, excess_since";

function congressSince(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

/** Full rows for these tickers only (the Congress page shows watchlist stocks). */
export async function fetchCongressTrades(tickers: string[], days = 60): Promise<CongressTrade[]> {
  if (!tickers.length) return [];
  const list = [...tickers].sort();
  // Disclosures arrive up to 45 days after the trade, so the window is by filing date. Trades
  // disclosed far later (old paper reports) are history, not news, and are left out.
  const rows = await cached(`congress:${days}:${list.join()}`, CONGRESS_TTL, () => selectAllPaged<CongressTrade>(
    "congress_trades", CONGRESS_FULL_COLS,
    { col: "transaction_date", asc: false },
    { col: "transaction_date", value: congressSince(days + CONGRESS_MAX_LAG) },
    { col: "ticker", values: list },
  ));
  const from = congressSince(days);
  return rows.filter((r) => !!r.filing_date && r.filing_date >= from
    && Date.parse(r.filing_date) - Date.parse(r.transaction_date) <= CONGRESS_MAX_LAG * 86_400_000);
}

// Weekly CFTC COT positioning (cot_reports), global/market-wide. Fetches the
// trailing `weeks` of history for all ~28 curated markets in one paged read
// (~4.4k skinny rows at the default 3y — the window the positioning index is a
// percentile over), ascending by report date so lib/domain/cot.ts can build
// per-market series directly.
export async function fetchCotReports(weeks = 156): Promise<CotReport[]> {
  const cutoff = new Date(Date.now() - weeks * 7 * 86_400_000).toISOString().slice(0, 10);
  return selectAllPaged<CotReport>(
    "cot_reports",
    "market_code, report_date, market_name, market_group, open_interest, oi_change, noncomm_long, noncomm_short, comm_long, comm_short, nonrept_long, nonrept_short, noncomm_net, comm_net, nonrept_net, noncomm_net_pct_oi, traders_total",
    { col: "report_date", asc: true },
    { col: "report_date", value: cutoff },
  );
}

// Phase 2 cross-company theme aggregates (theme_trends), global — not
// watchlist-scoped. One small row per theme per quarter (a few hundred in
// total, fully recomputed by the backend each cycle), so the whole aggregate
// comes down in one paged read and the Trends view slices it client-side:
// ranking the latest quarter, and building each theme's history from the rest.
export async function fetchThemeTrends(): Promise<ThemeTrend[]> {
  return selectAllPaged<ThemeTrend>(
    "theme_trends",
    "theme_key, period, label, category, company_count, coverage, mention_total, " +
    "breadth_delta, breadth_growth, capital_flow, capital_growth, momentum_score, " +
    "stage, sector, sector_flow, drivers, thin, summary, updated_at",
    { col: "period", asc: true },
  );
}

const OPTIONS_COLS =
  "cik, snapshot_date, ticker, spot, price_change_pct, iv30, iv30_change_pct, rv30, iv_rv_ratio, " +
  "iv_rank, iv_rank_obs, call_volume, put_volume, call_oi, put_oi, call_premium, put_premium, " +
  "pc_volume_ratio, pc_oi_ratio, pc_premium_ratio, contracts_count, skew_25d, skew_expiry, " +
  "front_expiry, front_dte, atm_straddle, expected_move_pct, max_pain, max_pain_pct, " +
  "near_expiry, near_dte, near_move_pct, vix, vix_change_pct, unusual, candidates";

// Recent options-chain snapshots across the watchlist (options_snapshots), for the
// Options Radar. Bounded by a short recency window rather than a row cap —
// companies × ~`days` rows, well inside one page — so per-company coverage never
// thins as the watchlist grows. Callers reduce to the latest row per company
// (buildOptionsRadar); the extra days give the day-over-day flow/IV deltas.
export async function fetchOptionsSnapshots(days = 6): Promise<OptionsSnapshot[]> {
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  return selectAllPaged<OptionsSnapshot>(
    "options_snapshots", OPTIONS_COLS,
    { col: "snapshot_date", asc: false },
    { col: "snapshot_date", value: cutoff },
  );
}

// One company's options history — the IV / flow trend behind the radar row.
// Bounded (one row per day) and ascending for charting. Returns [] on error.
export async function fetchOptionsHistory(cik: string, days = 120): Promise<OptionsSnapshot[]> {
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const { data, error } = await supabase
    .from("options_snapshots").select(OPTIONS_COLS)
    .eq("cik", cik).gte("snapshot_date", cutoff)
    .order("snapshot_date", { ascending: true });
  if (error || !data) return [];
  return data as unknown as OptionsSnapshot[];
}

/** Economy-related board threads of the last 9 days, newest first. Throws if unreadable. */
export function fetchBoardThreads(days = 9): Promise<BoardThread[]> {
  return cached(`boards:${days}`, 10 * 60_000, async () => {
    const { data, error } = await supabase
      .from("board_threads")
      .select("board, thread_no, created_at, last_reply_at, title, topics, replies, url, first_seen_at")
      .gte("created_at", new Date(Date.now() - days * 86_400_000).toISOString())
      .order("created_at", { ascending: false })
      .limit(1000);                                   // about 20-40 threads a day
    if (error || !data) throw error ?? new Error("board_threads read failed");
    return data as BoardThread[];
  });
}

// Daily Reddit most-discussed snapshots (reddit_trends), global/market-wide.
// A bounded recency window (~top-50/day × `days`, well under one PostgREST page)
// ordered newest day first, best rank first — the Reddit Buzz view splits it into
// today's leaderboard + per-ticker mention history client-side. The price columns
// (last_price…is_etf) only exist after the 2026-07 schema.sql re-run, so on a
// column error we retry with the legacy set instead of blanking the view.
// Returns [] on (unrecoverable) error.
export function fetchRedditTrends(tickers: string[], days = 7): Promise<RedditTrend[]> {
  if (!tickers.length) return Promise.resolve([]);
  const list = [...tickers].sort();
  // Watchlist tickers only, cached 10 min. Snapshots change a few times a day at most. A failed read
  // throws inside the loader so it is never cached, and the caller gets [].
  return cached(`reddit:${days}:${list.join()}`, 10 * 60_000, async () => {
    const cutoff = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
    const base = "trend_date, ticker, name, rank, mentions, upvotes, rank_change, mentions_change, sentiment, sentiment_score, source";
    const query = (cols: string) => supabase
      .from("reddit_trends")
      .select(cols)
      .gte("trend_date", cutoff)
      .in("ticker", list)
      .order("trend_date", { ascending: false })
      .order("rank", { ascending: true })
      .limit(1000);
    const priced = `${base}, last_price, day_pct, off_high_pct, off_low_pct, is_etf, sector, industry`;
    // Newest columns first; each fallback drops the columns a not-yet-re-applied
    // schema.sql may lack.
    let { data, error } = await query(`${priced}, ret_5d, dip_rule`);
    if (error) ({ data, error } = await query(priced));
    if (error) ({ data, error } = await query(base));
    if (error || !data) throw error ?? new Error("reddit_trends read failed");
    return data as unknown as RedditTrend[];
  }).catch(() => []);
}

export async function fetchCompanies(): Promise<Company[]> {
  const data = await selectAllPaged<Company>(
    "companies", "cik, ticker, name, sector, industry", { col: "ticker" },
  );
  if (data.length === 0) {
    return CORE_WATCHLIST.map((c) => ({
      cik: c.cik, ticker: c.ticker, name: c.name, sector: null, industry: null,
    }));
  }
  return data;
}

// Watchlist news feed — recent Google News headlines for these companies only
// (company_news), newest first. Powers the top-level News view (a
// recent-`limit` window, mirroring fetchFilings). Returns [] on error.
// 300 most-recent headlines (~1 KB each — the largest read on first paint, so
// the cap is deliberate; the nav badge and News view only need the recent tail).
export async function fetchNews(ciks: string[], limit = 300): Promise<NewsItem[]> {
  if (!ciks.length) return [];
  const { data, error } = await supabase
    .from("company_news")
    .select("cik, ticker, company_name, guid, title, link, source, published_at, importance, category")
    .in("cik", ciks)
    .gte("published_at", isoDaysAgo(NEWS_WINDOW_DAYS))
    .order("published_at", { ascending: false })
    .limit(limit);
  if (error || !data) return [];
  return data as NewsItem[];
}

// Recent headlines for one company (company_news), newest first — for the
// per-company News strip. Returns [] on error.
export async function fetchNewsForCik(cik: string, limit = 100): Promise<NewsItem[]> {
  const { data, error } = await supabase
    .from("company_news")
    .select("cik, ticker, company_name, guid, title, link, source, summary, published_at, importance, category")
    .eq("cik", cik)
    .gte("published_at", isoDaysAgo(RECENT_DAYS))
    .order("published_at", { ascending: false })
    .limit(limit);
  if (error || !data) return [];
  return data as NewsItem[];
}

// Curated market-wide "Top Intelligence" feed (market_news) — already importance-
// filtered by the backend. Most-important first, then newest. Returns [] on error.
export async function fetchMarketNews(limit = 200): Promise<MarketNews[]> {
  const { data, error } = await supabase
    .from("market_news")
    .select("guid, source, category, importance, title, link, summary, published_at")
    .gte("published_at", isoDaysAgo(NEWS_WINDOW_DAYS))
    .or("category.is.null,category.neq.Discover")   // those belong to the Discover page
    .order("published_at", { ascending: false })
    .limit(limit);
  if (error || !data) return [];
  return data as MarketNews[];
}

// ── Discover: small market-wide reads, only when that page is opened, cached 30 min ──
export async function fetchDiscoverNews(): Promise<MarketNews[]> {
  return cached("discover:news", CONGRESS_TTL, async () => {
    const { data, error } = await supabase
      .from("market_news")
      .select("guid, source, category, importance, title, link, published_at")
      .eq("category", "Discover")
      .gte("published_at", isoDaysAgo(NEWS_WINDOW_DAYS))
      .order("published_at", { ascending: false })
      .limit(250);
    return error || !data ? [] : (data as MarketNews[]);
  });
}

export async function fetchRedditBoard(): Promise<RedditMention[]> {
  return cached("discover:reddit", CONGRESS_TTL, async () => {
    const { data, error } = await supabase
      .from("reddit_trends")
      .select("trend_date, ticker, name, rank, mentions, rank_change, mentions_change, is_etf")
      .gte("trend_date", isoDaysAgo(2))
      .order("trend_date", { ascending: false }).order("rank")
      .limit(120);
    return error || !data ? [] : (data as RedditMention[]);
  });
}

export async function fetchCongressBuys(): Promise<CongressBuy[]> {
  return cached("discover:congress", CONGRESS_TTL, async () => {
    const from = congressSince(RECENT_DAYS);
    const { data, error } = await supabase
      .from("congress_trades")
      .select("ticker, filer_id, filer_name, transaction_date, filing_date")
      .eq("side", "buy").gte("filing_date", from)
      .gte("transaction_date", congressSince(RECENT_DAYS + CONGRESS_MAX_LAG))
      .order("filing_date", { ascending: false })
      .limit(1000);
    if (error || !data) return [];
    return (data as CongressBuy[]).filter((r) => Date.parse(r.filing_date) - Date.parse(r.transaction_date) <= CONGRESS_MAX_LAG * 86_400_000);
  });
}

export async function fetchPricedOfferings(): Promise<Ipo[]> {
  return cached("discover:offerings", CONGRESS_TTL, async () => {
    const { data, error } = await supabase
      .from("ipos")
      .select("cik, accession_number, company_name, ticker, form, status, is_spac, price, shares, proceeds, offering_type, filing_url, filed_at")
      .eq("status", "priced").gte("filed_at", isoDaysAgo(RECENT_DAYS))
      .order("filed_at", { ascending: false })
      .limit(100);
    return error || !data ? [] : (data as Ipo[]);
  });
}

// Realtime: prepend new market-intelligence items as the pipeline inserts them.
export function subscribeMarketNews(onInsert: (n: MarketNews) => void): () => void {
  const channel = supabase
    .channel("market-news-feed")
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "market_news" },
      (payload) => { const n = payload.new as MarketNews; if (n.category !== "Discover") onInsert(n); },
    )
    .subscribe();
  return () => { supabase.removeChannel(channel); };
}

export async function fetchFilings(ciks: string[], limit = 200): Promise<Filing[]> {
  if (!ciks.length) return [];
  const { data, error } = await supabase
    .from("filings")
    .select("accession_number, cik, ticker, company_name, form_type, filed_at, period_of_report, filing_url")
    .in("cik", ciks)
    .gte("filed_at", isoDaysAgo(RECENT_DAYS))
    .order("filed_at", { ascending: false })
    .limit(limit);
  if (error || !data) return [];
  return data as Filing[];
}

export async function fetchFilingsForCik(cik: string, limit = 50): Promise<Filing[]> {
  const { data, error } = await supabase
    .from("filings")
    .select("accession_number, cik, ticker, company_name, form_type, filed_at, period_of_report, filing_url")
    .eq("cik", cik)
    // The last month, plus the newest reports so results can link to their own filing.
    .or(`filed_at.gte.${isoDaysAgo(RECENT_DAYS)},form_type.in.(10-K,10-Q)`)
    .order("filed_at", { ascending: false })
    .limit(limit);
  if (error || !data) return [];
  return data as Filing[];
}

/** A company's recent facts (FACT_DAYS). Paged: most companies hold more than the 1,000 rows one read returns. */
export async function fetchFinancialFacts(cik: string): Promise<FinancialFact[]> {
  const PAGE = 1000;
  const out: FinancialFact[] = [];
  for (let start = 0; ; start += PAGE) {
    const { data, error } = await supabase
      .from("financial_facts")
      .select("cik, ticker, statement, label, concept, standard_concept, period_end, period_type, fiscal_year, value, display_order")
      .eq("cik", cik)
      .gte("period_end", isoDaysAgo(FACT_DAYS))
      .order("id")
      .range(start, start + PAGE - 1);
    if (error || !data) break;
    out.push(...(data as FinancialFact[]));
    if (data.length < PAGE) break;
  }
  return out;
}

export async function fetchInsiderTransactions(cik: string): Promise<InsiderTransaction[]> {
  const { data, error } = await supabase
    .from("insider_transactions")
    .select("cik, ticker, accession_number, filer_name, filer_title, transaction_date, transaction_code, acquired_disposed, shares, price, value, shares_after, is_10b5_1, filing_url, filed_at")
    .eq("cik", cik)
    .gte("transaction_date", isoDaysAgo(RECENT_DAYS))
    .order("transaction_date", { ascending: false })
    .limit(200);
  if (error || !data) return [];
  return data as InsiderTransaction[];
}

// Who holds THIS company (institutional_holdings), scoped to the single latest
// reported quarter. We bound the read to the recent ~2-quarter window, then keep
// only rows from the most-recent period present — so the view shows the current
// holder snapshot, not the table's full accumulated history.
export async function fetchInstitutionalHoldings(cik: string): Promise<InstitutionalHolding[]> {
  const { data, error } = await supabase
    .from("institutional_holdings")
    .select("cik, ticker, period_of_report, manager_name, manager_cik, accession_number, shares, value, pct_of_portfolio, filed_at")
    .eq("cik", cik)
    .gte("period_of_report", managerSince())
    .order("period_of_report", { ascending: false });
  if (error || !data || data.length === 0) return [];
  const latest = (data as InstitutionalHolding[])[0].period_of_report;
  return (data as InstitutionalHolding[]).filter((h) => h.period_of_report === latest);
}

// 13F is a quarterly filing, filed up to 45 days after quarter-end, so the only
// meaningful "latest" window is the most recent quarter-end(s) — not a 30-day window
// (which would be empty for most of the quarter). Each current-quarter row already
// carries its move vs the prior quarter (action / share_change / prior_* are
// precomputed at ingest), so the view does NOT need the prior quarter's rows — only
// each manager's latest. Even a late filer's latest period is ≤ ~226 days old right
// before the next deadline, so 280 days robustly captures every active manager's
// newest quarter (and usually the one before it, for an exact comparison label)
// while fetching ~1–2 quarters instead of 4 — fewer paged round trips, lower latency.
const MANAGER_LOOKBACK_DAYS = 280;
function managerSince(): string {
  return new Date(Date.now() - MANAGER_LOOKBACK_DAYS * 86400_000)
    .toISOString().slice(0, 10);
}

// The Managers view's emerging-consensus lens compares each manager's LATEST 13F
// against its PRIOR one, so its fetch must ALWAYS include at least the two most
// recent quarters — not "usually," forever as quarters roll. The 280-day window
// above can miss the prior quarter in the worst timing case: a late filer whose
// latest period is ~226 days old has a prior quarter ~318 days back, beyond 280.
// 400 days (~4–5 quarters) clears that margin in every case, so the comparison
// never silently loses the prior quarter over time. Still small + paged + cached.
const MANAGER_PORTFOLIO_LOOKBACK_DAYS = 400;
function managerPortfolioSince(): string {
  return new Date(Date.now() - MANAGER_PORTFOLIO_LOOKBACK_DAYS * 86400_000)
    .toISOString().slice(0, 10);
}

// Every tracked manager's top holdings across ALL stocks (manager_portfolios).
// Small, slowly-changing (~top-N x managers x quarter), so it's read once and
// grouped client-side — same read-budget discipline as the reference tables.
// Powers the Managers view ("what does Vanguard / BlackRock actually invest in").
//
// The leaderboard shows each manager's LATEST quarter (deltas pre-baked), while the
// emerging-consensus lens additionally diffs it against the manager's PRIOR quarter.
// So we fetch the most recent two-or-more quarter-ends (MANAGER_PORTFOLIO_LOOKBACK_DAYS,
// sized to always include the prior quarter), not the table's full history; rollup()
// then keeps each manager's newest as "now" and the one before it as "prior."
//
// manager_portfolios is slowly-changing (refreshed once per quarter), so the read is
// memoized for the session: the first Institutional Investors visit pays the paged
// fetch, repeat visits resolve the cached promise instantly. A full reload re-fetches.
//
// Only positions in `tickers` (the watchlist) are read, plus each manager's largest
// position per quarter. That one row carries the manager's true latest quarter: without
// it, a manager who no longer holds any watchlist stock would show an old quarter as new.
export function fetchManagerPortfolios(tickers: string[]): Promise<ManagerPortfolio[]> {
  const list = [...tickers].sort();
  return cached(`managers:${list.join()}`, 24 * 3_600_000, () => selectAllPaged<ManagerPortfolio>(
      "manager_portfolios",
      "manager_cik, manager_name, period_of_report, accession_number, rank, cusip, ticker, issuer, shares, value, pct_of_portfolio, prior_shares, prior_value, share_change, action, filed_at",
      { col: "value", asc: false },
      { col: "period_of_report", value: managerPortfolioSince() },
      { col: "ticker", values: list, or: "rank.eq.1" },
  ));
}

// Holdings where THIS company is the filing manager — i.e. the equity stakes it
// owns in other companies (only populated if the company files Form 13F itself).
// The consumer (company "Disclosed equity portfolio") renders only the latest
// reported quarter, so we fetch just the recent window, not all history.
export async function fetchManagerHoldings(managerCik: string): Promise<InstitutionalHolding[]> {
  const { data, error } = await supabase
    .from("institutional_holdings")
    .select("cik, ticker, period_of_report, manager_name, manager_cik, accession_number, shares, value, pct_of_portfolio, filed_at")
    .eq("manager_cik", managerCik)
    .gte("period_of_report", managerSince())
    .order("period_of_report", { ascending: false });
  if (error || !data) return [];
  return data as InstitutionalHolding[];
}

export async function fetchCorporateEvents(cik: string): Promise<CorporateEvent[]> {
  const { data, error } = await supabase
    .from("corporate_events")
    .select("cik, ticker, accession_number, event_date, item_code, event_class, summary, filed_at")
    .eq("cik", cik)
    .gte("event_date", isoDaysAgo(RECENT_DAYS))
    .order("event_date", { ascending: false })
    .limit(200);
  if (error || !data) return [];
  return data as CorporateEvent[];
}

export async function fetchEarningsEvents(cik: string): Promise<EarningsEvent[]> {
  const { data, error } = await supabase
    .from("earnings_events")
    .select("cik, ticker, accession_number, period, reported_date, revenue, diluted_eps, net_income, guidance_action, guidance_low, guidance_high, filed_at")
    .eq("cik", cik)
    .gte("reported_date", isoDaysAgo(500))   // older reports only date the next one and give growth
    .order("reported_date", { ascending: false })
    .limit(50);
  if (error || !data) return [];
  return data as EarningsEvent[];
}

export async function fetchLateFilings(cik: string): Promise<LateFiling[]> {
  const { data, error } = await supabase
    .from("late_filings")
    .select("cik, ticker, accession_number, nt_form, subject_form, period, reason_excerpt, filed_at")
    .eq("cik", cik)
    .gte("filed_at", isoDaysAgo(RECENT_DAYS))
    .order("filed_at", { ascending: false });
  if (error || !data) return [];
  return data as LateFiling[];
}

export async function fetchSecuritiesOfferings(cik: string): Promise<SecuritiesOffering[]> {
  const { data, error } = await supabase
    .from("securities_offerings")
    .select("cik, ticker, accession_number, form, offering_type, amount, shares, filed_at")
    .eq("cik", cik)
    .gte("filed_at", isoDaysAgo(RECENT_DAYS))
    .order("filed_at", { ascending: false });
  if (error || !data) return [];
  return data as SecuritiesOffering[];
}

export async function fetchBeneficialOwnership(cik: string): Promise<BeneficialOwnership[]> {
  const { data, error } = await supabase
    .from("beneficial_ownership")
    .select("cik, ticker, accession_number, filer_name, schedule, is_activist, pct_of_class, shares, purpose_excerpt, filed_at")
    .eq("cik", cik)
    .gte("filed_at", isoDaysAgo(RECENT_DAYS))
    .order("filed_at", { ascending: false });
  if (error || !data) return [];
  return data as BeneficialOwnership[];
}

export async function fetchProposedSales(cik: string): Promise<ProposedSale[]> {
  const { data, error } = await supabase
    .from("proposed_sales")
    .select("cik, ticker, accession_number, seller_name, relationship, shares, approx_value, approx_date, filed_at")
    .eq("cik", cik)
    .gte("filed_at", isoDaysAgo(RECENT_DAYS))
    .order("filed_at", { ascending: false });
  if (error || !data) return [];
  return data as ProposedSale[];
}

// End-of-day prices for one company. We want the most RECENT `limit` sessions,
// so order desc + limit (newest), then reverse to ascending (derivePriceKpis /
// deriveTechnicals expect ascending). Ordering ascending + limit would instead
// return the OLDEST rows once a company exceeds `limit`, silently going stale as
// daily_prices accumulates — this avoids that.
export async function fetchPrices(cik: string, limit = 400): Promise<DailyPrice[]> {
  const { data, error } = await supabase
    .from("daily_prices")
    .select("cik, ticker, date, open, high, low, close, volume")
    .eq("cik", cik)
    .order("date", { ascending: false })
    .limit(limit);
  if (error || !data) return [];
  return (data as DailyPrice[]).reverse();
}

// Run a CIK-scoped query over bounded chunks so the `.in("cik", […])` list never
// overflows the request URL — PostgREST serializes it into the query string, which
// 414s past ~500–1000 CIKs. Small lists (the common case) stay a single request;
// larger ones are split and the results concatenated. Shared by every multi-CIK
// fetcher so the chunking discipline lives in one place.
async function inChunked<T>(ciks: string[], run: (subset: string[]) => Promise<T[]>): Promise<T[]> {
  if (ciks.length <= IN_CHUNK) return run(ciks);
  const out: T[] = [];
  for (let i = 0; i < ciks.length; i += IN_CHUNK) out.push(...(await run(ciks.slice(i, i + IN_CHUNK))));
  return out;
}

// Income-statement facts across several companies — powers the peer comparison.
// Income statement only (keeps the payload small) so revenue/net-income/EPS series
// can be derived client-side via fundamentals.ts for each peer. Chunked by CIK so it
// scales to any watchlist size without overrunning the request URL.
export async function fetchIncomeFactsForCiks(ciks: string[]): Promise<FinancialFact[]> {
  if (!ciks.length) return [];
  // Paged: a watchlist holds several thousand rows, and one read returns at most 1,000.
  return inChunked<FinancialFact>(ciks, async (subset) => {
    const out: FinancialFact[] = [];
    for (let start = 0; ; start += 1000) {
      const { data, error } = await supabase
        .from("financial_facts")
        .select("cik, ticker, statement, label, concept, standard_concept, period_end, period_type, fiscal_year, value, display_order")
        .in("cik", subset).eq("statement", "income").gte("period_end", isoDaysAgo(FACT_DAYS))
        .order("id").range(start, start + 999);
      if (error || !data) break;
      out.push(...(data as FinancialFact[]));
      if (data.length < 1000) break;
    }
    return out;
  });
}

// Recent closes for many companies at once — powers the Overview sparklines +
// price columns. Scoped to `ciks`, limited to the trailing `sinceDays`, chunked by
// CIK so the request URL never 414s as the watchlist grows.
export async function fetchRecentPrices(ciks: string[], sinceDays = 90): Promise<DailyPrice[]> {
  if (!ciks.length) return [];
  const cutoff = new Date(Date.now() - sinceDays * 86_400_000).toISOString().slice(0, 10);
  return inChunked<DailyPrice>(ciks, async (subset) => {
    const { data, error } = await supabase
      .from("daily_prices")
      .select("cik, ticker, date, open, high, low, close, volume")
      .in("cik", subset)
      .gte("date", cutoff)
      .order("date", { ascending: true })
      .limit(20000);  // ~trading days × chunk size — avoids the default row cap truncating companies
    return error || !data ? [] : (data as DailyPrice[]);
  });
}

// ─── Cross-company (watchlist-wide) fetchers ────────────────────────────────────
// Powering the Signal Scanner and Catalyst Calendar: the same recent slices the
// per-cik fetchers above return, but spanning every watchlist company in one
// round-trip. Pass `ciks` to scope to the personal watchlist (recommended);
// omit it to span the whole warehouse. Ordered most-recent-first, scoped by a
// per-table recency window (not a fixed global row cap) so coverage doesn't thin.
//
// Coverage at scale is bounded by RECENCY WINDOW, not a fixed global row cap.
// A single most-recent-N query (e.g. 400 insider rows watchlist-wide) silently
// drops quiet companies once busier names fill the cap — so a stock with one
// older-but-relevant filing shows no signal. Instead each fetcher scopes to a
// per-table time window sized to that signal's real lookback (see callers), so
// every company keeps all its in-window rows regardless of how active its peers
// are. `cap` is only a safety valve against pathological volume, set well above
// any realistic personal-watchlist window. `buildSignals` (pulse.ts) stays the
// single source of truth — this only changes what rows it sees, not the logic.
//
// PostgREST also serializes `.in("cik", [...])` into the request URL, which
// overruns the URL length limit (~414) past ~500–1000 CIKs. So the CIK list is
// split into bounded chunks, each run as its own request and merged. Small
// watchlists (the common case) stay a single request.
const IN_CHUNK = 150;

async function fetchRecentScoped<T extends { cik: string }>(
  table: string, columns: string, sortCol: keyof T & string,
  ciks: string[] | undefined, sinceDays: number, cap: number,
): Promise<T[]> {
  const since = new Date(Date.now() - sinceDays * 86_400_000).toISOString().slice(0, 10);
  const run = async (subset?: string[]): Promise<T[]> => {
    let q = supabase.from(table).select(columns);
    if (subset?.length) q = q.in("cik", subset);
    const { data, error } = await q.gte(sortCol, since)
      .order(sortCol, { ascending: false }).limit(cap);
    return error || !data ? [] : (data as unknown as T[]);
  };

  if (!ciks?.length) return run();                 // whole warehouse, single request
  if (ciks.length <= IN_CHUNK) return run(ciks);   // common case, single request

  const merged: T[] = [];
  for (let i = 0; i < ciks.length; i += IN_CHUNK) {
    merged.push(...await run(ciks.slice(i, i + IN_CHUNK)));
  }
  // Re-rank the union of per-chunk windows into one date-desc stream (safety cap).
  const key = (r: T) => String(r[sortCol] ?? "");
  return merged.sort((a, b) => key(b).localeCompare(key(a))).slice(0, cap);
}

// The last month only. Earnings go back further to estimate the next report date.
export function fetchRecentInsider(ciks?: string[], sinceDays = RECENT_DAYS): Promise<InsiderTransaction[]> {
  return fetchRecentScoped<InsiderTransaction>(
    "insider_transactions",
    "cik, ticker, accession_number, filer_name, filer_title, transaction_date, transaction_code, acquired_disposed, shares, price, value, shares_after, is_10b5_1, filing_url, filed_at",
    "transaction_date", ciks, sinceDays, 5000,
  );
}

export function fetchRecentEarnings(ciks?: string[], sinceDays = 400): Promise<EarningsEvent[]> {
  return fetchRecentScoped<EarningsEvent>(
    "earnings_events",
    "cik, ticker, accession_number, period, reported_date, revenue, diluted_eps, net_income, guidance_action, guidance_low, guidance_high, filed_at",
    "reported_date", ciks, sinceDays, 3000,
  );
}

export function fetchRecentEvents(ciks?: string[], sinceDays = RECENT_DAYS): Promise<CorporateEvent[]> {
  return fetchRecentScoped<CorporateEvent>(
    "corporate_events",
    "cik, ticker, accession_number, event_date, item_code, event_class, summary, filed_at",
    "event_date", ciks, sinceDays, 5000,
  );
}

export function fetchRecentBeneficial(ciks?: string[], sinceDays = RECENT_DAYS): Promise<BeneficialOwnership[]> {
  return fetchRecentScoped<BeneficialOwnership>(
    "beneficial_ownership",
    "cik, ticker, accession_number, filer_name, schedule, is_activist, pct_of_class, shares, purpose_excerpt, filed_at",
    "filed_at", ciks, sinceDays, 3000,
  );
}

export function fetchRecentOfferings(ciks?: string[], sinceDays = RECENT_DAYS): Promise<SecuritiesOffering[]> {
  return fetchRecentScoped<SecuritiesOffering>(
    "securities_offerings",
    "cik, ticker, accession_number, form, offering_type, amount, shares, filed_at",
    "filed_at", ciks, sinceDays, 3000,
  );
}

export function fetchRecentLateFilings(ciks?: string[], sinceDays = RECENT_DAYS): Promise<LateFiling[]> {
  return fetchRecentScoped<LateFiling>(
    "late_filings",
    "cik, ticker, accession_number, nt_form, subject_form, period, reason_excerpt, filed_at",
    "filed_at", ciks, sinceDays, 3000,
  );
}

// ─── Reference data ─────────────────────────────────────────────────────────
// Small, slowly-changing context tables. Fetched once per session (see
// taxonomy.ts / entities.ts caches) and matched client-side — never per row.
// All three return [] on error so the embedded seeds remain the fallback.

export async function fetchCompanyProfiles(): Promise<CompanyProfileRow[]> {
  return selectAllPaged<CompanyProfileRow>("company_profiles", "cik, sector, industry, thesis");
}

export async function fetchCompanyThemes(): Promise<CompanyThemeRow[]> {
  return selectAllPaged<CompanyThemeRow>("company_themes", "cik, name, note, rank", { col: "rank" });
}

export async function fetchEntities(): Promise<EntityRow[]> {
  return selectAllPaged<EntityRow>("entities", "match_key, kind, note");
}

// Queue a company for backend ingestion (the one anon-writable table). Inserts a
// 'queued' row; the next pipeline run picks it up. Duplicate inserts are benign.
export async function queueWatchlist(c: { cik: string; ticker: string; name: string }): Promise<boolean> {
  const { error } = await supabase
    .from("watchlist")
    .insert({ cik: c.cik, ticker: c.ticker, name: c.name, status: "queued" });
  if (error && error.code !== "23505") {   // 23505 = already queued; treat as success
    return false;
  }
  return true;
}

// Realtime accepts at most 100 values in an `in` filter; past that the caller's own
// watchlist check does the narrowing.
function cikFilter(ciks: string[]): { filter?: string } {
  return ciks.length <= 100 ? { filter: `cik=in.(${ciks.join(",")})` } : {};
}

// Realtime: prepend newly-inserted filings to the live feed.
export function subscribeFilings(ciks: string[], onInsert: (f: Filing) => void): () => void {
  if (!ciks.length) return () => {};
  const channel = supabase
    .channel("filings-feed")
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "filings", ...cikFilter(ciks) },
      (payload) => onInsert(payload.new as Filing),
    )
    .subscribe();
  return () => { supabase.removeChannel(channel); };
}

// Realtime: prepend newly-inserted headlines to the live News feed. Fires only for
// genuinely new rows (the backend upsert re-writes existing headlines as UPDATEs,
// which don't emit an INSERT), so the view shows only the latest as it lands.
// Requires company_news in the supabase_realtime publication (see schema.sql).
export function subscribeNews(ciks: string[], onInsert: (n: NewsItem) => void): () => void {
  if (!ciks.length) return () => {};
  const channel = supabase
    .channel("company-news-feed")
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "company_news", ...cikFilter(ciks) },
      (payload) => onInsert(payload.new as NewsItem),
    )
    .subscribe();
  return () => { supabase.removeChannel(channel); };
}
