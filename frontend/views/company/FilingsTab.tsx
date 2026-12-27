"use client";
// Filings tab — the company's SEC filings with what each one reports.
import { SourceNote } from "../../components/SourceNote";
import { useMemo } from "react";

import { FilingTable } from "../../components/FilingTable";
import { Panel } from "../../components/Panel";
import { TabSkeleton } from "../../components/Skeletons";
import { itemsByAccession } from "../../lib/domain/events";
import { isRecent } from "../../lib/utils/window";
import type { CompanyAux } from "./companyAux";

export function FilingsTab({ aux }: { aux: CompanyAux }) {
  const items = useMemo(() => itemsByAccession(aux.events), [aux.events]);
  const filings = useMemo(() => aux.filings.filter((f) => isRecent(f.filed_at)), [aux.filings]);
  if (aux.loading) return <TabSkeleton />;
  return (
    <Panel title="SEC filings" count={filings.length} sub="Last 30 days, newest first" flush source={<SourceNote of={["filings"]} cik={aux.filings[0]?.cik} />}>
      {filings.length === 0 ? <div className="panel-empty">No filings in the last 30 days.</div> : <FilingTable filings={filings} items={items} />}
    </Panel>
  );
}
