// Pure transforms over the tidy financial_facts rows: pivot into a statement
// matrix, and derive named time series for the charts. No I/O here.
import type { FinancialFact, StatementKind, PeriodType } from "../types";

export type StatementMatrix = {
  periods: string[]; // period_end ISO, most-recent first
  rows: { label: string; concept: string; std: string | null; values: (number | null)[] }[];
};

/** Pivot facts of one statement + period type into line-items × periods. */
export function pivotStatement(
  facts: FinancialFact[],
  statement: StatementKind,
  periodType: PeriodType,
): StatementMatrix {
  const subset = facts.filter((f) => f.statement === statement && f.period_type === periodType && !f.concept.startsWith("summa_"));
  const periods = Array.from(new Set(subset.map((f) => f.period_end)))
    .sort((a, b) => b.localeCompare(a));

  const seen = new Map<string, { label: string; std: string | null; order: number }>();
  for (const f of subset) {
    if (!seen.has(f.concept)) {
      seen.set(f.concept, { label: f.label, std: f.standard_concept, order: f.display_order ?? 9999 });
    }
  }
  const lookup = new Map<string, number>();
  for (const f of subset) {
    if (f.value != null) lookup.set(`${f.concept}|${f.period_end}`, f.value);
  }

  const rows = Array.from(seen.entries())
    .sort((a, b) => a[1].order - b[1].order)
    .map(([concept, meta]) => ({
      label: meta.label,
      concept,
      std: meta.std,
      values: periods.map((p) => lookup.get(`${concept}|${p}`) ?? null),
    }));

  return { periods, rows };
}

export type Point = { period: string; value: number };

// ─── Metric matchers ──────────────────────────────────────────────────────────
//
// edgartools' MultiFinancials populates two relevant columns:
//   • concept          — raw GAAP, always `us-gaap_<Name>` (reliable, exact)
//   • standard_concept — edgartools' OWN normalized taxonomy (e.g. "Revenue",
//                        "CashAndMarketableSecurities", "AllEquityBalance",
//                        "CapitalExpenses"). NOT the GAAP name.
//
// A matcher succeeds if standard_concept is one of the verified edgartools
// names OR the raw concept matches an ANCHORED `^us-gaap_X$` pattern. Anchoring
// is essential: an un-anchored /StockholdersEquity/ also matches
// `us-gaap_LiabilitiesAndStockholdersEquity` (the grand total), and
// /LongTermDebt/ matches both the noncurrent and current portions.

/** `exact` is true only for the metric's own GAAP tag, not a look-alike sharing its normalized name. */
export type Metric = ((f: FinancialFact) => boolean) & { exact?: (f: FinancialFact) => boolean };

export function isMetric(
  stds: string | string[],
  conceptPattern: RegExp,
): Metric & Required<Pick<Metric, "exact">> {
  const set = new Set(Array.isArray(stds) ? stds : [stds]);
  return Object.assign(
    (f: FinancialFact) => (f.standard_concept != null && set.has(f.standard_concept)) || conceptPattern.test(f.concept),
    { exact: (f: FinancialFact) => conceptPattern.test(f.concept) },
  );
}

export const isStd = (s: string) => (f: FinancialFact) => f.standard_concept === s;

