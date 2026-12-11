# LockLens

[![CI](https://github.com/akx-vishnu/locklens/actions/workflows/ci.yml/badge.svg)](https://github.com/akx-vishnu/locklens/actions/workflows/ci.yml)

See what a PostgreSQL migration will block before your users do.

**Live: https://locklens.vercel.app**

![LockLens showing a migration, its verdict and the lock queue](docs/overview.png)

A one-line `ALTER TABLE ... ADD COLUMN` takes milliseconds. It still needs an `ACCESS EXCLUSIVE` lock, and while it waits behind one slow report query, every read and write that arrives after it waits too. LockLens shows that queue.

## Features

- Paste a migration and get, per statement, the lock mode, the table, what it blocks and the work done under the lock (catalog change, scan, index build, rewrite).
- Safer rewrites: `CONCURRENTLY`, `NOT VALID` then `VALIDATE`, batched backfills, `lock_timeout`.
- A lock-queue simulator with adjustable table size, traffic and long-running query, with replay.
- Parsed by the real PostgreSQL parser (libpg_query compiled to WebAssembly), not by regular expressions.
- Copy a Markdown report into a pull request, or share a link that carries the SQL in the URL fragment.
- No server, no sign-up. Your SQL never leaves the browser.

![The lock queue after a risky release](docs/queue.png)

## Architecture

```mermaid
flowchart LR
  SQL[Migration SQL] --> P[libpg_query WASM]
  P --> R[rules.ts: statement to locks and work]
  R --> A[analyze.ts: warnings, lock_timeout, transactions]
  A --> V[Verdict cards and PR report]
  A --> S[scenario.ts: durations]
  T[Traffic and table settings] --> S
  S --> Q[sim.ts: lock queue]
  Q --> TL[Timeline]
```

Everything under `src/core` is plain TypeScript with no UI dependencies. The simulator grants a request only when it conflicts with no held lock and no request waiting ahead of it, which is the rule that causes the pile-up.

## Tech stack

React, TypeScript (strict), Vite, libpg-query (WASM), Vitest, Testing Library, oxlint, GitHub Actions, Vercel.

## Run locally

```bash
git clone https://github.com/akx-vishnu/locklens.git
cd locklens
npm install
npm run dev      # http://localhost:5199
npm test
npm run lint && npm run typecheck && npm run build
```

No environment variables are needed.

## Limits

- Lock modes follow the PostgreSQL documentation for version 12 and later.
- It sees only the SQL: it cannot know existing column types, constraints or partitions, so a few cases are marked "check this".
- Durations are rough assumptions per row, not measurements.
- The simulator models one table at a time and does not model deadlocks or row-level lock waits.

## License

MIT. Built by [Akshaj V Nair](https://akshajvnair-dev.vercel.app).
