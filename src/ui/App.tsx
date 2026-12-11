import { useEffect, useState } from 'react';
import { toMarkdown } from '../core/report';
import { SAMPLES } from '../core/samples';
import { runScenario, type Settings } from '../core/scenario';
import { decodeShare, encodeShare } from '../core/share';
import { Simulator } from './Simulator';
import { useAnalysis } from './useAnalysis';
import { Verdicts } from './Verdicts';

const REPO = 'https://github.com/akx-vishnu/locklens';

export function App() {
  const [sql, setSql] = useState(() => decodeShare(window.location.hash) ?? SAMPLES[0]!.sql);
  const [settings, setSettings] = useState<Settings>({
    table: 'orders',
    rows: 2_000_000,
    longQuerySeconds: 8,
    readsPerSecond: 12,
    writesPerSecond: 4,
    oneTransaction: false,
  });
  const [flash, setFlash] = useState('');
  const { analysis, error } = useAnalysis(sql);

  // Keep the simulated table valid when the script changes.
  const table = analysis?.tables.includes(settings.table) ? settings.table : (analysis?.tables[0] ?? settings.table);
  const effective = table === settings.table ? settings : { ...settings, table };

  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(''), 2500);
    return () => clearTimeout(timer);
  }, [flash]);

  const copy = async (text: string, done: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setFlash(done);
    } catch {
      setFlash('Copy was blocked by the browser.');
    }
  };
  const share = () => {
    const hash = encodeShare(sql);
    window.history.replaceState(null, '', hash);
    void copy(window.location.href, 'Link copied. The SQL is inside the link.');
  };
  const report = () => {
    if (!analysis) return;
    const sim = analysis.tables.length ? runScenario(analysis, effective) : null;
    void copy(toMarkdown(analysis, sim, effective.table), 'Report copied as Markdown.');
  };

  return (
    <>
      <header className="masthead">
        <div className="brand">
          <img src="/favicon.svg" alt="" width="36" height="36" />
          <h1>LockLens</h1>
        </div>
        <p>See what a PostgreSQL migration will block before your users do. Parsed by the real Postgres parser, entirely in your browser.</p>
        <a href={REPO}>Source on GitHub</a>
      </header>
      <main>
        <section className="workbench">
          <div className="editor">
            <div className="samples" role="group" aria-label="Examples">
              {SAMPLES.map((s) => (
                <button type="button" key={s.id} aria-pressed={sql === s.sql} onClick={() => setSql(s.sql)}>{s.name}</button>
              ))}
            </div>
            <label htmlFor="sql" className="sr-only">Migration SQL</label>
            <textarea id="sql" spellCheck={false} value={sql} onChange={(e) => setSql(e.target.value)} placeholder="ALTER TABLE ..." aria-invalid={Boolean(error)} />
            {error && (
              <p className="error" role="alert">
                {error.line ? `Line ${error.line}: ` : ''}{error.message}
              </p>
            )}
            <div className="actions">
              <button type="button" onClick={report} disabled={!analysis?.statements.length || Boolean(error)}>Copy PR report</button>
              <button type="button" onClick={share} disabled={!sql.trim()}>Share link</button>
              <button type="button" onClick={() => setSql('')}>Clear</button>
              <span role="status">{flash}</span>
            </div>
          </div>
          <div className="results" aria-live="polite">
            {!analysis && !error && <p className="empty">Loading the Postgres parser...</p>}
            {analysis && <Verdicts analysis={analysis} rows={settings.rows} />}
          </div>
        </section>
        {analysis && analysis.tables.length > 0 && (
          <Simulator analysis={analysis} settings={effective} onChange={(next) => setSettings({ ...effective, ...next })} />
        )}
      </main>
      <footer>
        <p>
          Lock modes follow the PostgreSQL documentation for versions 12 and later. Durations are rough assumptions and the queue is a model of one table, not a measurement of your database.
        </p>
        <p>Built by <a href="https://akshajvnair-dev.vercel.app">Akshaj V Nair</a></p>
      </footer>
    </>
  );
}
