"use client";
// News tab — the company's recent headlines as a dense wire, important ones first by default.
import { useMemo, useState } from "react";

import { NewsTable } from "../../components/NewsTable";
import { Panel } from "../../components/Panel";
import { SearchField } from "../../components/SearchField";
import { TabSkeleton } from "../../components/Skeletons";
import { uniqueStories } from "../../lib/domain/headlines";
import { isVetted } from "../../lib/domain/sources";
import { SourceNote } from "../../components/SourceNote";
import type { CompanyAux } from "./companyAux";

const IMPORTANT_MIN = 4;  // a real catalyst topic; below this is generic coverage

export function NewsTab({ aux, ticker }: { aux: CompanyAux; ticker: string }) {
  const [q, setQ] = useState("");
  const [importantOnly, setImportantOnly] = useState(true);
  const [vettedOnly, setVettedOnly] = useState(true);
  const stories = useMemo(() => uniqueStories(vettedOnly ? aux.news.filter(isVetted) : aux.news), [aux.news, vettedOnly]);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return stories.filter((n) => (!importantOnly || (n.importance ?? 0) >= IMPORTANT_MIN)
      && (!t || `${n.title} ${n.source} ${n.category}`.toLowerCase().includes(t)));
  }, [stories, q, importantOnly]);

  if (aux.loading) return <TabSkeleton />;
  return (
    <div>
      <div className="toggle-row">
        <SearchField value={q} onChange={setQ} placeholder={`Search ${ticker} news…`} width={220} />
        <button className={`chip${importantOnly ? " active" : ""}`} aria-pressed={importantOnly} title="Earnings, deals, analyst, regulatory and legal headlines" onClick={() => setImportantOnly((v) => !v)}>Important only</button>
        <button className={`chip${vettedOnly ? " active" : ""}`} aria-pressed={vettedOnly} title="Hide publishers outside Summa's recognized list" onClick={() => setVettedOnly((v) => !v)}>Recognized publishers</button>
      </div>
      <Panel title={`${ticker} headlines`} count={shown.length} flush source={<SourceNote of={["news"]} calc="Topic labels are assigned by Summa from keywords" />}>
        {shown.length === 0
          ? <div className="panel-empty">{aux.news.length === 0 ? `No news found for ${ticker}.` : "No headlines match. Turn off Important only or Recognized publishers to see more."}</div>
          : <NewsTable items={shown} />}
      </Panel>
    </div>
  );
}
