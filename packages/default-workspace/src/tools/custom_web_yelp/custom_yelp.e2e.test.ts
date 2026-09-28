/**
 * E2E tests for custom_web_yelp (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/default-workspace/src/tools/custom_web_yelp/custom_yelp.e2e.test.ts
 */

import * as fs from 'fs';

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();
const TOOL_TIMEOUT_MS = 180_000;
const TOOL_WAIT_SECONDS = 300;
const TOOL_WAIT_TIMEOUT_MS = 360_000;
const SESSION_ID = `yelp-e2e-${Date.now().toString(36)}`;

let testAgentId = 'root-agent';

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n+\[Tool Execution ID: [^\]]+\]\s*$/, '');
}

function parseToolResultJson(result: { rawResult?: any; response: string }): any {
  const rawContent = result.rawResult?.content?.[0];
  let textToParse = '';
  if (rawContent?.type === 'text' && rawContent.text) {
    textToParse = rawContent.text;
  } else {
    textToParse = result.response;
  }
  const parsed = JSON.parse(stripExecutionIdSuffix(textToParse));
  if (typeof parsed === 'string') {
    const trimmed = stripExecutionIdSuffix(parsed);
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }
  return parsed;
}

function normalizeParsedResult(parsed: any): any {
  if (typeof parsed !== 'string') return parsed;
  const direct = stripExecutionIdSuffix(parsed);
  try {
    return JSON.parse(direct);
  } catch {
    const withoutTruncationNotice = direct.replace(
      /\n\.\.\. \[Output truncated[^\n]*\]\n\n📁 Full output:[^\n]*\s*$/,
      ''
    );
    if (withoutTruncationNotice !== direct) {
      try {
        return JSON.parse(withoutTruncationNotice);
      } catch {
        return withoutTruncationNotice;
      }
    }
    return direct;
  }
}

function unwrapNestedResult(parsed: any): any {
  const value = parsed && typeof parsed === 'object' ? ((parsed as any).result ?? parsed) : parsed;
  return normalizeParsedResult(typeof value === 'string' ? stripExecutionIdSuffix(value) : value);
}

function extractToolExecutionId(text: string): string | undefined {
  const directMatch = text.match(/Tool execution ID:\s*([0-9a-f-]{36})/i);
  if (directMatch?.[1]) return directMatch[1];
  const inlineMatch = text.match(/tool_execution_id:\s*([0-9a-f-]{36})/i);
  if (inlineMatch?.[1]) return inlineMatch[1];
  return undefined;
}

function extractToolUseFilePath(waitResult: {
  rawResult?: any;
  response?: string;
}): string | undefined {
  const metaPath = waitResult.rawResult?._meta?.result?.toolUseFilePath;
  if (typeof metaPath === 'string' && metaPath.trim()) return metaPath.trim();
  const responseText = typeof waitResult.response === 'string' ? waitResult.response : '';
  const textPathMatch = responseText.match(/toolUseFile:\s*(.+)/i);
  if (textPathMatch?.[1]) return textPathMatch[1].trim();
  return undefined;
}

async function waitForDeferredToolResult(toolExecutionId: string): Promise<any> {
  const waitResult = await harness.executeTool(
    'p1_system',
    {
      action: 'wait',
      seconds: TOOL_WAIT_SECONDS,
      tool_execution_id: toolExecutionId,
      poll_interval_ms: 1000,
    } as any,
    testAgentId,
    {
      timeout: TOOL_WAIT_TIMEOUT_MS,
      sessionId: SESSION_ID,
      reason: `Wait for deferred custom tool execution ${toolExecutionId}`,
    }
  );

  if (!waitResult.success) {
    throw new Error(waitResult.error || waitResult.response || 'wait failed');
  }

  const toolUseFilePath = extractToolUseFilePath(waitResult);
  if (!toolUseFilePath || !fs.existsSync(toolUseFilePath)) {
    throw new Error(`Unable to find deferred tool output file for ${toolExecutionId}`);
  }

  const rawFile = fs.readFileSync(toolUseFilePath, 'utf-8');
  const record = JSON.parse(rawFile) as any;
  const responseText = record?.response?.content?.[0]?.text;
  if (typeof responseText !== 'string') {
    throw new Error(`Deferred tool output missing text content for ${toolExecutionId}`);
  }

  const parsedOuter = normalizeParsedResult(JSON.parse(stripExecutionIdSuffix(responseText)));
  return normalizeParsedResult(parsedOuter?.result ?? parsedOuter);
}