export const METRICS = {
  // Income statement
  revenue:          isMetric(["Revenue"],            /^us-gaap_(Revenues|RevenueFromContractWithCustomer\w*|SalesRevenueNet|SalesRevenueGoodsNet|RevenueNet|TotalRevenues|RevenuesNetOfInterestExpense)$/),
  costOfRevenue:    isMetric(["CostOfRevenue"],      /^us-gaap_CostOf(GoodsAndServicesSold|GoodsSold|Revenue|Sales)$/),
  grossProfit:      isMetric(["GrossProfit"],        /^us-gaap_GrossProfit$/),
  rAndD:            isMetric(["ResearchAndDevelopmentExpenses"], /^us-gaap_ResearchAndDevelopmentExpense(ExcludingAcquiredInProcessCost)?$/),
  sgAndA:           isMetric(["SellingGeneralAndAdminExpenses", "GeneralAndAdminExpenses"], /^us-gaap_(SellingGeneralAndAdministrativeExpense|GeneralAndAdministrativeExpense|SellingAndMarketingExpense)$/),
  operatingIncome:  isMetric(["OperatingIncome"],    /^us-gaap_OperatingIncomeLoss$/),
  netIncome:        isMetric(["NetIncome"],          /^us-gaap_NetIncomeLoss$/),
  epsDiluted:       isMetric(["EarningsPerShareDiluted"], /^us-gaap_(EarningsPerShareDiluted|IncomeLossFromContinuingOperationsPerDilutedShare)$/),
  epsBasic:         isMetric(["EarningsPerShareBasic"],   /^us-gaap_EarningsPerShareBasic$/),
  sharesOutstanding:isMetric(["SharesFullyDilutedAverage"], /^us-gaap_WeightedAverageNumberOfDilutedSharesOutstanding$/),

  // Balance sheet
  cash:               isMetric(["CashAndMarketableSecurities", "CashAndEquivalents"], /^us-gaap_CashAndCashEquivalentsAtCarryingValue$/),
  // Prefix-agnostic: some issuers (e.g. TSLA) file extension concepts like
  // `tsla_LongTermDebtAndFinanceLeasesNoncurrent`. Anchor on `…Noncurrent$` to
  // exclude the current portion.
  longTermDebt:       isMetric(["LongTermDebt"],          /_LongTermDebt\w*Noncurrent$/),
  totalAssets:        isMetric(["Assets"],                /^us-gaap_Assets$/),
  totalLiabilities:   isMetric(["Liabilities"],           /^us-gaap_Liabilities$/),
  equity:             isMetric(["AllEquityBalance", "StockholdersEquity"], /^us-gaap_StockholdersEquity$/),
  currentAssets:      isMetric(["CurrentAssetsTotal"],    /^us-gaap_AssetsCurrent$/),
  currentLiabilities: isMetric(["CurrentLiabilitiesTotal"], /^us-gaap_LiabilitiesCurrent$/),

  // Cash flow
  // By raw concept only: the normalized names also cover working-capital changes and
  // unpaid capex, which are not the totals.
  operatingCF:      isMetric([], /^us-gaap_NetCashProvidedByUsedInOperatingActivities(ContinuingOperations)?$/),
  investingCF:      isMetric(["NetCashFromInvestingActivities"], /^us-gaap_NetCashProvidedByUsedInInvestingActivities(ContinuingOperations)?$/),
  financingCF:      isMetric(["NetCashFromFinancingActivities"], /^us-gaap_NetCashProvidedByUsedInFinancingActivities(ContinuingOperations)?$/),
  capex:            isMetric([],         /^us-gaap_PaymentsToAcquire(PropertyPlantAndEquipment|ProductiveAssets|OtherPropertyPlantAndEquipment)$|_(PaymentsToAcquire|PurchasesOf|PurchaseOf|PaymentsFor)Propert\w*Equipment\w*$/),
  depreciation:     isMetric(["DepreciationExpense"],     /^us-gaap_DepreciationDepletionAndAmortization$/),
} as const;

/**
 * Total revenue by period. Filers tag parts of revenue (products, premiums) beside the
 * total and change the total's tag between years, so take the largest line per period.
 */
export function totalRevenueFacts(facts: FinancialFact[]): Map<string, FinancialFact> {
  const best = new Map<string, FinancialFact>();
  for (const f of facts) {
    if (f.statement !== "income" || f.value == null || !METRICS.revenue(f)) continue;
    const key = `${f.period_type}|${f.period_end}`, cur = best.get(key);
    if (!cur || f.value > cur.value!) best.set(key, f);
  }
  return best;
}

