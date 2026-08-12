import js from '@eslint/js';
import tseslint from '@typescript-eslint/eslint-plugin';
import tsparser from '@typescript-eslint/parser';
import path from 'path';
import { fileURLToPath } from 'url';

import restrictedImports from '../../../tools/eslint/restricted-imports.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const { restrictedImportRules } = restrictedImports;

export default [
  js.configs.recommended,
  {
    files: ['api/src/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        console: 'readonly',
        process: 'readonly',
        fetch: 'readonly',
        URL: 'readonly',
        TextDecoder: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
      },
    },
  },
  {
    files: ['api/src/**/*.cjs'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: {
        console: 'readonly',
        process: 'readonly',
        Buffer: 'readonly',
        __dirname: 'readonly',
        __filename: 'readonly',
        module: 'readonly',
        require: 'readonly',
        exports: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
      },
    },
    rules: {
      'no-empty': 'off',
    },
  },
  {
    files: ['api/src/**/*.ts', 'src/**/*.ts'],
    languageOptions: {
      parser: tsparser,
      parserOptions: {
        ecmaVersion: 2020,
        sourceType: 'module',
        project: './tsconfig.json',
        tsconfigRootDir: __dirname,
      },
      globals: {
        console: 'readonly',
        process: 'readonly',
        Buffer: 'readonly',
        __dirname: 'readonly',
        __filename: 'readonly',
        global: 'readonly',
        module: 'readonly',
        require: 'readonly',
        exports: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        setImmediate: 'readonly',
        clearImmediate: 'readonly',
        fetch: 'readonly',
        AbortController: 'readonly',
        FormData: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        performance: 'readonly',
        Express: 'readonly',
        Electron: 'readonly',
        NodeJS: 'readonly',
        Blob: 'readonly',
        File: 'readonly',
        Headers: 'readonly',
        Request: 'readonly',
        Response: 'readonly',
        ReadableStream: 'readonly',
        WritableStream: 'readonly',
        TransformStream: 'readonly',
        TextEncoder: 'readonly',
        TextDecoder: 'readonly',
        crypto: 'readonly',
        structuredClone: 'readonly',
        queueMicrotask: 'readonly',
        EventSource: 'readonly',
        document: 'readonly',
        window: 'readonly',
        BufferEncoding: 'readonly',
      },
    },
    plugins: {
      '@typescript-eslint': tseslint,
    },
    rules: {
      ...tseslint.configs.recommended.rules,
      '@typescript-eslint/no-unused-vars': [
        'warn',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_|^error$|^e$|Error$',
        },
      ],
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unnecessary-condition': 'warn',
      '@typescript-eslint/no-require-imports': 'off', // Allow dynamic requires for compatibility
      '@typescript-eslint/no-empty-object-type': 'off', // Allow empty interfaces for extension
      'prefer-const': 'error',
      'no-console': 'off', // Allow console for server logging
      'no-useless-escape': 'off', // Allow escapes in bash script templates
      'no-control-regex': 'off', // Allow ANSI escape sequences in regex for terminal output parsing
      'no-empty': 'off', // Allow empty blocks for try/catch patterns
      'no-case-declarations': 'off', // Allow lexical declarations in case blocks
      ...restrictedImportRules,
      '@typescript-eslint/ban-ts-comment': 'off', // Allow @ts-ignore
      '@typescript-eslint/no-unsafe-function-type': 'off', // Allow Function type
      '@typescript-eslint/no-this-alias': 'off', // Allow aliasing this
      // Custom rules for AGLIT AI path management
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "BinaryExpression[operator='+'][left.type='CallExpression'][left.callee.object.name='process'][left.callee.property.name='cwd'][right.type='Literal'][right.value*='dist-electron']",
          message:
            'Use PathManager.getMCPStandalonePath() instead of process.cwd() + "dist-electron" for Electron compatibility',
        },
        {
          selector: "Literal[value*='mcp-stdio-server.js']",
          message:
            'Use PathManager.getMCPStandalonePath() instead of hardcoded MCP standalone paths for compatibility',
        },
        {
          selector: "TemplateLiteral > TemplateElement[value.raw*='dist-electron']",
          message:
            'Use PathManager.getAppInstallationPath() instead of hardcoded dist-electron paths for Electron compatibility',
        },
        {
          selector:
            'MethodDefinition[key.name=\'escapeShellArg\'] > FunctionExpression > BlockStatement > ReturnStatement:first-child > TemplateLiteral[quasis.length=2][quasis.0.value.raw="\'"][quasis.1.value.raw="\'"]',
          message:
            'Avoid single-quote shell wrapping in cross-platform helpers. Use platform-aware quoting (double quotes on Windows cmd/PowerShell).',
        },
        {
          selector:
            'VariableDeclarator[id.name=\'escapeShellArg\'] > ArrowFunctionExpression > TemplateLiteral[quasis.length=2][quasis.0.value.raw="\'"][quasis.1.value.raw="\'"]',
          message:
            'Avoid single-quote shell wrapping in cross-platform helpers. Use platform-aware quoting (double quotes on Windows cmd/PowerShell).',
        },
      ],
    },
  },
  {
    ignores: [
      'dist/',
      'node_modules/',
      '**/*.js',
      '**/*.d.ts',
      '**/*.test.ts',
      '**/*.spec.ts',
      '**/*.e2e.test.ts',
      '**/*.process-harness.cjs',
      '**/*.process-harness.ts',
      '**/testing/**',
    ],
  },
];
