"use client";
// Ownership tab — who owns and trades the stock: insider activity (Form 4) with an
// open-market conviction read + flow charts, institutional holdings (13F) with a
// QoQ change table, large beneficial stakes (SC 13D/13G), and proposed insider
// sales (Form 144). All driven off the shared CompanyAux bundle.
import { FilingSource, SourceNote } from "../../components/SourceNote";
import { useMemo } from "react";

import { DataTable, type Column } from "../../components/DataTable";
import { Term } from "../../components/InfoTip";
import { NameContext } from "../../components/NameContext";
import {
  HorizontalBarChart,
} from "../../components/charts/charts.lazy";
import { LoadingOwnership } from "../../components/Skeletons";
import { analyzeInsider, TX_CODE_INFO } from "../../lib/domain/insider";
import { fmtUSD, fmtNum, fmtPct, fmtDate } from "../../lib/utils/format";
import type {
  InsiderTransaction, InstitutionalHolding, BeneficialOwnership, ProposedSale,
} from "../../lib/types";
import type { CompanyAux } from "./companyAux";

export function OwnershipTab({ aux, cik }: { aux: CompanyAux; cik: string }) {
  const { insider, holdings, beneficial, proposed, loading } = aux;

  // Open-market-only insider read for the strip (last 30 days).
  const insiderRead = useMemo(() => analyzeInsider(insider), [insider]);

  // ── Institutional charts ───────────────────────────────────────────────────

  // Top holders by value (latest period)
  const topHoldersData = useMemo(() => {
    const periods = Array.from(new Set(holdings.map((h) => h.period_of_report))).sort();
    const latest = periods[periods.length - 1];
    if (!latest) return [];
    return holdings
      .filter((h) => h.period_of_report === latest)
      .sort((a, b) => (b.value ?? 0) - (a.value ?? 0))
      .slice(0, 12)
      .map((h) => ({
        label: h.manager_name.replace(/ (?:GROUP|CORP|CORPORATION|LLC|LLP|INC|LTD|ADVISORS|MANAGEMENT)\.?$/i, ""),
        value: h.value ?? 0,
      }));
  }, [holdings]);

  // ── Column definitions ─────────────────────────────────────────────────────

  const insiderCols: Column<InsiderTransaction>[] = [
    { key: "date",  header: "Date",   value: (t) => t.transaction_date ?? "", render: (t) => <span className="muted">{fmtDate(t.transaction_date)}</span> },
    { key: "name",  header: "Insider", value: (t) => t.filer_name ?? "" },
    { key: "title", header: "Title",  value: (t) => t.filer_title ?? "", render: (t) => <span className="muted">{t.filer_title ?? "—"}</span> },
    {
      key: "type", header: "Code", width: "60px",
      value: (t) => t.transaction_code ?? t.acquired_disposed ?? "",
      render: (t) => {
        const code = (t.transaction_code ?? "").toUpperCase();
        const info = TX_CODE_INFO[code];
        return (
          <span
            className={`badge badge-${t.acquired_disposed === "A" ? "buy" : "sell"}`}
            title={info ? `${code} — ${info.label}: ${info.meaning}` : undefined}
          >
            {t.transaction_code ?? (t.acquired_disposed === "A" ? "BUY" : "SELL")}
          </span>
        );
      },
    },
    { key: "shares", header: "Shares", align: "right", value: (t) => t.shares ?? 0, render: (t) => <span className="dt-num">{fmtNum(t.shares, 0)}</span> },
    { key: "price",  header: "Price",  align: "right", value: (t) => t.price  ?? 0, render: (t) => <span className="dt-num">{fmtUSD(t.price)}</span> },
    { key: "value",  header: "Value",  align: "right", value: (t) => t.value  ?? 0, render: (t) => <span className="dt-num">{fmtUSD(t.value)}</span> },
    { key: "after",  header: "Shares After", align: "right", value: (t) => t.shares_after ?? 0, render: (t) => <span className="dt-num dimmed">{fmtNum(t.shares_after, 0)}</span> },
    { key: "src", header: "Source", value: (t) => t.accession_number, render: (t) => <FilingSource cik={t.cik} accession={t.accession_number} url={t.filing_url} /> },
  ];

  const holdingsCols: Column<InstitutionalHolding>[] = [
    { key: "manager", header: "Manager",   value: (h) => h.manager_name, render: (h) => <NameContext name={h.manager_name} /> },
    { key: "period",  header: "Period",    value: (h) => h.period_of_report, render: (h) => <span className="muted">{fmtDate(h.period_of_report)}</span> },
    { key: "shares",  header: "Shares",    align: "right", value: (h) => h.shares ?? 0, render: (h) => <span className="dt-num">{fmtNum(h.shares, 0)}</span> },
    { key: "value",   header: "Value",     align: "right", value: (h) => h.value  ?? 0, render: (h) => <span className="dt-num">{fmtUSD(h.value)}</span> },
    { key: "pct",     header: "% of Fund", align: "right", value: (h) => h.pct_of_portfolio ?? 0, render: (h) => <span className="dt-num">{fmtPct(h.pct_of_portfolio)}</span> },
    { key: "src", header: "Source", value: (h) => h.accession_number ?? "", render: (h) => <FilingSource cik={h.manager_cik} accession={h.accession_number} /> },
  ];

  const beneficialCols: Column<BeneficialOwnership>[] = [
    { key: "filer",    header: "Filer",    value: (b) => b.filer_name ?? "", render: (b) => <NameContext name={b.filer_name} /> },
    { key: "schedule", header: "Schedule", value: (b) => b.schedule ?? "" },
    { key: "activist", header: "Activist", value: (b) => b.is_activist ? "Yes" : "No", render: (b) => b.is_activist ? <span className="pos" style={{ fontWeight: 600 }}>Yes</span> : <span className="dimmed">No</span> },
    { key: "pct",      header: "% Class",  align: "right", value: (b) => b.pct_of_class ?? 0, render: (b) => <span className="dt-num">{b.pct_of_class != null ? fmtPct(b.pct_of_class) : "—"}</span> },
    { key: "filed",    header: "Filed",    value: (b) => b.filed_at ?? "", render: (b) => <span className="muted">{fmtDate(b.filed_at)}</span> },
    { key: "src", header: "Source", value: (b) => b.accession_number, render: (b) => <FilingSource cik={b.cik} accession={b.accession_number} /> },
  ];

  const proposedCols: Column<ProposedSale>[] = [
    { key: "seller",  header: "Seller",       value: (p) => p.seller_name ?? "" },
    { key: "rel",     header: "Relationship", value: (p) => p.relationship ?? "", render: (p) => <span className="muted">{p.relationship ?? "—"}</span> },
    { key: "shares",  header: "Shares",       align: "right", value: (p) => p.shares ?? 0, render: (p) => <span className="dt-num">{p.shares != null ? fmtNum(p.shares, 0) : "—"}</span> },
    { key: "value",   header: "Approx Value", align: "right", value: (p) => p.approx_value ?? 0, render: (p) => <span className="dt-num">{fmtUSD(p.approx_value)}</span> },
    { key: "date",    header: "Approx Date",  value: (p) => p.approx_date ?? "", render: (p) => <span className="muted">{fmtDate(p.approx_date)}</span> },
    { key: "filed",   header: "Filed",        value: (p) => p.filed_at ?? "", render: (p) => <span className="muted">{fmtDate(p.filed_at)}</span> },
    { key: "src", header: "Source", value: (p) => p.accession_number, render: (p) => <FilingSource cik={p.cik} accession={p.accession_number} /> },
  ];

  if (loading) return <LoadingOwnership />;

  return (
    <div>
      {/* ── Insider Transactions ──────────────────────────────────────────── */}
      <div className="section">
        <div className="section-title">Insider Activity, last 30 days (<Term term="Form 4">Form 4</Term>)</div>
        <SourceNote of={["insiders"]} cik={cik} calc="Totals are added up by Summa" />
        {insider.length === 0 ? <div className="empty-note">No insider trades in the last 30 days.</div> : (
          <>
            {/* Open-market conviction read — grants, option exercises and tax sales excluded. */}
            <div className="kpi-strip dense">
              <div className="kpi">
                <div className="k-label"><Term term="Open-market buy">Open-market net</Term> · 30d</div>
                <div className={`k-value ${insiderRead.anyOpenMarket ? (insiderRead.netOpenMarket >= 0 ? "pos" : "neg") : ""}`}>
                  {insiderRead.anyOpenMarket ? fmtUSD(insiderRead.netOpenMarket, { sign: true }) : "—"}
                </div>
                <div className="k-delta"><span className="muted">{fmtUSD(insiderRead.buyValue)} bought · {fmtUSD(insiderRead.sellValue)} sold</span></div>
              </div>
              <div className="kpi">
                <div className="k-label"><Term term="Cluster buying">Distinct buyers</Term></div>
                <div className={`k-value ${insiderRead.clusterBuy ? "pos" : ""}`}>{insiderRead.distinctBuyers}</div>
                <div className="k-delta"><span className="muted">{insiderRead.distinctSellers} distinct seller{insiderRead.distinctSellers === 1 ? "" : "s"}</span></div>
              </div>
              <div className="kpi">
                <div className="k-label">Routine (excl.)</div>
                <div className="k-value dimmed">{fmtUSD(insiderRead.routineValue)}</div>
                <div className="k-delta"><span className="muted">grants / options / tax</span></div>
              </div>
            </div>
            <DataTable columns={insiderCols} rows={insider}
              rowKey={(t) => `${t.accession_number}|${t.transaction_date}|${t.transaction_code}|${t.shares}`}
              initialSort={{ key: "date", dir: "desc" }}
              filterable filterPlaceholder="Filter by insider or code…" maxHeight="320px"
            />
          </>
        )}
      </div>

      {/* ── Institutional Holdings (13F) ──────────────────────────────────── */}
        <SourceNote of={["holdings"]} cik={cik} calc="Changes are calculated by Summa from the institutions it tracks" />
      <div className="section">
        <div className="section-title">Institutional Holdings, latest quarter (<Term term="13F-HR">13F-HR</Term>)</div>
        {holdings.length === 0 ? <div className="empty-note">No institutional holdings data yet.</div> : (
          <>
            <div className="chart-grid charts-below">
              {topHoldersData.length > 0 && (
                <HorizontalBarChart data={topHoldersData} barKey="value" labelKey="label" title="Top Holders by Position Value (Latest Quarter)"
                  info="The largest institutional positions reported on Form 13F. These filings lag up to 45 days after quarter-end, so they confirm trends rather than predict them." />
              )}
            </div>

            <DataTable columns={holdingsCols} rows={holdings}
              rowKey={(h) => `${h.manager_name}|${h.period_of_report}`}
              initialSort={{ key: "value", dir: "desc" }}
              filterable filterPlaceholder="Filter managers…" maxHeight="320px"
            />
          </>
        )}
      </div>

      {/* ── Beneficial Ownership (SC 13D/13G) ────────────────────────────── */}
      {beneficial.length > 0 && (
        <div className="section">
          <div className="section-title">Beneficial Ownership — Large Stakes, last 30 days (<Term term="SC 13D">SC 13D</Term> / <Term term="SC 13G">13G</Term>)</div>
        <SourceNote of={["stakes"]} cik={cik} />
          <DataTable columns={beneficialCols} rows={beneficial}
            rowKey={(b) => b.accession_number}
            initialSort={{ key: "filed", dir: "desc" }} maxHeight="240px" empty="None."
          />
        </div>
      )}

      {/* ── Proposed Sales (Form 144) ─────────────────────────────────────── */}
      {proposed.length > 0 && (
        <div className="section">
          <div className="section-title">Proposed Insider Sales, last 30 days (<Term term="Form 144">Form 144</Term>)</div>
        <SourceNote of={["proposed"]} cik={cik} />
          <DataTable columns={proposedCols} rows={proposed}
            rowKey={(p) => p.accession_number}
            initialSort={{ key: "filed", dir: "desc" }} maxHeight="200px" empty="None."
          />
        </div>
      )}
    </div>
  );
}
