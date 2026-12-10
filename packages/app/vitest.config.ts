import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react({ babel: { plugins: ['@lingui/babel-plugin-lingui-macro'] } })],
  test: {
    globals: true,
    environment: 'jsdom',
    css: true,
    setupFiles: ['./vitest.setup.ts', './vitest.i18n-setup.tsx'],
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/cypress/**',
      '**/.{idea,git,cache,output,temp}/**',
      '**/{karma,rollup,webpack,vite,vitest,jest,ava,babel,nyc,cypress,tsup,build}.config.*',
      '**/tests/e2e/**',
      '**/*.e2e.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}',
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      exclude: [
        'node_modules/',
        'src/test/',
        '**/*.d.ts',
        '**/*.config.*',
        '**/dist/',
        '**/build/',
        '**/coverage/',
        '**/public/',
        '**/vite-env.d.ts',
        '**/main.tsx',
        '**/App.tsx',
        '**/index.html',
      ],
      // Just under the measured app-wide coverage (2026-12-09: statements
      // 71.99, branches 66.37, functions 69.25, lines 73.46). CI checks them on
      // the merged report of both test shards; raise them as coverage grows.
      thresholds: {
        statements: 71,
        branches: 66,
        functions: 69,
        lines: 73,
      },
    },
  },
  resolve: {
    alias: {
      // FSD layer aliases (feature-sliced.design). More specific
      // '@layer' entries must precede the catch-all '@'.
      '@budgero/ops/runtime': path.resolve(__dirname, '../ops/src/runtime.ts'),
      '@budgero/ops/shared': path.resolve(__dirname, '../ops/src/op-code-registry/shared.ts'),
      '@budgero/ops/legacy-format': path.resolve(__dirname, '../ops/src/legacy-format.ts'),
      '@budgero/ops': path.resolve(__dirname, '../ops/src/index.ts'),
      '@app': path.resolve(__dirname, './src/app'),
      '@pages': path.resolve(__dirname, './src/pages'),
      '@widgets': path.resolve(__dirname, './src/widgets'),
      '@features': path.resolve(__dirname, './src/features'),
      '@entities': path.resolve(__dirname, './src/entities'),
      '@shared': path.resolve(__dirname, './src/shared'),
      '@': path.resolve(__dirname, './src'),
      '@budgero/core/browser': path.resolve(__dirname, '../core/src/browser.ts'),
      '@budgero/core': path.resolve(__dirname, '../core'),
    },
  },
});
