import { TestHarness } from '@aglit-ai/testing';

const ROOT_AGENT_ID = 'root-agent';
const BROWSER_ID = '644947072';
const WINDOW_ID = '644947072';

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n+\[Tool Execution ID: [^\]]+\]\s*$/, '');
}

function parseMaybeJson(text: string): any {
  const stripped = stripExecutionIdSuffix(String(text || ''));
  try {
    const parsed = JSON.parse(stripped);
    return parsed?.result ?? parsed;
  } catch {
    return stripped;
  }
}

function parseTabsFromMarkdown(
  markdown: string
): Array<{ tabId: string; title?: string; url?: string; active?: boolean }> {
  const lines = markdown.split('\n');
  const out: Array<{ tabId: string; title?: string; url?: string; active?: boolean }> = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] || '';
    const tabMatch = line.match(/\*\*(\d+)\*\* \(tabId (\d+)\):\s*(👉 \*\*ACTIVE\*\*)?/);
    if (!tabMatch) continue;
    const tabId = tabMatch[2];
    const active = Boolean(tabMatch[3]);
    const titleLine = (lines[i + 1] || '').replace(/^\s*📄\s*/, '').trim();
    const urlLine = (lines[i + 2] || '').replace(/^\s*🔗\s*/, '').trim();
    out.push({ tabId, active, title: titleLine || undefined, url: urlLine || undefined });
  }

  return out;
}

async function runBrowser(
  h: TestHarness,
  sessionId: string,
  args: Record<string, unknown>
): Promise<any> {
  const r = await h.executeTool('p1_browser', args as any, ROOT_AGENT_ID, {
    timeout: 60000,
    sessionId,
  });
  if (!r.success) throw new Error(r.error || r.response || 'p1_browser failed');
  const raw = String(r.rawResult?.content?.[0]?.text || r.response || '');
  return parseMaybeJson(raw);
}

async function main() {
  const h = new TestHarness();
  const ok = await h.ensureServerAvailable({ attempts: 20, delayMs: 2000, timeoutMs: 5000 });
  if (!ok) throw new Error('server unavailable');

  const sessionId = `root-dd-us5-verify-${Date.now().toString(36)}`;

  await runBrowser(h, sessionId, {
    action: 'navigate',
    windowId: WINDOW_ID,
    url: 'https://app.us5.datadoghq.com/organization-settings/api-keys',
    openInBackground: true,
    background: true,
    active: false,
  });

  const tabsOut = await runBrowser(h, sessionId, { action: 'list_tabs', browserId: BROWSER_ID });
  const tabsMd = typeof tabsOut === 'string' ? tabsOut : JSON.stringify(tabsOut);
  const tabs = parseTabsFromMarkdown(tabsMd);
  const us5Tabs = tabs.filter(t => String(t.url || '').includes('app.us5.datadoghq.com'));

  const inspected: any[] = [];
  for (const t of us5Tabs) {
    const state = await runBrowser(h, sessionId, {
      action: 'execute_javascript',
      tabId: t.tabId,
      timeout: 10000,
      code: `(() => {
        const href = String(location.href || '');
        const title = String(document.title || '');
        const hasUsername = Boolean(document.querySelector('#username, input[name="username"], input[type="email"]'));
        const hasPassword = Boolean(document.querySelector('#password, input[name="password"], input[type="password"]'));
        const hasDatadogNav = Boolean(document.querySelector('a[href*="/dashboard"], a[href*="/monitors"], nav, [data-dd-action-name]'));
        return { href, title, hasUsername, hasPassword, hasDatadogNav, isLoginPath: href.includes('/account/login') };
      })()`,
    });
    inspected.push({ ...t, state });
  }

  console.log(JSON.stringify({ totalTabs: tabs.length, us5Tabs: inspected }, null, 2));
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
