/**
 * Integration test for Playwright JavaScript execution.
 *
 * This test explicitly exercises the Playwright code path in browser-automation-service.ts
 * by using a sandboxed browser profile with allowedOrigins. This forces the system to use
 * Playwright instead of OSA (AppleScript) on macOS.
 *
 * The Playwright code path is at browser-automation-service.ts:864-886:
 *   const playwrightSession = this.getSessionByWindowIdentifier(windowId);
 *   if (playwrightSession) {
 *     const returnValue = await playwrightSession.page.evaluate(...);
 *     return { success: true, returnValue };
 *   }
 *
 * Prerequisites:
 *   - Desktop dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config tests/integration/jest.config.js tests/integration/browser/playwright-execute-javascript.test.ts --runInBand
 */

const SERVER_PORT = process.env.SERVER_PORT || '49117';
const SERVER_URL = `http://localhost:${SERVER_PORT}`;
const TEST_AGENT_ID = 'test-playwright-js-execution';

// Sandboxed browser profile that forces Playwright usage
const SANDBOXED_BROWSER_PROFILE = {
  id: 'browser-profile-test-playwright-sandbox',
  slug: 'test-playwright-sandbox',
  name: 'Test Playwright Sandbox',
  description: 'Test profile that forces Playwright browser for JavaScript execution tests.',
  version: 1,
  settings: {
    securitySettings: {
      // Having allowedOrigins triggers Playwright instead of OSA on macOS
      allowedOrigins: [
        'https://example.com/*',
        'https://*.example.com/*',
      ],
    },
  },
};

const BROWSER_TOOL_IDS = ['p1_browser_session', 'p1_browser_action'] as const;

interface ToolResult {
  success: boolean;
  response: string;
  error?: string;
  rawResult?: any;
  sessionId?: string;
  windowId?: string;
}

