// How far back the site looks. Everything dated (filings, events, insider trades) covers the
// last month, headlines the last week. Quarterly reports have no monthly version, so those
// show the latest quarter beside the one before it.
export const RECENT_DAYS = 30;
export const NEWS_WINDOW_DAYS = 7;
/** Statement rows read, not shown: the latest year plus the year it is compared with. */
export const FACT_DAYS = 900;
export const SHOWN_PERIODS = 2;

export const isoDaysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
export const isRecent = (date: string | null | undefined, days = RECENT_DAYS): boolean => !!date && date.slice(0, 10) >= isoDaysAgo(days);
