/** PostgreSQL table-level lock modes, weakest first (docs: "Explicit Locking"). */
export const LOCK_MODES = [
  'ACCESS SHARE',
  'ROW SHARE',
  'ROW EXCLUSIVE',
  'SHARE UPDATE EXCLUSIVE',
  'SHARE',
  'SHARE ROW EXCLUSIVE',
  'EXCLUSIVE',
  'ACCESS EXCLUSIVE',
] as const;

export type LockMode = (typeof LOCK_MODES)[number];

/** Conflict table, as indexes into LOCK_MODES. */
const CONFLICTS: readonly (readonly number[])[] = [
  [7],
  [6, 7],
  [4, 5, 6, 7],
  [3, 4, 5, 6, 7],
  [2, 3, 5, 6, 7],
  [2, 3, 4, 5, 6, 7],
  [1, 2, 3, 4, 5, 6, 7],
  [0, 1, 2, 3, 4, 5, 6, 7],
];

export const rank = (mode: LockMode): number => LOCK_MODES.indexOf(mode);

export const conflicts = (a: LockMode, b: LockMode): boolean => CONFLICTS[rank(a)]!.includes(rank(b));

export const strongest = (a: LockMode | null, b: LockMode | null): LockMode | null => {
  if (!a) return b;
  if (!b) return a;
  return rank(a) >= rank(b) ? a : b;
};

/** A plain SELECT takes ACCESS SHARE. */
export const blocksReads = (mode: LockMode): boolean => conflicts(mode, 'ACCESS SHARE');
/** INSERT, UPDATE and DELETE take ROW EXCLUSIVE. */
export const blocksWrites = (mode: LockMode): boolean => conflicts(mode, 'ROW EXCLUSIVE');
