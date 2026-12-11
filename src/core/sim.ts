import { conflicts, strongest, type LockMode } from './locks';

/**
 * A deterministic model of one table's lock queue. A request is granted when it
 * conflicts with no lock that is held and no request waiting ahead of it, which
 * is why one waiting ALTER TABLE stalls every query that arrives after it.
 */
export interface Step {
  /** Lock this step needs on the simulated table, or null if it works elsewhere. */
  mode: LockMode | null;
  seconds: number;
}

export interface SimInput {
  steps: Step[];
  /** Locks are kept until the last step finishes. */
  oneTransaction: boolean;
  lockTimeout: number | null;
  readsPerSecond: number;
  writesPerSecond: number;
  readSeconds: number;
  writeSeconds: number;
  /** Length of a query already running at t = 0 (0 for none). */
  longQuerySeconds: number;
  migrationAt: number;
  /** New traffic stops arriving after this. */
  horizon: number;
}

export type Kind = 'read' | 'write' | 'long';

export interface Query {
  kind: Kind;
  arrive: number;
  start: number;
  end: number;
}

export interface Interval {
  from: number;
  to: number;
}

export interface SimResult {
  queries: Query[];
  /** Times the migration spent waiting for, then holding, its lock. */
  waiting: Interval[];
  holding: (Interval & { mode: LockMode })[];
  outcome: 'completed' | 'timed out';
  migrationEnd: number;
  blocked: number;
  maxWait: number;
  /** Most queries stuck in the queue at one moment. */
  peakQueue: number;
}

interface Request {
  mode: LockMode;
  /** null marks the migration's own request. */
  query: Query | null;
  duration: number;
  since: number;
}

/** Waits shorter than this are ordinary scheduling, not blocking. */
const BLOCKED_AFTER = 0.02;
const modeOf: Record<Kind, LockMode> = { read: 'ACCESS SHARE', write: 'ROW EXCLUSIVE', long: 'ACCESS SHARE' };

function arrivals(input: SimInput): Query[] {
  const out: Query[] = [];
  const add = (kind: Kind, perSecond: number, offset: number) => {
    if (perSecond <= 0) return;
    for (let i = 0; ; i++) {
      const at = (i + offset) / perSecond;
      if (at >= input.horizon) break;
      out.push({ kind, arrive: at, start: -1, end: -1 });
    }
  };
  if (input.longQuerySeconds > 0) out.push({ kind: 'long', arrive: 0, start: -1, end: -1 });
  add('read', input.readsPerSecond, 0.25);
  add('write', input.writesPerSecond, 0.75);
  return out.sort((a, b) => a.arrive - b.arrive);
}

export function simulate(input: SimInput): SimResult {
  const queries = arrivals(input);
  const queue: Request[] = [];
  const waiting: Interval[] = [];
  const holding: SimResult['holding'] = [];
  let running: { mode: LockMode; end: number }[] = [];
  let next = 0;
  let step = 0;
  let held: LockMode | null = null;
  let holdingSince = 0;
  let stepEnds = Infinity;
  let wanting: Request | null = null;
  let started = false;
  let done = false;
  let outcome: SimResult['outcome'] = 'completed';
  let migrationEnd = input.migrationAt;
  let peakQueue = 0;

  const closeHolding = (at: number) => {
    if (held && at > holdingSince) holding.push({ from: holdingSince, to: at, mode: held });
  };
  const release = (at: number) => {
    closeHolding(at);
    held = null;
  };
  const finish = (at: number) => {
    release(at);
    done = true;
    migrationEnd = at;
  };

  /** Move the migration on until it has to wait or work. */
  const advance = (at: number) => {
    const current = input.steps[step];
    if (!current) return finish(at);
    const need = current.mode;
    if (need && strongest(held, need) !== held) {
      wanting = { mode: need, query: null, duration: current.seconds, since: at };
      // A lock upgrade goes ahead of waiters that are blocked by what we already hold.
      if (held) queue.unshift(wanting);
      else queue.push(wanting);
    } else stepEnds = at + current.seconds;
  };

  const grant = (at: number) => {
    const ahead: LockMode[] = [];
    for (let i = 0; i < queue.length; i++) {
      const request = queue[i]!;
      const blocked =
        running.some((r) => conflicts(r.mode, request.mode)) ||
        (held !== null && request.query !== null && conflicts(held, request.mode)) ||
        ahead.some((mode) => conflicts(mode, request.mode));
      if (blocked) {
        ahead.push(request.mode);
        continue;
      }
      queue.splice(i--, 1);
      if (request.query) {
        request.query.start = at;
        request.query.end = at + request.duration;
        running.push({ mode: request.mode, end: request.query.end });
      } else {
        if (at > request.since) waiting.push({ from: request.since, to: at });
        closeHolding(at);
        held = strongest(held, request.mode);
        holdingSince = at;
        stepEnds = at + request.duration;
        wanting = null;
      }
    }
  };

  for (;;) {
    const pending = wanting as Request | null;
    const now = Math.min(
      next < queries.length ? queries[next]!.arrive : Infinity,
      ...running.map((r) => r.end),
      stepEnds,
      started ? Infinity : input.migrationAt,
      pending && input.lockTimeout !== null ? pending.since + input.lockTimeout : Infinity,
    );
    if (!Number.isFinite(now)) break;

    running = running.filter((r) => r.end > now);
    if (stepEnds <= now) {
      stepEnds = Infinity;
      step++;
      if (!input.oneTransaction) release(now);
      advance(now);
    }
    // Serve the existing line before new arrivals join it.
    grant(now);
    while (next < queries.length && queries[next]!.arrive <= now) {
      const query = queries[next++]!;
      const duration = query.kind === 'long' ? input.longQuerySeconds : query.kind === 'read' ? input.readSeconds : input.writeSeconds;
      queue.push({ mode: modeOf[query.kind], query, duration, since: now });
    }
    if (!started && input.migrationAt <= now) {
      started = true;
      advance(now);
    }
    grant(now);

    const stuck = wanting as Request | null;
    if (stuck && input.lockTimeout !== null && now >= stuck.since + input.lockTimeout) {
      queue.splice(queue.indexOf(stuck), 1);
      waiting.push({ from: stuck.since, to: now });
      wanting = null;
      stepEnds = Infinity;
      outcome = 'timed out';
      finish(now);
      grant(now);
    }
    if (started && !done) migrationEnd = now;
    peakQueue = Math.max(peakQueue, queue.filter((r) => r.query).length);
  }

  const waits = queries.map((q) => q.start - q.arrive);
  return {
    queries,
    waiting,
    holding,
    outcome,
    migrationEnd,
    blocked: waits.filter((w) => w > BLOCKED_AFTER).length,
    maxWait: Math.max(0, ...waits),
    peakQueue,
  };
}
