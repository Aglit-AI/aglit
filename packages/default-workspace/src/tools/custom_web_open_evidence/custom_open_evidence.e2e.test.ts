/**
 * E2E tests for custom_web_open_evidence (via p1_custom).
 */

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();
const TOOL_TIMEOUT_MS = 45_000;

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n+\[Tool Execution ID: [^\]]+\]\s*$/, '');
}

function parseToolResultJson(result: { rawResult?: any; response: string }): any {
  const rawContent = result.rawResult?.content?.[0];
  const textToParse =
    rawContent?.type === 'text' && rawContent.text ? rawContent.text : result.response;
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
    return direct;
  }
}

function unwrapNestedResult(parsed: any): any {
  const value = parsed && typeof parsed === 'object' ? ((parsed as any).result ?? parsed) : parsed;
  return normalizeParsedResult(typeof value === 'string' ? stripExecutionIdSuffix(value) : value);
}

async function invokeTool(payload: Record<string, unknown>) {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_web_open_evidence', payload },
    'root-agent',
    { timeout: TOOL_TIMEOUT_MS }
  );

  if (!result.success) throw new Error(result.error || 'Invoke failed');
  const parsed = normalizeParsedResult(parseToolResultJson(result));
  const parsedResult = unwrapNestedResult(parsed);
  if (parsedResult?.success === false) throw new Error(parsedResult?.error || 'Unknown error');
  return parsedResult;
}

async function main() {
  const available = await harness.ensureServerAvailable();
  if (!available) {
    await harness.cleanup();
    process.exit(1);
  }

  const result = await invokeTool({
    action: 'search',
    query: 'type 2 diabetes treatment',
    waitMs: 0,
  });
  const ok =
    typeof result?.url === 'string' &&
    typeof result?.tabId === 'string' &&
    result.tabId.length > 0 &&
    (result?.success === undefined || result?.success === true);

  await harness.cleanup();
  process.exit(ok ? 0 : 1);
}

main().catch(async () => {
  await harness.cleanup();
  process.exit(1);
});
