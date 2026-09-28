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
  return typeof parsed === 'string' ? JSON.parse(stripExecutionIdSuffix(parsed)) : parsed;
}

function unwrapNestedResult(parsed: any): any {
  return parsed && typeof parsed === 'object' ? ((parsed as any).result ?? parsed) : parsed;
}

async function invokeTool(payload: Record<string, unknown>) {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_web_youtube', payload },
    'root-agent',
    { timeout: TOOL_TIMEOUT_MS }
  );

  if (!result.success) throw new Error(result.error || 'Invoke failed');
  const parsed = unwrapNestedResult(parseToolResultJson(result));
  if (parsed?.success === false) throw new Error(parsed?.error || 'Unknown error');
  return parsed;
}

async function main() {
  const available = await harness.ensureServerAvailable();
  if (!available) {
    await harness.cleanup();
    process.exit(1);
  }

  const result = await invokeTool({ action: 'search', query: 'lofi hip hop', waitMs: 0 });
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
