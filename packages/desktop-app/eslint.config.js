const js = require('@eslint/js');
const tseslint = require('@typescript-eslint/eslint-plugin');
const tsparser = require('@typescript-eslint/parser');
const react = require('eslint-plugin-react');
const reactHooks = require('eslint-plugin-react-hooks');

module.exports = [
  js.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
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
        project: './tsconfig.json',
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
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        ResizeObserver: 'readonly',
        localStorage: 'readonly',
        fetch: 'readonly',
        alert: 'readonly',
      },
    },
    plugins: {
      '@typescript-eslint': tseslint,
      react,
      'react-hooks': reactHooks,
    },
    rules: {
      // TypeScript specific rules
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
      'no-unused-vars': 'off',
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/explicit-function-return-type': 'off',
      '@typescript-eslint/explicit-module-boundary-types': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-unnecessary-condition': 'warn',

      // React specific rules
      'react/react-in-jsx-scope': 'off',
      'react/prop-types': 'off',
      'react/jsx-uses-react': 'off',
      'react/jsx-uses-vars': 'error',

      // General rules
      'no-console': 'off',
      'no-debugger': 'error',
      'prefer-const': 'error',
      'no-var': 'error',
      'no-undef': 'off', // Disable no-undef since we're in a browser environment
      'no-empty': 'off', // Allow empty catch blocks for cleanup code

      // File size limits
      'max-lines': [
        'error',
        {
          max: 1000,
          skipBlankLines: true,
          skipComments: true,
        },
      ],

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
    settings: {
      react: {
        version: 'detect',
      },
    },
  },
  {
    // Override max-lines for large files that need refactoring later
    files: [
      'src/App.tsx',
      'src/components/RecentConversationsPanel.tsx',
      'src/components/Sidebar.tsx',
      'src/components/chat/ChatFollowUpPanel.tsx',
      'src/components/chat/ChatTimeline.tsx',
      'src/components/chat/dialog/AgentMemoryDialog.tsx',
      'src/components/chat/dialog/ChatDialog.tsx',
      'src/components/chat/dialog/HomePersonalizationPanel.tsx',
      'src/components/chat/dialog/useChatDialogController.ts',
      'src/components/chat/FormattedToolRequestAndResponse.tsx',
      'src/components/chat/live-stream/FileLiveStreamWindow.tsx',
      'src/components/chat/RemoteDesktopWebRtcHost.tsx',
      'src/components/chat/live-stream/VisualLiveStreamWindow.tsx',
      'src/components/chat/ToolDetailDialog.tsx',
      'src/components/chat/text/TextChatTimeline.tsx',
      'src/components/chat/tools/request/system/index.tsx',
      'src/components/chat/tools/response/browser/index.tsx',
      'src/components/chat/tools/response/desktop/index.tsx',
      'src/components/chat/tools/response/system/index.tsx',
      'src/components/chat/voice/VRMAvatar.tsx',
      'src/components/chat/voice/VoiceChatContainer.tsx',
      'src/components/chat/new-chat/newChatSuggestions.ts',
      'src/components/chat/shared/TodoListDialog.tsx',
      'src/components/aglit/AglitCardRail.tsx',
      'src/components/home/HomeAgentAccessAnchoredPanel.tsx',
      'src/components/home/HomeAgentSettingsDialogs.tsx',
      'src/components/UpgradePlanDialog.tsx',
      'src/components/settings/SettingsDialog.tsx',
      'src/components/setup/ProviderSetupDialog.tsx',
      'src/components/setup/VoiceProviderSetupDialog.tsx',
      'src/components/shared/SessionHistoryTab.tsx',
      'src/components/shared/SecureMedia.tsx',
      'src/hooks/internal/sessionEventsManager.ts',
      'src/hooks/useAudioRecorder.ts',
      'src/hooks/useWorkspace.ts',
      'src/pages/DashboardPage.tsx',
      'src/pages/NewChatPage.tsx',
      'src/pages/RemoteChatPage.tsx',
      'src/pages/RemoteWorkspacePage.tsx',
      'src/pages/agent/components/shared/ToolConfigureDialog.tsx',
      'src/pages/agent/components/tabs/AgentEvaluationTab.tsx',
      'src/pages/agent/components/tabs/ConnectorsTab.tsx',
      'src/pages/agent/components/tabs/DetailsTab.tsx',
      'src/pages/browser/BrowserPage.tsx',
      'src/pages/company/CompanyDevicesPage.tsx',
      'src/pages/containers/ContainersPage.tsx',
      'src/pages/security/SecuritySessionsPage.tsx',
      'src/pages/task/TasksPage.tsx',
      'src/pages/tools/ToolProvidersModal.tsx',
      'src/pages/tools/ToolTestModal.tsx',
      'src/pages/tools/ToolsCategoryPage.tsx',
      'src/pages/tools/components/ToolDocumentationDialog.tsx',
      'src/stores/liveStreamStore.ts',
      'src/stores/voiceServiceStore.ts',
    ],
    rules: {
      'max-lines': 'off',
    },
  },
  {
    ignores: [
      'dist/',
      'dist-dev/',
      'dist-electron/',
      'node_modules/',
      'coverage/',
      '*.config.js',
      '*.config.ts',
      '**/__tests__/**',
      '**/*.test.ts',
      '**/*.test.tsx',
      '**/*.spec.ts',
      '**/*.spec.tsx',
      '**/*.e2e.test.ts',
      '**/*.unit.test.ts',
      '**/testing/**',
    ],
  },
];
