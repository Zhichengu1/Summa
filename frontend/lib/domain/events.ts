// Event log — turns raw filing rows into specific, ranked, readable events. This is
// the one place that decides what a filing MEANS, shared by the company page, the
// Events tab, the Calendar, the filings tables and the dashboard's attention list.
//
//   • 8-K item codes are decoded to what they report, one event per filing
//   • results carry revenue / EPS and growth against the same quarter a year ago
//   • an insider's repeated trades are merged into one line with the total
//   • every event has an impact level and a link to the source on sec.gov
//
// Deterministic and factual: when the warehouse holds no detail, the text says what
// kind of disclosure it is and leaves the rest to the linked filing. No I/O here.
import { distinctOfferings, isDilutive, offeringLabel, type CompanyData, type Direction, type WatchEntry } from "./pulse";
import { fmtDate, fmtDelta, fmtNum, fmtPct, fmtUSD } from "../utils/format";
import type { EarningsEvent, Filing, InsiderTransaction } from "../types";

export type Impact = "high" | "medium" | "low";
export type EventCategory =
  | "Earnings" | "Deal" | "Management" | "Financing" | "Insider" | "Ownership" | "Risk" | "Report" | "Governance" | "Update";

export type EventItem = {
  id: string; cik: string; ticker?: string;
  date: string;                 // when it became public (the filing date)
  category: EventCategory;
  short: string;                // 2-3 words, for pills
  headline: string; detail?: string;
  impact: Impact; dir: Direction; url: string | null;
};

const DAY = 86_400_000;
const RANK: Record<Impact, number> = { high: 0, medium: 1, low: 2 };
const time = (iso: string) => new Date(iso).getTime();

/** The filing's index page on sec.gov, which always exists for an accession number. */
export function secUrl(cik: string, accession: string | null | undefined): string | null {
  if (!accession || !/^\d{10}-\d{2}-\d{6}$/.test(accession)) return null;
  return `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession.replace(/-/g, "")}/${accession}-index.htm`;
}

// ─── 8-K items ──────────────────────────────────────────────────────────────────

/** One 8-K item as stored: its code and, when captured, the filing's own opening text. */
export type ItemRow = { item_code: string | null; summary?: string | null };

type ItemInfo = { text?: string;  category: EventCategory; short: string; headline: string; detail: string; impact: Impact; dir: Direction };
const item = (category: EventCategory, short: string, headline: string, detail: string, impact: Impact, dir: Direction = "neutral"): ItemInfo =>
  ({ category, short, headline, detail, impact, dir });

