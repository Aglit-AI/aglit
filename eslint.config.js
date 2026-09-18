const js = require('@eslint/js');
const tseslint = require('@typescript-eslint/eslint-plugin');
const tsparser = require('@typescript-eslint/parser');
const aglitEslint = require('./tools/eslint');
const { restrictedImportRules } = require('./tools/eslint/restricted-imports');

module.exports = [
  js.configs.recommended,
  {
    files: ['packages/**/*.{ts,tsx,js,jsx}'],
    languageOptions: {
      parser: tsparser,
      parserOptions: {
        ecmaVersion: 2021,
        sourceType: 'module',
        ecmaFeatures: {
          jsx: true,
          decorators: true,
        },
        experimentalDecorators: true,
        emitDecoratorMetadata: true,
      },
      globals: {
        window: 'readonly',
        document: 'readonly',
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
        fetch: 'readonly',
        HTMLDivElement: 'readonly',
        HTMLInputElement: 'readonly',
        HTMLButtonElement: 'readonly',
        HTMLImageElement: 'readonly',
        HTMLElement: 'readonly',
        Element: 'readonly',
        Node: 'readonly',
        File: 'readonly',
        Event: 'readonly',
        KeyboardEvent: 'readonly',
        MouseEvent: 'readonly',
        React: 'readonly',
        ResizeObserver: 'readonly',
        localStorage: 'readonly',
        alert: 'readonly',
        AbortController: 'readonly',
        FormData: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
      },
    },
    plugins: {
      '@typescript-eslint': tseslint,
      aglit: aglitEslint,
    },
    rules: {
      // TypeScript specific rules
      '@typescript-eslint/no-unused-vars': 'off',
      'no-unused-vars': 'off',
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/explicit-function-return-type': 'off',
      '@typescript-eslint/explicit-module-boundary-types': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',

      // General rules
      'no-console': 'off',
      'no-debugger': 'error',
      'prefer-const': 'error',
      'no-var': 'error',
      'no-undef': 'off',
      'no-empty': 'off',
      'no-useless-escape': 'off', // Allow escapes in bash script templates
      'no-control-regex': 'off', // Allow ANSI escape sequences in regex for terminal output parsing
      'no-case-declarations': 'off',
      ...restrictedImportRules,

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
            'Use PathManager.getMCPStandalonePath() instead of hardcoded MCP standalone paths for Electron compatibility',
        },
        {
          selector: "TemplateLiteral > TemplateElement[value.raw*='dist-electron']",
          message:
            'Use PathManager.getAppInstallationPath() instead of hardcoded dist-electron paths for Electron compatibility',
        },
      ],
    },
  },
  {
    files: ['scripts/**/*.{ts,tsx,js,mjs,cjs}'],
    languageOptions: {
      parser: tsparser,
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: 'module',
      },
      globals: {
        __dirname: 'readonly',
        Buffer: 'readonly',
        console: 'readonly',
        process: 'readonly',
        setTimeout: 'readonly',
      },
    },
    rules: {
      ...restrictedImportRules,
    },
  },
  {
    files: ['packages/desktop-app/src/components/chat/tools/request/**/*.tsx'],
    rules: {
      'aglit/require-tool-preview-fields': ['warn', { mode: 'request' }],
    },
  },
  {
    files: ['packages/desktop-app/src/components/chat/tools/response/**/*.tsx'],
    rules: {
      'aglit/require-tool-preview-fields': ['warn', { mode: 'response' }],
    },
  },
  {
    files: [
      'packages/default-workspace/src/tools/custom_*/main.ts',
      'packages/default-workspace/src/tools/app-tools/tools/custom_*/main.ts',
      'packages/default-workspace/src/tools/device-tools/tools/custom_*/main.ts',
    ],
    rules: {
      'aglit/require-run-tool-reason': 'error',
    },
  },
  {
    ignores: [
      'dist/',
      'dist-electron/',
      'node_modules/',
      'packages/public-api/remote-access-dist/**',
      'packages/public-api/remote-access-dev-dist/**',
      // Generated/minified custom-tool SDK bundles (not source-authored)
      'packages/default-workspace/src/tools/custom_*/shared/sdk/*.js',
      'packages/default-workspace/src/tools/app-tools/tools/custom_*/shared/sdk/*.js',
      'packages/default-workspace/src/tools/device-tools/tools/custom_*/shared/sdk/*.js',
      '**/*.config.js',
      '**/*.config.ts',
      '**/build/',
      '**/coverage/',
    ],
  },
];
