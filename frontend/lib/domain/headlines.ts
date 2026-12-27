// Headline clean-up shared by every news list: aggregator titles end in " - Source"
// (already shown in its own column) and the same story arrives several times.

/** The title without its trailing " - Source". */
export function cleanTitle(title: string | null, source: string | null): string {
  const t = (title ?? "").trim();
  if (!t) return "(untitled)";
  const suffix = source ? ` - ${source}` : "";
  return suffix && t.toLowerCase().endsWith(suffix.toLowerCase()) ? t.slice(0, -suffix.length).trim() : t;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * False when the feed matched the company only because it PUBLISHED the story, e.g.
 * Nasdaq.com articles about other stocks filed under Nasdaq, Inc.
 */
function isAboutCompany(n: { title: string | null; source?: string | null; company_name?: string | null; ticker?: string | null }): boolean {
  const source = norm(n.source ?? "").replace(/ com$/, "");
  if (!source || !norm(n.company_name ?? "").startsWith(source)) return true;
  const title = ` ${norm(cleanTitle(n.title, n.source ?? null))} `;
  return title.includes(` ${source} `) || (!!n.ticker && title.includes(` ${n.ticker.toLowerCase()} `));
}

/** Drop mis-matched stories and keep the first copy of each per company (order preserved). */
export function uniqueStories<T extends { title: string | null; source?: string | null; cik?: string; company_name?: string | null; ticker?: string | null }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((n) => {
    if (/\bstock forecasts?$/i.test(cleanTitle(n.title, n.source ?? null))) return false; // a quote page, not a story
    if (!isAboutCompany(n)) return false;
    const key = `${n.cik ?? ""}|${norm(cleanTitle(n.title, n.source ?? null))}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
