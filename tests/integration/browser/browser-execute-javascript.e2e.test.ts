/**
 * Integration test that exercises the browser session + action tools
 * through the running desktop server. Mirrors the structure of the image analysis
 * tests so every provider gets coverage.
 *
 * Prerequisites:
 *   - Desktop dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config tests/integration/jest.config.js tests/integration/browser/browser-execute-javascript.e2e.test.ts --runInBand
 */

import { TestHarness, ToolExecutionResult } from '../helpers/tool-test-harness';

const PROVIDERS = ['gemini', 'claude', 'codex', 'qwen'] as const;
type Provider = (typeof PROVIDERS)[number];

const BROWSER_TOOL_IDS = ['p1_browser_session', 'p1_browser_action'] as const;

const TARGET_URL = 'https://aglit.ai/';
const JS_EXTRACTION_CODE =
  "Array.from(document.querySelectorAll('img')).map(img => img.src);";

let harness: TestHarness;
let serverAvailable = false;
let agentStatus: Map<Provider, boolean> = new Map();

function getTestAgentId(provider: Provider): string {
  return `test-browser-js-${provider}`;
}

function parseStructuredResponse(responseText: string): any {
  try {
    return JSON.parse(responseText);
  } catch {
    return null;
  }
}

describe('Browser JavaScript execution E2E', () => {
  beforeAll(async () => {
    harness = new TestHarness();
    console.log('🔍 Checking server availability...');
    serverAvailable = await harness.ensureServerAvailable();

    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped');
      console.log('   Start the dev server with: pnpm run dev');
      return;
    }

    // Create test agents for each provider
    console.log('🔧 Ensuring browser-js test agents exist...');
    for (const provider of PROVIDERS) {
      try {
        const agent = await harness.createTestAgent({
          id: getTestAgentId(provider),
          name: `Test BrowserJS (${provider})`,
          shortDescription: `Test agent for browser execute javascript using ${provider}`,
          provider,
          model: provider === 'gemini' ? 'gemini-2.5-flash' : undefined,
          toolIds: [...BROWSER_TOOL_IDS],
        });
        agentStatus.set(provider, true);
        console.log(`   Created agent: ${agent.id}`);
      } catch (error: any) {
        console.log(`   Failed to create agent for ${provider}: ${error.message}`);
        agentStatus.set(provider, false);
      }
    }
  }, 60000);

  afterAll(async () => {
    if (!serverAvailable) return;
    await harness.cleanup();
  });

  for (const provider of PROVIDERS) {
    it(
      `should navigate and capture image sources via execute-javascript with ${provider.toUpperCase()}`,
      async () => {
        // Fail properly when server is unavailable - don't silently pass
        if (!serverAvailable) {
          throw new Error(
            `Server not available. Start with "pnpm run dev" to run this test.`
          );
        }

        if (!agentStatus.get(provider)) {
          throw new Error(
            `Failed to provision test agent for ${provider}. Check server logs for details.`
          );
        }

        const agentId = getTestAgentId(provider);
        console.log(`\n🧪 Testing ${provider.toUpperCase()} browser JavaScript via ${agentId}...`);

        const navigateResult = await harness.executeTool(
          'p1_browser_session',
          {
            operation: 'navigate',
            url: TARGET_URL,
            reason: 'Load aglit.ai homepage for JavaScript extraction',
          },
          agentId
        );

        if (!navigateResult.success) {
          // Provider misconfiguration is still a real failure - report it properly
          const errorMsg = navigateResult.error ?? navigateResult.response;
          if (harness.looksLikeProviderMisconfiguration(navigateResult)) {
            throw new Error(
              `${provider.toUpperCase()} provider not configured: ${errorMsg}. ` +
              `Ensure API keys are set up for this provider.`
            );
          }
          throw new Error(
            `Navigation failed for ${provider}: ${errorMsg}`
          );
        }

        const windowId = harness.extractWindowId(navigateResult);
        if (!windowId) {
          throw new Error(
            `Navigate response missing windowId for ${provider}: ${JSON.stringify(
              navigateResult.rawResult
            )}`
          );
        }

        const sessionId = navigateResult.sessionId ?? navigateResult.rawResult?._meta?.sessionId;

        const jsResult = await harness.executeTool(
          'p1_browser_action',
          {
            operation: 'execute_javascript',
            windowId,
            code: JS_EXTRACTION_CODE,
            reason: 'List homepage image sources',
          },
          agentId,
          { sessionId }
        );

        if (!jsResult.success) {
          // Provider misconfiguration is still a real failure - report it properly
          const errorMsg = jsResult.error ?? jsResult.response;
          if (harness.looksLikeProviderMisconfiguration(jsResult)) {
            throw new Error(
              `${provider.toUpperCase()} provider not configured: ${errorMsg}. ` +
              `Ensure API keys are set up for this provider.`
            );
          }
          throw new Error(
            `Execute JavaScript failed for ${provider}: ${errorMsg}`
          );
        }

        const structuredMeta = jsResult.rawResult?._meta?.structuredResponse as
          | { result?: unknown }
          | undefined;
        let imageSources = structuredMeta?.result;

        if (!Array.isArray(imageSources)) {
          const parsedResponse = parseStructuredResponse(jsResult.response);
          imageSources = parsedResponse?.result;
        }

        if (!Array.isArray(imageSources) || imageSources.length === 0) {
          throw new Error(
            `JavaScript response did not return an image list: ${jsResult.response}`
          );
        }

        const validSources = imageSources.filter(
          (src: unknown) => typeof src === 'string' && src.trim().length > 0
        );
        expect(validSources.length).toBeGreaterThan(0);
        expect(validSources.some(src => /^https?:\/\//.test(src))).toBe(true);
      },
      90000
    );
  }
});
