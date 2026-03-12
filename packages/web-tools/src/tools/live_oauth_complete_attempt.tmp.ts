import { TestHarness } from '@aglit-ai/testing';
import fs from 'node:fs';

type ExecResult = { success: boolean; response: string; rawResult?: any; error?: string };

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n+\[Tool Execution ID: [^\]]+\]\s*$/, '');
}

function parseResultText(result: ExecResult): any {
  const rawContent = result.rawResult?.content?.[0];
  const text = rawContent?.type === 'text' && rawContent.text ? rawContent.text : result.response;
  const stripped = stripExecutionIdSuffix(String(text || ''));
  try {
    return JSON.parse(stripped);
  } catch {
    return stripped;
  }
}

function normalizeParsed(parsed: any): any {
  if (typeof parsed !== 'string') return parsed;
  try {
    return JSON.parse(parsed);
  } catch {
    return parsed;
  }
}

function unwrapParsed(parsed: any): any {
  const norm = normalizeParsed(parsed);
  if (norm && typeof norm === 'object' && 'result' in norm) return (norm as any).result;
  return norm;
}

function extractToolExecutionId(text: string): string | undefined {
  const directMatch = text.match(/Tool execution ID:\s*([0-9a-f-]{36})/i);
  if (directMatch?.[1]) return directMatch[1];
  const inlineMatch = text.match(/tool_execution_id:\s*([0-9a-f-]{36})/i);
  if (inlineMatch?.[1]) return inlineMatch[1];
  return undefined;
}

function extractToolUseFilePath(waitResult: { rawResult?: any; response?: string }): string | undefined {
  const metaPath = waitResult.rawResult?._meta?.result?.toolUseFilePath;
  if (typeof metaPath === 'string' && metaPath.trim()) return metaPath.trim();
  const responseText = typeof waitResult.response === 'string' ? waitResult.response : '';
  const textPathMatch = responseText.match(/toolUseFile:\s*(.+)/i);
  if (textPathMatch?.[1]) return textPathMatch[1].trim();
  return undefined;
}

async function waitDeferred(harness: TestHarness, toolExecutionId: string, agentId: string, sessionId: string): Promise<any> {
  const waitResult = await harness.executeTool(
    'p1_system',
    { action: 'wait', seconds: 240, tool_execution_id: toolExecutionId, poll_interval_ms: 1000 } as any,
    agentId,
    { timeout: 300000, sessionId, reason: `wait ${toolExecutionId}` }
  );
  if (!waitResult.success) throw new Error(waitResult.error || waitResult.response || 'wait failed');

  const toolUseFilePath = extractToolUseFilePath(waitResult);
  if (!toolUseFilePath || !fs.existsSync(toolUseFilePath)) {
    throw new Error(`Unable to find deferred output for ${toolExecutionId}`);
  }
  const rawFile = fs.readFileSync(toolUseFilePath, 'utf-8');
  const record = JSON.parse(rawFile) as any;
  const responseText = record?.response?.content?.[0]?.text;
  if (typeof responseText !== 'string') throw new Error('Deferred output missing text');
  const parsedOuter = normalizeParsed(JSON.parse(stripExecutionIdSuffix(responseText)));
  return normalizeParsed(parsedOuter?.result ?? parsedOuter);
}

async function invokeCustom(harness: TestHarness, agentId: string, sessionId: string, toolName: string, payload: Record<string, unknown>): Promise<any> {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: toolName, payload },
    agentId,
    { timeout: 180000, sessionId }
  );
  if (!result.success) {
    const errorText = result.error || 'Invoke failed';
    const deferredId = extractToolExecutionId(errorText);
    if (deferredId) return await waitDeferred(harness, deferredId, agentId, sessionId);
    throw new Error(errorText);
  }
  const parsed = parseResultText(result as any);
  return unwrapParsed(parsed);
}

async function browser(
  harness: TestHarness,
  agentId: string,
  sessionId: string,
  args: Record<string, unknown>
): Promise<any> {
  const result = await harness.executeTool('p1_browser', args as any, agentId, {
    timeout: 60000,
    sessionId,
    reason: `oauth flow ${String(args.action || '')}`,
  });
  if (!result.success) throw new Error(result.error || result.response || 'browser call failed');
  return unwrapParsed(parseResultText(result as any));
}

async function inspectTab(harness: TestHarness, agentId: string, sessionId: string, tabId: string): Promise<any> {
  return await browser(harness, agentId, sessionId, {
    action: 'execute_javascript',
    tabId,
    timeout: 12000,
    code: `(() => {
      const normalize = v => String(v || '').replace(/\\s+/g, ' ').trim();
      const href = String(location.href || '');
      const title = String(document.title || '');
      const buttonTexts = Array.from(document.querySelectorAll('button, [role="button"], a'))
        .map(el => normalize(el.textContent || el.getAttribute('aria-label') || ''))
        .filter(Boolean)
        .slice(0, 30);
      return { href, title, buttonTexts };
    })()`,
  });
}

