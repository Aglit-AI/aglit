#!/usr/bin/env -S npx ts-node
import { executeTool as execTool } from '@aglit-ai/sdk';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const serverPort =
  process.env.SERVER_PORT ||
  process.env.PORT ||
  process.env.AGLIT_SERVER_PORT ||
  process.env.AGLIT_DESKTOP_SERVER_PORT ||
  '49217';
const baseHost = process.env.AGLIT_HOST || '127.0.0.1';
const fallbackHosts = [baseHost, '127.0.0.1', 'localhost', '[::1]'].filter(
  (value, index, list) => !!value && list.indexOf(value) === index
);
const candidateBaseUrls = [
  process.env.AGLIT_DESKTOP_BASE_URL ?? null,
  process.env.AGLIT_BASE_URL ?? null,
  process.env.AGLIT_API_URL ?? null,
  ...fallbackHosts.flatMap(host => [
    `http://${host}:${serverPort}/remote-access/user/api`,
    `http://${host}:${serverPort}`,
    serverPort !== '49218' ? `http://${host}:49218/remote-access/user/api` : null,
    serverPort !== '49218' ? `http://${host}:49218` : null,
    serverPort !== '49117' ? `http://${host}:49117/remote-access/user/api` : null,
    serverPort !== '49117' ? `http://${host}:49117` : null,
  ]),
].filter((value): value is string => !!value && typeof value === 'string');

const agentId = process.env.AGENT_ID || 'root-agent';
const apiKey =
  process.env.PUBLIC_CHAT_API_KEY ||
  process.env.AGLIT_CHAT_API_KEY ||
  process.env.AGLIT_API_KEY ||
  '';

const parsedContext = (() => {
  try {
    return process.env.CONTEXT ? JSON.parse(process.env.CONTEXT) : {};
  } catch {
    return {};
  }
})();

const scenarioSessionId = (() => {
  const fromEnv = process.env.SESSION_ID || process.env.SESSION;
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();
  if (typeof process.env.CONTEXT_SESSION_ID === 'string' && process.env.CONTEXT_SESSION_ID.trim()) {
    return process.env.CONTEXT_SESSION_ID.trim();
  }
  const fromContext =
    parsedContext && typeof parsedContext.sessionId === 'string' ? parsedContext.sessionId : null;
  if (fromContext && fromContext.trim()) {
    return fromContext.trim();
  }
  return 'scenario-yahoo-news';
})();

const yahooUrl = process.env.YAHOO_URL || parsedContext.yahooUrl || 'https://www.yahoo.com';

async function runTool(name: string, args: Record<string, unknown>, reason: string): Promise<any> {
  const requestId = `scenario-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;
  const request: any = {
    jsonrpc: '2.0',
    id: requestId,
    params: {
      name,
      arguments: {
        reason,
        ...args,
        x_aglit_ai_tool_reason: reason,
      },
    },
    context: { agentId, sessionId: scenarioSessionId, userHidden: false },
    _meta: {
      sessionId: scenarioSessionId,
      conversationSessionId: scenarioSessionId,
      stream: false,
      source: 'scenario',
      hiddenFromConversation: false,
    },
  };

  let lastError: any;
  for (const baseUrl of candidateBaseUrls) {
    try {
      return await execTool({
        baseUrl,
        agentId,
        headers: apiKey ? { 'x-api-key': apiKey } : undefined,
        request,
      });
    } catch (error) {
      lastError = error;
      console.warn(`Failed to run tool ${name} via ${baseUrl}:`, (error as Error)?.message || error);
    }
  }

  throw lastError || new Error(`No baseUrl succeeded for tool ${name}`);
}

function extractWindowId(result: any): string | undefined {
  const root = result?.data || result;
  const resultBlock = (root as any)?.result || (root as any)?.results || (root as any)?.content;
  return resultBlock?.windowId || resultBlock?.browserId || resultBlock?.id;
}

function normalizeHeadlines(raw: any): Array<{ title: string; url: string }> {
  const source = raw?.headlines ?? raw?.result?.headlines ?? raw;
  const list = Array.isArray(source) ? source : [];
  const seen = new Set<string>();
  const headlines: Array<{ title: string; url: string }> = [];

  for (const item of list) {
    const title = String(item?.title || '').trim();
    const url = String(item?.url || '').trim();
    if (!title || !url) continue;
    const key = `${title.toLowerCase()}::${url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    headlines.push({ title, url });
    if (headlines.length >= 8) break;
  }

  return headlines;
}

async function run(): Promise<void> {
  const navResult = await runTool(
    'p1_browser',
    { action: 'navigate', url: yahooUrl, browserType: 'chrome' },
    'Opening Yahoo homepage to summarize current news headlines'
  );
  const browserId = extractWindowId(navResult);

  if (!browserId) {
    throw new Error('Scenario failed: browser window id was not returned from navigate action.');
  }

  await sleep(1500);

  const js = `
    (() => {
      const seen = new Set();
      const headlines = [];
      const add = (title, url) => {
        const t = (title || '').replace(/\s+/g, ' ').trim();
        const u = (url || '').trim();
        if (!t || !u) return;
        const key = t.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        headlines.push({ title: t, url: u });
      };

      document.querySelectorAll('main a, article a, h1 a, h2 a, h3 a, a[href*="/news"], a[href*="news."]').forEach(anchor => {
        add(anchor.textContent, anchor.href || anchor.getAttribute('href'));
      });

      return { headlines: headlines.slice(0, 8) };
    })();
  `;

  const scrapeResult = await runTool(
    'p1_browser',
    { action: 'execute_javascript', windowId: browserId, code: js, timeout: 15000 },
    'Extracting top visible Yahoo news headlines from the current page'
  );

  const raw = (scrapeResult?.data as any)?.result ?? (scrapeResult as any)?.result ?? scrapeResult;
  const headlines = normalizeHeadlines(raw);

  const top = headlines.slice(0, 5);
  const summary =
    top.length > 0
      ? `Top Yahoo headlines:\n${top.map((item, index) => `${index + 1}. ${item.title}`).join('\n')}`
      : 'No visible headlines were extracted from the Yahoo page.';

  const output = {
    success: true,
    urlOpened: yahooUrl,
    headlineCount: headlines.length,
    headlines,
    summary,
  };

  console.log(JSON.stringify(output, null, 2));
}

run().catch(error => {
  console.error('Yahoo scenario failed:', error);
  process.exitCode = 1;
});
