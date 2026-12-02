import globals from 'globals';
import base from '@budgero/eslint-config/base';
import prettier from '@budgero/eslint-config/prettier';

export default [
  {
    ignores: ['node_modules', 'dist', 'coverage', '*.config.js', '*.config.ts', 'esbuild.mjs'],
  },

  ...base,

  {
    files: ['**/*.ts'],
    languageOptions: {
      ecmaVersion: 2022,
      globals: {
        ...globals.node,
      },
    },
    rules: {
      // Logs go through src/logging.ts (JSON lines, redacted).
      'no-console': 'error',
    },
  },

  {
    // Type-aware rules only on source (the base config disables typed linting for tests).
    files: ['src/**/*.ts'],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // An unhandled promise here is a lost halt, a lost durable write or a silent crash.
      '@typescript-eslint/no-floating-promises': 'error',
    },
  },

  {
    files: ['test/**/*.ts'],
    rules: {
      'no-console': 'off',
    },
  },

  prettier,
];
