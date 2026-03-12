import { TestHarness } from '@aglit-ai/testing';

async function main() {
  const harness = new TestHarness();
  const ok = await harness.ensureServerAvailable();
  if (!ok) throw new Error('Server unavailable');

  const agent = await harness.createTestAgent({
    name: `tab_check_${Date.now().toString(36)}`,
    toolIds: ['p1_browser'],
    hidden: true,
  });

  const res = await harness.executeTool(
    'p1_browser',
    { action: 'list_tabs' } as any,
    agent.id,
    { timeout: 30000 }
  );

  if (!res.success) {
    throw new Error(res.error || res.response || 'list_tabs failed');
  }

  const raw = res.rawResult?.content?.[0]?.text || res.response;
  const parsed = JSON.parse(String(raw).replace(/\n+\[Tool Execution ID: [^\]]+\]\s*$/, ''));
  const result = typeof parsed === 'object' && parsed ? (parsed.result ?? parsed) : parsed;
  const tabs = Array.isArray(result?.tabs) ? result.tabs : [];
  const filtered = tabs.filter((tab: any) => {
    const url = String(tab?.url || '');
    return url.includes('datadog') || url.includes('atlassian') || url.includes('jira') || url.includes('confluence');
  });

  console.log(JSON.stringify(filtered, null, 2));
  await harness.cleanup();
}

void main();
