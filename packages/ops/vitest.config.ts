import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

// The macro plugin needs a Lingui config; ops strings are extracted into the app catalogs.
process.env.LINGUI_CONFIG ??= path.resolve(__dirname, '../app/lingui.config.ts');

export default defineConfig({
  plugins: [react({ babel: { plugins: ['@lingui/babel-plugin-lingui-macro'] } })],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.ts'],
  },
  resolve: {
    alias: {
      '@budgero/core/browser': path.resolve(__dirname, '../core/src/browser.ts'),
      '@budgero/core': path.resolve(__dirname, '../core'),
      '@budgero/ops/runtime': path.resolve(__dirname, './src/runtime.ts'),
      '@budgero/ops/shared': path.resolve(__dirname, './src/op-code-registry/shared.ts'),
      '@budgero/ops/legacy-format': path.resolve(__dirname, './src/legacy-format.ts'),
      '@budgero/ops': path.resolve(__dirname, './src/index.ts'),
    },
  },
});
