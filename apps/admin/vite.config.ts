import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// ADMIN_BASE: URL prefix the cabinet is served under (default "/organization/", ADR 0027; the dev server too).
// Asset URLs follow it; API calls stay root-relative (`/api/...`).
const base = process.env.ADMIN_BASE ?? '/organization/';

// `fflate` (used by the Excel libraries) is replaced by a synchronous, limit-checked drop-in: its
// async unzip/zip would start blob: Web Workers, which the production CSP blocks (ADR 0004 §1).
const FFLATE_SYNC = fileURLToPath(new URL('./src/lib/zip/fflate-sync.ts', import.meta.url));

// API_ORIGIN: where the dev proxy sends /api and /ws (the E2E harness points it at a temporary server).
const API_ORIGIN = process.env.MEDTABLO_API_ORIGIN ?? 'http://localhost:3000';

export default defineConfig({
  base,
  plugins: [react()],
  resolve: { alias: [{ find: /^fflate$/, replacement: FFLATE_SYNC }] },
  server: {
    proxy: { '/api': API_ORIGIN, '/ws': { target: API_ORIGIN.replace(/^http/, 'ws'), ws: true } },
  },
});
