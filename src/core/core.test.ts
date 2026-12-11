import { describe, expect, it } from 'vitest';
import { analyze, parseDuration, SqlError } from './analyze';
import { estimateSeconds, formatSeconds } from './estimate';
import { blocksReads, blocksWrites, conflicts, LOCK_MODES, strongest } from './locks';
import { toMarkdown } from './report';
import { SAMPLES } from './samples';
import { runScenario, type Settings } from './scenario';
import { decodeShare, encodeShare } from './share';
import { simulate, type SimInput } from './sim';

const first = async (sql: string) => (await analyze(sql)).statements[0]!;

describe('lock modes', () => {
  it('has a symmetric conflict table', () => {
    for (const a of LOCK_MODES) for (const b of LOCK_MODES) expect(conflicts(a, b)).toBe(conflicts(b, a));
  });
  it('knows what blocks reads and writes', () => {
    expect(LOCK_MODES.filter(blocksReads)).toEqual(['ACCESS EXCLUSIVE']);
    expect(LOCK_MODES.filter(blocksWrites)).toEqual(['SHARE', 'SHARE ROW EXCLUSIVE', 'EXCLUSIVE', 'ACCESS EXCLUSIVE']);
  });
  it('keeps the stronger mode', () => {
    expect(strongest('SHARE', 'ROW SHARE')).toBe('SHARE');
    expect(strongest(null, 'SHARE')).toBe('SHARE');
  });
});

describe('statement rules', () => {
  const cases: [string, string, string, string][] = [
    ['ALTER TABLE t ADD COLUMN a text', 'ACCESS EXCLUSIVE', 'catalog', 'caution'],
    ['ALTER TABLE t ADD COLUMN a int DEFAULT 0', 'ACCESS EXCLUSIVE', 'catalog', 'caution'],
    ['ALTER TABLE t ADD COLUMN a timestamptz DEFAULT now()', 'ACCESS EXCLUSIVE', 'catalog', 'caution'],
    ['ALTER TABLE t ADD COLUMN a uuid DEFAULT gen_random_uuid()', 'ACCESS EXCLUSIVE', 'rewrite', 'danger'],
    ['ALTER TABLE t ADD COLUMN a bigserial', 'ACCESS EXCLUSIVE', 'rewrite', 'danger'],
    ['ALTER TABLE t ADD COLUMN a int GENERATED ALWAYS AS (b * 2) STORED', 'ACCESS EXCLUSIVE', 'rewrite', 'danger'],
    ['ALTER TABLE t ALTER COLUMN a TYPE bigint', 'ACCESS EXCLUSIVE', 'rewrite', 'danger'],
    ['ALTER TABLE t ALTER COLUMN a SET NOT NULL', 'ACCESS EXCLUSIVE', 'scan', 'danger'],
    ['ALTER TABLE t ADD CONSTRAINT c CHECK (a > 0)', 'ACCESS EXCLUSIVE', 'scan', 'danger'],
    ['ALTER TABLE t ADD CONSTRAINT c CHECK (a > 0) NOT VALID', 'ACCESS EXCLUSIVE', 'catalog', 'caution'],
    ['ALTER TABLE t ADD CONSTRAINT u UNIQUE (a)', 'ACCESS EXCLUSIVE', 'index', 'danger'],
    ['ALTER TABLE t ADD CONSTRAINT u UNIQUE USING INDEX i', 'ACCESS EXCLUSIVE', 'catalog', 'caution'],
    ['ALTER TABLE t VALIDATE CONSTRAINT c', 'SHARE UPDATE EXCLUSIVE', 'scan', 'safe'],
    ['CREATE INDEX i ON t (a)', 'SHARE', 'index', 'danger'],
    ['CREATE INDEX CONCURRENTLY i ON t (a)', 'SHARE UPDATE EXCLUSIVE', 'index', 'safe'],
    ['DROP TABLE t', 'ACCESS EXCLUSIVE', 'catalog', 'caution'],
    ['TRUNCATE t', 'ACCESS EXCLUSIVE', 'catalog', 'caution'],
    ['ALTER TABLE t RENAME COLUMN a TO b', 'ACCESS EXCLUSIVE', 'catalog', 'caution'],
    ['VACUUM FULL t', 'ACCESS EXCLUSIVE', 'rewrite', 'danger'],
    ['VACUUM t', 'SHARE UPDATE EXCLUSIVE', 'scan', 'safe'],
    ['REFRESH MATERIALIZED VIEW CONCURRENTLY t', 'EXCLUSIVE', 'rewrite', 'danger'],
    ['UPDATE t SET a = 1', 'ROW EXCLUSIVE', 'rows', 'caution'],
    ['CREATE TRIGGER g AFTER INSERT ON t EXECUTE FUNCTION f()', 'SHARE ROW EXCLUSIVE', 'catalog', 'caution'],
  ];
  it.each(cases)('%s', async (sql, mode, work, severity) => {
    const s = await first(sql);
    expect([s.locks[0]?.mode, s.work, s.severity]).toEqual([mode, work, severity]);
  });

  it('locks both sides of a foreign key and suggests NOT VALID', async () => {
    const s = await first('ALTER TABLE orders ADD CONSTRAINT fk FOREIGN KEY (c) REFERENCES public.customers (id)');
    expect(s.locks.map((l) => l.table)).toEqual(['orders', 'public.customers']);
    expect(s.notes[0]!.fix).toContain('NOT VALID');
  });
  it('takes the strongest lock and heaviest work across several commands', async () => {
    const s = await first('ALTER TABLE t VALIDATE CONSTRAINT c, ADD COLUMN a text');
    expect(s.locks).toEqual([{ table: 't', mode: 'ACCESS EXCLUSIVE' }]);
    expect(s.work).toBe('scan');
  });
  it('warns that an unknown function default may rewrite', async () => {
    const s = await first('ALTER TABLE t ADD COLUMN a text DEFAULT make_slug()');
    expect(s.notes[0]!.text).toContain('make_slug');
  });
  it('takes no table lock for a new table, except on referenced ones', async () => {
    expect((await first('CREATE TABLE a (id int)')).locks).toEqual([]);
    expect((await first('CREATE TABLE a (b int REFERENCES t (id))')).locks[0]!.table).toBe('t');
  });
});

