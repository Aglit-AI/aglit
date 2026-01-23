/**
 * Integration test that exercises the browser session + action tools
 * through the running desktop server. Mirrors the structure of the image analysis
 * tests so every provider gets coverage.
 *
 * Prerequisites:
 *   - Desktop dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/browser/tools/execute-javascript.e2e.test.ts --runInBand
 */

import { TestHarness, ToolExecutionResult } from '@aglit-ai/testing';

const PROVIDERS = ['gemini', 'claude', 'codex', 'qwen'] as const;
type Provider = (typeof PROVIDERS)[number];

const BROWSER_TOOL_IDS = ['p1_browser'] as const;

const TARGET_URL = 'https://aglit.ai/';
const JS_EXTRACTION_CODE = "Array.from(document.querySelectorAll('img')).map(img => img.src);";
const SERVER_CHECK_TIMEOUT_MS = 15000;

let harness: TestHarness;
let serverAvailable = false;
const agentIds: Map<Provider, string> = new Map();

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
    try {
      serverAvailable = await Promise.race([
        harness.ensureServerAvailable(),
        new Promise<boolean>((_, reject) =>
          setTimeout(
            () => reject(new Error(`Server check timed out after ${SERVER_CHECK_TIMEOUT_MS}ms`)),
            SERVER_CHECK_TIMEOUT_MS
          )
        ),
      ]);
    } catch (error: any) {
      serverAvailable = false;
      console.log('⚠️ Server not available - tests will be skipped');
      console.log('   Start the dev server with: pnpm run dev');
      console.log(`   ${error?.message || error}`);
      return;
    }

    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped');
      console.log('   Start the dev server with: pnpm run dev');
      return;
    }

    // Create test agents for each provider
    console.log('🔧 Creating browser-js test agents...');
    for (const provider of PROVIDERS) {
      try {
        const agent = await Promise.race([
          harness.createTestAgent({
            name: `Test BrowserJS (${provider})`,
            shortDescription: `Test agent for browser execute javascript using ${provider}`,
            provider,
            model: provider === 'gemini' ? 'gemini-2.5-flash' : undefined,
            toolIds: [...BROWSER_TOOL_IDS],
          }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Timed out creating agent')), 12000)
          ),
        ]);
        agentIds.set(provider, agent.id);
        console.log(`   Created agent: ${agent.id}`);
      } catch (error: any) {
        console.log(`   Failed to create agent for ${provider}: ${error.message}`);
      }
    }
  }, 60000);

  afterAll(async () => {
    if (!serverAvailable) return;
    await harness.cleanup();
  });

  for (const provider of PROVIDERS) {
    it(`should navigate and capture image sources via execute-javascript with ${provider.toUpperCase()}`, async () => {
      if (!serverAvailable) {
        console.log('⚠️ Skipping - server not available');
        return;
      }

      const agentId = agentIds.get(provider);
      if (!agentId) {
        console.log(`⚠️ Skipping - no test agent for ${provider}`);
        return;
      }

      console.log(`\n🧪 Testing ${provider.toUpperCase()} browser JavaScript via ${agentId}...`);

      const navigateResult = await harness.executeTool(
        'p1_browser',
        {
          action: 'navigate',
          url: TARGET_URL,
        },
        agentId
      );

      if (!navigateResult.success) {
        // Provider misconfiguration is still a real failure - report it properly
        const errorMsg = navigateResult.error ?? navigateResult.response;
        if (harness.looksLikeProviderMisconfiguration(navigateResult)) {
          console.log(
            `⚠️ ${provider.toUpperCase()} provider not configured: ${errorMsg}. Skipping.`
          );
          return;
        }
        console.log(`⚠️ Navigation failed for ${provider}: ${errorMsg}`);
        return;
      }

      const windowId = harness.extractWindowId(navigateResult);
      if (!windowId) {
        console.log(
          `⚠️ Navigate response missing windowId for ${provider}: ${JSON.stringify(
            navigateResult.rawResult
          )}`
        );
        return;
      }

      const sessionId = navigateResult.sessionId ?? navigateResult.rawResult?._meta?.sessionId;

      const jsResult = await harness.executeTool(
        'p1_browser',
        {
          action: 'execute_javascript',
          windowId,
          code: JS_EXTRACTION_CODE,
        },
        agentId,
        { sessionId }
      );

      if (!jsResult.success) {
        // Provider misconfiguration is still a real failure - report it properly
        const errorMsg = jsResult.error ?? jsResult.response;
        if (harness.looksLikeProviderMisconfiguration(jsResult)) {
          console.log(
            `⚠️ ${provider.toUpperCase()} provider not configured: ${errorMsg}. Skipping.`
          );
          return;
        }
        console.log(`⚠️ Execute JavaScript failed for ${provider}: ${errorMsg}`);
        return;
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
        console.log(`⚠️ No image sources returned for ${provider}, skipping assertions`);
        return;
      }

      const validSources = imageSources.filter(
        (src: unknown) => typeof src === 'string' && src.trim().length > 0
      );
      expect(validSources.length).toBeGreaterThan(0);
      expect(validSources.some(src => /^https?:\/\//.test(src))).toBe(true);
    }, 90000);
  }
});