async function invokeTool(payload: Record<string, unknown>) {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_web_yelp', payload },
    testAgentId,
    { timeout: TOOL_TIMEOUT_MS, sessionId: SESSION_ID }
  );

  if (!result.success) {
    const errorText = result.error || 'Invoke failed';
    const deferredExecutionId = extractToolExecutionId(errorText);
    if (deferredExecutionId) return await waitForDeferredToolResult(deferredExecutionId);
    throw new Error(errorText);
  }

  const parsed = normalizeParsedResult(parseToolResultJson(result));
  const parsedResult = unwrapNestedResult(parsed);
  if (parsedResult?.success === false) {
    const errorText =
      typeof parsedResult?.error === 'string' ? parsedResult.error : 'Unknown error';
    const deferredExecutionId = extractToolExecutionId(errorText);
    if (deferredExecutionId) return await waitForDeferredToolResult(deferredExecutionId);
    throw new Error(errorText);
  }
  return parsedResult;
}

async function main() {
  console.log('🧪 custom_web_yelp E2E Tests');
  console.log('='.repeat(40));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    await harness.cleanup();
    process.exit(1);
  }

  const agent = await harness.createTestAgent({
    name: 'custom_yelp_e2e',
    toolIds: ['p1_custom', 'p1_browser', 'p1_desktop', 'p1_file', 'p1_system'],
    hidden: true,
  });
  testAgentId = agent.id;

  const results: { name: string; passed: boolean }[] = [];

  let firstRestaurantUrl: string | undefined;

  // Test: find_food
  try {
    const result = await invokeTool({
      action: 'find_food',
      query: 'ramen',
      location: 'San Francisco, CA',
      waitMs: 0,
    });
    const restaurants = result?.data?.restaurants;
    firstRestaurantUrl =
      Array.isArray(restaurants) && typeof restaurants[0]?.url === 'string'
        ? restaurants[0].url
        : undefined;
    const ok =
      typeof result?.url === 'string' &&
      typeof result?.tabId === 'string' &&
      result.tabId.length > 0 &&
      (result?.success === undefined || result?.success === true) &&
      Array.isArray(restaurants);
    results.push({ name: 'find_food', passed: ok });
    console.log(ok ? `✅ find_food (${restaurants?.length ?? 0} results)` : '❌ find_food');
    if (!ok) console.log('❌ find_food result:', result);
  } catch (error) {
    console.error('❌ find_food threw:', error);
    results.push({ name: 'find_food', passed: false });
  }

  // Test: get_restaurant_details with pagination
  try {
    const result = await invokeTool({
      action: 'get_restaurant_details',
      ...(firstRestaurantUrl ? { restaurantUrl: firstRestaurantUrl } : {}),
      page: 2,
      waitMs: 0,
    });
    const reviews = result?.data?.reviews;
    const restaurant = result?.data?.restaurant;
    const ok =
      typeof result?.url === 'string' &&
      typeof result?.tabId === 'string' &&
      result.tabId.length > 0 &&
      (result?.success === undefined || result?.success === true) &&
      result?.data?.page === 2 &&
      typeof restaurant?.url === 'string' &&
      Array.isArray(reviews);
    results.push({ name: 'get_restaurant_details', passed: ok });
    console.log(
      ok
        ? `✅ get_restaurant_details (page=${result?.data?.page}, reviews=${reviews?.length ?? 0})`
        : '❌ get_restaurant_details'
    );
    if (!ok) console.log('❌ get_restaurant_details result:', result);
  } catch (error) {
    console.error('❌ get_restaurant_details threw:', error);
    results.push({ name: 'get_restaurant_details', passed: false });
  }

  const passed = results.filter(r => r.passed).length;
  const total = results.length;

  console.log('='.repeat(40));
  for (const r of results) {
    console.log('   ' + (r.passed ? '✅' : '❌') + ' ' + r.name);
  }
  console.log('\n   ' + passed + '/' + total + ' tests passed');

  await harness.cleanup();
  process.exit(passed === total ? 0 : 1);
}

main().catch(async error => {
  console.error('Fatal error:', error);
  await harness.cleanup();
  process.exit(1);
});
