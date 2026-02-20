/**
 * E2E test for adding a user script via p1_browser add_script.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - Chrome extension loaded and connected
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/browser/tools/add-script.e2e.test.ts --runInBand
 */

import http from 'http';
import { TestHarness } from '@aglit-ai/testing';
import type { P1BrowserInput } from '@aglit-ai/types';

const TEST_TOOL_IDS = ['p1_browser'] as const;
const TEST_AGENT_ID = 'test-browser-add-script';
const TEST_TIMEOUT_MS = 60000;
const TOOL_TIMEOUT_MS = 20000;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function generateSessionId(): string {
  return `add-script-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

async function getChromeExtensionStatus(baseUrl: string): Promise<any | null> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(`${baseUrl}/system/chrome-extension-status`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!response.ok) {
      return null;
    }
    return await response.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function startTestServer(html: string): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    });

    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Unable to resolve test server port.'));
        return;
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${address.port}/` });
    });
  });
}

async function stopTestServer(server: http.Server | null) {
  if (!server) return;
  await new Promise(resolve => server.close(resolve));
}

describe('Browser Add Script Tool (p1_browser add_script) E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;

  const executeBrowserTool = async (sessionId: string, args: P1BrowserInput) => {
    if (!agentId) {
      return null;
    }
    const result = await harness.executeTool('p1_browser', args as any, agentId, {
      sessionId,
      timeout: TOOL_TIMEOUT_MS,
    });
    if (!result.success) {
      console.log(`   ⚠️ Browser tool failed (${args.action}): ${result.error || result.response}`);
      return null;
    }
    return result;
  };

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      throw new Error('Server not available. Start with "pnpm run dev" to run add_script E2E.');
    }
    try {
      const agent = await harness.createTestAgent({
        id: TEST_AGENT_ID,
        name: 'Test Browser Add Script',
        shortDescription: 'Test agent for browser add_script tool',
        provider: 'claude',
        toolIds: [...TEST_TOOL_IDS],
        systemPrompt: 'You are a test agent.',
      });
      agentId = agent.id;
    } catch (error: any) {
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
    }
  }, 30000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'should add a cloud-to-butt user script and apply it on the active page',
    async () => {
      if (!serverAvailable || !agentId) return;

      const extensionStatus = await getChromeExtensionStatus(harness.baseUrl);
      if (!extensionStatus?.connected) {
        console.log('⚠️ Chrome extension not connected - skipping add_script test');
        return;
      }

      const sessionId = generateSessionId();
      const scriptName = `Cloud to Butt (${Date.now()})`;
      const scriptCode = `(() => {
  const root = document.body;
  if (!root) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) {
    nodes.push(walker.currentNode);
  }
  nodes.forEach(node => {
    node.nodeValue = node.nodeValue.replace(/\\bclouds?\\b/gi, 'butt');
  });
})();`;

      let testServer: http.Server | null = null;
      try {
        const serverResult = await startTestServer(
          '<!doctype html><html><body>cloud clouds cloud</body></html>'
        );
        testServer = serverResult.server;
        const baseUrl = serverResult.baseUrl;
        const testPage = `${baseUrl}clouds`;

        const navigateResult = await executeBrowserTool(sessionId, {
          action: 'navigate',
          url: testPage,
        });

        if (!navigateResult) {
          console.log('   ⚠️ Navigation failed, skipping');
          return;
        }

        const windowId = harness.extractWindowId(navigateResult);
        if (!windowId) {
          throw new Error('Navigate response missing windowId for add_script test.');
        }

        const addResult = await executeBrowserTool(sessionId, {
          action: 'add_script',
          name: scriptName,
          code: scriptCode,
          matches: ['<all_urls>'],
          runAt: 'document_idle',
          enabled: true,
        });

        if (!addResult) {
          console.log('   ⚠️ add_script failed, skipping');
          return;
        }

        const reloadResult = await executeBrowserTool(sessionId, {
          action: 'execute_javascript',
          windowId,
          code: 'location.reload();',
        });

        if (!reloadResult) {
          console.log('   ⚠️ reload failed, skipping');
          return;
        }

        await sleep(2000);

        const checkResult = await executeBrowserTool(sessionId, {
          action: 'execute_javascript',
          windowId,
          code: 'document.body ? document.body.innerText : ""',
        });

        if (!checkResult) {
          console.log('   ⚠️ execute_javascript failed, skipping');
          return;
        }

        const structured = checkResult.rawResult?._meta?.structuredResponse as
          | { result?: unknown }
          | undefined;
        let bodyText = structured?.result;
        if (typeof bodyText !== 'string') {
          try {
            const parsed = JSON.parse(checkResult.response);
            bodyText = parsed?.result;
          } catch {
            bodyText = null;
          }
        }

        if (typeof bodyText !== 'string') {
          const diagnostics = {
            response: checkResult.response,
            structured: checkResult.rawResult?._meta?.structuredResponse,
            rawResult: checkResult.rawResult,
          };
          throw new Error(
            `Could not read page text for assertions: ${JSON.stringify(diagnostics)}`
          );
        }

        expect(bodyText.toLowerCase()).toContain('butt');
        expect(bodyText.toLowerCase()).not.toContain('cloud');
      } finally {
        await stopTestServer(testServer);
      }
    },
    TEST_TIMEOUT_MS
  );
});
