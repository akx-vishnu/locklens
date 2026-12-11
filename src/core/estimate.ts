import type { Work } from './types';

/** Rows per second assumed for each kind of work. Rough on purpose; the UI says so. */
export const ROWS_PER_SECOND: Record<Exclude<Work, 'catalog'>, number> = {
  scan: 2_000_000,
  index: 500_000,
  rewrite: 200_000,
  rows: 50_000,
};

export const CATALOG_SECONDS = 0.05;

export function estimateSeconds(work: Work, rows: number): number {
  if (work === 'catalog') return CATALOG_SECONDS;
  return Math.max(CATALOG_SECONDS, rows / ROWS_PER_SECOND[work]);
}

export function formatSeconds(s: number): string {
  if (s < 1) return `${Math.round(s * 1000)} ms`;
  if (s < 90) return `${s < 10 ? s.toFixed(1) : Math.round(s)} s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  return `${(s / 3600).toFixed(1)} h`;
}
