import { blocksReads, blocksWrites, strongest, type LockMode } from './locks';
import { WORK_KINDS, type Note, type Severity, type TableLock, type Work } from './types';

/** libpg-query nodes are plain JSON objects; we narrow them as we go. */
export type Node = Record<string, any>;

export interface Effect {
  title: string;
  locks: TableLock[];
  work: Work;
  notes: Note[];
  noTransaction: boolean;
}

const effect = (title: string, locks: TableLock[], work: Work = 'catalog', notes: Note[] = [], noTransaction = false): Effect => ({
  title,
  locks,
  work,
  notes,
  noTransaction,
});

export const relName = (rv: Node | undefined): string =>
  rv ? [rv.schemaname, rv.relname].filter(Boolean).join('.') : 'unknown';

const one = (table: string, mode: LockMode): TableLock[] => [{ table, mode }];
const all = (tables: string[], mode: LockMode): TableLock[] => tables.map((table) => ({ table, mode }));
const heavier = (a: Work, b: Work): Work => (WORK_KINDS.indexOf(a) >= WORK_KINDS.indexOf(b) ? a : b);

const VOLATILE = new Set(['random', 'gen_random_uuid', 'uuid_generate_v4', 'uuid_generate_v1', 'uuidv4', 'uuidv7', 'clock_timestamp', 'timeofday', 'nextval']);
const STABLE = new Set(['now', 'transaction_timestamp', 'statement_timestamp', 'current_setting', 'to_timestamp', 'date_trunc', 'timezone', 'lower', 'upper', 'concat', 'jsonb_build_object', 'jsonb_build_array', 'make_interval']);

/** Names of every function called anywhere inside an expression. */
export function functionNames(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach((n) => functionNames(n, out));
  else if (node && typeof node === 'object') {
    const call = (node as Node).FuncCall;
    if (call) out.push(String(call.funcname.at(-1)?.String?.sval ?? '').toLowerCase());
    Object.values(node as Node).forEach((n) => functionNames(n, out));
  }
  return out;
}

const constraintsOf = (columnDef: Node): Node[] => (columnDef.constraints ?? []).map((c: Node) => c.Constraint);

function addColumn(table: string, def: Node): Effect {
  const name: string = def.colname;
  const type = String(def.typeName?.names?.at(-1)?.String?.sval ?? '');
  const constraints = constraintsOf(def);
  const has = (t: string) => constraints.some((c) => c.contype === t);
  const defaultExpr = constraints.find((c) => c.contype === 'CONSTR_DEFAULT')?.raw_expr;
  const calls = functionNames(defaultExpr);
  const volatile = calls.find((f) => VOLATILE.has(f));
  const unknown = calls.find((f) => !VOLATILE.has(f) && !STABLE.has(f));
  const generated = /serial/.test(type) || has('CONSTR_IDENTITY') || has('CONSTR_GENERATED');
  const notes: Note[] = [];
  let work: Work = 'catalog';

  if (generated || volatile) {
    work = 'rewrite';
    notes.push({
      text: volatile
        ? `DEFAULT ${volatile}() is volatile, so every existing row is rewritten under the lock.`
        : 'Serial, identity and stored generated columns rewrite every existing row under the lock.',
      fix: 'Add the column without a default, set the default in a second ALTER, then backfill in small batches.',
    });
  } else if (unknown) {
    notes.push({ text: `If ${unknown}() is volatile, this rewrites the whole table. Check pg_proc.provolatile.` });
  } else if (defaultExpr) {
    notes.push({ text: 'A constant or stable default is stored in the catalog (PostgreSQL 11+), so there is no rewrite.' });
  }
  if (has('CONSTR_NOTNULL') && !defaultExpr && !generated) {
    notes.push({ text: 'NOT NULL without a DEFAULT fails if the table already has rows.', fix: 'Give it a constant DEFAULT, or add it nullable and enforce NOT NULL after a backfill.' });
  }
  if (has('CONSTR_UNIQUE') || has('CONSTR_PRIMARY')) {
    work = heavier(work, 'index');
    notes.push({ text: 'The inline UNIQUE or PRIMARY KEY builds an index while the lock is held.', fix: 'Add the column first, then CREATE UNIQUE INDEX CONCURRENTLY and attach it with ADD CONSTRAINT ... USING INDEX.' });
  }
  const locks = one(table, 'ACCESS EXCLUSIVE');
  const fk = constraints.find((c) => c.contype === 'CONSTR_FOREIGN');
  if (fk) {
    locks.push({ table: relName(fk.pktable), mode: 'SHARE ROW EXCLUSIVE' });
    work = heavier(work, 'scan');
  }
  return effect(`Add column ${name}`, locks, work, notes);
}

