import { estimateSeconds } from './estimate';
import { strongest, type LockMode } from './locks';
import { simulate, type SimResult, type Step } from './sim';
import type { Analysis } from './types';

export interface Settings {
  table: string;
  rows: number;
  longQuerySeconds: number;
  readsPerSecond: number;
  writesPerSecond: number;
  /** The migration tool wraps the whole script in a transaction. */
  oneTransaction: boolean;
}

export type Scenario = SimResult & { horizon: number };

export const MIGRATION_AT = 2;
const MAX_HORIZON = 90;

export function stepsFor(analysis: Analysis, table: string, rows: number): Step[] {
  return analysis.statements.map((s) => ({
    mode: s.locks.filter((l) => l.table === table).reduce<LockMode | null>((m, l) => strongest(m, l.mode), null),
    // A concurrent index build scans the table twice.
    seconds: estimateSeconds(s.work, rows) * (s.noTransaction && s.work === 'index' ? 2 : 1),
  }));
}

export function runScenario(analysis: Analysis, settings: Settings): Scenario {
  const steps = stepsFor(analysis, settings.table, settings.rows);
  const work = steps.reduce((sum, s) => sum + s.seconds, 0);
  const horizon = Math.ceil(Math.min(MAX_HORIZON, Math.max(14, MIGRATION_AT + settings.longQuerySeconds + work + 4)));
  const result = simulate({
    steps,
    oneTransaction: settings.oneTransaction || analysis.explicitTransaction,
    lockTimeout: analysis.lockTimeout,
    readsPerSecond: settings.readsPerSecond,
    writesPerSecond: settings.writesPerSecond,
    readSeconds: 0.15,
    writeSeconds: 0.2,
    longQuerySeconds: settings.longQuerySeconds,
    migrationAt: MIGRATION_AT,
    horizon,
  });
  return { ...result, horizon };
}
