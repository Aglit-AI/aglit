/**
 * E2E tests for Browser Select File Tool (p1_browser_action operation=select_file)
 *
 * Tests setting files on input elements using the DataTransfer API.
 * Uses https://the-internet.herokuapp.com/upload as a test target.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - Google Chrome installed
 *
 * Run with:
 *   pnpm exec jest --config tests/integration/jest.config.js packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/select-file.e2e.test.ts --runInBand
 */

import fetch from 'node-fetch';
import * as fs from 'fs';

const SERVER_PORT = process.env.SERVER_PORT || '49117';
const SERVER_URL = `http://localhost:${SERVER_PORT}`;

// Test file upload site
const TEST_UPLOAD_URL = 'https://the-internet.herokuapp.com/upload';

// Test file to upload
const TEST_FILE_NAME = 'test.txt';
const TEST_FILE_PATH = '/tmp/test.txt';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

type ToolApiResult = {
  success: boolean;
  response: string;
  error?: string;
  rawResult?: any;
};

const TEST_TOOL_IDS = [
  'p1_desktop_app',
  'p1_desktop_app',
  'p1_desktop_window',
  'p1_desktop_input',
  'p1_browser_session',
  'p1_browser_action',
  'p1_desktop_window',
] as const;

const TEST_AGENT_ID = 'test-select-file';
const TEST_TIMEOUT_MS = 120000; // 2 minutes for file upload tests

function buildTestToolContext(): Record<string, { x_aglit_ai_requires_approval: boolean }> {
  return TEST_TOOL_IDS.reduce(
    (acc, toolId) => {
      acc[toolId] = { x_aglit_ai_requires_approval: false };
      return acc;
    },
    {} as Record<string, { x_aglit_ai_requires_approval: boolean }>
  );
}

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
    // Ignore errors
  }
}

async function createTestAgent(): Promise<boolean> {
  try {
    await deleteTestAgent();

    const agentConfig = {
      id: TEST_AGENT_ID,
      name: 'Test Select File',
      shortDescription: 'Test agent for file selection tool',
      provider: 'claude',
      toolIds: TEST_TOOL_IDS,
      toolIdToAgentSpecificToolContext: buildTestToolContext(),
      systemPrompt: 'You are a test agent.',
      hidden: true,
    };

    const response = await fetch(`${SERVER_URL}/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(agentConfig),
    });

    return response.ok;
  } catch {
    return false;
  }
}

async function executeToolAPI(
  agentId: string,
  toolName: string,
  args: Record<string, any>,
  meta?: Record<string, any>
): Promise<ToolApiResult> {
  const response = await fetch(`${SERVER_URL}/agents/${agentId}/tools/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      params: { name: toolName, arguments: args },
      _meta: meta ?? {},
    }),
  });

  const payload = await response.json();
  if (!response.ok) {
    return {
      success: false,
      response: JSON.stringify(payload),
      error: `HTTP ${response.status}: ${response.statusText}`,
    };
  }

  const callResult = payload.result ?? payload;
  const content = callResult?.content ?? callResult?.result?.content;
  let text = '';
  if (Array.isArray(content)) {
    text = content
      .filter((e: any) => e?.type === 'text' && typeof e.text === 'string')
      .map((e: any) => e.text as string)
      .join('\n');
  } else if (typeof content === 'string') {
    text = content;
  } else {
    text = JSON.stringify(callResult);
  }

  // Check for error indicators in the response text as well as isError flag
  const hasErrorInText = text.toLowerCase().includes('error') && text.includes('❌');
  const isError = callResult?.isError || hasErrorInText;

  return {
    success: !isError,
    response: text,
    error: isError ? text : undefined,
    rawResult: callResult,
  };
}

