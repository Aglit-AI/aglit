import { TestHarness } from '@aglit-ai/testing';
import fs from 'node:fs';

type ExecResult = { success: boolean; response: string; rawResult?: any; error?: string };

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n+\[Tool Execution ID: [^\]]+\]\s*$/, '');
}

function parseResult(result: ExecResult): any {
  const text = result.rawResult?.content?.[0]?.text || result.response;
  const stripped = stripExecutionIdSuffix(String(text || ''));
  try {
    const parsed = JSON.parse(stripped);
    return parsed?.result ?? parsed;
  } catch {
    return stripped;
  }
}

function extractToolExecutionId(text: string): string | undefined {
  const m1 = text.match(/Tool execution ID:\s*([0-9a-f-]{36})/i);
  if (m1?.[1]) return m1[1];
  const m2 = text.match(/tool_execution_id:\s*([0-9a-f-]{36})/i);
  return m2?.[1];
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

function extractBrowserId(listText: string): string | undefined {
  const m = listText.match(/Browser ID\*\*:\s*`([^`]+)`/);
  if (m?.[1]) return m[1];
  return undefined;
}

async function invokeCustom(
  h: TestHarness,
  agentId: string,
  sessionId: string,
  payload: Record<string, unknown>
): Promise<any> {
  const r = await h.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_web_datadog', payload },
    agentId,
    { timeout: 180000, sessionId }
  );

  if (r.success) return parseResult(r as ExecResult);
  const deferred = extractToolExecutionId(r.error || '');
  if (!deferred) throw new Error(r.error || r.response || 'custom invoke failed');

  const wait = await h.executeTool(
    'p1_system',
    { action: 'wait', seconds: 240, tool_execution_id: deferred, poll_interval_ms: 1000 } as any,
    agentId,
    { timeout: 300000, sessionId }
  );

  if (!wait.success) throw new Error(wait.error || wait.response || 'wait failed');
  const p = extractToolUseFilePath(wait);
  if (!p || !fs.existsSync(p)) throw new Error('missing deferred output');
  const record = JSON.parse(fs.readFileSync(p, 'utf-8'));
  const text = record?.response?.content?.[0]?.text;
  const parsed = JSON.parse(stripExecutionIdSuffix(String(text || '')));
  return parsed?.result ?? parsed;
}

async function browser(
  h: TestHarness,
  agentId: string,
  sessionId: string,
  args: Record<string, unknown>
): Promise<any> {
  const r = await h.executeTool('p1_browser', args as any, agentId, { timeout: 60000, sessionId });
  if (!r.success) throw new Error(r.error || r.response || 'browser failed');
  return parseResult(r as ExecResult);
}

async function main() {
  const h = new TestHarness();
  const ok = await h.ensureServerAvailable({ attempts: 20, delayMs: 2000, timeoutMs: 5000 });
  if (!ok) throw new Error('server unavailable');

  const agent = await h.createTestAgent({
    name: `dd_us5_probe_${Date.now().toString(36)}`,
    toolIds: ['p1_browser', 'p1_custom', 'p1_system'],
    hidden: true,
  });
  const sessionId = `dd-us5-probe-${Date.now().toString(36)}`;

  const listRaw = await h.executeTool('p1_browser', { action: 'list' } as any, agent.id, {
    timeout: 60000,
    sessionId,
  });
  if (!listRaw.success) throw new Error(listRaw.error || listRaw.response || 'browser list failed');
  const listText = String(listRaw.rawResult?.content?.[0]?.text || listRaw.response || '');
  const browserId = extractBrowserId(listText);
  if (!browserId) throw new Error(`Unable to extract browserId from list output: ${listText}`);

  const tabsOutput = await browser(h, agent.id, sessionId, { action: 'list_tabs', browserId });
  const tabs = Array.isArray((tabsOutput as any)?.tabs) ? (tabsOutput as any).tabs : [];

  const us5Tabs = tabs.filter((t: any) => String(t?.url || '').includes('app.us5.datadoghq.com'));
  const inspected: any[] = [];

  for (const tab of us5Tabs) {
    const tabId = String(tab?.id ?? tab?.tabId ?? '');
    if (!tabId) continue;

    const state = await browser(h, agent.id, sessionId, {
      action: 'execute_javascript',
      tabId,
      timeout: 12000,
      code: `(() => {
        const href = String(location.href || '');
        const title = String(document.title || '');
        const hasUsername = Boolean(document.querySelector('#username, input[name="username"], input[type="email"]'));
        const hasPassword = Boolean(document.querySelector('#password, input[name="password"], input[type="password"]'));
        const hasLoginButton = Array.from(document.querySelectorAll('button, [role="button"], a')).some(el => {
          const t = String(el.textContent || el.getAttribute('aria-label') || '').toLowerCase();
          return t.includes('log in') || t.includes('sign in');
        });
        const hasDatadogNav = Boolean(document.querySelector('a[href*="/dashboard"], a[href*="/monitors"], [data-dd-action-name]'));
        return {
          href,
          title,
          hasUsername,
          hasPassword,
          hasLoginButton,
          hasDatadogNav,
          isLoginPath: href.includes('/account/login'),
        };
      })()`,
    });

    inspected.push({
      tabId,
      title: tab?.title,
      url: tab?.url,
      state,
    });
  }

  const loggedInTab = inspected.find(entry => {
    const s = entry?.state || {};
    return s.isLoginPath !== true && s.hasPassword !== true && s.hasDatadogNav === true;
  });

  let listViaLoggedInTab: any = null;
  let createViaLoggedInTab: any = null;
  if (loggedInTab?.tabId) {
    listViaLoggedInTab = await invokeCustom(h, agent.id, sessionId, {
      action: 'list_api_keys',
      siteUrl: 'https://app.us5.datadoghq.com',
      tabId: loggedInTab.tabId,
      waitMs: 0,
    });

    createViaLoggedInTab = await invokeCustom(h, agent.id, sessionId, {
      action: 'create_monitor',
      siteUrl: 'https://app.us5.datadoghq.com',
      tabId: loggedInTab.tabId,
      title: `Aglit US5 Tab Verify ${new Date().toISOString()}`,
      waitMs: 0,
    });
  }

  console.log(
    JSON.stringify(
      {
        browserId,
        totalTabs: tabs.length,
        us5Tabs: inspected,
        selectedLoggedInTabId: loggedInTab?.tabId || null,
        listViaLoggedInTab,
        createViaLoggedInTab,
      },
      null,
      2
    )
  );

  await h.cleanup();
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