const ITEMS: Record<string, ItemInfo> = {
  "1.01": item("Deal", "Material agreement", "Signed a material agreement", "A major contract, credit facility or merger agreement", "medium"),
  "1.02": item("Deal", "Agreement ended", "Ended a material agreement", "A major contract was terminated early", "medium", "flag"),
  "1.03": item("Risk", "Bankruptcy", "Bankruptcy or receivership", "The company or a parent entered bankruptcy proceedings", "high", "bear"),
  "1.05": item("Risk", "Cyber incident", "Material cybersecurity incident", "The company judged the incident material to investors", "high", "bear"),
  "2.01": item("Deal", "Deal closed", "Completed an acquisition or asset sale", "A significant purchase or disposal has closed", "high"),
  "2.02": item("Earnings", "Results", "Reported financial results", "Figures are in the linked release", "high"),
  "2.03": item("Financing", "New debt", "Took on a material debt obligation", "New borrowing or an off-balance-sheet commitment", "medium"),
  "2.04": item("Risk", "Debt trigger", "Debt default or acceleration event", "Lenders may be able to demand early repayment", "high", "bear"),
  "2.05": item("Risk", "Restructuring", "Restructuring or exit costs", "Layoffs, closures or an exit plan with material charges", "high", "flag"),
  "2.06": item("Risk", "Impairment", "Material asset impairment", "The company is writing down asset values", "high", "bear"),
  "3.01": item("Risk", "Listing notice", "Delisting or listing-rule notice", "The company may not meet an exchange listing rule", "high", "bear"),
  "3.02": item("Financing", "Private share sale", "Sold shares privately", "Unregistered equity sale; can dilute existing holders", "medium", "bear"),
  "3.03": item("Governance", "Holder rights", "Changed shareholder rights", "Terms of a class of securities were modified", "medium", "flag"),
  "4.01": item("Risk", "Auditor change", "Changed its auditor", "The independent accountant resigned, was dismissed or was replaced", "high", "flag"),
  "4.02": item("Risk", "Restatement", "Past financials can no longer be relied on", "Usually leads to a restatement", "high", "bear"),
  "5.01": item("Deal", "Control change", "Change in control of the company", "Voting control moved to a new party", "high", "flag"),
  "5.02": item("Management", "Executive change", "Executive or director change", "A departure, appointment or new pay arrangement at the top", "medium"),
  "5.03": item("Governance", "Bylaws", "Amended bylaws or fiscal year", "A change to the company's governing documents", "low"),
  "5.05": item("Governance", "Ethics code", "Changed its code of ethics", "An amendment or waiver", "low"),
  "5.07": item("Governance", "Vote results", "Shareholder vote results", "Outcome of the items voted on at a shareholder meeting", "low"),
  "5.08": item("Governance", "Nominations", "Director nomination deadline", "Dates for shareholder nominations", "low"),
  "7.01": item("Update", "Investor update", "Investor update (Reg FD)", "Presentation, outlook or news shared with all investors at once", "medium"),
  "8.01": item("Update", "Company news", "Company announcement", "Topic not stated in the form type; open the filing for details", "medium"),
};

/** The informative items of one 8-K, most important first (9.01 is just "exhibits"). */
function decodeItems(rows: ItemRow[]): ItemInfo[] {
  return Array.from(new Map(rows.map((r) => [r.item_code ?? "", r.summary?.trim()])))
    .filter(([c]) => c in ITEMS).sort(([a], [b]) => a.localeCompare(b))
    .map(([c, text]) => ({ ...ITEMS[c], text: text || undefined })).sort((a, b) => RANK[a.impact] - RANK[b.impact]);
}

/** What the filing says when we hold its text, else what this kind of item means. */
const explain = (main: ItemInfo, rest: ItemInfo[]) => [main.text ?? main.detail, also(rest)].filter(Boolean).join(main.text ? " " : ". ");

const also = (rest: ItemInfo[]) => (rest.length ? `Also: ${rest.map((r) => r.headline.toLowerCase().replace("reg fd", "Reg FD")).join("; ")}` : "");

// ─── Filings ────────────────────────────────────────────────────────────────────

export type FilingRead = { headline: string; detail: string; impact: Impact };

/** What one filing is. `items` are its 8-K items, when the warehouse has them. */
export function describeFiling(f: Pick<Filing, "form_type" | "period_of_report">, items: ItemRow[] = []): FilingRead {
  const end = f.period_of_report ? fmtDate(f.period_of_report, { utc: true }) : null;
  const amended = f.form_type.endsWith("/A") ? "Amended " : "";
  const cap = (s: string) => (amended ? amended + s : s[0].toUpperCase() + s.slice(1));
  if (f.form_type.startsWith("10-K")) return { headline: cap("annual report"), detail: end ? `Fiscal year ended ${end}. Audited financials and risk factors` : "Audited financials and risk factors", impact: "high" };
  if (f.form_type.startsWith("10-Q")) return { headline: cap("quarterly report"), detail: end ? `Quarter ended ${end}. Full financial statements` : "Full financial statements", impact: "medium" };
  if (f.form_type.startsWith("DEF 14A")) return { headline: "Proxy statement", detail: "Shareholder meeting agenda, executive pay and board elections", impact: "low" };
  if (f.form_type.startsWith("8-K")) {
    const [main, ...rest] = decodeItems(items);
    return main
      ? { headline: main.headline, detail: explain(main, rest), impact: main.impact }
      : { headline: "Current report", detail: "Item type not recorded; see the filing", impact: "low" };
  }
  return { headline: f.form_type, detail: "", impact: "low" };
}

