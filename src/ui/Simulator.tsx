import { useEffect, useMemo, useState } from 'react';
import { formatSeconds } from '../core/estimate';
import { runScenario, type Settings } from '../core/scenario';
import type { Analysis } from '../core/types';
import { Timeline } from './Timeline';

const ROW_STEPS = [10_000, 100_000, 500_000, 2_000_000, 10_000_000, 50_000_000];
const rowsLabel = (n: number) => (n >= 1_000_000 ? `${n / 1_000_000}M` : `${n / 1000}k`);

interface Props {
  analysis: Analysis;
  settings: Settings;
  onChange: (next: Partial<Settings>) => void;
}

export function Simulator({ analysis, settings, onChange }: Props) {
  const sim = useMemo(() => runScenario(analysis, settings), [analysis, settings]);
  const [now, setNow] = useState(sim.horizon);
  const [playing, setPlaying] = useState(false);

  // A new scenario shows the whole picture straight away.
  useEffect(() => {
    setPlaying(false);
    setNow(sim.horizon);
  }, [sim]);

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    let last = performance.now();
    const speed = Math.max(1, sim.horizon / 14);
    const step = (time: number) => {
      const delta = ((time - last) / 1000) * speed;
      last = time;
      setNow((t) => Math.min(sim.horizon, t + delta));
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [playing, sim]);

  useEffect(() => {
    if (playing && now >= sim.horizon) setPlaying(false);
  }, [playing, now, sim]);

  const queued = sim.queries.filter((q) => q.arrive <= now && q.start > now).length;
  const play = () => {
    if (!playing && now >= sim.horizon) setNow(0);
    setPlaying(!playing);
  };
  const slider = (label: string, value: number, shown: string, min: number, max: number, set: (v: number) => void) => (
    <label>
      <span>{label} <b>{shown}</b></span>
      <input type="range" min={min} max={max} value={value} onChange={(e) => set(Number(e.target.value))} />
    </label>
  );

  return (
    <section className="simulator" aria-labelledby="queue-title">
      <h2 id="queue-title">The queue</h2>
      <p className="lede">
        Your migration starts 2 seconds in. Postgres serves lock requests in order, so while it waits for a long query, everything behind it waits too.
      </p>
      <div className="controls">
        <label>
          <span>Table</span>
          <select value={settings.table} onChange={(e) => onChange({ table: e.target.value })}>
            {analysis.tables.map((t) => <option key={t}>{t}</option>)}
          </select>
        </label>
        {slider('Rows', ROW_STEPS.indexOf(settings.rows), rowsLabel(settings.rows), 0, ROW_STEPS.length - 1, (i) => onChange({ rows: ROW_STEPS[i]! }))}
        {slider('Query already running', settings.longQuerySeconds, `${settings.longQuerySeconds} s`, 0, 30, (v) => onChange({ longQuerySeconds: v }))}
        {slider('Reads per second', settings.readsPerSecond, String(settings.readsPerSecond), 1, 30, (v) => onChange({ readsPerSecond: v }))}
        {slider('Writes per second', settings.writesPerSecond, String(settings.writesPerSecond), 0, 20, (v) => onChange({ writesPerSecond: v }))}
        <label className="check">
          <input
            type="checkbox"
            checked={settings.oneTransaction || analysis.explicitTransaction}
            disabled={analysis.explicitTransaction}
            onChange={(e) => onChange({ oneTransaction: e.target.checked })}
          />
          <span>My migration tool uses one transaction</span>
        </label>
      </div>

      <dl className="stats">
        <div className={sim.blocked ? 'bad' : 'good'}><dt>Queries blocked</dt><dd>{sim.blocked}<small> of {sim.queries.length}</small></dd></div>
        <div className={sim.maxWait > 1 ? 'bad' : 'good'}><dt>Longest wait</dt><dd>{formatSeconds(sim.maxWait)}</dd></div>
        <div className={sim.peakQueue > 10 ? 'bad' : 'good'}><dt>Peak queue</dt><dd>{sim.peakQueue}</dd></div>
        <div className={sim.outcome === 'timed out' ? 'warn' : 'good'}>
          <dt>Migration</dt>
          <dd>{sim.outcome === 'timed out' ? 'timed out' : sim.migrationEnd > sim.horizon ? 'still running' : 'finished'}<small> at {formatSeconds(sim.migrationEnd)}</small></dd>
        </div>
      </dl>
      {sim.outcome === 'timed out' && <p className="hint">lock_timeout cancelled the migration instead of letting the queue grow. Retry it when the long query has finished.</p>}

      <div className="transport">
        <button type="button" onClick={play}>{playing ? 'Pause' : 'Replay'}</button>
        <input type="range" aria-label="Time" min={0} max={sim.horizon} step={0.1} value={now} onChange={(e) => { setPlaying(false); setNow(Number(e.target.value)); }} />
        <output>{now.toFixed(1)} s, <b>{queued}</b> waiting</output>
      </div>
      <Timeline sim={sim} now={now} />
    </section>
  );
}