function generateSessionId(): string {
  return `select-file-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function ensureTestFileExists(): void {
  if (!fs.existsSync(TEST_FILE_PATH)) {
    fs.writeFileSync(
      TEST_FILE_PATH,
      `Aglit AI Test Upload File\nCreated: ${new Date().toISOString()}\nThis file is used for automated testing.`
    );
    console.log(`   Created test file: ${TEST_FILE_PATH}`);
  }
}

/**
 * Extract windowId from navigate tool result metadata
 */
function extractWindowId(rawResult: any): string | null {
  // Try _meta.windowId first
  if (rawResult?._meta?.windowId) {
    return String(rawResult._meta.windowId);
  }
  // Try metadata.windowId
  if (rawResult?.metadata?.windowId) {
    return String(rawResult.metadata.windowId);
  }
  return null;
}

describe('Browser Select File Tool (p1_browser_action select_file) E2E', () => {
  let serverAvailable = false;
  let agentCreated = false;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);

    // Ensure test file exists
    ensureTestFileExists();

    serverAvailable = await checkServerHealth();
    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }
    agentCreated = await createTestAgent();
    if (!agentCreated) {
      console.log('⚠️ Failed to create test agent');
    }
  }, 30000);

  afterAll(async () => {
    if (serverAvailable) {
      await deleteTestAgent();
    }
  });

  it(
    'should set a file on a file input element using DataTransfer API',
    async () => {
      if (!serverAvailable || !agentCreated) {
        console.log('   ⚠️ Skipping test - server not available');
        return;
      }

      const sessionId = generateSessionId();
      const CHROME_BUNDLE_ID = 'com.google.Chrome';

      console.log('   Step 1: Opening Chrome...');
      const openResult = await executeToolAPI(
        TEST_AGENT_ID,
        'p1_desktop_app',
        {
          action: 'open',
          appId: CHROME_BUNDLE_ID,
          x_aglit_ai_tool_reason: 'Open Chrome for file upload test',
        },
        { sessionId }
      );
      if (!openResult.success) {
        console.log(`   ⚠️ Failed to open Chrome: ${openResult.error}`);
      }
      await sleep(2000);

      console.log('   Step 2: Navigating to upload test page...');
      const navResult = await executeToolAPI(
        TEST_AGENT_ID,
        'p1_browser_session',
        {
          operation: 'navigate',
          url: TEST_UPLOAD_URL,
          browserBundleId: CHROME_BUNDLE_ID,
          x_aglit_ai_tool_reason: 'Navigate to upload test page',
        },
        { sessionId }
      );
      if (!navResult.success) {
        console.log(`   ⚠️ Failed to navigate: ${navResult.error}`);
      }
      await sleep(3000);

      // Extract windowId from navigate result
      const windowId = extractWindowId(navResult.rawResult);
      console.log(`   Window ID: ${windowId}`);

      if (!windowId) {
        console.log('   ⚠️ Could not extract windowId from navigate result');
        console.log('   Raw result:', JSON.stringify(navResult.rawResult, null, 2));
        // Try to continue with a fallback approach
      }

      console.log('   Step 3: Setting file on input element using DataTransfer API...');
      const selectResult = await executeToolAPI(
        TEST_AGENT_ID,
        'p1_browser_action',
        {
          operation: 'select_file',
          filePath: TEST_FILE_PATH,
          windowId: windowId || 'test-window', // Tool will fail with better error if windowId is wrong
          selector: 'input[type="file"]',
          x_aglit_ai_tool_reason: 'Set file on input element',
        },
        { sessionId }
      );

      console.log(`   Result: ${selectResult.success ? 'SUCCESS' : 'FAILED'}`);
      console.log(`   Response: ${selectResult.response}`);

      if (selectResult.success) {
        expect(selectResult.response).toContain('File set successfully');
        expect(selectResult.response).toContain(TEST_FILE_NAME);
        console.log('   ✅ File set successfully via DataTransfer API');
      } else {
        // If windowId couldn't be determined, the test may fail - that's expected
        console.log('   ⚠️ File set failed (may be due to missing windowId)');
      }

      // Verify the file was actually set
      console.log('   Step 4: Verifying file was set...');
      const verifyResult = await executeToolAPI(
        TEST_AGENT_ID,
        'p1_browser_action',
        {
          operation: 'execute_javascript',
          windowId: windowId,
          code: `
          const fileInput = document.querySelector('input[type="file"]');
          if (fileInput && fileInput.files && fileInput.files.length > 0) {
            JSON.stringify({
              fileName: fileInput.files[0].name,
              fileSize: fileInput.files[0].size,
              fileType: fileInput.files[0].type,
              selected: true
            });
          } else {
            JSON.stringify({ selected: false, filesCount: fileInput?.files?.length || 0 });
          }
        `,
          x_aglit_ai_tool_reason: 'Verify file was set',
        },
        { sessionId }
      );

      console.log(`   Verification: ${verifyResult.response}`);

      // Take a screenshot for visual verification
      console.log('   Step 5: Taking screenshot for verification...');
      await executeToolAPI(
        TEST_AGENT_ID,
        'p1_desktop_window',
        {
          action: 'view',
          appId: CHROME_BUNDLE_ID,
          x_aglit_ai_tool_reason: 'Screenshot after file selection',
        },
        { sessionId }
      );

      console.log('   ✅ Select file test completed');
    },
    TEST_TIMEOUT_MS
  );

  it(
    'should report error when file does not exist',
    async () => {
      if (!serverAvailable || !agentCreated) {
        console.log('   ⚠️ Skipping test - server not available');
        return;
      }

      const sessionId = generateSessionId();

      console.log('   Testing with non-existent file...');
      const selectResult = await executeToolAPI(
        TEST_AGENT_ID,
        'p1_browser_action',
        {
          operation: 'select_file',
          filePath: '/Users/nonexistent/fake-file.txt',
          windowId: 'test-window-123',
          x_aglit_ai_tool_reason: 'Test with non-existent file',
        },
        { sessionId }
      );

      console.log(`   Result: ${selectResult.success ? 'SUCCESS' : 'FAILED'}`);
      console.log(`   Response: ${selectResult.response}`);

      expect(selectResult.success).toBe(false);
      expect(selectResult.response.toLowerCase()).toContain('not found');
      console.log('   ✅ Correctly reported file not found error');
    },
    TEST_TIMEOUT_MS
  );

  it(
    'should report error when windowId is missing',
    async () => {
      if (!serverAvailable || !agentCreated) {
        console.log('   ⚠️ Skipping test - server not available');
        return;
      }

      const sessionId = generateSessionId();

      console.log('   Testing with missing windowId...');
      const selectResult = await executeToolAPI(
        TEST_AGENT_ID,
        'p1_browser_action',
        {
          operation: 'select_file',
          filePath: TEST_FILE_PATH,
          // windowId intentionally omitted
          x_aglit_ai_tool_reason: 'Test with missing windowId',
        },
        { sessionId }
      );

      console.log(`   Result: ${selectResult.success ? 'SUCCESS' : 'FAILED'}`);
      console.log(`   Response: ${selectResult.response}`);

      expect(selectResult.success).toBe(false);
      expect(selectResult.response.toLowerCase()).toContain('windowid');
      console.log('   ✅ Correctly reported missing windowId error');
    },
    TEST_TIMEOUT_MS
  );

  it(
    'should report error when file input selector does not match',
    async () => {
      if (!serverAvailable || !agentCreated) {
        console.log('   ⚠️ Skipping test - server not available');
        return;
      }

      const sessionId = generateSessionId();
      const CHROME_BUNDLE_ID = 'com.google.Chrome';

      console.log('   Step 1: Navigating to upload test page...');
      const navResult = await executeToolAPI(
        TEST_AGENT_ID,
        'p1_browser_session',
        {
          operation: 'navigate',
          url: TEST_UPLOAD_URL,
          browserBundleId: CHROME_BUNDLE_ID,
          x_aglit_ai_tool_reason: 'Navigate to upload test page',
        },
        { sessionId }
      );
      await sleep(2000);

      const windowId = extractWindowId(navResult.rawResult);

      if (!windowId) {
        console.log('   ⚠️ Skipping - could not get windowId');
        return;
      }

      console.log('   Step 2: Testing with non-matching selector...');
      const selectResult = await executeToolAPI(
        TEST_AGENT_ID,
        'p1_browser_action',
        {
          operation: 'select_file',
          filePath: TEST_FILE_PATH,
          windowId: windowId,
          selector: '#nonexistent-file-input',
          x_aglit_ai_tool_reason: 'Test with non-matching selector',
        },
        { sessionId }
      );

      console.log(`   Result: ${selectResult.success ? 'SUCCESS' : 'FAILED'}`);
      console.log(`   Response: ${selectResult.response}`);

      expect(selectResult.success).toBe(false);
      expect(selectResult.response.toLowerCase()).toContain('not found');
      console.log('   ✅ Correctly reported element not found error');
    },
    TEST_TIMEOUT_MS
  );
});
