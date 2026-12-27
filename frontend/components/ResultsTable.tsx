"use client";
// ResultsTable — key results as a timeline: one column per period, oldest to newest,
// with the year-over-year change under each figure.
import { useEffect, useRef } from "react";

import { fmtDelta, fmtPct, fmtPeriodLabel, fmtUSD } from "../lib/utils/format";
import type { ResultRow, ResultsMatrix } from "../lib/domain/periods";
import type { PeriodSource } from "../lib/domain/sources";
import type { PeriodType } from "../lib/types";

function show(v: number | null, f: ResultRow["fmt"]): string {
  if (v == null) return "—";
  return f === "usd" ? fmtUSD(v) : f === "eps" ? `${v < 0 ? "-" : ""}$${Math.abs(v).toFixed(2)}` : f === "pct" ? fmtPct(v) : fmtDelta(v);
}

export function ResultsTable({ data, type, sources }: { data: ResultsMatrix; type: PeriodType; sources?: Record<string, PeriodSource> }) {
  const box = useRef<HTMLDivElement>(null);
  // On a narrow screen start at the newest period, not the oldest.
  useEffect(() => { if (box.current) box.current.scrollLeft = box.current.scrollWidth; }, [data]);
  return (
    <div className="log-scroll" ref={box}>
      <table className="tl-table">
        <thead>
          <tr><th scope="col">{type === "quarterly" ? "Quarter ended" : "Fiscal year"}</th>{data.periods.map((p) => <th key={p} scope="col">{fmtPeriodLabel(p, type)}</th>)}</tr>
        </thead>
        <tbody>
          {data.rows.map((r, i) => (
            <tr key={i} className={r.sub ? "sub" : undefined}>
              <th scope="row">{r.label}</th>
              {r.values.map((v, j) => (
                <td key={data.periods[j]} className={r.fmt === "delta" && v != null ? (v >= 0 ? "pos" : "neg") : undefined}>{show(v, r.fmt)}</td>
              ))}
            </tr>
          ))}
          {sources && (
            <tr className="src-row">
              <th scope="row">Source filing</th>
              {data.periods.map((p) => {
                const s = sources[p];
                return <td key={p}>{s ? <a className="src-link" href={s.href} target="_blank" rel="noopener noreferrer" title={s.exact ? "Open this filing on sec.gov" : `Open the company's ${s.form} list on sec.gov, ending at this period`}>{s.form}{s.exact ? "" : " list"}</a> : "—"}</td>;
              })}
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
