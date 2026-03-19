import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();
const TOOL_ID = 'custom_web_github';
const SESSION_ID = `github-e2e-${Date.now().toString(36)}`;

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
    { action: 'invoke', x_aglit_tool_name: TOOL_ID, payload },
    'root-agent',
    { timeout: 90_000 }
  );

  if (!result.success) {
    throw new Error(result.error || 'Invoke failed');
  }

  const parsed = unwrapNestedResult(parseToolResultJson(result));
  return parsed;
}

function assertGithubTabViaJxa(tabId: string): void {
  if (process.platform !== 'darwin') {
    return;
  }
  const numericTabId = Number(tabId);
  if (!Number.isFinite(numericTabId)) {
    return;
  }

  const script = `
const chrome = Application('Google Chrome');
const out = { found: false, url: '' };
const windows = chrome.windows();
for (let i = 0; i < windows.length; i += 1) {
  const tabs = windows[i].tabs();
  for (let j = 0; j < tabs.length; j += 1) {
    const tab = tabs[j];
    if (Number(tab.id()) === ${Math.trunc(numericTabId)}) {
      out.found = true;
      out.url = String(tab.url() || '');
      break;
    }
  }
  if (out.found) break;
}
JSON.stringify(out);
`.trim();

  const stdout = execFileSync('osascript', ['-l', 'JavaScript', '-e', script], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const parsed = JSON.parse(stdout) as { found?: boolean; url?: string };
  if (!parsed.found) {
    throw new Error(`JXA could not resolve Chrome tabId=${tabId}`);
  }
  if (
    typeof parsed.url === 'string' &&
    !/github\.com\/(login|session|login\/device)/i.test(parsed.url)
  ) {
    throw new Error(`Expected GitHub auth tab for tabId=${tabId}, got url=${parsed.url}`);
  }
}

const createTinyPng = (): string => {
  const filePath = path.join(os.tmpdir(), `aglit-github-proof-${Date.now()}.png`);
  const oneByOnePng =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Zx0UAAAAASUVORK5CYII=';
  fs.writeFileSync(filePath, Buffer.from(oneByOnePng, 'base64'));
  return filePath;
};

async function main(): Promise<void> {
  if (process.env.RUN_GITHUB_E2E !== 'true') {
    console.log('Skipping custom_web_github E2E. Set RUN_GITHUB_E2E=true to enable.');
    process.exit(0);
  }

  const available = await harness.ensureServerAvailable();
  if (!available) {
    throw new Error('Server not available. Start with pnpm run dev');
  }

  const agent = await harness.createTestAgent({
    name: 'GitHub E2E',
    toolIds: ['p1_custom', 'p1_browser', 'p1_system', TOOL_ID],
  });

  try {
    const auth = await invokeTool({ action: 'check_auth' });
    console.log('check_auth:', auth);

    if (auth?.authenticated !== true) {
      const oauth = await invokeTool({ action: 'start_oauth', openBrowser: true });
      console.log('start_oauth:', oauth);

      if (typeof oauth?.tabId === 'string' && oauth.tabId.trim().length > 0) {
        assertGithubTabViaJxa(oauth.tabId);
      }
    }

    const shouldCreatePr = process.env.RUN_GITHUB_E2E_CREATE_PR === 'true';
    if (!shouldCreatePr) {
      console.log(
        'OAuth E2E step completed. Set RUN_GITHUB_E2E_CREATE_PR=true to also run create_pr_with_media.'
      );
      process.exit(0);
    }

    const refreshed = await invokeTool({ action: 'check_auth' });
    if (refreshed?.authenticated !== true) {
      throw new Error('GitHub auth still not complete; cannot run create_pr_with_media E2E.');
    }

    const screenshotPath = createTinyPng();
    const prPayload = {
      action: 'create_pr_with_media',
      title:
        process.env.GITHUB_E2E_PR_TITLE ||
        `Aglit custom_web_github E2E ${new Date().toISOString()}`,
      body: process.env.GITHUB_E2E_PR_BODY || 'Automated E2E PR proof from custom_web_github.',
      reviewMarkdown:
        '## Review\n\n- Added custom GitHub action tooling.\n- Added validation artifacts.',
      head: process.env.GITHUB_E2E_HEAD,
      base: process.env.GITHUB_E2E_BASE,
      workingDirectory: process.env.GITHUB_E2E_REPO || process.cwd(),
      screenshotPaths: [screenshotPath],
      videoPaths: [],
    };

    const prResult = await invokeTool(prPayload);
    console.log('create_pr_with_media:', prResult);

    if (prResult?.success !== true || typeof prResult?.prUrl !== 'string') {
      throw new Error(
        `Expected PR URL from create_pr_with_media, got: ${JSON.stringify(prResult)}`
      );
    }
  } finally {
    await harness.deleteAgent(agent.id);
    await harness.cleanup();
  }
}

main().catch(async error => {
  console.error(error);
  await harness.cleanup();
  process.exit(1);
});
