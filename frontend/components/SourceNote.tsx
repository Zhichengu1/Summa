// SourceNote — the "Source" line under a section: who published the data (linked), what
// Summa calculated from it, and a warning when the data is old.
import { KIND_LABEL, SOURCES, type Source, type SourceCtx, type SourceKey } from "../lib/domain/sources";
import { secUrl } from "../lib/domain/events";
import { fmtDate } from "../lib/utils/format";

export function SourceNote({ of, cik, ticker, calc, asOf, maxAgeDays }: SourceCtx & {
  of: SourceKey[];
  /** What Summa works out itself from the source. */
  calc?: string;
  /** Date of the newest data; flagged when older than maxAgeDays. */
  asOf?: string | null; maxAgeDays?: number;
}) {
  const age = asOf ? Math.floor((Date.now() - new Date(asOf).getTime()) / 86_400_000) : null;
  const stale = age != null && maxAgeDays != null && age > maxAgeDays;
  return (
    <div className="src-note">
      <span className="src-k">{of.length > 1 ? "Sources" : "Source"}</span>
      {of.map((k) => {
        const s: Source = SOURCES[k];
        return (
          <span key={k}>
            <a href={s.href({ cik, ticker })} target="_blank" rel="noopener noreferrer" title={`${KIND_LABEL[s.kind]}. ${s.note}`}>{s.name}</a>
            {s.kind === "unverified" && <span className="src-warn"> unverified</span>}
          </span>
        );
      })}
      {calc && <span>{calc}</span>}
      {asOf && <span className={stale ? "src-warn" : undefined}>{stale ? `Out of date: last updated ${fmtDate(asOf, { utc: true })}, ${age} days ago` : `Data to ${fmtDate(asOf, { utc: true })}`}</span>}
    </div>
  );
}

/** Table-cell link to the filing a row came from. */
export function FilingSource({ cik, accession, url }: { cik: string | null; accession: string | null; url?: string | null }) {
  const href = cik ? secUrl(cik, accession) ?? url : url;
  return href
    ? <a className="src-link" href={href} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>SEC</a>
    : <span className="dimmed">—</span>;
}
