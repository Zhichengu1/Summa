// Primary navigation, declared once. The nav board, the hash router, the mobile
// menu and the Data Guide all read this, so a view can't exist in the nav without
// a route (or vice versa). Hash === view key.
import type { IconName } from "../components/Icon";
import type { MainView } from "./types";

export type NavItem = {
  view: Exclude<MainView, "company">;
  label: string;
  icon: IconName;
  /** One-line "what is this page" — shown as the tooltip / menu description. */
  desc: string;
};

export type NavGroup = { label: string; items: NavItem[] };

export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Every day",
    items: [
      { view: "overview", label: "Today", icon: "dashboard", desc: "The trend of every stock you follow, and what changed since the last session" },
      { view: "discover", label: "Discover", icon: "trends", desc: "Stocks not on your watchlist that are getting attention" },
      { view: "calendar", label: "Calendar",  icon: "calendar", desc: "Reports coming up and what happened across your watchlist" },
      { view: "feed",     label: "Filings",   icon: "filings", desc: "What your companies reported to the SEC, in plain terms" },
      { view: "news",     label: "News",      icon: "news", desc: "Important headlines for your companies and the market" },
      { view: "search",   label: "Add companies", icon: "search", desc: "Search every US public company and add it to your watchlist" },
    ],
  },
  {
    label: "Research",
    items: [
      { view: "managers", label: "Institutions", icon: "institutions", desc: "What the big 13F managers hold and what they bought or sold last quarter" },
      { view: "congress", label: "Congress",     icon: "congress", desc: "The stocks the most members of Congress are buying, and every disclosed trade" },
      { view: "reddit",   label: "Reddit Buzz",  icon: "reddit", desc: "Most-discussed tickers on the investing subreddits, refreshed daily" },
      { view: "boards",   label: "Board Talk",   icon: "flame", desc: "What anonymous message-board posters are saying about the economy, by topic" },
      { view: "guide",    label: "Data Guide",   icon: "guide", desc: "What every dataset means and how much it tends to move a stock" },
    ],
  },
];

/**
 * Views kept out of the menus because they don't serve the daily stock/trend routine.
 * They still work at their URL; to bring one back, move its entry into a group above.
 */
export const HIDDEN_NAV: NavItem[] = [
  { view: "options", label: "Options Radar", icon: "options", desc: "Calls-vs-puts bias, volatility pricing and a suggested structure per company" },
  { view: "trends",  label: "Themes",        icon: "trends", desc: "What tracked companies are collectively investing in, from 10-K/10-Q language and capital" },
  { view: "ipos",    label: "IPOs",          icon: "ipos", desc: "The live IPO pipeline: registrations, pricings and withdrawals market-wide" },
  { view: "cot",     label: "COT Futures",   icon: "cot", desc: "Weekly CFTC positioning: speculators vs hedgers across major futures" },
];

/** The primary tabs shown inline on the nav board (the first group, minus "Add companies"). */
export const PRIMARY_NAV: NavItem[] = NAV_GROUPS[0].items.filter((it) => it.view !== "search");
/** The "Research" menu on the nav board. */
export const RESEARCH_NAV: NavItem[] = NAV_GROUPS[1].items;