async function clickByText(harness: TestHarness, agentId: string, sessionId: string, tabId: string, candidates: string[]): Promise<any> {
  return await browser(harness, agentId, sessionId, {
    action: 'execute_javascript',
    tabId,
    timeout: 12000,
    code: `(() => {
      const candidates = ${JSON.stringify(candidates)};
      const normalize = v => String(v || '').replace(/\\s+/g, ' ').trim().toLowerCase();
      const nodes = Array.from(document.querySelectorAll('button, [role="button"], a, div[role="link"], div[role="button"]'));
      for (const node of nodes) {
        const text = normalize(node.textContent || node.getAttribute('aria-label') || '');
        if (!text) continue;
        for (const cand of candidates) {
          if (text.includes(cand.toLowerCase())) {
            (node as HTMLElement).click();
            return { clicked: true, matched: cand, text, href: String(location.href || '') };
          }
        }
      }
      return { clicked: false, href: String(location.href || '') };
    })()`,
  });
}

async function maybeSelectGoogleAccount(harness: TestHarness, agentId: string, sessionId: string, tabId: string): Promise<any> {
  return await browser(harness, agentId, sessionId, {
    action: 'execute_javascript',
    tabId,
    timeout: 12000,
    code: `(() => {
      const entry = document.querySelector('[data-identifier], div[role="link"][data-email], li [data-email]') as HTMLElement | null;
      if (entry) {
        entry.click();
        return { clicked: true, source: 'google_account_chooser' };
      }
      return { clicked: false };
    })()`,
  });
}

async function advanceLoginFlow(harness: TestHarness, agentId: string, sessionId: string, tabId: string): Promise<any[]> {
  const trace: any[] = [];
  for (let i = 0; i < 8; i += 1) {
    const state = await inspectTab(harness, agentId, sessionId, tabId);
    trace.push({ step: i, state });
    const href = String(state?.href || '');

    if (href.includes('accounts.google.com')) {
      const pick = await maybeSelectGoogleAccount(harness, agentId, sessionId, tabId);
      trace.push({ step: i, action: 'google_account_select', pick });
      await browser(harness, agentId, sessionId, { action: 'wait', seconds: 2 });
      continue;
    }

    const click = await clickByText(harness, agentId, sessionId, tabId, [
      'continue with google',
      'sign in with google',
      'continue',
      'allow',
      'accept',
      'authorize',
      'sign in',
      'log in',
      'use another account',
    ]);
    trace.push({ step: i, action: 'click_candidate', click });
    await browser(harness, agentId, sessionId, { action: 'wait', seconds: 2 });
  }
  return trace;
}

async function main() {
  const harness = new TestHarness();
  const available = await harness.ensureServerAvailable();
  if (!available) throw new Error('Server unavailable');

  const sessionId = `oauth-complete-${Date.now().toString(36)}`;
  const agent = await harness.createTestAgent({
    name: `oauth_complete_${Date.now().toString(36)}`,
    toolIds: ['p1_custom', 'p1_browser', 'p1_system', 'p1_desktop', 'p1_file'],
    hidden: true,
  });

  const outputs: Record<string, any> = {};

  const confluenceInitial = await invokeCustom(harness, agent.id, sessionId, 'custom_web_confluence', {
    action: 'search',
    query: 'engineering roadmap',
    waitMs: 0,
  });
  outputs.confluenceInitial = confluenceInitial;

  const jiraInitial = await invokeCustom(harness, agent.id, sessionId, 'custom_web_jira', {
    action: 'view_projects',
    waitMs: 0,
  });
  outputs.jiraInitial = jiraInitial;

  const datadogInitial = await invokeCustom(harness, agent.id, sessionId, 'custom_web_datadog', {
    action: 'list_api_keys',
    waitMs: 0,
  });
  outputs.datadogInitial = datadogInitial;

  const tabs = [
    { key: 'confluence', tabId: String(confluenceInitial?.tabId || '') },
    { key: 'jira', tabId: String(jiraInitial?.tabId || '') },
    { key: 'datadog', tabId: String(datadogInitial?.tabId || '') },
  ].filter(item => item.tabId);

  outputs.oauthAutomation = {};
  for (const t of tabs) {
    outputs.oauthAutomation[t.key] = await advanceLoginFlow(harness, agent.id, sessionId, t.tabId);
  }

  const confluenceRetry = await invokeCustom(harness, agent.id, sessionId, 'custom_web_confluence', {
    action: 'search',
    query: 'engineering roadmap',
    tabId: confluenceInitial?.tabId,
    waitMs: 0,
  });
  outputs.confluenceRetry = confluenceRetry;

  const jiraRetry = await invokeCustom(harness, agent.id, sessionId, 'custom_web_jira', {
    action: 'view_projects',
    tabId: jiraInitial?.tabId,
    waitMs: 0,
  });
  outputs.jiraRetry = jiraRetry;

  const datadogRetry = await invokeCustom(harness, agent.id, sessionId, 'custom_web_datadog', {
    action: 'list_api_keys',
    tabId: datadogInitial?.tabId,
    waitMs: 0,
  });
  outputs.datadogRetry = datadogRetry;

  console.log(JSON.stringify(outputs, null, 2));
  await harness.cleanup();
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
