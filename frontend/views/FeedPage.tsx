"use client";
// Filings — the most recent SEC filings across the watchlist (live), each with what it
// reports. 8-K items come from the shared, cached watchlist pulse.
import { SourceNote } from "../components/SourceNote";
import { useMemo, useState } from "react";

import { FilingTable } from "../components/FilingTable";
import { Panel } from "../components/Panel";
import { SearchField } from "../components/SearchField";
import { describeFiling, itemsByAccession } from "../lib/domain/events";
import { useWatchlistPulse } from "../lib/hooks/useWatchlistPulse";
import type { Company, Filing } from "../lib/types";

export function FeedPage({ filings, companies, onCompany }: { filings: Filing[]; companies: Company[]; onCompany: (cik: string) => void }) {
  const { entries } = useWatchlistPulse(companies);
  const [q, setQ] = useState("");
  const [form, setForm] = useState<string | null>(null);
  const [importantOnly, setImportantOnly] = useState(true);

  const items = useMemo(() => itemsByAccession(entries.flatMap((e) => e.data.events ?? [])), [entries]);
  const forms = useMemo(() => Array.from(new Set(filings.map((f) => f.form_type))).sort(), [filings]);
  const shown = useMemo(() => {
    const n = q.trim().toLowerCase();
    return filings.filter((f) => {
      const codes = items.get(f.accession_number);
      const r = describeFiling(f, codes);
      if (form && f.form_type !== form) return false;
      // Unknown 8-Ks stay visible: "not recorded" is not the same as unimportant.
      if (importantOnly && r.impact === "low" && (codes || !f.form_type.startsWith("8-K"))) return false;
      return !n || `${f.ticker} ${f.company_name} ${r.headline}`.toLowerCase().includes(n);
    });
  }, [filings, items, q, form, importantOnly]);

  return (
    <div>
      <div className="page-head">
        <h1 className="page-title">Filings</h1>
        <div className="page-sub">What your companies reported to the SEC in the last 30 days, newest first</div>
      </div>
      <div className="toggle-row">
        <SearchField value={q} onChange={setQ} placeholder="Ticker, company or topic…" width={240} />
        <button className={`chip${importantOnly ? " active" : ""}`} aria-pressed={importantOnly} title="Hide routine filings: proxies, vote results, bylaw changes" onClick={() => setImportantOnly((v) => !v)}>Hide routine</button>
        <span className="chip-sep">|</span>
        <button className={`chip${form === null ? " active" : ""}`} onClick={() => setForm(null)}>All forms</button>
        {forms.map((f) => <button key={f} className={`chip${form === f ? " active" : ""}`} onClick={() => setForm(form === f ? null : f)}>{f}</button>)}
      </div>
      <Panel title="Latest filings" count={shown.length} flush source={<SourceNote of={["filings"]} />}>
        <FilingTable filings={shown} items={items} onCompany={onCompany} />
      </Panel>
    </div>
  );
}