/** Time series (ascending) for the best-covered concept matching `match`. */
export function seriesFor(
  facts: FinancialFact[],
  statement: StatementKind,
  periodType: PeriodType,
  match: Metric,
): Point[] {
  if (match === METRICS.revenue && statement === "income") {
    return Array.from(totalRevenueFacts(facts).values())
      .filter((f) => f.period_type === periodType)
      .map((f) => ({ period: f.period_end, value: f.value as number }))
      .sort((a, b) => a.period.localeCompare(b.period));
  }
  const subset = facts.filter(
    (f) => f.statement === statement && f.period_type === periodType && f.value != null && match(f),
  );
  // Normalized names are loose ("NetIncome" also covers income before tax), so the real tag
  // wins whenever it reaches the newest period.
  const newest = subset.reduce((a, f) => (f.period_end > a ? f.period_end : a), "");
  const real = subset.filter((f) => match.exact?.(f));
  const byConcept = new Map<string, Point[]>();
  for (const f of real.some((x) => x.period_end === newest) ? real : subset) {
    const arr = byConcept.get(f.concept) ?? [];
    arr.push({ period: f.period_end, value: f.value as number });
    byConcept.set(f.concept, arr);
  }
  let best: Point[] = [];
  for (const arr of byConcept.values()) if (arr.length > best.length) best = arr;
  return best.sort((a, b) => a.period.localeCompare(b.period));
}

export type Point2 = { period: string; value: number; concept: string };

/** Like seriesFor but returns the top-2 concepts (for comparing close variants). */
export function topSeriesFor(
  facts: FinancialFact[],
  statement: StatementKind,
  periodType: PeriodType,
  match: (f: FinancialFact) => boolean,
  topN = 1,
): Point[][] {
  const subset = facts.filter(
    (f) => f.statement === statement && f.period_type === periodType && f.value != null && match(f),
  );
  const byConcept = new Map<string, Point[]>();
  for (const f of subset) {
    const arr = byConcept.get(f.concept) ?? [];
    arr.push({ period: f.period_end, value: f.value as number });
    byConcept.set(f.concept, arr);
  }
  return Array.from(byConcept.values())
    .sort((a, b) => b.length - a.length)
    .slice(0, topN)
    .map((arr) => arr.sort((a, b) => a.period.localeCompare(b.period)));
}

// The warehouse's "quarterly" income and cash-flow rows are the 10-Q's fiscal
// YEAR-TO-DATE figures, and there is no Q4 row (that quarter only appears in the 10-K).
// So the year-ago period must be found by DATE, never by counting rows back, and
// consecutive quarterly values are not comparable with each other.
const DAY_MS = 86_400_000;

/** The point one year before `points[i]` (±20 days, for 52/53-week fiscal years). */
export function yearAgo(points: Point[], i = points.length - 1): Point | null {
  const cur = points[i];
  if (!cur) return null;
  const target = new Date(cur.period).getTime() - 365 * DAY_MS;
  return points.find((p) => Math.abs(new Date(p.period).getTime() - target) <= 20 * DAY_MS) ?? null;
}

/** Year-over-year growth series aligned to a value series. */
export function yoyGrowth(points: Point[]): (number | null)[] {
  return points.map((p, i) => {
    const prev = yearAgo(points, i);
    if (!prev || prev.value === 0) return null;
    return ((p.value - prev.value) / Math.abs(prev.value)) * 100;
  });
}

/** Latest year-over-year growth, or null without a year-ago period. */
export const latestYoY = (points: Point[]): number | null => yoyGrowth(points).at(-1) ?? null;

/**
 * Trailing twelve months of an income line: last fiscal year + this year-to-date
 * − the same year-to-date a year ago. Just the fiscal year when nothing newer exists.
 */
export function trailing12m(facts: FinancialFact[], match: (f: FinancialFact) => boolean): number | null {
  const fy = seriesFor(facts, "income", "annual", match).at(-1);
  if (!fy) return null;
  const ytd = seriesFor(facts, "income", "quarterly", match);
  const cur = ytd.at(-1);
  if (!cur || cur.period <= fy.period) return fy.value;
  const prior = yearAgo(ytd);
  return prior ? fy.value + cur.value - prior.value : null;
}
