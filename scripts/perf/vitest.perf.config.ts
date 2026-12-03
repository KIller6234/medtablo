import { defineConfig, mergeConfig } from 'vitest/config';
import base from '../../vitest.config.js';

// Benchmarks only (never part of `npm run check`): npx vitest run --config scripts/perf/vitest.perf.config.ts
export default mergeConfig(
  base,
  defineConfig({ test: { include: ['scripts/perf/**/*.perf.{ts,tsx}'], testTimeout: 300_000 } }),
);
