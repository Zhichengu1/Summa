"use client";
// Fundamentals tab — the latest results, then the full statements for the same two periods.
import { SourceNote } from "../../components/SourceNote";
import { periodSources } from "../../lib/domain/sources";
import { useMemo, useState } from "react";

import { Panel } from "../../components/Panel";
import { ResultsTable } from "../../components/ResultsTable";
import { LoadingFundamentals } from "../../components/Skeletons";
import { pivotStatement } from "../../lib/domain/fundamentals";
import { resultsOverTime, toSingleQuarters } from "../../lib/domain/periods";
import { SHOWN_PERIODS } from "../../lib/utils/window";
import { fmtUSD, fmtPeriodLabel } from "../../lib/utils/format";
import type { Filing, FinancialFact, StatementKind, PeriodType } from "../../lib/types";

function fmtStatValue(v: number): string {
  return Math.abs(v) < 1000 ? v.toFixed(2) : fmtUSD(v);
}

export function FundamentalsTab({ facts: reported, loading, cik, filings }: { facts: FinancialFact[]; loading: boolean; cik: string; filings: Filing[] }) {
  const [stmt, setStmt]             = useState<StatementKind>("income");

  // Everything below shows quarters on their own, not the filings' year-to-date totals.
  const facts = useMemo(() => toSingleQuarters(reported), [reported]);
  const sources = useMemo(() => periodSources(reported, filings, cik), [reported, filings, cik]);
  // Foreign filers report once a year, so fall back to their annual figures.
  const periodType: PeriodType = useMemo(() => (resultsOverTime(facts, "quarterly", 1).periods.length ? "quarterly" : "annual"), [facts]);
  const matrix = useMemo(() => facts.length ? pivotStatement(facts, stmt, periodType) : null, [facts, stmt, periodType]);
  const results = useMemo(() => resultsOverTime(facts, periodType, SHOWN_PERIODS), [facts, periodType]);

  const stmtLabels: { key: StatementKind; label: string }[] = [
    { key: "income",   label: "Income" },
    { key: "balance",  label: "Balance Sheet" },
    { key: "cashflow", label: "Cash Flow" },
  ];

  const periodsShown = matrix ? matrix.periods.slice(0, SHOWN_PERIODS).reverse() : [];

  if (loading) return <LoadingFundamentals />;
  if (!facts.length) return (
    <div className="empty-note">
      <strong>No financial data yet.</strong><br />
      Run <code>python main.py</code> in the backend to populate XBRL fundamentals.
    </div>
  );

  return (
    <div>
      {results.periods.length > 0 && (
        <Panel title="Latest results" sub={periodType === "quarterly" ? "The latest quarter beside the one before" : "The latest year beside the one before"} flush className="spaced" source={<SourceNote of={["financials"]} cik={cik} calc="Growth, margins and free cash flow are calculated by Summa. This covers the statements below too" />}>
          <ResultsTable data={results} type={periodType} sources={sources} />
        </Panel>
      )}

      <div className="toggle-row">
        {stmtLabels.map((s) => (
          <button key={s.key} className={`chip${stmt === s.key ? " active" : ""}`} onClick={() => setStmt(s.key)}>
            {s.label}
          </button>
        ))}
      </div>

      {/* Statement table */}
      {matrix && (
        <div className="section">
          <div className="dt-wrap">
            <div className="dt-scroll" style={{ maxHeight: 400, overflowY: "auto" }}>
              <table className="dt">
                <thead>
                  <tr>
                    <th style={{ minWidth: 240, position: "sticky", left: 0, background: "var(--bg-0)", zIndex: 2 }}>Line Item</th>
                    {periodsShown.map((p) => (
                      <th key={p} style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                        {fmtPeriodLabel(p, periodType)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {matrix.rows.filter((r) => r.values.slice(0, SHOWN_PERIODS).some((v) => v != null)).map((row) => {
                    const isHighlight = /^(total|net income|gross profit|operating income|revenue|earnings per)/i.test(row.label);
                    return (
                      <tr key={row.concept} style={isHighlight ? { fontWeight: 600 } : undefined}>
                        <td style={{
                          color: isHighlight ? "var(--fg-0)" : "var(--fg-1)",
                          position: "sticky", left: 0,
                          background: "var(--bg-0)",
                          paddingLeft: 12,
                        }}>
                          {row.label}
                        </td>
                        {row.values.slice(0, SHOWN_PERIODS).reverse().map((v, i) => (
                          <td key={i} className="dt-num"
                            style={{ color: v != null ? (isHighlight ? "var(--fg-0)" : "var(--fg-1)") : "var(--fg-4)" }}>
                            {v != null ? fmtStatValue(v) : "—"}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
