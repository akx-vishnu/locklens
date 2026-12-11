import { formatSeconds } from './estimate';
import type { Analysis } from './types';
import type { SimResult } from './sim';

const cell = (s: string) => s.replace(/\|/g, '\\|');

/** A Markdown summary to paste into a pull request. */
export function toMarkdown(analysis: Analysis, sim: SimResult | null, table: string): string {
  const lines = ['## LockLens report', '', '| Statement | Lock | Work under lock | Verdict |', '|---|---|---|---|'];
  for (const s of analysis.statements) {
    const locks = s.locks.map((l) => `${l.mode} on ${l.table}`).join(', ') || 'none';
    lines.push(`| ${cell(s.title)} | ${cell(locks)} | ${s.work} | ${s.severity} |`);
  }
  const notes = [...analysis.warnings, ...analysis.statements.flatMap((s) => s.notes)].filter((n) => n.fix);
  if (notes.length) lines.push('', '### Suggested changes', ...notes.map((n) => `- ${n.text} **Fix:** ${n.fix}`));
  if (sim) {
    lines.push('', `Simulated on \`${table}\`: ${sim.blocked} queries blocked, longest wait ${formatSeconds(sim.maxWait)}, migration ${sim.outcome}. This is a model, not a measurement.`);
  }
  return lines.join('\n') + '\n';
}
