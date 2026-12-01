import globals from 'globals';
import base from '@budgero/eslint-config/base';
import prettier from '@budgero/eslint-config/prettier';

export default [
  {
    ignores: ['node_modules', 'coverage', '*.config.js', '*.config.ts', 'vitest.setup.ts'],
  },

  ...base,

  {
    files: ['**/*.{ts,js}'],
    languageOptions: {
      ecmaVersion: 2020,
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
    rules: {
      // Library: never write to stdout directly.
      'no-console': ['error', { allow: ['warn', 'error'] }],
    },
  },

  {
    // Type-aware rules only on source (the base config disables typed linting for tests).
    files: ['src/**/*.ts'],
    ignores: ['**/*.{test,spec}.ts', '**/__tests__/**'],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // An unhandled promise in an op means a dropped mutation or a lost undo.
      '@typescript-eslint/no-floating-promises': 'error',
    },
  },

  {
    files: ['**/*.{spec,test}.ts', '**/__tests__/**'],
    rules: {
      'no-console': 'off',
    },
  },

  prettier,
];
