import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// ADMIN_BASE: URL prefix the built admin is served under (default "/"; e.g. "/admin/" behind Nginx).
// Asset URLs follow it; API calls stay root-relative (`/api/...`).
const base = process.env.ADMIN_BASE ?? '/';

export default defineConfig({
  base,
  plugins: [react()],
  server: {
    proxy: { '/api': 'http://localhost:3000', '/ws': { target: 'ws://localhost:3000', ws: true } },
  },
});
