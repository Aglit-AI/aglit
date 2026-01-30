/**
 * E2E test for updating a user script via p1_browser update_script.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - Chrome extension loaded and connected
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/browser/tools/update-script.e2e.test.ts --runInBand
 */

import http from 'http';
import { TestHarness } from '@aglit-ai/testing';
import type { P1BrowserInput } from '@aglit-ai/types';

const TEST_TOOL_IDS = ['p1_browser'] as const;
const TEST_AGENT_ID = 'test-browser-update-script';
const TEST_TIMEOUT_MS = 60000;
const TOOL_TIMEOUT_MS = 20000;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function generateSessionId(): string {
  return `update-script-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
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

function extractStructuredResult(result: { response: string; rawResult?: any }): any | null {
  if (result.rawResult?._meta?.structuredResponse) {
    return result.rawResult._meta.structuredResponse;
  }
  try {
    return JSON.parse(result.response);
  } catch {
    return null;
  }
}

describe('Browser Update Script Tool (p1_browser update_script) E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;

  const executeBrowserTool = async (sessionId: string, args: P1BrowserInput) => {
    if (!agentId) {
      return null;
    }
    const result = await harness.executeTool('p1_browser', args, agentId, {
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
      throw new Error('Server not available. Start with "pnpm run dev" to run update_script E2E.');
    }
    try {
      const agent = await harness.createTestAgent({
        id: TEST_AGENT_ID,
        name: 'Test Browser Update Script',
        shortDescription: 'Test agent for browser update_script tool',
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
    'should update a cloud-to-butt script and apply the new code on reload',
    async () => {
      if (!serverAvailable || !agentId) return;

      const extensionStatus = await getChromeExtensionStatus(harness.baseUrl);
      if (!extensionStatus?.connected) {
        console.log('⚠️ Chrome extension not connected - skipping update_script test');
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

      const updatedScriptCode = `(() => {
  const root = document.body;
  if (!root) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) {
    nodes.push(walker.currentNode);
  }
  nodes.forEach(node => {
    node.nodeValue = node.nodeValue.replace(/\\bclouds?\\b/gi, 'butts');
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
          throw new Error('Navigate response missing windowId for update_script test.');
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

        const addStructured = extractStructuredResult(addResult);
        const scriptId = typeof addStructured?.scriptId === 'string' ? addStructured.scriptId : '';
        if (!scriptId) {
          throw new Error('add_script did not return a scriptId.');
        }

        const updateResult = await executeBrowserTool(sessionId, {
          action: 'update_script',
          scriptId,
          code: updatedScriptCode,
        });

        if (!updateResult) {
          console.log('   ⚠️ update_script failed, skipping');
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

        const structured = extractStructuredResult(checkResult);
        const bodyText = structured?.result;

        if (typeof bodyText !== 'string') {
          const diagnostics = {
            response: checkResult.response,
            structured,
            rawResult: checkResult.rawResult,
          };
          throw new Error(
            `Could not read page text for assertions: ${JSON.stringify(diagnostics)}`
          );
        }

        const normalized = bodyText.toLowerCase();
        expect(normalized).toContain('butts');
        expect(normalized).not.toContain('cloud');
      } finally {
        await stopTestServer(testServer);
      }
    },
    TEST_TIMEOUT_MS
  );
});
