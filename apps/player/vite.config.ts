import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { swPlugin } from './sw-plugin.js';

// API_ORIGIN: where the dev proxy sends /api and /ws (the E2E harness points it at a temporary server).
const API_ORIGIN = process.env.MEDTABLO_API_ORIGIN ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [react(), swPlugin()],
  server: {
    proxy: { '/api': API_ORIGIN, '/ws': { target: API_ORIGIN.replace(/^http/, 'ws'), ws: true } },
  },
});
