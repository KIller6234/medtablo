import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// SUPERADMIN_BASE: URL prefix the superadmin is served under (default "/admin/", ADR 0027; the dev
// server too). Asset URLs follow it; API calls stay root-relative (`/api/platform/...`).
// SUPERADMIN_PORT: dev port; its origin must be in the server's PLATFORM_ORIGINS (dev default:
// 5175 and 5275). MEDTABLO_API_ORIGIN: where the dev proxy sends /api.
const base = process.env.SUPERADMIN_BASE ?? '/admin/';
const PORT = Number(process.env.SUPERADMIN_PORT || 5175);
const API_ORIGIN = process.env.MEDTABLO_API_ORIGIN ?? 'http://localhost:3000';

// `fflate` (used by write-excel-file) is replaced by the synchronous drop-in of the cabinet: its async
// zip would start blob: Web Workers, which the production CSP blocks (ADR 0004 section 1, ADR 0049).
const FFLATE_SYNC = fileURLToPath(new URL('../admin/src/lib/zip/fflate-sync.ts', import.meta.url));

export default defineConfig({
  base,
  plugins: [react()],
  resolve: { alias: [{ find: /^fflate$/, replacement: FFLATE_SYNC }] },
  server: {
    port: PORT,
    strictPort: true,
    proxy: { '/api': API_ORIGIN },
  },
});
