"use client";
// EventTimeline — events on a dated rail, newest first, grouped by month. The dot's
// colour is the direction; a filled, larger dot is a high-impact event.
import { Icon } from "./Icon";
import { reactionAround } from "../lib/domain/prices";
import { fmtDelta } from "../lib/utils/format";
import { safeHref } from "../lib/utils/url";
import type { EventItem } from "../lib/domain/events";
import type { DailyPrice } from "../lib/types";

const part = (iso: string, o: Intl.DateTimeFormatOptions) => new Date(iso).toLocaleDateString("en-US", { timeZone: "UTC", ...o });

function Move({ v, label }: { v: number | null; label: string }) {
  if (v == null) return <span className="tl-move" />;
  return <span className="tl-move"><span className={v >= 0 ? "pos" : "neg"}>{fmtDelta(v)}</span><small>{label}</small></span>;
}

export function EventTimeline({ items, prices, onCompany, empty = "No events." }: {
  items: EventItem[];
  /** With prices, each event shows the move 1 and 5 sessions later. */
  prices?: DailyPrice[];
  /** Shows the ticker, which opens the company. */
  onCompany?: (cik: string) => void;
  empty?: string;
}) {
  if (items.length === 0) return <div className="panel-empty">{empty}</div>;
  const months: { key: string; rows: EventItem[] }[] = [];
  for (const e of items) {
    const key = part(e.date, { month: "long", year: "numeric" }), last = months[months.length - 1];
    if (last?.key === key) last.rows.push(e); else months.push({ key, rows: [e] });
  }
  return (
    <div className={`tl${prices ? " with-moves" : ""}`}>
      {months.map((m) => (
        <section key={m.key}>
          <h3 className="tl-month">{m.key}</h3>
          <ol>
            {m.rows.map((e) => {
              const href = safeHref(e.url), r = prices ? reactionAround(prices, e.date) : null;
              return (
                <li key={e.id} className={`tl-row dir-${e.dir} imp-${e.impact}`}>
                  <time className="tl-date" dateTime={e.date.slice(0, 10)}>{part(e.date, { month: "short", day: "numeric" })}</time>
                  <span className="tl-dot" aria-hidden />
                  <div className="tl-body">
                    <div className="tl-head">
                      {onCompany && <button className="tl-tkr" onClick={() => onCompany(e.cik)}>{e.ticker}</button>}
                      {e.headline}
                      {e.impact === "high" && <span className="log-high">High impact</span>}
                    </div>
                    {e.detail && <div className="log-detail">{e.detail}</div>}
                  </div>
                  {r && <><Move v={r.d1} label="1 day later" /><Move v={r.d5} label="5 days later" /></>}
                  <span className="tl-src">{href && <a href={href} target="_blank" rel="noopener noreferrer" aria-label={`Open the filing: ${e.headline}`}>SEC <Icon name="arrow-up-right" size={11} /></a>}</span>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </div>
  );
}
