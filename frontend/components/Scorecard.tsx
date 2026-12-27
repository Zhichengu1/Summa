// Scorecard — the health check from buildScorecard: a one-line verdict, then one line
// per dimension with its grade and the figure behind it.
import { InfoTip } from "./InfoTip";
import { GRADE_LABEL, type ScorecardResult } from "../lib/domain/scorecard";

export function Scorecard({ card }: { card: ScorecardResult }) {
  return (
    <div>
      <p className="sc-summary"><strong className={`grade-${card.overall}`}>{GRADE_LABEL[card.overall]}.</strong> {card.summary}</p>
      <dl className="facts">
        {card.dims.map((d) => (
          <div key={d.label}>
            <dt>{d.label}{d.term && <InfoTip term={d.term} />}</dt>
            <dd><span className="facts-note">{d.detail}</span><span className={`grade-${d.grade}`}>{GRADE_LABEL[d.grade]}</span></dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
