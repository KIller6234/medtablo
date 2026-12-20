import js from '@eslint/js';
import tseslint from 'typescript-eslint';

/** Worker-based fflate functions and classes (blob: Workers are blocked by the production CSP). */
const ASYNC_FFLATE = [
  'zip',
  'unzip',
  'deflate',
  'inflate',
  'gzip',
  'gunzip',
  'zlib',
  'unzlib',
  'decompress',
  'compress',
  'AsyncZipDeflate',
  'AsyncUnzipInflate',
  'AsyncDeflate',
  'AsyncInflate',
  'AsyncGzip',
  'AsyncGunzip',
  'AsyncZlib',
  'AsyncUnzlib',
  'AsyncDecompress',
  'AsyncCompress',
];

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/dist-widget/**',
      '**/build/**',
      '**/coverage/**',
      'apps/server/src/generated/**',
      '.data/**',
      'reference/**',
      'apps/android/**',
      'playwright-report/**',
      'test-results/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { rules: { '@typescript-eslint/no-explicit-any': 'error' } },
  {
    // The Worker-based async API of fflate starts blob: Workers, which the production CSP blocks
    // (ADR 0004 section 1). Use the synchronous functions (`unzipSync`, `zipSync`, `Inflate`).
    files: ['apps/admin/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: ['fflate', 'fflate/browser'].map((name) => ({
            name,
            importNames: ASYNC_FFLATE,
            message: 'Worker-based fflate API: use the synchronous one (ADR 0004).',
          })),
        },
      ],
    },
  },
  {
    // The one module that wraps the async names with synchronous versions.
    files: ['apps/admin/src/lib/zip/fflate-sync.ts'],
    rules: { 'no-restricted-imports': 'off' },
  },
  {
    files: ['**/*.mjs', '**/*.js'],
    languageOptions: {
      globals: {
        process: 'readonly',
        console: 'readonly',
        setTimeout: 'readonly',
        setInterval: 'readonly',
        clearTimeout: 'readonly',
        URL: 'readonly',
        fetch: 'readonly',
        AbortSignal: 'readonly',
      },
    },
  },
);
