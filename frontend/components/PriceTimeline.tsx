"use client";
// PriceTimeline — how the price changed: over the last day, week and month, then
// step by step (day or week) within the month, as a bar timeline.
import { useEffect, useMemo, useRef, useState } from "react";

import { derivePriceKpis } from "../lib/domain/prices";
import { priceSteps, type PriceStep } from "../lib/domain/periods";
import { fmtDelta } from "../lib/utils/format";
import type { DailyPrice } from "../lib/types";

const STEPS: { key: PriceStep; label: string }[] = [
  { key: "day", label: "Daily" }, { key: "week", label: "Weekly" },
];
const tone = (v: number | null) => (v == null ? "dimmed" : v >= 0 ? "pos" : "neg");

export function PriceTimeline({ prices }: { prices: DailyPrice[] }) {
  const [step, setStep] = useState<PriceStep>("day");
  const k = useMemo(() => derivePriceKpis(prices), [prices]);
  const day = useMemo(() => priceSteps(prices, "day", 1)[0]?.chg ?? null, [prices]);
  const steps = useMemo(() => priceSteps(prices, step, step === "day" ? 21 : 4), [prices, step]);
  // On a narrow screen start at the latest step, not the oldest.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (box.current) box.current.scrollLeft = box.current.scrollWidth; }, [steps]);
  const max = Math.max(1, ...steps.map((s) => Math.abs(s.chg)));

  const spans: [string, number | null][] = [
    ["1 day", day], ["1 week", k.ret1W], ["1 month", k.ret1M],
  ];
  return (
    <div>
      <div className="log-scroll">
        <table className="tl-table spans">
          <thead><tr><th scope="col">Over the last</th>{spans.map(([l]) => <th key={l} scope="col">{l}</th>)}</tr></thead>
          <tbody>
            <tr className="lead"><th scope="row">Price change</th>{spans.map(([l, v]) => <td key={l} className={tone(v)}>{v == null ? "—" : fmtDelta(v)}</td>)}</tr>
            <tr><th scope="row">Price then</th>{spans.map(([l, v]) => <td key={l}>{v == null || k.last == null ? "—" : `$${(k.last / (1 + v / 100)).toFixed(2)}`}</td>)}</tr>
          </tbody>
        </table>
      </div>
      <div className="steps-head">
        <span>Change in each {step}</span>
        <div className="seg" role="group" aria-label="Period length">
          {STEPS.map((s) => <button key={s.key} className={`seg-btn${step === s.key ? " active" : ""}`} aria-pressed={step === s.key} onClick={() => setStep(s.key)}>{s.label}</button>)}
        </div>
      </div>
      <div className="log-scroll" ref={box}>
        <ol className="steps" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(58px, 1fr))` }}>
          {steps.map((s, i) => (
            <li key={s.key} title={`Closed at $${s.close.toFixed(2)}`}>
              <span className={`steps-val ${tone(s.chg)}`}>{fmtDelta(s.chg)}</span>
              <span className="steps-plot" aria-hidden>
                <span className={s.chg >= 0 ? "up" : "down"} style={{ height: `${(Math.abs(s.chg) / max) * 50}%` }} />
              </span>
              <span className="steps-label">{s.label}</span>
              <span className="steps-close">{i === steps.length - 1 && step !== "day" ? "so far" : `$${s.close.toFixed(s.close >= 1000 ? 0 : 2)}`}</span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
