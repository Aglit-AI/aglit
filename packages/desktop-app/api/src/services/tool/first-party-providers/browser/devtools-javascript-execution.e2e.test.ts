/// <reference types="jest" />
/**
 * devtools-javascript-execution.e2e.test.ts
 *
 * E2E Integration test for DevTools JavaScript execution across browsers.
 *
 * Tests the fallback mechanism that executes JavaScript via DevTools console
 * when direct AppleScript JavaScript execution is disabled or unavailable.
 *
 * Supported browsers: Chrome, Safari, Firefox, Edge
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - macOS host with target browser(s) installed
 *   - For Chrome/Edge: "Allow JavaScript from Apple Events" should be DISABLED to test fallback
 *   - For Safari: Enable "Develop" menu in Preferences > Advanced
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js \
 *     packages/desktop-app/api/src/services/tool/first-party-providers/browser/devtools-javascript-execution.e2e.test.ts \
 *     --runInBand
 *
 * Run specific browser:
 *   BROWSER=safari pnpm exec jest ... (runs only Safari tests)
 */

import { exec } from 'child_process';
import { promisify } from 'util';
import { executeTool } from '@aglit-ai/sdk';
import type { TypedToolId, ToolInput } from '@aglit-ai/types';

const execAsync = promisify(exec);

const SERVER_PORT = process.env.SERVER_PORT || '49117';
const SERVER_URL = `http://localhost:${SERVER_PORT}`;
const IS_DARWIN = process.platform === 'darwin';
const describeIfMac = IS_DARWIN ? describe : describe.skip;

// Allow filtering by browser via environment variable
const TARGET_BROWSER = process.env.BROWSER?.toLowerCase();

type SupportedBrowser = 'chrome' | 'safari' | 'firefox' | 'edge';

interface BrowserConfig {
  name: string;
  appName: string;
  processName: string;
  devToolsWindowPrefix: string;
  openDevToolsShortcut: string;
  closeDevToolsShortcut: string;
  testAgentId: string;
}

const BROWSER_CONFIGS: Record<SupportedBrowser, BrowserConfig> = {
  chrome: {
    name: 'chrome',
    appName: 'Google Chrome',
    processName: 'Google Chrome',
    devToolsWindowPrefix: 'DevTools',
    openDevToolsShortcut: 'keystroke "j" using {command down, option down}',
    closeDevToolsShortcut: 'keystroke "j" using {command down, option down}',
    testAgentId: 'test-chrome-devtools',
  },
  safari: {
    name: 'safari',
    appName: 'Safari',
    processName: 'Safari',
    devToolsWindowPrefix: 'Web Inspector',
    openDevToolsShortcut: 'keystroke "c" using {command down, option down}',
    closeDevToolsShortcut: 'keystroke "c" using {command down, option down}',
    testAgentId: 'test-safari-devtools',
  },
  firefox: {
    name: 'firefox',
    appName: 'Firefox',
    processName: 'firefox',
    devToolsWindowPrefix: 'Developer Tools',
    openDevToolsShortcut: 'keystroke "k" using {command down, option down}',
    closeDevToolsShortcut: 'keystroke "k" using {command down, option down}',
    testAgentId: 'test-firefox-devtools',
  },
  edge: {
    name: 'edge',
    appName: 'Microsoft Edge',
    processName: 'Microsoft Edge',
    devToolsWindowPrefix: 'DevTools',
    openDevToolsShortcut: 'keystroke "j" using {command down, option down}',
    closeDevToolsShortcut: 'keystroke "j" using {command down, option down}',
    testAgentId: 'test-edge-devtools',
  },
};

const BROWSER_TOOLS = ['p1_browser', 'p1_desktop', 'p1_system'] as const;

