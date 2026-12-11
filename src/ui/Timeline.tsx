import type { Scenario } from '../core/scenario';

const W = 1000;
const H = 340;

/** One row per query, in arrival order. Red is time spent waiting in the lock queue. */
export function Timeline({ sim, now }: { sim: Scenario; now: number }) {
  const x = (t: number) => (Math.min(t, sim.horizon) / sim.horizon) * W;
  const row = H / Math.max(sim.queries.length, 1);
  const height = Math.max(row * 0.75, 0.8);
  const tick = sim.horizon > 40 ? 10 : sim.horizon > 20 ? 5 : 2;
  const ticks = Array.from({ length: Math.floor(sim.horizon / tick) + 1 }, (_, i) => i * tick);

  return (
    <figure className="timeline">
      <div className="track-label">Migration</div>
      <div className="track">
        {sim.waiting.map((w) => (
          <span key={`w${w.from}`} title="waiting for lock" className="bar wanting" style={{ left: `${x(w.from) / 10}%`, width: `${(x(w.to) - x(w.from)) / 10}%` }}>
            {x(w.to) - x(w.from) > 180 ? 'waiting for lock' : ''}
          </span>
        ))}
        {sim.holding.map((h) => (
          <span key={`h${h.from}`} className="bar holding" title={h.mode} style={{ left: `${x(h.from) / 10}%`, width: `${(x(h.to) - x(h.from)) / 10}%` }}>
            {x(h.to) - x(h.from) > 180 ? h.mode : ''}
          </span>
        ))}
        <span className="playhead" style={{ left: `${x(now) / 10}%` }} />
      </div>
      <div className="track-label">Queries, oldest at the top</div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${sim.blocked} of ${sim.queries.length} queries had to wait for a lock`}>
        {ticks.map((t) => (
          <line key={t} x1={x(t)} x2={x(t)} y1={0} y2={H} className="grid" />
        ))}
        {sim.queries.map((q, i) => {
          if (q.arrive > now) return null;
          const waitEnd = Math.min(q.start, now);
          const runEnd = Math.min(q.end, now);
          return (
            <g key={i}>
              {waitEnd - q.arrive > 0.02 && <rect className="wait" x={x(q.arrive)} y={i * row} width={x(waitEnd) - x(q.arrive)} height={height} />}
              {runEnd > q.start && <rect className={q.kind} x={x(q.start)} y={i * row} width={Math.max(x(runEnd) - x(q.start), 1.5)} height={q.kind === 'long' ? Math.max(height, 5) : height} />}
            </g>
          );
        })}
        <line x1={x(now)} x2={x(now)} y1={0} y2={H} className="head" />
      </svg>
      <div className="axis">
        {ticks.map((t) => (
          <span key={t} style={{ left: `${x(t) / 10}%` }}>{t}s</span>
        ))}
      </div>
      <figcaption>
        <span className="key wait">waiting for a lock</span>
        <span className="key read">read running</span>
        <span className="key write">write running</span>
        <span className="key long">long query</span>
      </figcaption>
    </figure>
  );
}
