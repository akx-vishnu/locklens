import type { LockMode } from './locks';

/** What Postgres has to do while it holds the lock, cheapest first. */
export const WORK_KINDS = ['catalog', 'scan', 'index', 'rewrite', 'rows'] as const;
export type Work = (typeof WORK_KINDS)[number];

export type Severity = 'safe' | 'caution' | 'danger';

export interface TableLock {
  table: string;
  mode: LockMode;
}

export interface Note {
  text: string;
  fix?: string;
}

export interface Statement {
  index: number;
  sql: string;
  title: string;
  locks: TableLock[];
  work: Work;
  severity: Severity;
  notes: Note[];
  /** True for CONCURRENTLY forms and VACUUM, which cannot run in a transaction block. */
  noTransaction: boolean;
}

export interface Analysis {
  statements: Statement[];
  tables: string[];
  /** The script opens its own BEGIN block. */
  explicitTransaction: boolean;
  /** lock_timeout set by the script, in seconds. */
  lockTimeout: number | null;
  warnings: Note[];
}
