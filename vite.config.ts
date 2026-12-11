import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The parser loads its .wasm relative to its own module, so keep it out of dep pre-bundling.
export default defineConfig({ plugins: [react()], optimizeDeps: { exclude: ['libpg-query'] }, server: { port: 5199 } });
