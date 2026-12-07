import globals from 'globals';
import base from '@budgero/eslint-config/base';
import prettier from '@budgero/eslint-config/prettier';

export default [
  {
    ignores: ['node_modules', 'dist', 'coverage', '*.config.js', '*.config.ts', 'esbuild.mjs'],
  },

  ...base,

  {
    files: ['**/*.ts', '**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2022,
      globals: {
        ...globals.node,
      },
    },
    rules: {
      // stdout belongs to command output and, under `budgero mcp`, to the protocol: write through src/io.ts.
      'no-console': 'error',
    },
  },

  {
    files: ['src/**/*.ts'],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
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
