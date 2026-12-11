import { estimateSeconds, formatSeconds } from '../core/estimate';
import { blocksReads, blocksWrites, type LockMode } from '../core/locks';
import type { Analysis, Severity, Work } from '../core/types';

const SIGNAL: Record<Severity, string> = { safe: 'Clear', caution: 'Caution', danger: 'Stop' };
const WORK: Record<Work, string> = {
  catalog: 'catalog change',
  scan: 'full table scan',
  index: 'index build',
  rewrite: 'table rewrite',
  rows: 'row updates',
};

const effectOf = (mode: LockMode) =>
  blocksReads(mode) ? 'blocks reads and writes' : blocksWrites(mode) ? 'blocks writes' : 'reads and writes continue';

export function Verdicts({ analysis, rows }: { analysis: Analysis; rows: number }) {
  if (analysis.statements.length === 0) {
    return <p className="empty">No statements yet. Paste a migration or pick an example.</p>;
  }
  return (
    <>
      {analysis.warnings.map((w) => (
        <div className="warning" key={w.text}>
          <p>{w.text}</p>
          {w.fix && <p className="fix">Fix: {w.fix}</p>}
        </div>
      ))}
      <ol className="verdicts">
        {analysis.statements.map((s) => (
          <li key={s.index} className={`verdict ${s.severity}`}>
            <header>
              <span className="signal">{SIGNAL[s.severity]}</span>
              <h3>{s.title}</h3>
            </header>
            <ul className="locks">
              {s.locks.map((l) => (
                <li key={l.table}>
                  <code>{l.mode}</code> on <b>{l.table}</b>: {effectOf(l.mode)}
                </li>
              ))}
            </ul>
            <p className="work">
              {WORK[s.work]}
              {s.work !== 'catalog' && <>, roughly {formatSeconds(estimateSeconds(s.work, rows))} at this table size</>}
            </p>
            {s.notes.map((n) => (
              <div key={n.text} className="note">
                <p>{n.text}</p>
                {n.fix && <p className="fix">Fix: {n.fix}</p>}
              </div>
            ))}
            <details>
              <summary>SQL</summary>
              <pre>{s.sql}</pre>
            </details>
          </li>
        ))}
      </ol>
    </>
  );
}
