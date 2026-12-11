import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

// The parser fetches `libpg-query.wasm` from beside its own script, so the
// build has to emit it there under that exact name.
const parserWasm = (): Plugin => ({
  name: 'parser-wasm',
  apply: 'build',
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'assets/libpg-query.wasm',
      source: readFileSync('node_modules/libpg-query/wasm/libpg-query.wasm'),
    });
  },
});

export default defineConfig({ plugins: [react(), parserWasm()], optimizeDeps: { exclude: ['libpg-query'] }, server: { port: 5199 } });
