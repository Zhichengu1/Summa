"use client";
// Board Talk — what people on 4chan's business board are saying about the economy: topics
// by new threads per day, then the threads themselves. Anonymous talk, labelled as such.
import { useEffect, useMemo, useState } from "react";

import { Panel } from "../components/Panel";
import { ViewSkeleton } from "../components/Skeletons";
import { SourceNote } from "../components/SourceNote";
import { fetchBoardThreads } from "../lib/data/data";
import { BOARD_TOPICS, readBoards } from "../lib/domain/boards";
import { fmtNum } from "../lib/utils/format";
import { safeHref } from "../lib/utils/url";
import type { BoardThread } from "../lib/types";

const SHOWN = 60;

const shortDay = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function ago(iso: string, now: number): string {
  const h = Math.max(0, Math.round((now - new Date(iso).getTime()) / 3_600_000));
  return h < 1 ? "under 1h ago" : h < 48 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}

export function BoardsPage() {
  const [rows, setRows] = useState<BoardThread[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [topic, setTopic] = useState<string | null>(null);
  const [now] = useState(() => Date.now());

  useEffect(() => { fetchBoardThreads().then(setRows).catch(() => { setFailed(true); setRows([]); }); }, []);

  const read = useMemo(() => readBoards(rows ?? [], now), [rows, now]);
  const threads = useMemo(() => (rows ?? [])
    .filter((r) => !topic || r.topics.includes(topic))
    .slice(0, SHOWN), [rows, topic]);

  if (!rows) return <ViewSkeleton title="Board Talk" />;
  const waiting = read.topics.every((t) => t.average == null);

  return (
    <div>
      <div className="page-head">
        <h1 className="page-title">Board Talk</h1>
        <div className="page-sub">What anonymous posters are saying about the economy. It shows what people are discussing, not what is true.</div>
      </div>
      <SourceNote of={["boards"]} asOf={read.latest} maxAgeDays={1} calc="Topics are detected by Summa from each thread's opening post" />
      {rows.length === 0 ? (
        <div className="empty-note">{failed ? "This data could not be loaded. The board_threads table may not have been created yet." : "Nothing collected yet. The first threads appear after the summa-boards job runs."}</div>
      ) : (
        <div style={{ display: "grid", gap: 28 }}>
          <Panel title="Topics" sub={`New threads per day (UTC)${waiting ? " · the usual number appears after four days of collection" : ""}`} flush>
            <div className="log-scroll">
              <table className="log">
                <thead><tr>
                  <th>Topic</th>
                  {read.days.map((d, i) => <th key={d} className="log-num">{i === read.days.length - 1 ? "Today" : shortDay(d)}</th>)}
                  <th className="log-num">Last 24h</th><th className="log-num">Usual day</th>
                </tr></thead>
                <tbody>
                  {read.topics.map((t) => (
                    <tr key={t.key}>
                      <td>
                        <button className="panel-link" aria-pressed={topic === t.key} title="Show only these threads"
                          onClick={() => setTopic(topic === t.key ? null : t.key)}>{t.label}</button>
                        {t.rising && <span className="log-high">Picking up</span>}
                      </td>
                      {t.daily.map((v, i) => <td key={read.days[i]} className="log-num">{v == null ? "—" : v}</td>)}
                      <td className="log-num strong">{t.recent}</td>
                      <td className="log-num">{t.average == null ? "—" : fmtNum(t.average, 1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
          <Panel title={topic ? `Threads: ${BOARD_TOPICS[topic]}` : "Threads"} sub="Newest first"
            actions={topic ? <button className="panel-link" onClick={() => setTopic(null)}>Show all topics</button> : undefined} flush>
            <div className="log-scroll">
              <table className="log">
                <thead><tr><th>Started</th><th>Thread</th><th className="log-num">Replies</th></tr></thead>
                <tbody>
                  {threads.map((r) => (
                    <tr key={`${r.board}:${r.thread_no}`}>
                      <td className="log-date">{ago(r.created_at, now)}</td>
                      <td>
                        <div className="log-head"><a href={safeHref(r.url)} target="_blank" rel="noopener noreferrer nofollow">{r.title ?? "Title hidden: offensive language"}</a></div>
                        <div className="log-detail">{r.topics.map((k) => BOARD_TOPICS[k] ?? k).join(" · ")}</div>
                      </td>
                      <td className="log-num strong">{fmtNum(r.replies, 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        </div>
      )}
    </div>
  );
}