interface ToolResult {
  success: boolean;
  response: string;
  error?: string;
  rawResult?: any;
  sessionId?: string;
  windowId?: string;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function checkServerHealth(): Promise<boolean> {
  try {
    const response = await fetch(`${SERVER_URL}/health`, { method: 'GET' });
    return response.ok;
  } catch {
    return false;
  }
}

async function isBrowserInstalled(browser: SupportedBrowser): Promise<boolean> {
  if (!IS_DARWIN) return false;
  const config = BROWSER_CONFIGS[browser];
  try {
    const { stdout } = await execAsync(
      `mdfind "kMDItemKind == 'Application'" | grep -i "${config.appName}" | head -1`
    );
    return stdout.trim().length > 0;
  } catch {
    return false;
  }
}

async function deleteTestAgent(agentId: string): Promise<void> {
  try {
    await fetch(`${SERVER_URL}/agents/${agentId}`, { method: 'DELETE' });
  } catch {
    // Ignore cleanup errors
  }
}

async function ensureTestAgent(agentId: string): Promise<boolean> {
  await deleteTestAgent(agentId);

  const toolContext = BROWSER_TOOLS.reduce(
    (acc, toolId) => {
      acc[toolId] = { requires_approval: false };
      return acc;
    },
    {} as Record<string, { requires_approval: boolean }>
  );

  const agentConfig = {
    id: agentId,
    name: `DevTools Test Agent (${agentId})`,
    shortDescription: 'Agent for testing DevTools JavaScript execution',
    provider: 'claude',
    model: 'claude-sonnet-4-20250514',
    systemPrompt: 'You are a test agent for browser automation.',
    hidden: true,
    toolIds: BROWSER_TOOLS,
    toolIdToAgentSpecificToolContext: toolContext,
  };

  try {
    const response = await fetch(`${SERVER_URL}/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(agentConfig),
    });

    if (!response.ok) {
      const text = await response.text();
      console.log(`Failed to create test agent ${agentId}: ${text}`);
      return false;
    }

    return true;
  } catch (error: any) {
    console.log(`Error creating test agent ${agentId}: ${error?.message ?? error}`);
    return false;
  }
}

async function executeToolAPI<T extends TypedToolId>(
  agentId: string,
  toolName: T,
  args: ToolInput<T>,
  sessionId?: string,
  options?: { reason?: string }
): Promise<ToolResult> {
  const runSessionId = sessionId ?? `test-session-${Date.now()}`;

  try {
    const { data: payload, response } = await executeTool({
      agentId,
      request: {
        params: {
          name: toolName,
          arguments: {
            ...args,
            x_aglit_ai_tool_reason: options?.reason || `E2E Test: ${toolName}`,
          },
        },
        _meta: {
          sessionId: runSessionId,
        },
      },
    });

    if (!response.ok) {
      const text = await response.text();
      return { success: false, response: '', error: `HTTP ${response.status}: ${text}` };
    }

    if (payload?.error) {
      return {
        success: false,
        response: '',
        error: payload.error.message || JSON.stringify(payload.error),
      };
    }

    const toolResult = payload?.result ?? payload;
    const content = toolResult?.content;
    let text = '';

    if (Array.isArray(content)) {
      text = content
        .filter((chunk: any) => chunk?.type === 'text' && typeof chunk?.text === 'string')
        .map((chunk: any) => chunk.text)
        .join('\n');
    } else if (typeof toolResult?.text === 'string') {
      text = toolResult.text;
    } else if (typeof content === 'string') {
      text = content;
    }

    const isError = toolResult?.isError === true;
    const returnedSessionId: string | undefined =
      (toolResult?._meta?.sessionId as string | undefined) ?? runSessionId;

    // Extract windowId from various locations
    let windowId: string | undefined = toolResult?._meta?.windowId;
    if (!windowId && text) {
      try {
        const jsonMatch = text.match(/\{[\s\S]*"windowId"[\s\S]*\}/);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]);
          windowId = parsed.windowId;
        }
      } catch {
        // Ignore parse errors
      }
    }

    return {
      success: !isError,
      response: text,
      error: isError ? text : undefined,
      rawResult: toolResult,
      sessionId: returnedSessionId,
      windowId,
    };
  } catch (error: any) {
    return { success: false, response: '', error: error.message };
  }
}

async function runAppleScript(script: string): Promise<string> {
  const { stdout } = await execAsync(`osascript -e '${script.replace(/'/g, "'\"'\"'")}'`);
  return stdout.trim();
}

async function isDevToolsVisible(browser: SupportedBrowser): Promise<boolean> {
  const config = BROWSER_CONFIGS[browser];
  try {
    const result = await runAppleScript(`
      tell application "System Events"
        if not (exists process "${config.processName}") then
          return "false"
        end if
        tell process "${config.processName}"
          set windowTitles to title of every window
          repeat with t in windowTitles
            if t starts with "${config.devToolsWindowPrefix}" then
              return "true"
            end if
          end repeat
          return "false"
        end tell
      end tell
    `);
    return result.toLowerCase() === 'true';
  } catch {
    return false;
  }
}

async function closeDevToolsIfOpen(browser: SupportedBrowser): Promise<void> {
  const config = BROWSER_CONFIGS[browser];
  const isOpen = await isDevToolsVisible(browser);
  if (isOpen) {
    await runAppleScript(`
      tell application "${config.appName}" to activate
      delay 0.3
      tell application "System Events"
        tell process "${config.processName}"
          ${config.closeDevToolsShortcut}
        end tell
      end tell
    `);
    await sleep(500);
  }
}

async function closeBrowser(browser: SupportedBrowser): Promise<void> {
  const config = BROWSER_CONFIGS[browser];
  try {
    await runAppleScript(`
      tell application "${config.appName}"
        if running then
          quit
        end if
      end tell
    `);
    await sleep(1000);
  } catch {
    // Ignore errors
  }
}

// Determine which browsers to test
function getBrowsersToTest(): SupportedBrowser[] {
  if (TARGET_BROWSER && TARGET_BROWSER in BROWSER_CONFIGS) {
    return [TARGET_BROWSER as SupportedBrowser];
  }
  return ['chrome', 'safari', 'firefox', 'edge'];
}

describeIfMac('DevTools JavaScript Execution', () => {
  jest.setTimeout(180000); // 3 minutes per test

  let serverAvailable = false;

  beforeAll(async () => {
    console.log(`Checking dev server at ${SERVER_URL}...`);
    serverAvailable = await checkServerHealth();
    if (!serverAvailable) {
      console.log('Dev server unavailable. Start it with "pnpm run dev" to run these tests.');
    }
  });

  const browsersToTest = getBrowsersToTest();

  describe.each(browsersToTest)('%s browser', (browser: SupportedBrowser) => {
    const config = BROWSER_CONFIGS[browser];
    let browserInstalled = false;
    let agentReady = false;
    let windowId: string | undefined;
    let sessionId: string | undefined;

    beforeAll(async () => {
      if (!serverAvailable) {
        console.log(`Skipping ${browser} tests - server not available`);
        return;
      }

      browserInstalled = await isBrowserInstalled(browser);
      if (!browserInstalled) {
        console.log(`Skipping ${browser} tests - browser not installed`);
        return;
      }

      console.log(`Setting up ${browser} test agent...`);
      agentReady = await ensureTestAgent(config.testAgentId);
      if (!agentReady) {
        console.log(`Failed to create test agent for ${browser}`);
        return;
      }

      // Navigate to test page
      console.log(`Navigating ${browser} to test page...`);
      const navResult = await executeToolAPI(
        config.testAgentId,
        'p1_browser',
        {
          action: 'navigate',
          url: 'https://example.com',
          browserType: browser,
        },
        undefined,
        { reason: `Test navigation for ${browser}` }
      );

      if (navResult.success) {
        windowId = navResult.windowId;
        sessionId = navResult.sessionId;
        console.log(`${browser} navigation successful, windowId: ${windowId}`);
      } else {
        console.log(`${browser} navigation failed: ${navResult.error}`);
      }

      await sleep(2000);
    }, 60000);

    afterAll(async () => {
      if (agentReady) {
        await deleteTestAgent(config.testAgentId);
      }
      // Optionally close browser after tests
      // await closeBrowser(browser);
    });

    it('should execute simple JavaScript', async () => {
      if (!serverAvailable) {
        return;
      }
      if (!browserInstalled) {
        throw new Error(`${browser} is not installed`);
      }
      if (!agentReady) {
        throw new Error(`Test agent for ${browser} could not be created`);
      }
      if (!windowId) {
        throw new Error(`${browser} navigation failed - no windowId`);
      }

      const jsResult = await executeToolAPI(
        config.testAgentId,
        'p1_browser',
        {
          action: 'execute_javascript',
          windowId,
          code: 'return 1 + 1',
        },
        sessionId,
        { reason: `Test simple math in ${browser}` }
      );

      console.log(`${browser} JS result:`, jsResult.success, jsResult.response.slice(0, 100));

      expect(jsResult.success).toBe(true);
      const containsTwo =
        jsResult.response.includes('2') ||
        JSON.stringify(jsResult.rawResult).includes('"returnValue":2');
      expect(containsTwo).toBe(true);
    });

    it('should execute DOM query', async () => {
      if (!serverAvailable) {
        return;
      }
      if (!browserInstalled) {
        throw new Error(`${browser} is not installed`);
      }
      if (!agentReady) {
        throw new Error(`Test agent for ${browser} could not be created`);
      }
      if (!windowId) {
        throw new Error(`${browser} navigation failed - no windowId`);
      }

      const jsResult = await executeToolAPI(
        config.testAgentId,
        'p1_browser',
        {
          action: 'execute_javascript',
          windowId,
          code: 'return document.querySelector("h1")?.textContent',
        },
        sessionId,
        { reason: `Test DOM query in ${browser}` }
      );

      console.log(`${browser} DOM result:`, jsResult.success, jsResult.response.slice(0, 100));

      expect(jsResult.success).toBe(true);
      const containsExample =
        jsResult.response.toLowerCase().includes('example') ||
        JSON.stringify(jsResult.rawResult).toLowerCase().includes('example');
      expect(containsExample).toBe(true);
    });

    it('should handle JavaScript errors gracefully', async () => {
      if (!serverAvailable) {
        return;
      }
      if (!browserInstalled) {
        throw new Error(`${browser} is not installed`);
      }
      if (!agentReady) {
        throw new Error(`Test agent for ${browser} could not be created`);
      }
      if (!windowId) {
        throw new Error(`${browser} navigation failed - no windowId`);
      }

      const jsResult = await executeToolAPI(
        config.testAgentId,
        'p1_browser',
        {
          action: 'execute_javascript',
          windowId,
          code: 'throw new Error("Test error from ' + browser + '")',
        },
        sessionId,
        { reason: `Test error handling in ${browser}` }
      );

      console.log(`${browser} error result:`, jsResult.success, jsResult.response.slice(0, 100));

      // The error should be captured
      const containsError =
        jsResult.response.toLowerCase().includes('error') ||
        jsResult.error?.toLowerCase().includes('error') ||
        JSON.stringify(jsResult.rawResult).toLowerCase().includes('error');
      expect(containsError).toBe(true);
    });

    it('should not toggle DevTools closed when already open', async () => {
      if (!serverAvailable) {
        return;
      }
      if (!browserInstalled) {
        throw new Error(`${browser} is not installed`);
      }
      if (!agentReady) {
        throw new Error(`Test agent for ${browser} could not be created`);
      }
      if (!windowId) {
        throw new Error(`${browser} navigation failed - no windowId`);
      }

      // Close DevTools first
      await closeDevToolsIfOpen(browser);
      await sleep(500);

      // First execution - may open DevTools
      await executeToolAPI(
        config.testAgentId,
        'p1_browser',
        {
          action: 'execute_javascript',
          windowId,
          code: 'return "first"',
        },
        sessionId,
        { reason: `First execution in ${browser}` }
      );

      await sleep(1000);

      // Second execution - should NOT close DevTools
      const secondResult = await executeToolAPI(
        config.testAgentId,
        'p1_browser',
        {
          action: 'execute_javascript',
          windowId,
          code: 'return "second"',
        },
        sessionId,
        { reason: `Second execution in ${browser}` }
      );

      console.log(`${browser} second execution:`, secondResult.success);

      expect(secondResult.success).toBe(true);
      const containsSecond =
        secondResult.response.includes('second') ||
        JSON.stringify(secondResult.rawResult).includes('second');
      expect(containsSecond).toBe(true);
    });

    it('should return complex objects', async () => {
      if (!serverAvailable) {
        return;
      }
      if (!browserInstalled) {
        throw new Error(`${browser} is not installed`);
      }
      if (!agentReady) {
        throw new Error(`Test agent for ${browser} could not be created`);
      }
      if (!windowId) {
        throw new Error(`${browser} navigation failed - no windowId`);
      }

      const jsResult = await executeToolAPI(
        config.testAgentId,
        'p1_browser',
        {
          action: 'execute_javascript',
          windowId,
          code: `
            const links = Array.from(document.querySelectorAll('a'));
            return {
              browser: '${browser}',
              linkCount: links.length,
              hrefs: links.map(a => a.href).slice(0, 3)
            };
          `,
        },
        sessionId,
        { reason: `Test complex return in ${browser}` }
      );

      console.log(`${browser} complex result:`, jsResult.success, jsResult.response.slice(0, 200));

      expect(jsResult.success).toBe(true);
      const containsBrowser =
        jsResult.response.includes(browser) || JSON.stringify(jsResult.rawResult).includes(browser);
      expect(containsBrowser).toBe(true);
    });

    it('should handle undefined and null returns', async () => {
      if (!serverAvailable) {
        return;
      }
      if (!browserInstalled) {
        throw new Error(`${browser} is not installed`);
      }
      if (!agentReady) {
        throw new Error(`Test agent for ${browser} could not be created`);
      }
      if (!windowId) {
        throw new Error(`${browser} navigation failed - no windowId`);
      }

      // Test undefined
      const undefinedResult = await executeToolAPI(
        config.testAgentId,
        'p1_browser',
        {
          action: 'execute_javascript',
          windowId,
          code: 'return undefined',
        },
        sessionId,
        { reason: `Test undefined in ${browser}` }
      );

      expect(undefinedResult.success).toBe(true);

      // Test null
      const nullResult = await executeToolAPI(
        config.testAgentId,
        'p1_browser',
        {
          action: 'execute_javascript',
          windowId,
          code: 'return null',
        },
        sessionId,
        { reason: `Test null in ${browser}` }
      );

      expect(nullResult.success).toBe(true);
    });
  });
});
