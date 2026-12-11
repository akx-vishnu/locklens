# LockLens devlog

## 2026-12-11
**Built:** a browser tool that parses a PostgreSQL migration with libpg_query (WASM), reports the lock and work per statement, suggests safer forms, and simulates the lock queue.

**Why this idea:** schema migrations that stall production are a common, expensive and widely misunderstood problem. Linters exist (squawk, pgfence, strong_migrations) but they print warnings. None found in research shows the queue of blocked queries, which is the part people do not picture. It also adds a database project to a portfolio that was mostly AI developer tools.

**Idea scores (out of 5: demand, gap, one-run feasibility, reach, portfolio value):**
| Idea | D | G | F | R | P | Total |
|---|---|---|---|---|---|---|
| LockLens (migration lock queue) | 5 | 4 | 5 | 4 | 5 | 23 |
| Agent claim auditor | 4 | 1 | 5 | 4 | 3 | 17 |
| Agent permission rule tester | 4 | 4 | 2 | 3 | 4 | 17 |
| Agent trace viewer | 4 | 2 | 4 | 3 | 3 | 16 |

**Hard bug:** the production build had no `.wasm` file in it, because libpg-query locates its binary at run time and the bundler never sees it. Passing the bytes by hand still left the library's own start-up fetch returning 404 on the live site. Fix: a small Vite plugin emits the binary beside the script under the exact name the library asks for.

**Not tested:** no local browser preview (the dev server was not approved in this run). UI behaviour is covered by Testing Library tests, and the live deployment was checked in the browser.

**lesson:** check the build output for runtime-loaded assets; a green build does not mean they shipped.

**Tests:** 60.

**Screenshots:** marketing\slide-*.png, docs\*.png
