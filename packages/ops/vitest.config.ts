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
    },
  },
});
