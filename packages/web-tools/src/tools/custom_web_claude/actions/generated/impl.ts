import {
  runTool,
  runWebSdkAction,
  sleep,
  unwrapToolResult,
} from '../../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const toRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

const toTitle = (value: unknown): string | undefined => toNonEmptyString(toRecord(value).title);

const toUrl = (value: unknown): string | undefined => {
  const record = toRecord(value);
  const direct =
    toNonEmptyString(record.url) ||
    toNonEmptyString(record.currentUrl) ||
    toNonEmptyString(record.href) ||
    toNonEmptyString(record.pageUrl);
  if (direct) return direct;

  for (const nested of Object.values(record)) {
    if (nested && typeof nested === 'object') {
      const nestedUrl = toUrl(nested);
      if (nestedUrl) return nestedUrl;
    }
  }
  return undefined;
};

const readTabDetails = async (tabId: string): Promise<{ url?: string; title?: string }> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'view',
      tabId,
    },
    reason: 'custom_web_claude:read_tab_details',
    timeoutMs: 15_000,
    hiddenFromConversation: true,
  }).catch(() => ({}));

  const payload = unwrapToolResult(response) || {};
  return {
    url: toUrl(payload),
    title: toTitle(payload),
  };
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const sdkResult = await runWebSdkAction(
    context,
    { runTool, sleep, unwrapToolResult },
    {
      appId: 'claude',
      baseUrl: 'https://claude.ai/',
      newChatUrl: 'https://claude.ai/new',
      settingsUrl: 'https://claude.ai/settings',
      signInUrl: 'https://claude.ai/login',
      googleAccountChooserUrl:
        'https://accounts.google.com/AccountChooser?continue=https%3A%2F%2Fclaude.ai%2F',
      composerSelectors: [
        'div[contenteditable="true"][role="textbox"]',
        'main div[contenteditable="true"]',
        'textarea',
        'form textarea',
      ],
      responseSelectors: ['main article', 'main [data-test-render-count]', 'main'],
      uploadSelector: 'input[type="file"]',
      fileInputKeys: ['fileAssetPaths'],
      uploadCandidateSelectors: [
        'main form input[type="file"]',
        'form input[type="file"]',
        '[data-testid*="upload" i] input[type="file"]',
      ],
      uploadActivatorSelectors: [
        'button[aria-label*="attach" i]',
        'button[aria-label*="upload" i]',
        '[data-testid*="upload" i]',
      ],
      sendActions: ['ask'],
      uploadOnlyActions: [],
      mediaActions: [],
    }
  );

  const prompt = toNonEmptyString(context.input.prompt);
  const query = toNonEmptyString(context.input.query);
  const tabId = toNonEmptyString(sdkResult.tabId) || '';
  const tabDetails = tabId ? await readTabDetails(tabId) : {};

  return {
    success: !toNonEmptyString(sdkResult.error),
    action: context.action,
    ...(prompt ? { prompt } : {}),
    ...(query ? { query } : {}),
    response: sdkResult.response,
    attachments: sdkResult.attachments,
    url: tabDetails.url,
    title: tabDetails.title,
    tabId: sdkResult.tabId,
    appId: sdkResult.appId,
    ...(sdkResult.error ? { error: sdkResult.error } : {}),
  };
};
