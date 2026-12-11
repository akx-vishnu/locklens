import { useEffect, useState } from 'react';
import { analyze, SqlError } from '../core/analyze';
import type { Analysis } from '../core/types';
import { loadParser } from './loadParser';

export interface AnalysisState {
  /** Last good result; kept while the SQL is half typed. */
  analysis: Analysis | null;
  error: { message: string; line: number | null } | null;
}

export function useAnalysis(sql: string): AnalysisState {
  const [state, setState] = useState<AnalysisState>({ analysis: null, error: null });

  useEffect(() => {
    let stale = false;
    const timer = setTimeout(() => {
      loadParser().then(() => analyze(sql)).then(
        (analysis) => !stale && setState({ analysis, error: null }),
        (error: unknown) => {
          if (stale) return;
          const problem = error instanceof SqlError
            ? { message: error.message, line: error.line }
            : { message: 'The SQL parser could not load. Check your connection and reload.', line: null };
          setState((previous) => ({ analysis: previous.analysis, error: problem }));
        },
      );
    }, 200);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [sql]);

  return state;
}
