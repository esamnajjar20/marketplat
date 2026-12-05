/**
 * ESLint 9 flat config for the mobile app.
 *
 * Migrated from .eslintrc.cjs (ESLint 8 / eslintrc format). Same rules and
 * overrides as before; the old config intentionally used no shared presets,
 * only the custom rule set below plus react-hooks.
 */
import globals from 'globals';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  {
    // Mirrors the old ignorePatterns.
    ignores: ['android/**', '.expo/**', 'assets/**', '**/*.d.ts'],
  },
  {
    files: ['app/**/*.{ts,tsx}', 'src/**/*.{ts,tsx,mts,cts}', 'scripts/**/*.{mts,cts}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: { jsx: true },
      },
      globals: {
        ...globals.es2021,
        ...globals.browser,
        ...globals.node,
      },
    },
    plugins: {
      '@typescript-eslint': tseslint.plugin,
      'react-hooks': reactHooks,
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'warn',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrors: 'none', // v6 default; v8 default is 'all'
          caughtErrorsIgnorePattern: '^_',
        },
      ],
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@/components/MobileUI',
              message:
                "MobileUI is a deprecated compat shim. Import from '@/components/ui' instead.",
            },
          ],
        },
      ],
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      '@typescript-eslint/no-explicit-any': 'error',
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'Literal[value=/^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i]',
          message: 'Use a token from @/theme/tokens instead of a raw hexadecimal color.',
        },
      ],
    },
  },
  {
    files: ['src/theme/tokens.ts'],
    rules: { 'no-restricted-syntax': 'off' },
  },
  {
    files: ['**/__tests__/**/*.{ts,tsx,mts,cts}', '**/*.test.{ts,tsx,mts,cts}'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
  {
    files: ['scripts/**/*.{mts,cts}'],
    rules: {
      'no-console': 'off',
      '@typescript-eslint/no-explicit-any': 'warn',
      'no-restricted-syntax': 'off',
      'react-hooks/rules-of-hooks': 'off',
      'react-hooks/exhaustive-deps': 'off',
    },
  },
];