/** accession → its 8-K items. */
export function itemsByAccession(events: (ItemRow & { accession_number: string })[]): Map<string, ItemRow[]> {
  const m = new Map<string, ItemRow[]>();
  for (const e of events) m.set(e.accession_number, [...(m.get(e.accession_number) ?? []), e]);
  return m;
}

// ─── Earnings ───────────────────────────────────────────────────────────────────

export type EarningsRow = {
  accession: string; date: string; cik: string;
  revenue: number | null; revYoY: number | null; eps: number | null; epsYoY: number | null;
  guidance: EarningsEvent["guidance_action"];
};

/**
 * Results history, newest first, each against the same quarter a year earlier. The
 * press-release parser sometimes picks up a segment figure instead of total revenue,
 * so a revenue is kept only if it is plausible: 12–60% of trailing-12-month revenue
 * when that is known, otherwise only next to a comparable year-ago figure.
 */
export function earningsHistory(rows: EarningsEvent[], ttmRevenue?: number | null): EarningsRow[] {
  const dated = rows
    .map((e) => ({ e, date: e.reported_date ?? e.filed_at }))
    .filter((x): x is { e: EarningsEvent; date: string } => !!x.date)
    .sort((a, b) => b.date.localeCompare(a.date));
  const growth = (date: string, now: number | null, get: (e: EarningsEvent) => number | null) => {
    if (now == null) return null;
    const target = time(date) - 365 * DAY;
    const prior = dated.find((x) => Math.abs(time(x.date) - target) <= 25 * DAY && get(x.e) != null);
    const then = prior ? get(prior.e) : null;
    return then ? ((now - then) / Math.abs(then)) * 100 : null;
  };
  return dated.map(({ e, date }) => {
    const yoy = growth(date, e.revenue, (x) => x.revenue);
    const yoyOk = yoy != null && yoy > -50 && yoy < 150;
    const ok = e.revenue != null && (ttmRevenue ? e.revenue > ttmRevenue * 0.12 && e.revenue < ttmRevenue * 0.6 : yoyOk);
    return {
      accession: e.accession_number, date, cik: e.cik,
      revenue: ok ? e.revenue : null, revYoY: ok && yoyOk ? yoy : null,
      eps: e.diluted_eps, epsYoY: growth(date, e.diluted_eps, (x) => x.diluted_eps),
      guidance: e.guidance_action,
    };
  });
}

// ─── Insider trades ─────────────────────────────────────────────────────────────