function addConstraint(table: string, c: Node): Effect {
  const name: string = c.conname ?? 'constraint';
  const notValid = Boolean(c.skip_validation);
  if (c.contype === 'CONSTR_FOREIGN') {
    const target = relName(c.pktable);
    return effect(
      `Add foreign key ${name}`,
      all([table, target], 'SHARE ROW EXCLUSIVE'),
      notValid ? 'catalog' : 'scan',
      notValid
        ? [{ text: 'NOT VALID skips checking old rows. Run VALIDATE CONSTRAINT in a later transaction.' }]
        : [{ text: `Checks every row while writes to ${table} and ${target} are blocked.`, fix: `Add it with NOT VALID, then run ALTER TABLE ${table} VALIDATE CONSTRAINT ${name} separately.` }],
    );
  }
  if (c.contype === 'CONSTR_CHECK') {
    return effect(
      `Add check ${name}`,
      one(table, 'ACCESS EXCLUSIVE'),
      notValid ? 'catalog' : 'scan',
      notValid
        ? [{ text: 'NOT VALID skips checking old rows. Validate it in a later transaction.' }]
        : [{ text: 'Reads every row while reads and writes are blocked.', fix: `Add it with NOT VALID, then VALIDATE CONSTRAINT ${name} separately.` }],
    );
  }
  if (c.contype === 'CONSTR_UNIQUE' || c.contype === 'CONSTR_PRIMARY') {
    const primary = c.contype === 'CONSTR_PRIMARY';
    const kind = primary ? 'primary key' : 'unique constraint';
    if (c.indexname) {
      return effect(`Add ${kind} using index ${c.indexname}`, one(table, 'ACCESS EXCLUSIVE'), 'catalog', [
        { text: primary ? 'Fast if the columns are already NOT NULL, otherwise Postgres scans the table.' : 'The index already exists, so only the catalog changes.' },
      ]);
    }
    return effect(`Add ${kind} ${name}`, one(table, 'ACCESS EXCLUSIVE'), 'index', [
      { text: 'Builds the index while reads and writes are blocked.', fix: 'CREATE UNIQUE INDEX CONCURRENTLY first, then ADD CONSTRAINT ... USING INDEX.' },
    ]);
  }
  return effect(`Add constraint ${name}`, one(table, 'ACCESS EXCLUSIVE'), 'index', [{ text: 'Builds or checks the constraint while the table is locked.' }]);
}

function alterCommand(table: string, cmd: Node): Effect {
  const sub: string = cmd.subtype;
  const col: string = cmd.name ?? '';
  const ax = (title: string, work: Work = 'catalog', notes: Note[] = []) => effect(title, one(table, 'ACCESS EXCLUSIVE'), work, notes);
  const sue = (title: string, work: Work = 'catalog', notes: Note[] = []) => effect(title, one(table, 'SHARE UPDATE EXCLUSIVE'), work, notes);

  switch (sub) {
    case 'AT_AddColumn':
      return addColumn(table, cmd.def.ColumnDef);
    case 'AT_DropColumn':
      return ax(`Drop column ${col}`, 'catalog', [{ text: 'Quick, but code still selecting this column will fail. Remove it from the app first.' }]);
    case 'AT_AlterColumnType':
      return ax(`Change type of ${col}`, 'rewrite', [
        { text: 'Most type changes rewrite the table and its indexes. A few, such as widening varchar or switching to text, do not.', fix: 'For large tables: add a new column, sync it with a trigger, backfill in batches, then swap.' },
      ]);
    case 'AT_SetNotNull':
      return ax(`Set ${col} NOT NULL`, 'scan', [
        { text: 'Scans the whole table unless a validated CHECK constraint already proves there are no NULLs.', fix: `ADD CONSTRAINT ... CHECK (${col} IS NOT NULL) NOT VALID, VALIDATE it, then SET NOT NULL.` },
      ]);
    case 'AT_DropNotNull':
      return ax(`Drop NOT NULL on ${col}`);
    case 'AT_ColumnDefault':
      return ax(`Change default of ${col}`);
    case 'AT_AddConstraint':
      return addConstraint(table, cmd.def.Constraint);
    case 'AT_ValidateConstraint':
      return sue(`Validate constraint ${col}`, 'scan', [{ text: 'Scans the table while reads and writes carry on.' }]);
    case 'AT_DropConstraint':
      return ax(`Drop constraint ${col}`);
    case 'AT_SetStatistics':
      return sue(`Set statistics for ${col}`);
    case 'AT_SetRelOptions':
    case 'AT_ResetRelOptions':
      return sue('Change storage parameters');
    case 'AT_SetTableSpace':
      return ax('Move to another tablespace', 'rewrite', [{ text: 'Copies the whole table while it is locked.' }]);
    case 'AT_SetLogged':
    case 'AT_SetUnLogged':
      return ax('Change table persistence', 'rewrite', [{ text: 'Rewrites the whole table.' }]);
    case 'AT_AttachPartition': {
      const child = relName(cmd.def.PartitionCmd.name);
      return effect(`Attach partition ${child}`, [{ table, mode: 'SHARE UPDATE EXCLUSIVE' }, { table: child, mode: 'ACCESS EXCLUSIVE' }], 'scan', [
        { text: 'Scans the new partition unless a matching CHECK constraint already exists on it.' },
      ]);
    }
    case 'AT_DetachPartition':
      return cmd.def.PartitionCmd.concurrent
        ? effect('Detach partition concurrently', one(table, 'SHARE UPDATE EXCLUSIVE'), 'catalog', [], true)
        : ax('Detach partition', 'catalog', [{ text: 'Locks the parent table completely.', fix: 'Use DETACH PARTITION ... CONCURRENTLY (PostgreSQL 14+).' }]);
    default:
      if (/Trig/.test(sub)) return effect('Enable or disable trigger', one(table, 'SHARE ROW EXCLUSIVE'));
      return ax(`Alter table (${sub.replace('AT_', '')})`);
  }
}

