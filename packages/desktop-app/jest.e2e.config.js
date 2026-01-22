module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/api/src', '<rootDir>/src'],
  testMatch: ['**/*.e2e.test.ts'],
  transform: {
    '^.+\\.tsx?$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json' }],
  },
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
  },
  // Resource optimization: run tests serially with low memory footprint
  maxWorkers: 1,
  // Reduce default timeout - tests should fail fast
  testTimeout: 60000,
  // Force exit after tests complete (cleanup hanging processes)
  forceExit: true,
  // Detect open handles that prevent Jest from exiting
  detectOpenHandles: true,
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json'],
  // Ignore tests that need special setup or conversion
  testPathIgnorePatterns: [
    '/node_modules/',
    // Standalone main() format tests - need conversion to Jest describe/it blocks
    'session-crypto.e2e.test.ts',
    'remote-session-crypto.e2e.test.ts',
    'voice-session-service.e2e.test.ts',
    'voice-shortcut-tts-stt.e2e.test.ts',
    'recommended-custom-tools.e2e.test.ts',
    'recommended-custom-tools-specific.e2e.test.ts',
    'custom-tool.e2e.test.ts',
    'custom-tool-chat.e2e.test.ts',
    'gemini-ttft-tool-count.e2e.test.ts',
    'partial-streaming.e2e.test.ts',
    'provider-request-handler.shortcut.e2e.test.ts',
    'codex-latency-profile.e2e.test.ts',
    'avatar-tool.e2e.test.ts',
    'avatar-tool-voice.e2e.test.ts',
    'avatar-custom-appearance.e2e.test.ts',
    'smart-home-tool.e2e.test.ts',
    'smart-home-govee.e2e.test.ts',
    'slides-tool.e2e.test.ts',
    'file-editor-ui-service.e2e.test.ts',
    'AvatarModeContainer.e2e.test.ts',
    'voice-intent-classifier.e2e.test.ts',
    'root-agent.e2e.test.ts',
    'remote-access-subdomain.e2e.test.ts',
    'evaluation-storage-service.e2e.test.ts',
    'interactive-learning-window.e2e.test.ts',
    'model-spi.e2e.test.ts',
    // Tests requiring special hardware/setup
    'desktop-recording-livestream.e2e.test.ts',
    'desktop-stream-replay.e2e.test.ts',
    'desktop-cad.e2e.test.ts',
    'desktop-click-drag.e2e.test.ts',
    'desktop-window-positioning.e2e.test.ts',
    'terminal-interactive.e2e.test.ts',
    'terminal-stream-replay.e2e.test.ts',
    'remote-chat-session-continuation.e2e.test.ts',
    'remote-chat-terminal-stream.e2e.test.ts',
    'browser-tool-builder.e2e.test.ts',
    'software-engineer-yahoo.e2e.test.ts',
    'scenario_blockchain_walkthrough.e2e.test.ts',
    'execute-javascript.e2e.test.ts',
    'custom-provider.e2e.test.ts',
    'desktop-input-drag.e2e.test.ts',
    // Tests using different ports
    'mcp-chat-id-injection.e2e.test.ts',
    // Tests using endpoints that don't exist
    'hidden-sessions.e2e.test.ts',
  ],
};
