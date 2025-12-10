/**
 * Integration test that exercises the browser navigate + execute-javascript tools
 * through the running desktop server. Mirrors the structure of the image analysis
 * tests so every provider gets coverage.
 *
 * Prerequisites:
 *   - Desktop dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config tests/integration/jest.config.js tests/integration/browser-execute-javascript.test.ts --runInBand
 */

const SERVER_PORT = process.env.SERVER_PORT || '49117';
const SERVER_URL = `http://localhost:${SERVER_PORT}`;
const PROVIDERS = ['gemini', 'claude', 'codex', 'qwen'] as const;
type Provider = (typeof PROVIDERS)[number];

const BROWSER_TOOL_IDS = [
  'p1_browser_navigate',
  'p1_browser_execute_javascript',
] as const;

const TARGET_URL = 'https://aglit.ai/';
const JS_EXTRACTION_CODE =
  "Array.from(document.querySelectorAll('img')).map(img => img.src);";

interface ToolExecutionResult {
  success: boolean;
  response: string;
  error?: string;
  rawResult?: any;
  sessionId?: string;
}

interface ExecuteToolOptions {
  sessionId?: string;
}

let serverAvailable = false;
let agentStatus: Map<Provider, boolean> = new Map();

describe('Browser JavaScript execution E2E', () => {
  beforeAll(async () => {
    console.log(`🔍 Checking server at ${SERVER_URL}...`);
    serverAvailable = await checkServerHealth();
    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped');
      console.log('   Start the dev server with: pnpm run dev');
      return;
    }

    agentStatus = await ensureTestAgents();
  }, 60000);

  afterAll(async () => {
    if (!serverAvailable) {
      return;
    }
    for (const provider of PROVIDERS) {
      const agentId = getTestAgentId(provider);
      await deleteTestAgent(agentId);
    }
  });

  for (const provider of PROVIDERS) {
    it(
      `should navigate and capture image sources via execute-javascript with ${provider.toUpperCase()}`,
      async () => {
        if (!serverAvailable) {
          console.log(`⏭️ Skipping ${provider} - server not available`);
          return;
        }

        if (!agentStatus.get(provider)) {
          console.log(`⏭️ Skipping ${provider} - failed to provision test agent`);
          return;
        }

        const agentId = getTestAgentId(provider);
        console.log(`\n🧪 Testing ${provider.toUpperCase()} browser JavaScript via ${agentId}...`);

        const navigateResult = await executeToolAPI(
          'p1_browser_navigate',
          {
            url: TARGET_URL,
            reason: 'Load aglit.ai homepage for JavaScript extraction',
          },
          agentId
        );

        if (!navigateResult.success) {
          if (looksLikeProviderMisconfiguration(navigateResult)) {
            console.log(
              `   ⚠️ ${provider.toUpperCase()} provider unavailable - skipping assertion (navigate)`
            );
            return;
          }
          throw new Error(
            `Navigation failed for ${provider}: ${navigateResult.error ?? navigateResult.response}`
          );
        }

        const windowId = extractWindowId(navigateResult);
        if (!windowId) {
          throw new Error(
            `Navigate response missing windowId for ${provider}: ${JSON.stringify(
              navigateResult.rawResult
            )}`
          );
        }

        const sessionId = navigateResult.sessionId ?? navigateResult.rawResult?._meta?.sessionId;

        const jsResult = await executeToolAPI(
          'p1_browser_execute_javascript',
          {
            windowId,
            code: JS_EXTRACTION_CODE,
            reason: 'List homepage image sources',
          },
          agentId,
          { sessionId }
        );

        if (!jsResult.success) {
          if (looksLikeProviderMisconfiguration(jsResult)) {
            console.log(
              `   ⚠️ ${provider.toUpperCase()} provider unavailable - skipping assertion (execute_js)`
            );
            return;
          }
          throw new Error(
            `Execute JavaScript failed for ${provider}: ${jsResult.error ?? jsResult.response}`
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

async function executeToolAPI(
  toolName: string,
  args: Record<string, any>,
  agentId: string,
  options?: ExecuteToolOptions
): Promise<ToolExecutionResult> {
  const sessionId = options?.sessionId ?? `browser-js-${Date.now()}`;

  try {
    const response = await fetch(`${SERVER_URL}/agents/${agentId}/tools/execute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        params: {
          name: toolName,
          arguments: args,
        },
        _meta: {
          sessionId,
        },
      }),
    });

    if (!response.ok) {
      const text = await response.text();
      return { success: false, response: '', error: `HTTP ${response.status}: ${text}` };
    }

    const payload = await response.json();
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
      (toolResult?._meta?.sessionId as string | undefined) ?? sessionId;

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

async function checkServerHealth(): Promise<boolean> {
  try {
    const response = await fetch(`${SERVER_URL}/health`, { method: 'GET' });
    return response.ok;
  } catch {
    return false;
  }
}

function getTestAgentId(provider: Provider): string {
  return `test-browser-js-${provider}`;
}

async function ensureTestAgents(): Promise<Map<Provider, boolean>> {
  const results = new Map<Provider, boolean>();
  console.log('🔧 Ensuring browser-js test agents exist...');
  for (const provider of PROVIDERS) {
    const success = await createTestAgent(provider);
    results.set(provider, success);
  }
  return results;
}

async function createTestAgent(provider: Provider): Promise<boolean> {
  const agentId = getTestAgentId(provider);

  try {
    const checkResponse = await fetch(`${SERVER_URL}/agents/${agentId}`, { method: 'GET' });
    if (checkResponse.ok) {
      console.log(`   Agent ${agentId} already exists - deleting stale config...`);
      await deleteTestAgent(agentId);
    }

    const modelOverride = provider === 'gemini' ? 'gemini-2.5-flash' : undefined;

    const agentConfig = {
      id: agentId,
      name: `Test BrowserJS (${provider})`,
      shortDescription: `Test agent for browser execute javascript using ${provider}`,
      provider,
      model: modelOverride,
      toolIds: BROWSER_TOOL_IDS,
      toolIdToAgentSpecificToolContext: buildToolContextOverrides(),
      systemPrompt:
        'You are a helper agent invoked only by integration tests. Keep answers concise and actionable.',
      hidden: true,
    };

    const createResponse = await fetch(`${SERVER_URL}/agents`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(agentConfig),
    });

    if (!createResponse.ok) {
      const text = await createResponse.text();
      console.log(`   Failed to create agent ${agentId}: ${text}`);
      return false;
    }

    console.log(`   Created test agent: ${agentId}`);
    return true;
  } catch (error: any) {
    console.log(`   Error creating agent ${agentId}: ${error.message}`);
    return false;
  }
}

function buildToolContextOverrides(): Record<string, { x_aglit_ai_requires_approval: boolean }> {
  return BROWSER_TOOL_IDS.reduce((acc, toolId) => {
    acc[toolId] = { x_aglit_ai_requires_approval: false };
    return acc;
  }, {} as Record<string, { x_aglit_ai_requires_approval: boolean }>);
}

async function deleteTestAgent(agentId: string): Promise<void> {
  try {
    const response = await fetch(`${SERVER_URL}/agents/${agentId}`, { method: 'DELETE' });
    if (!response.ok) {
      const text = await response.text();
      console.log(`   ⚠️ Failed to delete agent ${agentId}: ${text}`);
    } else {
      console.log(`   🧹 Deleted test agent: ${agentId}`);
    }
  } catch (error: any) {
    console.log(`   ⚠️ Error deleting agent ${agentId}: ${error.message}`);
  }
}

function looksLikeProviderMisconfiguration(result: ToolExecutionResult): boolean {
  const haystack = `${result.error ?? ''} ${result.response ?? ''}`.toLowerCase();
  if (!haystack.trim()) {
    return false;
  }

  const patterns = [
    'provider finished without returning',
    'provider exited with code',
    'api key',
    'authentication',
    'unauthorized',
    'rate limit',
    'quota',
    'access denied',
    'not configured',
    'provider error',
    'missing api key',
    'no provider available',
    'fetch failed',
    'connection refused',
    'cannot connect',
    'econnrefused',
  ];

  return patterns.some(pattern => haystack.includes(pattern));
}

function extractWindowId(result: ToolExecutionResult): string | undefined {
  const meta = result.rawResult?._meta;
  const windowId = meta?.windowId ?? meta?.metadata?.windowId ?? result.rawResult?.windowId;
  if (typeof windowId === 'string' && windowId.trim().length > 0) {
    return windowId.trim();
  }
  return undefined;
}

function parseStructuredResponse(responseText: string): any {
  try {
    return JSON.parse(responseText);
  } catch {
    return null;
  }
}
