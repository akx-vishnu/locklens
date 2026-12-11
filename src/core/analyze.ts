import { loadModule, parse } from 'libpg-query';
import { blocksWrites } from './locks';
import { describe, severityOf, type Node } from './rules';
import type { Analysis, Note, Statement } from './types';

export class SqlError extends Error {
  constructor(
    message: string,
    /** 1-based line of the syntax error, when known. */
    readonly line: number | null,
  ) {
    super(message);
    this.name = 'SqlError';
  }
}

export const MAX_SQL_BYTES = 100_000;

/** "2s", "500ms", "1min" or a bare number of milliseconds, as seconds. */
export function parseDuration(value: string): number | null {
  const match = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|min|h)?\s*$/.exec(value);
  if (!match) return null;
  const scale = { ms: 0.001, s: 1, min: 60, h: 3600 }[(match[2] ?? 'ms') as 'ms' | 's' | 'min' | 'h'];
  const seconds = Number(match[1]) * scale;
  return seconds > 0 ? seconds : null;
}

const lineAt = (sql: string, offset: number): number => sql.slice(0, offset).split('\n').length;

/** Drop leading blank lines and comments that the parser attributes to a statement. */
const trimSql = (text: string): string => text.replace(/^(\s+|--[^\n]*(\n|$)|\/\*[\s\S]*?\*\/)+/, '').trim();

export async function analyze(sql: string): Promise<Analysis> {
  const bytes = new TextEncoder().encode(sql);
  if (bytes.length > MAX_SQL_BYTES) throw new SqlError('That is over 100 KB. Paste one migration at a time.', null);
  const result: Analysis = { statements: [], tables: [], explicitTransaction: false, lockTimeout: null, warnings: [] };
  if (!trimSql(sql)) return result;

  await loadModule();
  let parsed: { stmts?: Node[] };
  try {
    parsed = (await parse(sql)) as { stmts?: Node[] };
  } catch (error) {
    const position = (error as Node).sqlDetails?.cursorPosition;
    throw new SqlError((error as Error).message, typeof position === 'number' ? lineAt(sql, position) : null);
  }

  const decoder = new TextDecoder();
  let inBlock = false;
  let concurrentInBlock = false;
  for (const raw of parsed.stmts ?? []) {
    // Locations are byte offsets, so slice the encoded script.
    const start: number = raw.stmt_location ?? 0;
    const end: number = raw.stmt_len ? start + raw.stmt_len : bytes.length;
    const stmt: Node = raw.stmt;

    const tx = stmt.TransactionStmt;
    if (tx) {
      if (tx.kind === 'TRANS_STMT_BEGIN' || tx.kind === 'TRANS_STMT_START') {
        inBlock = true;
        result.explicitTransaction = true;
      } else if (tx.kind === 'TRANS_STMT_COMMIT' || tx.kind === 'TRANS_STMT_ROLLBACK') inBlock = false;
      continue;
    }
    const set = stmt.VariableSetStmt;
    if (set) {
      if (set.name === 'lock_timeout') {
        const value = set.args?.[0]?.A_Const;
        result.lockTimeout = parseDuration(String(value?.sval?.sval ?? value?.ival?.ival ?? ''));
      }
      continue;
    }

    const effect = describe(stmt);
    if (inBlock && effect.noTransaction) concurrentInBlock = true;
    const statement: Statement = {
      index: result.statements.length,
      sql: trimSql(decoder.decode(bytes.slice(start, end))),
      ...effect,
      severity: severityOf(effect.locks, effect.work),
    };
    result.statements.push(statement);
  }

  result.tables = [...new Set(result.statements.flatMap((s) => s.locks.map((l) => l.table)))];
  result.warnings = warningsFor(result, concurrentInBlock);
  return result;
}

function warningsFor(a: Analysis, concurrentInBlock: boolean): Note[] {
  const warnings: Note[] = [];
  const blocking = a.statements.filter((s) => s.locks.some((l) => blocksWrites(l.mode)));
  if (blocking.length > 0 && a.lockTimeout === null) {
    warnings.push({
      text: 'No lock_timeout. If a long query holds the table, this migration waits in line and every query behind it waits too.',
      fix: "SET lock_timeout = '2s'; at the top, and retry on failure.",
    });
  }
  if (concurrentInBlock) {
    warnings.push({ text: 'CONCURRENTLY and VACUUM cannot run inside a transaction block, so this script will fail.', fix: 'Move them outside BEGIN ... COMMIT.' });
  }
  if (a.explicitTransaction && blocking.length > 1) {
    warnings.push({ text: `${blocking.length} blocking statements share one transaction, so each lock is held until COMMIT.`, fix: 'Split them into separate migrations.' });
  }
  return warnings;
}
