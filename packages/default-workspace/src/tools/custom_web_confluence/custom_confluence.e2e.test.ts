/**
 * E2E tests for custom_web_confluence (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/default-workspace/src/tools/custom_web_confluence/custom_web_confluence.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';
import * as fs from 'fs';

const harness = new TestHarness();
const TOOL_TIMEOUT_MS = 180000;
const TOOL_WAIT_SECONDS = 240;
const TOOL_WAIT_TIMEOUT_MS = 300000;
const SESSION_ID = `confluence-e2e-${Date.now().toString(36)}`;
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
  if (typeof parsed !== 'string') {
    return parsed;
  }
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
    { action: 'invoke', x_aglit_tool_name: 'custom_web_confluence', payload },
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
    throw new Error(errorText);
  }
  return parsedResult;
}

async function main() {
  console.log('🧪 custom_web_confluence E2E Tests');
  console.log('='.repeat(40));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    await harness.cleanup();
    process.exit(1);
  }

  const agent = await harness.createTestAgent({
    name: 'custom_web_confluence_e2e',
    toolIds: ['p1_custom', 'p1_browser', 'p1_desktop', 'p1_file', 'p1_system'],
    hidden: true,
  });
  testAgentId = agent.id;

  const results: { name: string; passed: boolean }[] = [];

  try {
    const result = await invokeTool({ action: 'search', query: 'engineering roadmap', waitMs: 0 });
    const hasTab = typeof result?.tabId === 'string' && result.tabId.length > 0;
    const requiresAuth = result?.needsUserAction === true && result?.reason === 'oauth_required';
    const hasApiResults =
      result?.success === true &&
      Array.isArray(result?.data?.results) &&
      result.data.results.every(
        (entry: any) =>
          typeof entry?.title === 'string' &&
          typeof entry?.url === 'string' &&
          (entry?.text === undefined || typeof entry?.text === 'string')
      );
    const ok = hasTab && (requiresAuth || hasApiResults);
    results.push({ name: 'search', passed: ok });
    if (ok && requiresAuth) {
      console.log('✅ search (auth_required flow)');
    } else {
      console.log(ok ? `✅ search (${result?.data?.results?.length ?? 0} results)` : '❌ search');
    }
    if (!ok) {
      console.log('❌ search result:', result);
    }
  } catch (error) {
    console.error('❌ search threw:', error);
    results.push({ name: 'search', passed: false });
  }

  try {
    const result = await invokeTool({
      action: 'open_page',
      query: 'engineering roadmap',
      waitMs: 0,
    });
    const hasTab = typeof result?.tabId === 'string' && result.tabId.length > 0;
    const requiresAuth = result?.needsUserAction === true && result?.reason === 'oauth_required';
    const hasPageText =
      result?.success === true &&
      typeof result?.data?.page?.url === 'string' &&
      (result?.data?.page?.text === undefined || typeof result?.data?.page?.text === 'string');
    const ok = hasTab && (requiresAuth || hasPageText);
    results.push({ name: 'open_page', passed: ok });
    if (ok && requiresAuth) {
      console.log('✅ open_page (auth_required flow)');
    } else {
      console.log(ok ? '✅ open_page' : '❌ open_page');
    }
    if (!ok) {
      console.log('❌ open_page result:', result);
    }
  } catch (error) {
    console.error('❌ open_page threw:', error);
    results.push({ name: 'open_page', passed: false });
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
