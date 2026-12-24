import js from '@eslint/js';
import ts from 'typescript-eslint';

export default ts.config(
  { ignores: ['dist', 'node_modules', 'assets-src', 'test-results', 'playwright-report', 'public'] },
  js.configs.recommended,
  ...ts.configs.strict,
  { rules: { '@typescript-eslint/no-non-null-assertion': 'off' } },
  {
    files: ['src/sim/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [{ regex: '^(?!\\./)', message: 'src/sim may only import from src/sim' }] }],
      'no-restricted-properties': ['error', { object: 'Math', property: 'random', message: 'use the seeded rng' }],
      'no-restricted-globals': ['error', 'window', 'document', 'performance', 'Date', 'setTimeout', 'fetch'],
    },
  },
  { files: ['tools/**/*.mjs'], languageOptions: { globals: { console: 'readonly', process: 'readonly', URL: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly', fetch: 'readonly', document: 'readonly', window: 'readonly', Buffer: 'readonly', getComputedStyle: 'readonly', innerWidth: 'readonly', innerHeight: 'readonly' } } },
);