describe('script analysis', () => {
  it('reads lock_timeout and drops the missing-timeout warning', async () => {
    const a = await analyze("SET lock_timeout = '2s'; ALTER TABLE t ADD COLUMN a int;");
    expect(a.lockTimeout).toBe(2);
    expect(a.warnings).toEqual([]);
  });
  it('warns about a missing lock_timeout', async () => {
    const a = await analyze('ALTER TABLE t ADD COLUMN a int;');
    expect(a.warnings[0]!.text).toContain('lock_timeout');
  });
  it('flags CONCURRENTLY inside a transaction', async () => {
    const a = await analyze('BEGIN; CREATE INDEX CONCURRENTLY i ON t (a); COMMIT;');
    expect(a.explicitTransaction).toBe(true);
    expect(a.warnings.some((w) => w.text.includes('will fail'))).toBe(true);
  });
  it('keeps statement text right after comments and non-ASCII characters', async () => {
    const a = await analyze("-- café\nUPDATE t SET a = 'ü';\nDROP TABLE x;");
    expect(a.statements.map((s) => s.sql)).toEqual(["UPDATE t SET a = 'ü'", 'DROP TABLE x']);
  });
  it('returns nothing for empty or comment-only input', async () => {
    expect((await analyze('  \n-- nothing yet\n')).statements).toEqual([]);
  });
  it('reports the line of a syntax error', async () => {
    const error = await analyze('SELECT 1;\nALTER TABEL t;').catch((e) => e);
    expect(error).toBeInstanceOf(SqlError);
    expect(error.line).toBe(2);
  });
  it('refuses oversized input', async () => {
    await expect(analyze('x'.repeat(100_001))).rejects.toThrow('100 KB');
  });
  it('analyzes every sample', async () => {
    for (const s of SAMPLES) expect((await analyze(s.sql)).statements.length).toBeGreaterThan(0);
  });
  it.each([['2s', 2], ['500ms', 0.5], ['1min', 60], ['1500', 1.5], ['0', null], ['soon', null]])('parses duration %s', (input, out) => {
    expect(parseDuration(input as string)).toBe(out);
  });
});

