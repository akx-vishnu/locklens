import { loadModule } from 'libpg-query';
// Imported by URL so the bundler ships the parser binary as a hashed asset.
import wasmUrl from '../../node_modules/libpg-query/wasm/libpg-query.wasm?url';

let loading: Promise<void> | null = null;

export function loadParser(): Promise<void> {
  loading ??= fetch(wasmUrl)
    .then((response) => {
      if (!response.ok) throw new Error(`Parser download failed: ${response.status}`);
      return response.arrayBuffer();
    })
    .then((wasm) => loadModule({ wasm }))
    .catch((error: unknown) => {
      loading = null;
      throw error;
    });
  return loading;
}
