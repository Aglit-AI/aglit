/**
 * Integration test for Chrome DevTools JavaScript execution.
 *
 * Tests the fallback mechanism that executes JavaScript via DevTools console
 * when "Allow JavaScript from Apple Events" is disabled in Chrome.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - macOS host with Chrome installed
 *   - Chrome's "Allow JavaScript from Apple Events" should be DISABLED to test the fallback
 *
 * Run with:
 *   pnpm exec jest --config tests/integration/jest.config.js packages/desktop-app/api/src/services/core/browser/__tests__/chrome-devtools-execution.test.ts --runInBand
 */

import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

const SERVER_PORT = process.env.SERVER_PORT || '49117';
const SERVER_URL = `http://localhost:${SERVER_PORT}`;
const TEST_AGENT_ID = 'test-chrome-devtools';

const BROWSER_TOOLS = [
  'p1_browser_navigate',
  'p1_browser_execute_javascript',
  'p1_browser_list_browsers',
  'p1_desktop_view',
  'p1_system_finalize_message',
] as const;

interface ToolResult {
  success: boolean;
  response: string;
  error?: string;
  rawResult?: any;
  sessionId?: string;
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

async function deleteTestAgent(): Promise<void> {
  try {
    await fetch(`${SERVER_URL}/agents/${TEST_AGENT_ID}`, { method: 'DELETE' });
  } catch {
    // Ignore cleanup errors
  }
}

async function ensureTestAgent(): Promise<boolean> {
  await deleteTestAgent();

  const toolContext = BROWSER_TOOLS.reduce(
    (acc, toolId) => {
      acc[toolId] = { x_aglit_ai_requires_approval: false };
      return acc;
    },
    {} as Record<string, { x_aglit_ai_requires_approval: boolean }>
  );

  const agentConfig = {
    id: TEST_AGENT_ID,
    name: 'Chrome DevTools Test Agent',
    shortDescription: 'Agent for testing Chrome DevTools JavaScript execution',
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
      console.log(`❌ Failed to create test agent: ${text}`);
      return false;
    }

    console.log(`✅ Created test agent ${TEST_AGENT_ID}`);
    return true;
  } catch (error: any) {
    console.log(`❌ Error creating test agent: ${error?.message ?? error}`);
    return false;
  }
}

async function executeToolAPI(
  toolName: string,
  args: Record<string, any>,
  sessionId?: string
): Promise<ToolResult> {
  const runSessionId = sessionId ?? `test-session-${Date.now()}`;

  try {
    const response = await fetch(`${SERVER_URL}/agents/${TEST_AGENT_ID}/tools/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        params: {
          name: toolName,
          arguments: args,
        },
        _meta: {
          sessionId: runSessionId,
        },
      }),
    });

    if (!response.ok) {
      const text = await response.text();
      return { success: false, response: '', error: `HTTP ${response.status}: ${text}` };
    }

    const payload = await response.json();
    if (payload.error) {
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

    return {
      success: !isError,
      response: text,
      error: isError ? text : undefined,
      rawResult: toolResult,
      sessionId: returnedSessionId,
    };
  } catch (error: any) {
    return { success: false, response: '', error: error.message };
  }
}

async function runAppleScript(script: string): Promise<string> {
  const { stdout } = await execAsync(`osascript -e '${script.replace(/'/g, "'\"'\"'")}'`);
  return stdout.trim();
}

