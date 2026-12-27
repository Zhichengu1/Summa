"use client";
// FilingTable — SEC filings with what each one actually is (8-K items decoded),
// shared by the Filings page and the company Filings tab.
import { Icon } from "./Icon";
import { FormBadge } from "./badges/FormBadge";
import { describeFiling, secUrl, type ItemRow } from "../lib/domain/events";
import { fmtDate } from "../lib/utils/format";
import { safeHref } from "../lib/utils/url";
import type { Filing } from "../lib/types";

export function FilingTable({ filings, items, onCompany }: {
  filings: Filing[];
  /** accession → 8-K items (itemsByAccession). */
  items: Map<string, ItemRow[]>;
  onCompany?: (cik: string) => void;
}) {
  if (filings.length === 0) return <div className="panel-empty">No filings match.</div>;
  return (
    <div className="log-scroll">
      <table className="log">
        <thead>
          <tr>
            <th className="log-date">Filed</th>
            {onCompany && <th className="log-tkr">Ticker</th>}
            <th className="log-form">Form</th><th>What it reports</th><th className="log-src">Source</th>
          </tr>
        </thead>
        <tbody>
          {filings.map((f) => {
            const r = describeFiling(f, items.get(f.accession_number));
            const href = safeHref(f.filing_url ?? secUrl(f.cik, f.accession_number));
            return (
              <tr key={f.accession_number} className={`imp-${r.impact}`}>
                <td className="log-date">{fmtDate(f.filed_at, { utc: true })}</td>
                {onCompany && <td className="log-tkr"><button onClick={() => onCompany(f.cik)} title={f.company_name ?? ""}>{f.ticker}</button></td>}
                <td className="log-form"><FormBadge form={f.form_type} /></td>
                <td>
                  <div className="log-head">{r.headline}{r.impact === "high" && <span className="log-high">High impact</span>}</div>
                  <div className="log-detail">{r.detail}</div>
                </td>
                <td className="log-src">{href && <a href={href} target="_blank" rel="noopener noreferrer" aria-label={`Open ${f.form_type}`}>SEC <Icon name="arrow-up-right" size={11} /></a>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