const base: SimInput = {
  steps: [{ mode: 'ACCESS EXCLUSIVE', seconds: 0.05 }],
  oneTransaction: false,
  lockTimeout: null,
  readsPerSecond: 4,
  writesPerSecond: 0,
  readSeconds: 0.1,
  writeSeconds: 0.1,
  longQuerySeconds: 0,
  migrationAt: 2,
  horizon: 12,
};

describe('lock queue simulation', () => {
  it('barely blocks anyone when the table is idle', () => {
    expect(simulate(base).maxWait).toBeLessThan(0.1);
  });
  it('queues later reads behind a waiting ACCESS EXCLUSIVE request', () => {
    const r = simulate({ ...base, longQuerySeconds: 8 });
    expect(r.waiting).toEqual([{ from: 2, to: 8 }]);
    expect(r.maxWait).toBeGreaterThan(5);
    expect(r.blocked).toBeGreaterThan(20);
    expect(r.queries.every((q) => q.start >= q.arrive)).toBe(true);
  });
  it('gives up after lock_timeout and frees the queue', () => {
    const r = simulate({ ...base, longQuerySeconds: 8, lockTimeout: 1 });
    expect(r.outcome).toBe('timed out');
    expect(r.migrationEnd).toBe(3);
    expect(r.maxWait).toBeLessThanOrEqual(1);
    expect(r.holding).toEqual([]);
  });
  it('lets reads through a SHARE lock but holds writes', () => {
    const r = simulate({ ...base, steps: [{ mode: 'SHARE', seconds: 3 }], writesPerSecond: 2 });
    const waited = (kind: string) => r.queries.filter((q) => q.kind === kind && q.start - q.arrive > 0.5);
    expect(waited('read')).toHaveLength(0);
    expect(waited('write').length).toBeGreaterThan(3);
  });
  it('holds locks to the end of a transaction', () => {
    const steps = [{ mode: 'ACCESS EXCLUSIVE' as const, seconds: 0.05 }, { mode: null, seconds: 5 }];
    expect(simulate({ ...base, steps }).maxWait).toBeLessThan(0.1);
    expect(simulate({ ...base, steps, oneTransaction: true }).maxWait).toBeGreaterThan(4);
  });
  it('upgrades its own lock ahead of the queue instead of deadlocking', () => {
    const steps = [{ mode: 'SHARE' as const, seconds: 1 }, { mode: 'ACCESS EXCLUSIVE' as const, seconds: 1 }];
    const r = simulate({ ...base, steps, oneTransaction: true, writesPerSecond: 3 });
    expect(r.outcome).toBe('completed');
    expect(r.migrationEnd).toBeLessThan(4.5);
    expect(r.holding.map((h) => h.mode)).toEqual(['SHARE', 'ACCESS EXCLUSIVE']);
  });
});

describe('scenario, estimates and output', () => {
  const settings: Settings = { table: 'orders', rows: 2_000_000, longQuerySeconds: 6, readsPerSecond: 8, writesPerSecond: 4, oneTransaction: false };

  it('shows the careful sample blocking far less than the risky one', async () => {
    const [, risky, safe] = await Promise.all(SAMPLES.map((s) => analyze(s.sql)));
    expect(runScenario(safe!, settings).maxWait).toBeLessThan(runScenario(risky!, settings).maxWait / 3);
  });
  it('estimates and formats durations', () => {
    expect(estimateSeconds('catalog', 1e9)).toBe(0.05);
    expect(estimateSeconds('rewrite', 2_000_000)).toBe(10);
    expect([0.05, 3.2, 600, 7200].map(formatSeconds)).toEqual(['50 ms', '3.2 s', '10 min', '2.0 h']);
  });
  it('round-trips a share link', () => {
    const sql = "UPDATE t SET a = 'é ✓';";
    expect(decodeShare(encodeShare(sql))).toBe(sql);
    expect(decodeShare('#sql=!!!')).toBeNull();
    expect(decodeShare('#other')).toBeNull();
  });
  it('writes a pull request report', async () => {
    const a = await analyze(SAMPLES[1]!.sql);
    const md = toMarkdown(a, runScenario(a, settings), 'orders');
    expect(md).toContain('| Statement | Lock |');
    expect(md).toContain('Suggested changes');
  });
});