interface ServerHealthStatus {
  available: boolean;
  reason?: string;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function checkServerHealth(): Promise<ServerHealthStatus> {
  try {
    const response = await fetch(`${SERVER_URL}/health`, { method: 'GET' });
    if (!response.ok) {
      return { available: false, reason: `Health check returned ${response.status}` };
    }
    return { available: true };
  } catch (error: any) {
    return { available: false, reason: error.message || 'Connection failed' };
  }
}

async function createBrowserProfile(): Promise<boolean> {
  try {
    // First try to delete if exists
    await fetch(`${SERVER_URL}/browser-profiles/${SANDBOXED_BROWSER_PROFILE.id}`, {
      method: 'DELETE',
    });

    const response = await fetch(`${SERVER_URL}/browser-profiles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(SANDBOXED_BROWSER_PROFILE),
    });

    if (!response.ok) {
      const text = await response.text();
      console.log(`Failed to create browser profile: ${text}`);
      return false;
    }

    console.log(`Created sandboxed browser profile: ${SANDBOXED_BROWSER_PROFILE.id}`);
    return true;
  } catch (error: any) {
    console.log(`Error creating browser profile: ${error.message}`);
    return false;
  }
}

async function deleteBrowserProfile(): Promise<void> {
  try {
    await fetch(`${SERVER_URL}/browser-profiles/${SANDBOXED_BROWSER_PROFILE.id}`, {
      method: 'DELETE',
    });
  } catch {
    // Ignore cleanup errors
  }
}

async function createTestAgent(): Promise<boolean> {
  // First delete if exists
  await deleteTestAgent();

  const toolContext = BROWSER_TOOL_IDS.reduce(
    (acc, toolId) => {
      acc[toolId] = { x_aglit_ai_requires_approval: false };
      return acc;
    },
    {} as Record<string, { x_aglit_ai_requires_approval: boolean }>
  );

  const agentConfig = {
    id: TEST_AGENT_ID,
    name: 'Playwright JS Execution Test Agent',
    shortDescription: 'Agent for testing Playwright JavaScript execution path',
    provider: 'claude',
    model: 'claude-sonnet-4-20250514',
    systemPrompt: 'You are a test agent for Playwright browser automation.',
    hidden: true,
    toolIds: BROWSER_TOOL_IDS,
    toolIdToAgentSpecificToolContext: toolContext,
    // Use the sandboxed browser profile to force Playwright
    securityConfig: {
      browserProfileId: SANDBOXED_BROWSER_PROFILE.id,
    },
  };

  try {
    const response = await fetch(`${SERVER_URL}/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(agentConfig),
    });

    if (!response.ok) {
      const text = await response.text();
      console.log(`Failed to create test agent: ${text}`);
      return false;
    }

    console.log(`Created test agent: ${TEST_AGENT_ID}`);
    return true;
  } catch (error: any) {
    console.log(`Error creating test agent: ${error.message}`);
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

async function executeToolAPI(
  toolName: string,
  args: Record<string, any>,
  sessionId?: string
): Promise<ToolResult> {
  // Use 'hidden' as default to prevent tests from appearing in recent conversations
  const runSessionId = sessionId ?? 'hidden';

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

describe('Playwright JavaScript Execution', () => {
  jest.setTimeout(180000); // 3 minutes

  let serverHealth: ServerHealthStatus;
  let profileCreated = false;
  let agentCreated = false;
  let windowId: string | undefined;
  let sessionId: string | undefined;

  beforeAll(async () => {
    console.log(`\n🔍 Checking dev server at ${SERVER_URL}...`);
    serverHealth = await checkServerHealth();

    if (!serverHealth.available) {
      console.log(`\n⚠️ Server not available: ${serverHealth.reason}`);
      console.log('   Start the dev server with: pnpm run dev');
      console.log('   Tests will be skipped.\n');
      return;
    }

    console.log('✅ Server is available');

    // Create sandboxed browser profile
    console.log('📋 Creating sandboxed browser profile...');
    profileCreated = await createBrowserProfile();
    if (!profileCreated) {
      console.log('⚠️ Failed to create browser profile');
      return;
    }

    // Create test agent with sandboxed profile
    console.log('🤖 Creating test agent with sandboxed profile...');
    agentCreated = await createTestAgent();
    if (!agentCreated) {
      console.log('⚠️ Failed to create test agent');
      return;
    }

    // Navigate to test page to establish Playwright session
    console.log('🌐 Navigating to test page (this creates a Playwright session)...');
    const navResult = await executeToolAPI('p1_browser_session', {
      operation: 'navigate',
      url: 'https://example.com',
      x_aglit_ai_tool_reason: 'Navigate to test page for Playwright JS execution',
    });

    if (navResult.success) {
      windowId = navResult.windowId;
      sessionId = navResult.sessionId;
      console.log(`✅ Navigation successful, windowId: ${windowId}`);
    } else {
      console.log(`❌ Navigation failed: ${navResult.error}`);
    }

    await sleep(2000);
  }, 90000);

  afterAll(async () => {
    if (agentCreated) {
      await deleteTestAgent();
      console.log('🧹 Deleted test agent');
    }
    if (profileCreated) {
      await deleteBrowserProfile();
      console.log('🧹 Deleted browser profile');
    }
  });

  /**
   * Helper to skip tests properly when server isn't available.
   * This ensures tests are marked as skipped (not passed) when prerequisites aren't met.
   */
  function requireServerAndSession(): void {
    if (!serverHealth.available) {
      throw new Error(
        `Server not available: ${serverHealth.reason}. Start with "pnpm run dev".`
      );
    }
    if (!profileCreated) {
      throw new Error('Browser profile creation failed');
    }
    if (!agentCreated) {
      throw new Error('Test agent creation failed');
    }
    if (!windowId) {
      throw new Error('Browser navigation failed - no Playwright session');
    }
  }

  describe('Playwright page.evaluate() execution', () => {
    it('should execute simple arithmetic via Playwright', async () => {
      requireServerAndSession();

      const result = await executeToolAPI(
        'p1_browser_action',
        {
          operation: 'execute_javascript',
          windowId,
          code: 'return 2 + 2',
          x_aglit_ai_tool_reason: 'Test simple arithmetic in Playwright',
        },
        sessionId
      );

      console.log('Arithmetic result:', result.success, result.response.slice(0, 100));

      expect(result.success).toBe(true);
      const containsFour =
        result.response.includes('4') ||
        JSON.stringify(result.rawResult).includes('"result":4');
      expect(containsFour).toBe(true);
    });

    it('should execute DOM queries via Playwright', async () => {
      requireServerAndSession();

      const result = await executeToolAPI(
        'p1_browser_action',
        {
          operation: 'execute_javascript',
          windowId,
          code: 'return document.querySelector("h1")?.textContent',
          x_aglit_ai_tool_reason: 'Test DOM query in Playwright',
        },
        sessionId
      );

      console.log('DOM query result:', result.success, result.response.slice(0, 100));

      expect(result.success).toBe(true);
      // example.com has an h1 with "Example Domain"
      const containsExample =
        result.response.toLowerCase().includes('example') ||
        JSON.stringify(result.rawResult).toLowerCase().includes('example');
      expect(containsExample).toBe(true);
    });

    it('should return complex objects from Playwright', async () => {
      requireServerAndSession();

      const result = await executeToolAPI(
        'p1_browser_action',
        {
          operation: 'execute_javascript',
          windowId,
          code: `
            return {
              title: document.title,
              url: window.location.href,
              linkCount: document.querySelectorAll('a').length,
              hasH1: !!document.querySelector('h1')
            };
          `,
          x_aglit_ai_tool_reason: 'Test complex object return in Playwright',
        },
        sessionId
      );

      console.log('Complex object result:', result.success, result.response.slice(0, 200));

      expect(result.success).toBe(true);
      expect(result.response).toContain('title');
      expect(result.response).toContain('url');
      expect(result.response).toContain('linkCount');
    });

    it('should handle async JavaScript in Playwright', async () => {
      requireServerAndSession();

      const result = await executeToolAPI(
        'p1_browser_action',
        {
          operation: 'execute_javascript',
          windowId,
          code: `
            return await new Promise(resolve => {
              setTimeout(() => resolve({ delayed: true, timestamp: Date.now() }), 100);
            });
          `,
          x_aglit_ai_tool_reason: 'Test async JavaScript in Playwright',
        },
        sessionId
      );

      console.log('Async result:', result.success, result.response.slice(0, 150));

      expect(result.success).toBe(true);
      expect(result.response).toContain('delayed');
      expect(result.response).toContain('true');
    });

    it('should handle JavaScript errors gracefully in Playwright', async () => {
      requireServerAndSession();

      const result = await executeToolAPI(
        'p1_browser_action',
        {
          operation: 'execute_javascript',
          windowId,
          code: 'throw new Error("Intentional test error from Playwright")',
          x_aglit_ai_tool_reason: 'Test error handling in Playwright',
        },
        sessionId
      );

      console.log('Error handling result:', result.success, result.response.slice(0, 150));

      // The error should be captured
      const containsError =
        result.response.toLowerCase().includes('error') ||
        result.error?.toLowerCase().includes('error') ||
        JSON.stringify(result.rawResult).toLowerCase().includes('error');
      expect(containsError).toBe(true);
    });

    it('should handle undefined and null returns in Playwright', async () => {
      requireServerAndSession();

      const undefinedResult = await executeToolAPI(
        'p1_browser_action',
        {
          operation: 'execute_javascript',
          windowId,
          code: 'return undefined',
          x_aglit_ai_tool_reason: 'Test undefined return in Playwright',
        },
        sessionId
      );
      expect(undefinedResult.success).toBe(true);

      const nullResult = await executeToolAPI(
        'p1_browser_action',
        {
          operation: 'execute_javascript',
          windowId,
          code: 'return null',
          x_aglit_ai_tool_reason: 'Test null return in Playwright',
        },
        sessionId
      );
      expect(nullResult.success).toBe(true);
    });

    it('should execute multiple statements in Playwright', async () => {
      requireServerAndSession();

      const result = await executeToolAPI(
        'p1_browser_action',
        {
          operation: 'execute_javascript',
          windowId,
          code: `
            const links = Array.from(document.querySelectorAll('a'));
            const hrefs = links.map(a => a.href);
            const paragraphs = document.querySelectorAll('p').length;
            return { hrefs, paragraphs, linkCount: links.length };
          `,
          x_aglit_ai_tool_reason: 'Test multi-statement JS in Playwright',
        },
        sessionId
      );

      console.log('Multi-statement result:', result.success, result.response.slice(0, 200));

      expect(result.success).toBe(true);
      expect(result.response).toContain('hrefs');
      expect(result.response).toContain('paragraphs');
    });
  });

  describe('Playwright session verification', () => {
    it('should be using a sandboxed browser profile', async () => {
      requireServerAndSession();

      // Verify that the agent is configured with the sandboxed profile
      const response = await fetch(`${SERVER_URL}/agents/${TEST_AGENT_ID}`);
      const agent = await response.json();

      expect(agent.securityConfig?.browserProfileId).toBe(SANDBOXED_BROWSER_PROFILE.id);
    });

    it('should list the browser session', async () => {
      requireServerAndSession();

      const result = await executeToolAPI(
        'p1_browser_session',
        {
          operation: 'list',
          x_aglit_ai_tool_reason: 'Verify Playwright session exists',
        },
        sessionId
      );

      console.log('Browser list:', result.response.slice(0, 300));

      expect(result.success).toBe(true);
      // Should show at least one browser session
      expect(
        result.response.includes('example.com') ||
        result.response.includes(windowId!) ||
        result.response.includes('session')
      ).toBe(true);
    });
  });
});
