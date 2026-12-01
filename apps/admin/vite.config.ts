import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// ADMIN_BASE: URL prefix the built admin is served under (default "/"; e.g. "/admin/" behind Nginx).
// Asset URLs follow it; API calls stay root-relative (`/api/...`).
const base = process.env.ADMIN_BASE ?? '/';

// `fflate` (used by the Excel libraries) is replaced by a synchronous, limit-checked drop-in: its
// async unzip/zip would start blob: Web Workers, which the production CSP blocks (ADR 0004 §1).
const FFLATE_SYNC = fileURLToPath(
  new URL('./src/features/schedule/excel/fflate-sync.ts', import.meta.url),
);

export default defineConfig({
  base,
  plugins: [react()],
  resolve: { alias: [{ find: /^fflate$/, replacement: FFLATE_SYNC }] },
  server: {
    proxy: { '/api': 'http://localhost:3000', '/ws': { target: 'ws://localhost:3000', ws: true } },
  },
});