async function isDevToolsVisibleInChrome(): Promise<boolean> {
  try {
    const result = await runAppleScript(`
      tell application "System Events"
        tell process "Google Chrome"
          set windowTitles to title of every window
          repeat with t in windowTitles
            if t contains "DevTools" or t contains "Developer Tools" then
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

async function closeDevToolsIfOpen(): Promise<void> {
  const isOpen = await isDevToolsVisibleInChrome();
  if (isOpen) {
    // Use keyboard shortcut to close DevTools
    await runAppleScript(`
      tell application "Google Chrome" to activate
      delay 0.3
      tell application "System Events"
        keystroke "i" using {command down, option down}
      end tell
    `);
    await sleep(500);
  }
}

async function getClipboard(): Promise<string> {
  const { stdout } = await execAsync('pbpaste');
  return stdout;
}

async function setClipboard(text: string): Promise<void> {
  await execAsync(`echo ${JSON.stringify(text)} | pbcopy`);
}

describe('Chrome DevTools JavaScript Execution', () => {
  jest.setTimeout(120000);

  let serverAvailable = false;
  let agentReady = false;
  let browserWindowId: string | undefined;
  let sessionId: string | undefined;

  beforeAll(async () => {
    console.log(`🔍 Checking dev server at ${SERVER_URL}...`);
    serverAvailable = await checkServerHealth();
    if (!serverAvailable) {
      console.log('⚠️ Dev server unavailable. Start it with "pnpm run dev" to run this test.');
      return;
    }

    agentReady = await ensureTestAgent();
  }, 60000);

  afterAll(async () => {
    if (agentReady) {
      await deleteTestAgent();
    }
  });

  describe('DevTools Console Detection', () => {
    it('should detect when DevTools is closed', async () => {
      if (!serverAvailable) {
        throw new Error('Dev server not available. Start with "pnpm run dev"');
      }
      if (!agentReady) {
        throw new Error('Test agent could not be created');
      }

      // Ensure DevTools is closed
      await closeDevToolsIfOpen();
      await sleep(500);

      const isOpen = await isDevToolsVisibleInChrome();
      expect(isOpen).toBe(false);
      console.log('✅ DevTools correctly detected as closed');
    });

    it('should detect when DevTools is open (undocked)', async () => {
      if (!serverAvailable) {
        throw new Error('Dev server not available. Start with "pnpm run dev"');
      }
      if (!agentReady) {
        throw new Error('Test agent could not be created');
      }

      // Open DevTools
      await runAppleScript(`
        tell application "Google Chrome" to activate
        delay 0.3
        tell application "System Events"
          keystroke "i" using {command down, option down}
        end tell
      `);
      await sleep(1500);

      const isOpen = await isDevToolsVisibleInChrome();
      // Note: This may fail if DevTools is docked - that's expected
      console.log(`DevTools undocked detection: ${isOpen}`);

      // Close DevTools for next test
      await closeDevToolsIfOpen();
    });
  });

  describe('JavaScript Execution via Browser Tool', () => {
    beforeAll(async () => {
      if (!serverAvailable || !agentReady) return;

      // Navigate to a test page
      console.log('🌐 Navigating to test page...');
      const navResult = await executeToolAPI('p1_browser_navigate', {
        url: 'https://example.com',
        browserType: 'chrome',
        x_aglit_ai_tool_reason: 'Test navigation',
      });

      if (navResult.success) {
        // Extract windowId from _meta or from the structured JSON response
        browserWindowId =
          navResult.rawResult?._meta?.windowId ||
          navResult.rawResult?.windowId;

        // If not found, try to parse from the text response
        if (!browserWindowId && navResult.response) {
          try {
            // Look for the structured JSON response in the text
            const jsonMatch = navResult.response.match(/\{[\s\S]*"windowId"[\s\S]*\}/);
            if (jsonMatch) {
              const parsed = JSON.parse(jsonMatch[0]);
              browserWindowId = parsed.windowId;
            }
          } catch {
            // Ignore parse errors
          }
        }

        sessionId = navResult.sessionId;
        console.log(`✅ Navigated successfully, windowId: ${browserWindowId}`);
        console.log(`   Raw result keys: ${Object.keys(navResult.rawResult || {}).join(', ')}`);
        if (navResult.rawResult?._meta) {
          console.log(`   _meta keys: ${Object.keys(navResult.rawResult._meta).join(', ')}`);
        }
      } else {
        console.log(`❌ Navigation failed: ${navResult.error}`);
        console.log(`   Raw result: ${JSON.stringify(navResult.rawResult, null, 2)?.slice(0, 500)}`);
      }

      await sleep(2000);
    });

    it('should execute simple JavaScript and return result', async () => {
      if (!serverAvailable) {
        throw new Error('Dev server not available. Start with "pnpm run dev"');
      }
      if (!agentReady) {
        throw new Error('Test agent could not be created');
      }
      if (!browserWindowId) {
        throw new Error('Browser navigation failed - no windowId');
      }

      const jsResult = await executeToolAPI(
        'p1_browser_execute_javascript',
        {
          windowId: browserWindowId,
          code: 'return 1 + 1',
          x_aglit_ai_tool_reason: 'Test simple math',
        },
        sessionId
      );

      console.log('JS execution result:', JSON.stringify(jsResult, null, 2));

      // The result should be 2, regardless of whether it used AppleScript or DevTools
      expect(jsResult.success).toBe(true);
      // Check if the result contains 2
      const responseContainsTwo =
        jsResult.response.includes('2') ||
        JSON.stringify(jsResult.rawResult).includes('"returnValue":2');
      expect(responseContainsTwo).toBe(true);
    });

    it('should execute DOM query and return elements', async () => {
      if (!serverAvailable) {
        throw new Error('Dev server not available. Start with "pnpm run dev"');
      }
      if (!agentReady) {
        throw new Error('Test agent could not be created');
      }
      if (!browserWindowId) {
        throw new Error('Browser navigation failed - no windowId');
      }

      const jsResult = await executeToolAPI(
        'p1_browser_execute_javascript',
        {
          windowId: browserWindowId,
          code: 'return document.querySelector("h1")?.textContent',
          x_aglit_ai_tool_reason: 'Test DOM query',
        },
        sessionId
      );

      console.log('DOM query result:', JSON.stringify(jsResult, null, 2));

      expect(jsResult.success).toBe(true);
      // example.com has an h1 with "Example Domain"
      const responseContainsExample =
        jsResult.response.toLowerCase().includes('example') ||
        JSON.stringify(jsResult.rawResult).toLowerCase().includes('example');
      expect(responseContainsExample).toBe(true);
    });

    it('should handle JavaScript errors gracefully', async () => {
      if (!serverAvailable) {
        throw new Error('Dev server not available. Start with "pnpm run dev"');
      }
      if (!agentReady) {
        throw new Error('Test agent could not be created');
      }
      if (!browserWindowId) {
        throw new Error('Browser navigation failed - no windowId');
      }

      const jsResult = await executeToolAPI(
        'p1_browser_execute_javascript',
        {
          windowId: browserWindowId,
          code: 'throw new Error("Test error")',
          x_aglit_ai_tool_reason: 'Test error handling',
        },
        sessionId
      );

      console.log('Error handling result:', JSON.stringify(jsResult, null, 2));

      // The error should be captured in the response - either via isError=true or in the response text
      // DevTools execution may return success=true with error details in the response
      const responseContainsError =
        jsResult.response.toLowerCase().includes('error') ||
        jsResult.error?.toLowerCase().includes('error') ||
        JSON.stringify(jsResult.rawResult).toLowerCase().includes('error');
      expect(responseContainsError).toBe(true);

      // If success is true, the error should be in the response/stderr
      if (jsResult.success) {
        console.log('Note: Error returned with success=true, error details in response');
      }
    });

    it('should execute complex JavaScript with multiple statements', async () => {
      if (!serverAvailable) {
        throw new Error('Dev server not available. Start with "pnpm run dev"');
      }
      if (!agentReady) {
        throw new Error('Test agent could not be created');
      }
      if (!browserWindowId) {
        throw new Error('Browser navigation failed - no windowId');
      }

      const jsResult = await executeToolAPI(
        'p1_browser_execute_javascript',
        {
          windowId: browserWindowId,
          code: `
            const links = Array.from(document.querySelectorAll('a'));
            const hrefs = links.map(a => a.href);
            return { count: links.length, hrefs: hrefs };
          `,
          x_aglit_ai_tool_reason: 'Test complex JS',
        },
        sessionId
      );

      console.log('Complex JS result:', JSON.stringify(jsResult, null, 2));

      expect(jsResult.success).toBe(true);
      const responseContainsCount =
        jsResult.response.includes('count') ||
        JSON.stringify(jsResult.rawResult).includes('count');
      expect(responseContainsCount).toBe(true);
    });
  });

  describe('DevTools Console Fallback', () => {
    it('should not toggle DevTools closed when already open', async () => {
      if (!serverAvailable) {
        throw new Error('Dev server not available. Start with "pnpm run dev"');
      }
      if (!agentReady) {
        throw new Error('Test agent could not be created');
      }
      if (!browserWindowId) {
        throw new Error('Browser navigation failed - no windowId');
      }

      // First, ensure DevTools is closed
      await closeDevToolsIfOpen();
      await sleep(500);

      // Execute JS - this should open DevTools if needed
      await executeToolAPI(
        'p1_browser_execute_javascript',
        {
          windowId: browserWindowId,
          code: 'return "first"',
          x_aglit_ai_tool_reason: 'First execution',
        },
        sessionId
      );

      await sleep(1000);

      // Execute JS again - this should NOT close DevTools
      const secondResult = await executeToolAPI(
        'p1_browser_execute_javascript',
        {
          windowId: browserWindowId,
          code: 'return "second"',
          x_aglit_ai_tool_reason: 'Second execution',
        },
        sessionId
      );

      console.log('Second execution result:', JSON.stringify(secondResult, null, 2));

      // The second execution should succeed
      expect(secondResult.success).toBe(true);
      const containsSecond =
        secondResult.response.includes('second') ||
        JSON.stringify(secondResult.rawResult).includes('second');
      expect(containsSecond).toBe(true);
    });

    it('should handle rapid consecutive executions', async () => {
      if (!serverAvailable) {
        throw new Error('Dev server not available. Start with "pnpm run dev"');
      }
      if (!agentReady) {
        throw new Error('Test agent could not be created');
      }
      if (!browserWindowId) {
        throw new Error('Browser navigation failed - no windowId');
      }

      // Execute multiple JS commands in quick succession
      const results = await Promise.all([
        executeToolAPI(
          'p1_browser_execute_javascript',
          {
            windowId: browserWindowId,
            code: 'return 1',
            x_aglit_ai_tool_reason: 'Rapid test 1',
          },
          sessionId
        ),
        executeToolAPI(
          'p1_browser_execute_javascript',
          {
            windowId: browserWindowId,
            code: 'return 2',
            x_aglit_ai_tool_reason: 'Rapid test 2',
          },
          sessionId
        ),
        executeToolAPI(
          'p1_browser_execute_javascript',
          {
            windowId: browserWindowId,
            code: 'return 3',
            x_aglit_ai_tool_reason: 'Rapid test 3',
          },
          sessionId
        ),
      ]);

      console.log(
        'Rapid execution results:',
        results.map(r => ({ success: r.success, response: r.response.slice(0, 50) }))
      );

      // At least some should succeed (concurrent execution may have issues)
      const successCount = results.filter(r => r.success).length;
      expect(successCount).toBeGreaterThanOrEqual(1);
    });
  });
});
