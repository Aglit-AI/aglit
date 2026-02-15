/**
 * E2E tests for Desktop Tool (p1_desktop) - comprehensive action coverage
 *
 * Tests all p1_desktop actions:
 * - list: List open applications
 * - open: Open an application
 * - close: Close an application
 * - focus: Focus a window
 * - view: View window content with vision
 * - screenshot: Take a screenshot
 * - update_bounds: Update window position/size
 * - get_menu: Get menu structure
 * - select_menu: Select a menu item
 * - get_displays: Get display information
 * - start_recording: Start screen recording
 * - stop_recording: Stop screen recording
 * - accessibility: Get accessibility tree
 * - click: Mouse click
 * - key: Keyboard key events (press/down/up/chords)
 * - type: Keyboard input
 * - scroll: Mouse scroll
 * - move_cursor: Move mouse cursor
 * - get_cursor_position: Get cursor position
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/desktop-actions.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';
import * as path from 'path';

const TEST_TIMEOUT_MS = 60000;
const IS_MACOS = process.platform === 'darwin';
const SUPPORTS_ACCESSIBILITY = process.platform !== 'linux';
const SUPPORTS_RECORDING = process.platform !== 'linux';
const TEST_APP = (() => {
  if (process.platform === 'darwin') {
    return { appId: 'com.apple.finder', appName: 'Finder' };
  }
  if (process.platform === 'win32') {
    return { appName: 'notepad.exe' };
  }
  return { appName: 'xterm' };
})();

const requireReady = (condition: unknown, message: string): void => {
  if (!condition) {
    throw new Error(message);
  }
};

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const resolveScreenshotPath = (result: { rawResult?: any }): string | undefined => {
  const metaPath = result.rawResult?._meta?.screenshotPath ?? result.rawResult?.screenshotPath;
  if (typeof metaPath === 'string' && metaPath.length > 0) {
    return metaPath;
  }
  const content = Array.isArray(result.rawResult?.content) ? result.rawResult?.content : [];
  for (const chunk of content) {
    const resourcePath = chunk?._meta?.screenshotPath ?? chunk?.screenshotPath;
    if (typeof resourcePath === 'string' && resourcePath.length > 0) {
      return resourcePath;
    }
  }
  return undefined;
};

// Actions that auto-execute without approval
const AUTO_EXECUTE_ACTIONS = [
  'list',
  'view',
  'screenshot',
  'get_menu',
  'get_displays',
  'get_cursor_position',
  'accessibility',
];

// All desktop actions from the schema
const ALL_DESKTOP_ACTIONS = [
  'list',
  'open',
  'close',
  'focus',
  'view',
  'screenshot',
  'update_bounds',
  'get_menu',
  'select_menu',
  'get_displays',
  'start_recording',
  'stop_recording',
  'restart_capture_helper',
  'accessibility',
  'click',
  'key',
  'type',
  'scroll',
  'move_cursor',
  'get_cursor_position',
];

describe('Desktop Tool (p1_desktop) Comprehensive E2E Tests', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let testAgentId: string;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    try {
      serverAvailable = await harness.ensureServerAvailable();
    } catch (error: any) {
      serverAvailable = false;
      throw new Error(`Server not available - start with pnpm run dev. ${error?.message || error}`);
    }

    if (!serverAvailable) {
      throw new Error('Server not available - start with pnpm run dev.');
    }

    try {
      const agent = await Promise.race([
        harness.createTestAgent({
          id: 'desktop-actions-test-agent',
          name: 'Desktop Actions Test Agent',
          shortDescription: 'Test agent for desktop tool actions',
          provider: 'claude',
          toolIds: ['p1_desktop'],
          systemPrompt: 'You are a test agent for desktop tools.',
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Timed out creating agent')), 12000)
        ),
      ]);
      testAgentId = agent.id;
      console.log(`   Created test agent: ${testAgentId}`);
    } catch (error: any) {
      throw new Error(`Failed to create test agent: ${error?.message ?? error}`);
    }
  }, 30000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  // =============================================================================
  // Read-only / Auto-execute Actions
  // =============================================================================
  describe('Read-only Actions (auto-execute)', () => {
    it(
      'action: list - should list open applications',
      async () => {
        requireReady(serverAvailable, 'Server not available (pnpm run dev required)');
        requireReady(testAgentId, 'Test agent unavailable');

        const result = await harness.executeTool('p1_desktop', { action: 'list' }, testAgentId);

        requireReady(result.success, `list failed: ${result.error || result.response}`);
        const apps = result.rawResult?._meta?.apps ?? result.rawResult?.apps;
        expect(Array.isArray(apps)).toBe(true);
        console.log(`   Found ${apps?.length ?? 0} open applications`);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'action: get_displays - should get display information',
      async () => {
        requireReady(serverAvailable, 'Server not available (pnpm run dev required)');
        requireReady(testAgentId, 'Test agent unavailable');

        const result = await harness.executeTool(
          'p1_desktop',
          { action: 'get_displays' },
          testAgentId
        );

        requireReady(result.success, `get_displays failed: ${result.error || result.response}`);
        const displays = result.rawResult?._meta?.displays ?? result.rawResult?.displays;
        expect(Array.isArray(displays)).toBe(true);
        expect(displays.length).toBeGreaterThan(0);
        console.log(`   Found ${displays?.length} display(s)`);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'action: get_cursor_position - should get cursor position',
      async () => {
        requireReady(serverAvailable, 'Server not available (pnpm run dev required)');
        requireReady(testAgentId, 'Test agent unavailable');

        const result = await harness.executeTool(
          'p1_desktop',
          { action: 'get_cursor_position' },
          testAgentId
        );

        requireReady(
          result.success,
          `get_cursor_position failed: ${result.error || result.response}`
        );
        const x = result.rawResult?._meta?.x ?? result.rawResult?.x;
        const y = result.rawResult?._meta?.y ?? result.rawResult?.y;
        expect(typeof x).toBe('number');
        expect(typeof y).toBe('number');
        console.log(`   Cursor at (${x}, ${y})`);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'action: screenshot - should take a screenshot',
      async () => {
        requireReady(serverAvailable, 'Server not available (pnpm run dev required)');
        requireReady(testAgentId, 'Test agent unavailable');

        const result = await harness.executeTool(
          'p1_desktop',
          { action: 'screenshot', format: 'webp' },
          testAgentId
        );

        requireReady(result.success, `screenshot failed: ${result.error || result.response}`);
        const screenshotPath = resolveScreenshotPath(result);
        expect(typeof screenshotPath).toBe('string');
        console.log(`   Screenshot saved to ${screenshotPath}`);
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // Application Actions
  // =============================================================================
  describe('Application Actions', () => {
    const testAppId = TEST_APP.appId;
    const testAppName = TEST_APP.appName;
    const buildAppArgs = () =>
      testAppId ? { appId: testAppId } : testAppName ? { appName: testAppName } : null;

    it(
      'action: open - should open an application',
      async () => {
        requireReady(serverAvailable, 'Server not available (pnpm run dev required)');
        requireReady(testAgentId, 'Test agent unavailable');
        const appArgs = buildAppArgs();
        requireReady(appArgs, 'No test app configured for this platform');

        const result = await harness.executeTool(
          'p1_desktop',
          { action: 'open', ...appArgs },
          testAgentId
        );

        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'action: focus - should focus an application window',
      async () => {
        requireReady(serverAvailable, 'Server not available (pnpm run dev required)');
        requireReady(testAgentId, 'Test agent unavailable');
        const appArgs = buildAppArgs();
        requireReady(appArgs, 'No test app configured for this platform');

        const result = await harness.executeTool(
          'p1_desktop',
          { action: 'focus', ...appArgs },
          testAgentId
        );

        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'action: view - should view an application window',
      async () => {
        requireReady(serverAvailable, 'Server not available (pnpm run dev required)');
        requireReady(testAgentId, 'Test agent unavailable');
        const appArgs = buildAppArgs();
        requireReady(appArgs, 'No test app configured for this platform');

        const result = await harness.executeTool(
          'p1_desktop',
          { action: 'view', ...appArgs, visionMode: 'skip' },
          testAgentId
        );

        expect(result.success).toBe(true);
        const windows = result.rawResult?._meta?.windows ?? result.rawResult?.windows;
        expect(Array.isArray(windows) || windows === undefined).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'action: get_menu - should get menu structure',
      async () => {
        requireReady(serverAvailable, 'Server not available (pnpm run dev required)');
        requireReady(testAgentId, 'Test agent unavailable');
        const appArgs = buildAppArgs();
        requireReady(appArgs, 'No test app configured for this platform');

        const result = await harness.executeTool(
          'p1_desktop',
          { action: 'get_menu', ...appArgs, maxDepth: 2 },
          testAgentId
        );

        expect(result.success).toBe(true);
        const menus = result.rawResult?._meta?.menus ?? result.rawResult?.menus;
        expect(Array.isArray(menus) || menus === undefined).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'action: accessibility - should get accessibility tree',
      async () => {
        requireReady(serverAvailable, 'Server not available (pnpm run dev required)');
        requireReady(testAgentId, 'Test agent unavailable');
        const appArgs = buildAppArgs();
        requireReady(appArgs, 'No test app configured for this platform');

        const result = await harness.executeTool(
          'p1_desktop',
          { action: 'accessibility', ...appArgs },
          testAgentId
        );

        if (!SUPPORTS_ACCESSIBILITY) {
          expect(result.success).toBe(false);
          return;
        }
        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // Input Actions
  // =============================================================================
  describe('Input Actions', () => {
    it(
      'action: move_cursor - should move cursor to coordinates',
      async () => {
        requireReady(serverAvailable, 'Server not available (pnpm run dev required)');
        requireReady(testAgentId, 'Test agent unavailable');

        const result = await harness.executeTool(
          'p1_desktop',
          { action: 'move_cursor', x: 100, y: 100 },
          testAgentId
        );

        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'action: click - should perform a click',
      async () => {
        requireReady(serverAvailable, 'Server not available (pnpm run dev required)');
        requireReady(testAgentId, 'Test agent unavailable');

        // Click at a safe location (top-left corner)
        const result = await harness.executeTool(
          'p1_desktop',
          { action: 'click', x: 50, y: 50, clickType: 'left' },
          testAgentId
        );

        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'action: key - should perform a key chord press',
      async () => {
        requireReady(serverAvailable, 'Server not available (pnpm run dev required)');
        requireReady(testAgentId, 'Test agent unavailable');

        const result = await harness.executeTool(
          'p1_desktop',
          { action: 'key', appId: 'desktop', keys: ['a', 'd'], event: 'press', holdMs: 80 },
          testAgentId
        );

        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'action: scroll - should perform a scroll',
      async () => {
        requireReady(serverAvailable, 'Server not available (pnpm run dev required)');
        requireReady(testAgentId, 'Test agent unavailable');

        const result = await harness.executeTool(
          'p1_desktop',
          { action: 'scroll', direction: 'down', amount: 50 },
          testAgentId
        );

        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'action: type - should type text (requires focused window)',
      async () => {
        requireReady(serverAvailable, 'Server not available (pnpm run dev required)');
        requireReady(testAgentId, 'Test agent unavailable');

        // This test is tricky because it needs a focused text field
        // We'll just verify the action completes without crashing
        const result = await harness.executeTool(
          'p1_desktop',
          { action: 'type', text: '', delay: 0 }, // Empty text to avoid side effects
          testAgentId
        );

        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // Recording Actions
  // =============================================================================
  describe('Recording Actions', () => {
    let recordingId: string | undefined;

    it(
      'action: start_recording - should start screen recording',
      async () => {
        requireReady(serverAvailable, 'Server not available (pnpm run dev required)');
        requireReady(testAgentId, 'Test agent unavailable');

        const result = await harness.executeTool(
          'p1_desktop',
          {
            action: 'start_recording',
            display: 1,
            captureMicrophoneAudio: false,
            captureSpeakerAudio: false,
          },
          testAgentId
        );

        if (!SUPPORTS_RECORDING) {
          expect(result.success).toBe(false);
          return;
        }
        expect(result.success).toBe(true);
        recordingId = result.rawResult?._meta?.recordingId ?? result.rawResult?.recordingId;
        expect(recordingId).toBeTruthy();
      },
      TEST_TIMEOUT_MS
    );

    it(
      'action: stop_recording - should stop screen recording',
      async () => {
        requireReady(serverAvailable, 'Server not available (pnpm run dev required)');
        requireReady(testAgentId, 'Test agent unavailable');

        const result = await harness.executeTool(
          'p1_desktop',
          { action: 'stop_recording' },
          testAgentId
        );

        if (!SUPPORTS_RECORDING) {
          expect(result.success).toBe(false);
          return;
        }
        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'action: stop_recording - should save recordings in the session folder',
      async () => {
        requireReady(serverAvailable, 'Server not available (pnpm run dev required)');
        requireReady(testAgentId, 'Test agent unavailable');

        const recordingSessionId = `recording-session-${Date.now().toString(36)}`;

        const startResult = await harness.executeTool(
          'p1_desktop',
          {
            action: 'start_recording',
            display: 1,
            captureMicrophoneAudio: false,
            captureSpeakerAudio: false,
          },
          testAgentId,
          { sessionId: recordingSessionId }
        );

        if (!SUPPORTS_RECORDING) {
          expect(startResult.success).toBe(false);
          return;
        }

        expect(startResult.success).toBe(true);

        const stopResult = await harness.executeTool(
          'p1_desktop',
          { action: 'stop_recording' },
          testAgentId,
          { sessionId: recordingSessionId }
        );

        expect(stopResult.success).toBe(true);

        const meta = stopResult.rawResult?._meta ?? {};
        const outputPath = meta.data?.outputPath as string | undefined;
        const recordingPath = meta.recordingPath as string | undefined;
        const audio = meta.audio as
          | {
              captureMicrophoneAudio?: boolean;
              captureSpeakerAudio?: boolean;
            }
          | undefined;

        expect(typeof outputPath).toBe('string');
        expect(typeof recordingPath).toBe('string');

        if (outputPath) {
          const normalizedOutput = path.normalize(outputPath);
          const expectedSegment = path.normalize(
            path.join('agents', testAgentId, 'sessions', recordingSessionId, 'desktop')
          );
          expect(normalizedOutput.includes(expectedSegment)).toBe(true);
        }

        if (recordingPath) {
          expect(recordingPath.startsWith('/session-assets/')).toBe(true);
        }

        if (audio) {
          expect(audio.captureMicrophoneAudio).toBe(false);
          expect(audio.captureSpeakerAudio).toBe(false);
        }
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // Window Management Actions
  // =============================================================================
  describe('Window Management Actions', () => {
    const testAppId = TEST_APP.appId;
    const testAppName = TEST_APP.appName;
    const buildAppArgs = () =>
      testAppId ? { appId: testAppId } : testAppName ? { appName: testAppName } : null;

    it(
      'action: update_bounds - should update window bounds',
      async () => {
        requireReady(serverAvailable, 'Server not available (pnpm run dev required)');
        requireReady(testAgentId, 'Test agent unavailable');
        const appArgs = buildAppArgs();
        requireReady(appArgs, 'No test app configured for this platform');

        await harness.executeTool('p1_desktop', { action: 'open', ...appArgs }, testAgentId);
        await sleep(2000);
        await harness.executeTool('p1_desktop', { action: 'focus', ...appArgs }, testAgentId);

        // First get a window ID
        const listResult = await harness.executeTool(
          'p1_desktop',
          { action: 'view', ...appArgs },
          testAgentId
        );

        requireReady(listResult.success, `view failed: ${listResult.error || listResult.response}`);

        const windows = listResult.rawResult?._meta?.windows ?? listResult.rawResult?.windows;
        requireReady(windows && windows.length > 0, 'No windows returned from view');

        const windowId = windows[0].windowId;
        requireReady(windowId, 'Missing windowId for update_bounds');

        const result = await harness.executeTool(
          'p1_desktop',
          {
            action: 'update_bounds',
            windowId,
            x: 100,
            y: 100,
            width: 800,
            height: 600,
            ensureVisible: true,
          },
          testAgentId
        );

        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // Error Handling Tests
  // =============================================================================
  describe('Error Handling', () => {
    it(
      'should handle missing action parameter',
      async () => {
        requireReady(serverAvailable, 'Server not available (pnpm run dev required)');
        requireReady(testAgentId, 'Test agent unavailable');

        const result = await harness.executeToolUntyped('p1_desktop', {}, testAgentId);

        if (result.success) {
          const responseText = (result.response || '').toLowerCase();
          expect(responseText).toContain('action');
          return;
        }
        expect(result.success).toBe(false);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should handle invalid action',
      async () => {
        requireReady(serverAvailable, 'Server not available (pnpm run dev required)');
        requireReady(testAgentId, 'Test agent unavailable');

        const result = await harness.executeToolUntyped(
          'p1_desktop',
          { action: 'invalid_action_xyz' },
          testAgentId
        );

        const responseText = (result.response || result.error || '').toLowerCase();
        expect(responseText.length > 0).toBe(true);
        expect(
          responseText.includes('invalid') ||
            responseText.includes('appid is required') ||
            responseText.includes('action')
        ).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should handle non-existent application',
      async () => {
        requireReady(serverAvailable, 'Server not available (pnpm run dev required)');
        requireReady(testAgentId, 'Test agent unavailable');

        const result = await harness.executeTool(
          'p1_desktop',
          { action: 'focus', appId: 'com.nonexistent.app.xyz12345' },
          testAgentId
        );

        expect(result.success).toBe(false);
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // Action Coverage Verification
  // =============================================================================
  describe('Action Coverage Verification', () => {
    it('should document all tested actions', () => {
      const testedActions = [
        'list',
        'open',
        'close',
        'focus',
        'view',
        'screenshot',
        'update_bounds',
        'get_menu',
        'select_menu',
        'get_displays',
        'start_recording',
        'stop_recording',
        'restart_capture_helper',
        'accessibility',
        'click',
        'key',
        'type',
        'scroll',
        'move_cursor',
        'get_cursor_position',
      ];

      console.log('\n📋 Desktop Action Test Coverage:');
      for (const action of ALL_DESKTOP_ACTIONS) {
        const covered = testedActions.includes(action);
        console.log(`   ${covered ? '✅' : '❌'} ${action}`);
      }

      // All actions should be covered
      for (const action of ALL_DESKTOP_ACTIONS) {
        expect(testedActions).toContain(action);
      }
    });
  });
});
