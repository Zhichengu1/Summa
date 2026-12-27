// FactList — label / value / note lines in columns, separated by hairlines.
import { InfoTip } from "./InfoTip";

export type Fact = { label: string; value: string; note?: string; tone?: "pos" | "neg"; term?: string };

export function FactList({ facts }: { facts: Fact[] }) {
  return (
    <dl className="facts">
      {facts.map((f) => (
        <div key={f.label}>
          <dt>{f.label}{f.term && <InfoTip term={f.term} />}</dt>
          <dd>{f.note && <span className="facts-note">{f.note}</span>}<span className={f.tone}>{f.value}</span></dd>
        </div>
      ))}
    </dl>
  );
}
