/**
 * ESLint 9 flat config for the API.
 *
 * Migrated from .eslintrc.json (ESLint 8 / eslintrc format). Rule set is
 * unchanged in intent: eslint:recommended + @typescript-eslint/recommended
 * + prettier, with the project's custom severities on top. Rules that are
 * new or newly-strict under typescript-eslint 8 start as warnings and are
 * promoted to errors in a later cleanup step (see the unification plan).
 */
import { dirname } from 'path';
import { fileURLToPath } from 'url';
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';

const __dirname = dirname(fileURLToPath(import.meta.url));

export default tseslint.config(
  {
    // Mirrors the old ignorePatterns.
    ignores: [
      '**/*.cjs',
      '**/*.js',
      '**/*.mjs',
      'coverage/',
      'dist/',
      'ecosystem.config.js',
      'jest.config.ts',
      'load-tests/',
      'node_modules/',
      'prisma/seed*.js',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  eslintPluginPrettierRecommended,
  {
    // Severities that applied to every linted file under the old config
    // (including scripts/**/*.mts), kept at warn.
    rules: {
      'prettier/prettier': 'warn',
      'no-useless-escape': 'error',
      'no-constant-condition': 'warn',
      'no-control-regex': 'warn',
      'no-misleading-character-class': 'warn',
      'prefer-const': 'error',
    },
  },
  {
    files: ['src/**/*.ts', 'tests/**/*.ts'],
    languageOptions: {
      parserOptions: {
        project: './tsconfig.test.json',
        tsconfigRootDir: __dirname,
        ecmaVersion: 2020,
        sourceType: 'module',
      },
      globals: {
        ...globals.node,
        ...globals.es2020,
      },
    },
    rules: {
      '@typescript-eslint/explicit-function-return-type': 'warn',
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', caughtErrors: 'none' }, // keep v6 behaviour
      ],
      '@typescript-eslint/no-floating-promises': 'error',
      'no-console': 'warn',
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/no-misused-promises': 'warn',
      '@typescript-eslint/no-unnecessary-type-assertion': 'warn',
      '@typescript-eslint/no-unsafe-assignment': 'warn',
      '@typescript-eslint/no-unsafe-argument': 'warn',
      '@typescript-eslint/no-unsafe-call': 'warn',
      '@typescript-eslint/no-unsafe-member-access': 'warn',
      '@typescript-eslint/no-unsafe-return': 'warn',

      // New errors introduced by typescript-eslint 8 start as warnings.
      // Promote each to 'error' once its violations are fixed.
      '@typescript-eslint/no-require-imports': 'warn',
      '@typescript-eslint/no-empty-object-type': 'warn',
      '@typescript-eslint/no-unsafe-function-type': 'warn',
      '@typescript-eslint/no-wrapper-object-types': 'warn',
      '@typescript-eslint/no-unused-expressions': 'warn',
    },
  },
  {
    files: ['src/scripts/**/*.ts'],
    rules: {
      '@typescript-eslint/explicit-function-return-type': 'off',
      'no-console': 'off',
    },
  },
  {
    files: ['src/shared/**/*.ts', 'src/config/**/*.ts', 'src/middlewares/**/*.ts'],
    ignores: [
      'src/shared/cache/publicListCache.ts',
      'src/shared/cache/serverCacheInvalidation.ts',
      'src/shared/outbox/outbox.worker.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/modules/**'],
              message:
                'shared/, config/ and middlewares/ must not depend on modules/ (see docs/ARCHITECTURE.md).',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['scripts/**/*.mts'],
    languageOptions: {
      parserOptions: {
        project: '../../tsconfig.scripts.json',
        tsconfigRootDir: __dirname,
      },
      globals: {
        ...globals.node,
      },
    },
    rules: {
      '@typescript-eslint/explicit-function-return-type': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      'no-console': 'off',
    },
  },
  {
    files: ['tests/**/*.ts', 'scripts/**/*.mts'],
    rules: {
      // no-var-requires was removed in typescript-eslint 8; its replacement
      // is no-require-imports.
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/ban-ts-comment': 'off',
    },
  }
);
