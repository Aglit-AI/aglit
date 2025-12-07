import js from '@eslint/js';
import tseslint from '@typescript-eslint/eslint-plugin';
import tsparser from '@typescript-eslint/parser';

export default [
  js.configs.recommended,
  {
    files: ['src/**/*.ts'],
    languageOptions: {
      parser: tsparser,
      parserOptions: {
        ecmaVersion: 2020,
        sourceType: 'module',
        project: './tsconfig.json',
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
        fetch: 'readonly',
        AbortController: 'readonly',
        FormData: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
      },
    },
    plugins: {
      '@typescript-eslint': tseslint,
    },
    rules: {
      ...tseslint.configs.recommended.rules,
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unnecessary-condition': 'warn',
      'prefer-const': 'error',
      'no-console': 'off', // Allow console for server logging
      'no-useless-escape': 'off', // Allow escapes in bash script templates
      'no-control-regex': 'off', // Allow ANSI escape sequences in regex for terminal output parsing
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
      ],
    },
  },
  {
    ignores: ['dist/', 'node_modules/', '**/*.js', '**/*.d.ts'],
  },
];