/** Open-market trades only, one event per person and side while trades are ≤30 days apart. */
function insiderEvents(rows: InsiderTransaction[]): EventItem[] {
  const groups: InsiderTransaction[][] = [];
  const openGroup = new Map<string, InsiderTransaction[]>();
  const trades = rows
    .filter((t) => (t.transaction_code === "P" || t.transaction_code === "S") && !!t.value && !!(t.transaction_date ?? t.filed_at))
    .sort((a, b) => (b.transaction_date ?? b.filed_at!).localeCompare(a.transaction_date ?? a.filed_at!));
  for (const t of trades) {
    const key = `${t.filer_name}|${t.transaction_code}`;
    const g = openGroup.get(key), last = g?.[g.length - 1];
    if (g && last && time(last.transaction_date ?? last.filed_at!) - time(t.transaction_date ?? t.filed_at!) <= 30 * DAY) g.push(t);
    else { const n = [t]; groups.push(n); openGroup.set(key, n); }
  }
  return groups.map((g) => {
    const t = g[0], buy = t.transaction_code === "P";
    const value = g.reduce((s, x) => s + Math.abs(x.value ?? 0), 0);
    const shares = g.reduce((s, x) => s + Math.abs(x.shares ?? 0), 0);
    const left = t.shares_after;
    const share = !buy && left && shares > 0 ? (shares / (shares + left)) * 100 : null;
    const facts = [
      t.filer_title?.trim(),
      shares ? `${fmtNum(shares, 0)} shares at ${g.length > 1 ? "an average " : ""}$${(value / shares).toFixed(2)}` : null,
      g.length > 1 ? `${g.length} trades since ${fmtDate(g[g.length - 1].transaction_date, { utc: true })}` : null,
      // Form 4 reports the balance of one account, not everything the person owns.
      g.every((x) => x.is_10b5_1) ? "under a pre-arranged 10b5-1 plan" : null,
      left ? `${fmtNum(left, 0)} still held in that account` : null,
    ].filter(Boolean);
    const impact: Impact = buy ? (value >= 100_000 ? "high" : "medium")
      : value >= 10_000_000 || (value >= 1_000_000 && (share ?? 0) >= 25) ? "medium" : "low";
    return {
      id: `ins:${t.accession_number}:${t.filer_name}:${t.transaction_code}:${t.transaction_date}`, cik: t.cik,
      date: t.transaction_date ?? t.filed_at!, category: "Insider", short: buy ? "Insider buy" : "Insider sale",
      headline: `${t.filer_name ?? "Insider"} ${buy ? "bought" : "sold"} ${fmtUSD(value)} of stock`,
      detail: facts.join(" · "), impact, dir: buy ? "bull" : "bear", url: t.filing_url ?? secUrl(t.cik, t.accession_number),
    };
  });
}

// ─── The log ────────────────────────────────────────────────────────────────────

