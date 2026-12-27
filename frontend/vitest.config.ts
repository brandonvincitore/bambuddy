import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';
import { availableParallelism } from 'node:os';

const workers = Number(process.env.BAMBUDDY_VITEST_WORKERS ?? Math.min(4, availableParallelism()));
if (!Number.isSafeInteger(workers) || workers < 1) {
  throw new Error('BAMBUDDY_VITEST_WORKERS must be a positive integer');
}

export default defineConfig({
  // Locale files are plain string tables (no JSX) and some exceed Babel's
  // 500 KB pretty-print limit, which printed a "[BABEL] Note" per file.
  plugins: [react({ exclude: [/\/node_modules\//, /\/i18n\/locales\//] })],
  test: {
    globals: true,
    maxWorkers: workers,
    environment: 'jsdom',
    environmentOptions: {
      jsdom: {
        url: 'http://localhost:3000',
      },
    },
    setupFiles: ['./src/__tests__/setup.ts'],
    testTimeout: 10000,
    // Console output only from failing tests (Docker, test_frontend.sh and
    // plain runs alike); pass --silent=false to see a passing test's logs.
    silent: 'passed-only',
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    exclude: ['node_modules', 'dist'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/*.test.{ts,tsx}',
        'src/**/*.spec.{ts,tsx}',
        'src/__tests__/**',
        'src/main.tsx',
        'src/vite-env.d.ts',
      ],
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
