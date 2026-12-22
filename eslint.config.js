// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '.cache/**',
      '**/node_modules/**',
      'core/src/db/migrations/**',
      'sdk/contract/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // CLI entry shims: plain JS run by Node.
    files: ['sdk/bin/*.js'],
    languageOptions: { globals: { process: 'readonly' } },
  },
  {
    // Build scripts run by Node.
    files: ['deploy/*.mjs'],
    languageOptions: {
      globals: { process: 'readonly', console: 'readonly', Buffer: 'readonly' },
    },
  },
  {
    // Service worker: plain JS with worker globals.
    files: ['web/public/sw.js'],
    languageOptions: {
      globals: { self: 'readonly', caches: 'readonly', fetch: 'readonly', URL: 'readonly' },
    },
  },
  {
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
);