function merge(table: string, parts: Effect[]): Effect {
  const locks = new Map<string, LockMode>();
  for (const part of parts) for (const l of part.locks) locks.set(l.table, strongest(locks.get(l.table) ?? null, l.mode)!);
  return effect(
    parts.length === 1 ? `${parts[0]!.title} on ${table}` : `${parts.length} changes to ${table}`,
    [...locks].map(([t, mode]) => ({ table: t, mode })),
    parts.reduce<Work>((w, p) => heavier(w, p.work), 'catalog'),
    parts.flatMap((p) => p.notes),
    parts.some((p) => p.noTransaction),
  );
}

const hasOption = (list: Node[] | undefined, name: string): boolean => Boolean(list?.some((o) => o.DefElem?.defname === name));

const dropNames = (objects: Node[]): string[] => objects.map((o) => (o.List?.items ?? []).map((i: Node) => i.String?.sval).join('.'));

function drop(body: Node): Effect {
  const names = dropNames(body.objects ?? []);
  const concurrent = Boolean(body.concurrent);
  if (body.removeType === 'OBJECT_INDEX') {
    // The parent table is not named in the statement, so the index name stands in for it.
    const locks = all(names.map((n) => `table of ${n}`), concurrent ? 'SHARE UPDATE EXCLUSIVE' : 'ACCESS EXCLUSIVE');
    const notes = concurrent ? [] : [{ text: "Takes ACCESS EXCLUSIVE on the index's table.", fix: 'Use DROP INDEX CONCURRENTLY.' }];
    return effect(`Drop index ${names.join(', ')}`, locks, 'catalog', notes, concurrent);
  }
  if (body.removeType === 'OBJECT_TABLE') {
    return effect(`Drop table ${names.join(', ')}`, all(names, 'ACCESS EXCLUSIVE'), 'catalog', [{ text: 'Cannot be undone. Make sure nothing still reads it.' }]);
  }
  return effect('Drop object', []);
}

