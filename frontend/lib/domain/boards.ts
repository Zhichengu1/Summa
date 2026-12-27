// Economy talk on message boards: which topics people started threads about, and which are
// picking up. Pure. Mirrors backend/ingest/board_topics_ingest.py (topic keys, "rising").
import type { BoardThread } from "../types";

export const BOARD_TOPICS: Record<string, string> = {
  inflation: "Inflation and prices", rates: "Interest rates and the Fed", jobs: "Jobs and layoffs",
  recession: "Recession and crashes", economy: "The economy in general", housing: "Housing",
  trade: "Tariffs and trade", government: "Government debt and taxes", currency: "Dollar and currencies",
  energy: "Oil and energy", metals: "Gold and metals", banks: "Banks and credit",
  ai_economy: "AI and work", stocks: "Stock market",
};

const DAY = 86_400_000;
const BASE_DAYS = 7, MIN_BASE_DAYS = 3, RISING_MIN = 3, RISING_X = 2;

export type TopicRow = {
  key: string; label: string;
  /** Threads started in the last 24 hours. */
  recent: number;
  /** Daily average over the week before; null until enough days are collected. */
  average: number | null;
  rising: boolean;
  /** Threads started on each of `days`; null before collection began. */
  daily: (number | null)[];
};
export type BoardRead = { days: string[]; topics: TopicRow[]; since: string | null; latest: string | null };

const utcDay = (t: number) => new Date(t).toISOString().slice(0, 10);

export function readBoards(rows: BoardThread[], now: number, dayCount = 7): BoardRead {
  const days = Array.from({ length: dayCount }, (_, i) => utcDay(now - (dayCount - 1 - i) * DAY));
  if (!rows.length) return { days, topics: [], since: null, latest: null };
  const t = (iso: string) => new Date(iso).getTime();
  // Threads older than the first collection are only that day's survivors, so not a fair count.
  const start = Math.min(...rows.map((r) => t(r.first_seen_at)));
  const span = Math.min(BASE_DAYS, (now - DAY - start) / DAY);
  const topics = Object.entries(BOARD_TOPICS).flatMap(([key, label]) => {
    const mine = rows.filter((r) => r.topics.includes(key));
    if (!mine.length) return [];
    const recent = mine.filter((r) => t(r.created_at) > now - DAY).length;
    const before = mine.filter((r) => t(r.created_at) <= now - DAY && t(r.created_at) >= Math.max(start, now - (BASE_DAYS + 1) * DAY)).length;
    const average = span >= MIN_BASE_DAYS ? before / span : null;
    const daily = days.map((d) => (d < utcDay(start) ? null : mine.filter((r) => r.created_at.slice(0, 10) === d).length));
    return [{ key, label, recent, average, daily, rising: average != null && recent >= RISING_MIN && recent >= RISING_X * average }];
  });
  topics.sort((a, b) => Number(b.rising) - Number(a.rising) || b.recent - a.recent);
  const latest = rows.reduce((m, r) => (r.last_reply_at && r.last_reply_at > m ? r.last_reply_at : m), "");
  return { days, topics, since: new Date(start).toISOString(), latest: latest || null };
}