/** Every event for one company, newest first. Pass filings to include 10-K/10-Q/proxy. */
export function buildEventLog(d: CompanyData, opts: { filings?: Filing[]; ttmRevenue?: number | null } = {}): EventItem[] {
  const out: EventItem[] = [];
  const earningsAcc = new Set<string>();

  for (const r of earningsHistory(d.earnings ?? [], opts.ttmRevenue)) {
    if (earningsAcc.has(r.accession)) continue;
    earningsAcc.add(r.accession);
    const vs = (v: number | null) => (v != null ? ` (${fmtDelta(v)} YoY)` : "");
    const parts = [
      r.revenue != null ? `revenue ${fmtUSD(r.revenue)}${vs(r.revYoY)}` : null,
      r.eps != null ? `EPS $${r.eps.toFixed(2)}${vs(r.epsYoY)}` : null,
    ].filter(Boolean);
    const g = r.guidance;
    out.push({
      id: `earn:${r.accession}`, cik: r.cik, date: r.date, category: "Earnings", short: g ? `Results, guidance ${g}` : "Results",
      headline: parts.length ? `Results: ${parts.join(", ")}` : "Reported financial results",
      detail: g ? `Guidance ${g}` : parts.length ? undefined : "Figures are in the linked release",
      impact: "high", dir: g === "raised" ? "bull" : g === "lowered" || g === "withdrawn" ? "bear" : "neutral",
      url: secUrl(r.cik, r.accession),
    });
  }

  const byAcc = itemsByAccession(d.events ?? []);
  const seen = new Set<string>();
  for (const ev of d.events ?? []) {
    const date = ev.filed_at ?? ev.event_date;
    if (!date || seen.has(ev.accession_number)) continue;
    seen.add(ev.accession_number);
    // Results already have their own, richer event.
    const infos = decodeItems(byAcc.get(ev.accession_number) ?? [])
      .filter((i) => !(i.category === "Earnings" && earningsAcc.has(ev.accession_number)));
    const [main, ...rest] = infos;
    if (!main || (earningsAcc.has(ev.accession_number) && main.category === "Update")) continue;
    out.push({
      id: `8k:${ev.accession_number}`, cik: ev.cik, date, category: main.category, short: main.short,
      headline: main.headline, detail: explain(main, rest),
      impact: main.impact, dir: main.dir, url: secUrl(ev.cik, ev.accession_number),
    });
  }

  out.push(...insiderEvents(d.insider ?? []));

  for (const b of d.beneficial ?? []) {
    if (!b.filed_at) continue;
    const who = b.filer_name ?? "An investor";
    // An amendment can report that the holder has dropped below the 5% threshold.
    const reduced = b.pct_of_class != null && b.pct_of_class < 5;
    out.push({
      id: `own:${b.accession_number}`, cik: b.cik, date: b.filed_at, category: "Ownership", short: reduced ? "Stake below 5%" : b.is_activist ? "Activist stake" : "5% stake",
      headline: reduced ? `${who} now reports a ${fmtPct(b.pct_of_class)} stake` : `${who} disclosed ${b.pct_of_class != null ? `a ${fmtPct(b.pct_of_class)}` : "a 5%+"} stake`,
      detail: b.is_activist ? "Schedule 13D: the holder may seek to influence the company" : "Schedule 13G: a passive holding",
      impact: b.is_activist && !reduced ? "high" : "low", dir: b.is_activist && !reduced ? "flag" : "neutral", url: secUrl(b.cik, b.accession_number),
    });
  }

  for (const o of distinctOfferings(d.offers ?? [])) {
    if (!o.filed_at) continue;
    const debt = !isDilutive(o), shelf = o.form?.startsWith("S-3") && !o.amount;
    // Without an amount it may only register existing holders' shares, so don't call it dilution.
    const unsized = !debt && !shelf && !o.amount;
    const size = o.amount ? ` of ${fmtUSD(o.amount)}` : "";
    out.push({
      id: `off:${o.accession_number}`, cik: o.cik, date: o.filed_at, category: "Financing",
      short: debt ? "Bond sale" : shelf ? "Shelf registration" : unsized ? "Prospectus" : "Securities offering",
      headline: debt ? `Bond sale${size}` : shelf ? "Registered securities for future sale" : unsized ? "Filed a prospectus to sell securities" : `Securities offering${size}`,
      detail: debt ? "New debt; does not dilute shareholders"
        : shelf ? "Shelf registration (S-3): lets the company sell later, nothing sold yet"
        : unsized ? `${o.form ?? "Prospectus"}: size and seller are in the filing`
        : `${offeringLabel(o)}. May dilute shareholders`,
      impact: debt || shelf ? "low" : "medium", dir: debt || shelf ? "neutral" : unsized ? "flag" : "bear", url: secUrl(o.cik, o.accession_number),
    });
  }

  for (const l of d.lateF ?? []) {
    if (!l.filed_at) continue;
    out.push({
      id: `late:${l.accession_number}`, cik: l.cik, date: l.filed_at, category: "Risk", short: "Late filing",
      headline: `Will file its ${l.subject_form ?? "report"} late`, detail: l.reason_excerpt ?? "Late-filing notice; the reason is in the filing",
      impact: "high", dir: "flag", url: secUrl(l.cik, l.accession_number),
    });
  }

  for (const f of opts.filings ?? []) {
    if (!f.filed_at || f.form_type.startsWith("8-K")) continue;
    const r = describeFiling(f);
    out.push({
      id: `fil:${f.accession_number}`, cik: f.cik, date: f.filed_at, category: "Report", short: f.form_type,
      headline: `${r.headline} (${f.form_type})`, detail: r.detail, impact: r.impact === "high" ? "medium" : r.impact, dir: "neutral",
      url: f.filing_url ?? secUrl(f.cik, f.accession_number),
    });
  }

  return out.sort((a, b) => b.date.slice(0, 10).localeCompare(a.date.slice(0, 10)) || RANK[a.impact] - RANK[b.impact]);
}

/** The merged log across the watchlist, ticker-tagged. */
export function buildWatchlistLog(entries: WatchEntry[]): EventItem[] {
  return entries
    .flatMap((e) => buildEventLog(e.data).map((x) => ({ ...x, ticker: e.ticker })))
    .sort((a, b) => b.date.slice(0, 10).localeCompare(a.date.slice(0, 10)) || RANK[a.impact] - RANK[b.impact]);
}
