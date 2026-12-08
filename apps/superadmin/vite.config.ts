import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// SUPERADMIN_PORT: dev port; its origin must be in the server's PLATFORM_ORIGINS (dev default:
// 5175 and 5275). MEDTABLO_API_ORIGIN: where the dev proxy sends /api.
const PORT = Number(process.env.SUPERADMIN_PORT || 5175);
const API_ORIGIN = process.env.MEDTABLO_API_ORIGIN ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [react()],
  server: { port: PORT, strictPort: true, proxy: { '/api': API_ORIGIN } },
});
