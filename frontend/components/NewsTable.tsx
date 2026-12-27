"use client";
// NewsTable — headlines as dense wire rows grouped by day: time · (ticker) · topic ·
// headline · source. One line per story; the feed's own summary only repeats the
// title, so it is not shown.
import { cleanTitle } from "../lib/domain/headlines";
import { PUBLISHER_NOTE, publisherKind } from "../lib/domain/sources";
import { fmtDate } from "../lib/utils/format";
import { safeHref } from "../lib/utils/url";

export type NewsRow = {
  guid: string; title: string | null; link: string | null; source: string | null;
  category: string | null; importance: number | null; published_at: string | null;
  cik?: string; ticker?: string | null;
};

const TOP_IMPORTANCE = 6;

function clock(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
}

export function NewsTable({ items, onCompany }: { items: NewsRow[]; onCompany?: (cik: string) => void }) {
  const days: { day: string; rows: NewsRow[] }[] = [];
  for (const n of items) {
    const day = n.published_at ? fmtDate(n.published_at) : "Undated";
    const last = days[days.length - 1];
    if (last?.day === day) last.rows.push(n); else days.push({ day, rows: [n] });
  }
  return (
    <div className="log-scroll">
      <table className="log wire">
        {days.map((d) => (
          <tbody key={d.day}>
            <tr className="log-day"><th colSpan={onCompany ? 5 : 4} scope="rowgroup">{d.day}</th></tr>
            {d.rows.map((n) => {
              const href = safeHref(n.link), title = cleanTitle(n.title, n.source);
              const top = (n.importance ?? 0) >= TOP_IMPORTANCE;
              return (
                <tr key={`${n.cik ?? ""}:${n.guid}`} className={top ? "imp-high" : "imp-medium"}>
                  <td className="log-time">{clock(n.published_at)}</td>
                  {onCompany && <td className="log-tkr">{n.cik && <button onClick={() => onCompany(n.cik!)}>{n.ticker ?? "—"}</button>}</td>}
                  <td className="log-type">{n.category && n.category !== "News" ? n.category : ""}</td>
                  <td className="log-head">{href ? <a href={href} target="_blank" rel="noopener noreferrer">{title}</a> : title}</td>
                  <td className="wire-src" title={n.source ?? undefined}>{n.source ?? "Unknown"}{PUBLISHER_NOTE[publisherKind(n.source)] && <small> {PUBLISHER_NOTE[publisherKind(n.source)]}</small>}</td>
                </tr>
              );
            })}
          </tbody>
        ))}
      </table>
    </div>
  );
}