/** Map one parsed statement to the locks it takes and the work done while holding them. */
export function describe(stmt: Node): Effect {
  const [kind, body] = Object.entries(stmt)[0] as [string, Node];
  switch (kind) {
    case 'AlterTableStmt': {
      const table = relName(body.relation);
      return merge(table, body.cmds.map((c: Node) => alterCommand(table, c.AlterTableCmd)));
    }
    case 'IndexStmt': {
      const table = relName(body.relation);
      const title = `Create index ${body.idxname ? `${body.idxname} ` : ''}on ${table}`;
      return body.concurrent
        ? effect(title, one(table, 'SHARE UPDATE EXCLUSIVE'), 'index', [{ text: 'Reads and writes carry on. If it fails it leaves an INVALID index that you must drop.' }], true)
        : effect(title, one(table, 'SHARE'), 'index', [{ text: 'Writes are blocked for the whole index build.', fix: 'Use CREATE INDEX CONCURRENTLY, outside a transaction.' }]);
    }
    case 'DropStmt':
      return drop(body);
    case 'ReindexStmt': {
      const target = relName(body.relation);
      const table = body.kind === 'REINDEX_OBJECT_TABLE' ? target : `table of ${target}`;
      return hasOption(body.params, 'concurrently')
        ? effect(`Reindex ${target} concurrently`, one(table, 'SHARE UPDATE EXCLUSIVE'), 'index', [], true)
        : effect(`Reindex ${target}`, one(table, 'SHARE'), 'index', [{ text: 'Blocks writes, and reads that would use the index.', fix: 'Use REINDEX ... CONCURRENTLY (PostgreSQL 12+).' }]);
    }
    case 'TruncateStmt': {
      const tables: string[] = body.relations.map((r: Node) => relName(r.RangeVar));
      return effect(`Truncate ${tables.join(', ')}`, all(tables, 'ACCESS EXCLUSIVE'), 'catalog', [{ text: 'Removes every row and blocks all access until commit.' }]);
    }
    case 'RenameStmt': {
      if (!body.relation) return effect('Rename object', []);
      const table = relName(body.relation);
      return effect(`Rename on ${table}`, one(table, 'ACCESS EXCLUSIVE'), 'catalog', [{ text: 'Quick, but the running app still uses the old name.', fix: 'Keep a view or a duplicate column under the old name until every deploy is updated.' }]);
    }
    case 'CreateTrigStmt': {
      const table = relName(body.relation);
      return effect(`Create trigger on ${table}`, one(table, 'SHARE ROW EXCLUSIVE'));
    }
    case 'VacuumStmt': {
      const tables: string[] = (body.rels ?? []).map((r: Node) => relName(r.VacuumRelation.relation));
      const full = hasOption(body.options, 'full');
      const verb = body.is_vacuumcmd ? (full ? 'Vacuum full' : 'Vacuum') : 'Analyze';
      return effect(
        `${verb} ${tables.join(', ')}`.trim(),
        all(tables, full ? 'ACCESS EXCLUSIVE' : 'SHARE UPDATE EXCLUSIVE'),
        full ? 'rewrite' : 'scan',
        full ? [{ text: 'Rewrites the table with everything blocked.', fix: 'Use pg_repack or pg_squeeze instead.' }] : [],
        Boolean(body.is_vacuumcmd),
      );
    }
    case 'ClusterStmt': {
      const table = relName(body.relation);
      return effect(`Cluster ${table}`, one(table, 'ACCESS EXCLUSIVE'), 'rewrite', [{ text: 'Rewrites the table with everything blocked.', fix: 'Use pg_repack instead.' }]);
    }
    case 'RefreshMatViewStmt': {
      const table = relName(body.relation);
      return effect(
        `Refresh ${table}`,
        one(table, body.concurrent ? 'EXCLUSIVE' : 'ACCESS EXCLUSIVE'),
        'rewrite',
        body.concurrent ? [] : [{ text: 'Readers of the view wait for the whole refresh.', fix: 'Use REFRESH MATERIALIZED VIEW CONCURRENTLY.' }],
      );
    }
    case 'UpdateStmt':
    case 'DeleteStmt': {
      const table = relName(body.relation);
      const note = body.whereClause
        ? { text: 'Rows it touches stay locked until commit.' }
        : { text: 'No WHERE clause: every row is locked until commit, and other writers to those rows wait.', fix: 'Backfill in batches of a few thousand rows, committing after each.' };
      return effect(`${kind === 'UpdateStmt' ? 'Update' : 'Delete from'} ${table}`, one(table, 'ROW EXCLUSIVE'), 'rows', [note]);
    }
    case 'InsertStmt': {
      const table = relName(body.relation);
      return effect(`Insert into ${table}`, one(table, 'ROW EXCLUSIVE'));
    }
    case 'SelectStmt':
      return effect('Query', []);
    case 'CreateStmt': {
      const refs: string[] = [];
      for (const el of body.tableElts ?? []) {
        const list = el.ColumnDef ? constraintsOf(el.ColumnDef) : el.Constraint ? [el.Constraint] : [];
        for (const c of list) if (c.contype === 'CONSTR_FOREIGN') refs.push(relName(c.pktable));
      }
      const note = refs.length ? 'The foreign key briefly blocks writes on the referenced table.' : 'A new table blocks nobody.';
      return effect(`Create table ${relName(body.relation)}`, all([...new Set(refs)], 'SHARE ROW EXCLUSIVE'), 'catalog', [{ text: note }]);
    }
    case 'AlterEnumStmt':
      return effect('Add enum value', [], 'catalog', [{ text: 'No table lock. The new value cannot be used until the transaction commits.' }]);
    default:
      return effect(kind.replace(/Stmt$/, '').replace(/([a-z])([A-Z])/g, '$1 $2'), [], 'catalog', [{ text: 'No table lock is modelled for this statement.' }]);
  }
}

export function severityOf(locks: TableLock[], work: Work): Severity {
  if (work === 'rows') return 'caution';
  const modes = locks.map((l) => l.mode);
  if (!modes.some(blocksWrites) && !modes.some(blocksReads)) return 'safe';
  return work === 'catalog' ? 'caution' : 'danger';
}
