// SignalTable — the derived signals as one compact table: what · reading · basis.
import { DirMark } from "./badges/DirMark";
import { fmtDate } from "../lib/utils/format";
import type { Signal } from "../lib/domain/pulse";

export function SignalTable({ signals }: { signals: Signal[] }) {
  return (
    <div className="log-scroll">
      <table className="log">
        <tbody>
          {signals.map((s) => (
            <tr key={s.label}>
              <td className="sig-mark"><DirMark dir={s.dir} /></td>
              <td>
                <div className="log-head">{s.label}</div>
                <div className="log-detail">{s.detail}{s.date ? ` · ${fmtDate(s.date, { utc: true })}` : ""}</div>
              </td>
              <td className={`sig-read dir-${s.dir}`}>{s.status}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
