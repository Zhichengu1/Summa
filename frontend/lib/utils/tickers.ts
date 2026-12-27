// Companies whose filings and trades appear under two tickers (two share classes).
const SHARE_CLASSES: Record<string, string> = { GOOG: "GOOGL", GOOGL: "GOOG" };

// Watchlist tickers, upper-cased, unique and sorted, for scoping a database read.
export function watchTickers(companies: { ticker: string | null }[]): string[] {
  const ok = companies.map((c) => (c.ticker ?? "").toUpperCase()).filter((t) => /^[A-Z0-9.-]{1,12}$/.test(t));
  return [...new Set(ok.flatMap((t) => (SHARE_CLASSES[t] ? [t, SHARE_CLASSES[t]] : [t])))].sort();
}
