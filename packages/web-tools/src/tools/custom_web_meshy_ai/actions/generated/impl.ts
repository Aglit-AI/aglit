import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type MeshyAction =
  | 'login'
  | 'google_login_assist'
  | 'open_asset'
  | 'create_3d_from_text'
  | 'create_3d_from_image'
  | 'texture_with_images'
  | 'list_assets'
  | 'download_asset'
  | 'download_all_assets'
  | 'rig_humanoid';

const MESHY_BASE_URL = 'https://app.meshy.ai';
const GOOGLE_ACCOUNT_CHOOSER_URL =
  'https://accounts.google.com/AccountChooser?continue=https%3A%2F%2Fapp.meshy.ai%2F';

const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const toFiniteNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};

const toBoolean = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  return undefined;
};

const toTabId = (value: unknown): string | number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  const text = toNonEmptyString(value);
  if (!text) return undefined;
  return /^\d+$/.test(text) ? Number(text) : text;
};

const toRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

const parsePayload = (result: any): any =>
  result?.returnValue ?? result?.structuredResponse?.result ?? result?.result ?? result;

const browserCall = async (
  action: string,
  args: Record<string, unknown>,
  reason: string,
  timeoutMs = 40_000
): Promise<any> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action, ...args },
    reason,
    timeoutMs,
    hiddenFromConversation: true,
  });
  return unwrapToolResult(response) || {};
};

const MESHY_TASK_ID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i;

const normalizeAssetUrl = (
  assetUrl: string | undefined,
  taskId: string | undefined
): string | undefined => {
  if (assetUrl) {
    try {
      const parsed = new URL(assetUrl);
      if (/^https?:$/i.test(parsed.protocol)) {
        return parsed.toString();
      }
    } catch {
      // ignore
    }
    if (assetUrl.startsWith('/')) {
      return `${MESHY_BASE_URL}${assetUrl}`;
    }
    if (MESHY_TASK_ID_RE.test(assetUrl)) {
      const match = assetUrl.match(MESHY_TASK_ID_RE)?.[0];
      if (match) return `${MESHY_BASE_URL}/task/${match.toLowerCase()}`;
    }
  }
  if (taskId && MESHY_TASK_ID_RE.test(taskId)) {
    const match = taskId.match(MESHY_TASK_ID_RE)?.[0];
    if (match) return `${MESHY_BASE_URL}/task/${match.toLowerCase()}`;
  }
  return undefined;
};

const resolveActionTarget = (
  action: MeshyAction,
  input: Record<string, unknown>
): { url: string; assetUrl?: string; taskId?: string } => {
  const taskId = toNonEmptyString(input.taskId);
  const assetUrl = normalizeAssetUrl(toNonEmptyString(input.assetUrl), taskId);

  if (action === 'google_login_assist') {
    return { url: GOOGLE_ACCOUNT_CHOOSER_URL, assetUrl, taskId };
  }
  if (action === 'login') {
    return { url: `${MESHY_BASE_URL}/login`, assetUrl, taskId };
  }
  if (action === 'list_assets' || action === 'download_all_assets') {
    return { url: `${MESHY_BASE_URL}/library`, assetUrl, taskId };
  }
  if (action === 'create_3d_from_text') {
    return { url: `${MESHY_BASE_URL}/workspace/text-to-3d`, assetUrl, taskId };
  }
  if (action === 'create_3d_from_image') {
    return { url: `${MESHY_BASE_URL}/workspace/image-to-3d`, assetUrl, taskId };
  }
  if (action === 'open_asset') {
    if (!assetUrl) {
      throw new Error('assetUrl or taskId is required for open_asset.');
    }
    return { url: assetUrl, assetUrl, taskId };
  }
  if (action === 'download_asset') {
    return { url: assetUrl || `${MESHY_BASE_URL}/library`, assetUrl, taskId };
  }
  if (action === 'texture_with_images') {
    return { url: assetUrl || `${MESHY_BASE_URL}/workspace/texture`, assetUrl, taskId };
  }
  return { url: assetUrl || `${MESHY_BASE_URL}/workspace/rig`, assetUrl, taskId };
};

const navigateToTab = async (
  context: GeneratedActionContext,
  url: string
): Promise<{
  tabId: string;
  url?: string;
  title?: string;
  capturePath?: string;
  screenshotPath?: string;
}> => {
  const navResult = await browserCall(
    'navigate',
    {
      openInNewTab: true,
      ...(toNonEmptyString(context.input.browserType)
        ? { browserType: toNonEmptyString(context.input.browserType) }
        : {}),
      ...(toFiniteNumber(context.input.displayNumber) !== undefined
        ? { displayNumber: toFiniteNumber(context.input.displayNumber) }
        : {}),
      openInBackground: true,
      background: true,
      active: false,
      url,
    },
    `${context.toolId}:${context.action}:navigate`,
    45_000
  );

  const resolvedTabId = toTabId(navResult?.tabId);
  if (resolvedTabId === undefined) {
    throw new Error('Meshy tool could not resolve a browser tabId.');
  }

  return {
    tabId: String(resolvedTabId),
    url: toNonEmptyString(navResult?.url),
    title: toNonEmptyString(navResult?.title),
    capturePath: toNonEmptyString(navResult?.capturePath),
    screenshotPath: toNonEmptyString(navResult?.screenshotPath),
  };
};

const detectLoginState = async (
  tabId: string
): Promise<{ loginRequired: boolean; loginOk: boolean }> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        const text = normalize(document.body?.innerText || '');
        const hasSignInButton = Array.from(document.querySelectorAll('a, button')).some(el => {
          const value = normalize(el.textContent || el.getAttribute('aria-label') || '');
          return value.includes('sign in') || value.includes('log in');
        });
        const accountInput = document.querySelector('input[type="email"], input[name="identifier"]');
        const loginRequired = Boolean(
          accountInput ||
          hasSignInButton ||
          text.includes('sign in') ||
          text.includes('log in') ||
          text.includes('continue with google')
        );
        return { loginRequired, loginOk: !loginRequired };
      })()`,
      timeout: 8_000,
    },
    'custom_web_meshy_ai:detect_login_state',
    10_000
  ).catch(() => ({}));

  const payload = toRecord(parsePayload(response));
  const loginRequired = toBoolean(payload.loginRequired) ?? false;
  const loginOk = toBoolean(payload.loginOk) ?? !loginRequired;
  return { loginRequired, loginOk };
};

const extractAssets = async (
  tabId: string,
  maxResults: number
): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
        const max = ${Math.max(1, Math.min(maxResults, 200))};
        const seen = new Set();
        const assets = [];
        const links = Array.from(document.querySelectorAll('a[href]'));

        for (const link of links) {
          if (assets.length >= max) break;
          const href = String(link.href || '');
          if (!href || !/app\\.meshy\\.ai/i.test(href)) continue;
          if (!/\\/task\\//i.test(href)) continue;
          const url = href.split('#')[0];
          if (seen.has(url)) continue;
          seen.add(url);

          const title = normalize(link.textContent || link.getAttribute('aria-label') || '');
          const card = link.closest('article, li, div');
          const subtitle = normalize(card?.querySelector('p, small, [class*="subtitle"], [class*="meta"]')?.textContent || '');

          assets.push({
            kind: 'asset',
            title: title || subtitle || 'Meshy asset',
            subtitle: subtitle || undefined,
            url
          });
        }
        return assets;
      })()`,
      timeout: 10_000,
    },
    'custom_web_meshy_ai:extract_assets',
    12_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

const attemptPromptDraft = async (
  tabId: string,
  prompt: string
): Promise<{ promptSet: boolean; fieldType?: string }> => {
  if (!prompt.trim()) return { promptSet: false };

  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const prompt = ${JSON.stringify(prompt)};
        const candidates = [
          'textarea',
          'div[contenteditable="true"]',
          '[role="textbox"][contenteditable="true"]',
          'input[type="text"]'
        ];
        let field = null;
        for (const selector of candidates) {
          const match = document.querySelector(selector);
          if (match instanceof HTMLElement) {
            field = match;
            break;
          }
        }
        if (!field) return { promptSet: false };

        field.focus();
        const selector =
          field instanceof HTMLTextAreaElement
            ? 'textarea'
            : field instanceof HTMLInputElement
              ? 'input[type="text"]'
              : field.getAttribute('role') === 'textbox'
                ? '[role="textbox"][contenteditable="true"]'
                : 'div[contenteditable="true"]';
        return {
          promptSet: false,
          selector,
          fieldType: field instanceof HTMLElement ? field.tagName.toLowerCase() : 'unknown',
        };
      })()`,
      timeout: 10_000,
    },
    'custom_web_meshy_ai:attempt_prompt_draft',
    12_000
  ).catch(() => ({}));

  const payload = toRecord(parsePayload(response));
  const selector = toNonEmptyString(payload.selector);
  if (!selector) {
    return {
      promptSet: false,
      fieldType: toNonEmptyString(payload.fieldType),
    };
  }
  try {
    await browserCall(
      'type_text',
      {
        tabId,
        selector,
        visibleOnly: true,
        clear: true,
        text: prompt,
        submit: false,
      },
      'custom_web_meshy_ai:attempt_prompt_draft:type_text',
      12_000
    );
    return {
      promptSet: true,
      fieldType: toNonEmptyString(payload.fieldType),
    };
  } catch {
    return {
      promptSet: false,
      fieldType: toNonEmptyString(payload.fieldType),
    };
  }
};

const extractDownloadLinks = async (tabId: string): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
        const links = [];
        const seen = new Set();
        for (const anchor of Array.from(document.querySelectorAll('a[href]'))) {
          const href = String(anchor.href || '');
          if (!href) continue;
          if (!/\\.(glb|fbx|obj|usdz|stl|blend)(\\?|$)/i.test(href)) continue;
          const key = href.split('#')[0];
          if (seen.has(key)) continue;
          seen.add(key);
          const format = (href.match(/\\.(glb|fbx|obj|usdz|stl|blend)(\\?|$)/i)?.[1] || '').toLowerCase();
          links.push({
            url: key,
            format,
            label: normalize(anchor.textContent || anchor.getAttribute('aria-label') || format.toUpperCase())
          });
        }
        return links;
      })()`,
      timeout: 10_000,
    },
    'custom_web_meshy_ai:extract_download_links',
    12_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

const pickPreferredDownload = (
  links: Array<Record<string, unknown>>,
  preferredFormat: string
): Record<string, unknown> | null => {
  const format = preferredFormat.trim().toLowerCase();
  if (!format) return links[0] || null;
  const exact = links.find(link => toNonEmptyString(link.format)?.toLowerCase() === format);
  return exact || links[0] || null;
};

const resolveTexturingCreatedUrl = async (
  tabId: string
): Promise<{ createdUrl?: string; source: 'created_url' | 'library_snapshot' | 'unresolved' }> => {
  const links = await extractAssets(tabId, 10);
  const url = toNonEmptyString(links[0]?.url);
  if (url) {
    return { createdUrl: url, source: 'library_snapshot' };
  }
  return { createdUrl: undefined, source: 'unresolved' };
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action as MeshyAction;
  const target = resolveActionTarget(action, context.input);
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined ? 900 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));

  const nav = await navigateToTab(context, target.url);
  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const loginState = await detectLoginState(nav.tabId);
  const prompt = toNonEmptyString(context.input.prompt);
  const mode = toNonEmptyString(context.input.mode) || 'start';
  const output: Record<string, unknown> = {
    success: true,
    action,
    url: nav.url ?? target.url,
    title: nav.title,
    tabId: nav.tabId,
    appId: 'meshy_ai',
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    needsUserAction:
      loginState.loginRequired && (action === 'login' || action === 'google_login_assist'),
    reason:
      loginState.loginRequired && (action === 'login' || action === 'google_login_assist')
        ? 'complete_google_login'
        : undefined,
    loginRequired: loginState.loginRequired,
    data: {
      loginOk: loginState.loginOk,
      mode,
    },
  };

  if (action === 'login' || action === 'google_login_assist') {
    return output;
  }

  if (action === 'list_assets') {
    const maxResultsRaw = toFiniteNumber(context.input.limit ?? context.input.maxResults);
    const maxResults =
      maxResultsRaw === undefined ? 24 : Math.max(1, Math.min(200, Math.floor(maxResultsRaw)));
    output.data = {
      ...toRecord(output.data),
      assets: await extractAssets(nav.tabId, maxResults),
    };
    return output;
  }

  if (action === 'download_all_assets') {
    const maxResultsRaw = toFiniteNumber(context.input.limit ?? context.input.maxResults);
    const maxResults =
      maxResultsRaw === undefined ? 50 : Math.max(1, Math.min(200, Math.floor(maxResultsRaw)));
    output.data = {
      ...toRecord(output.data),
      assets: await extractAssets(nav.tabId, maxResults),
    };
    return output;
  }

  if (action === 'open_asset') {
    output.data = {
      ...toRecord(output.data),
      assetUrl: target.assetUrl ?? target.url,
      taskId: target.taskId,
    };
    return output;
  }

  if (action === 'download_asset') {
    const format = toNonEmptyString(context.input.format) || 'glb';
    const links = await extractDownloadLinks(nav.tabId);
    const picked = pickPreferredDownload(links, format);
    output.data = {
      ...toRecord(output.data),
      format,
      links,
      downloaded: picked
        ? {
            filePath: null,
            sourceUrl: toNonEmptyString(picked.url),
            format: toNonEmptyString(picked.format),
          }
        : null,
    };
    return output;
  }

  if (
    action === 'create_3d_from_text' ||
    action === 'create_3d_from_image' ||
    action === 'rig_humanoid'
  ) {
    const promptResult = prompt
      ? await attemptPromptDraft(nav.tabId, prompt)
      : { promptSet: false };
    output.data = {
      ...toRecord(output.data),
      prompt: prompt || undefined,
      promptSet: promptResult.promptSet,
      promptFieldType: promptResult.fieldType,
      createdUrl: toNonEmptyString(target.assetUrl) || undefined,
      downloaded: null,
    };
    return output;
  }

  const texturePromptResult = prompt
    ? await attemptPromptDraft(nav.tabId, prompt)
    : { promptSet: false };
  const created = await resolveTexturingCreatedUrl(nav.tabId);
  const awaitMode = mode.toLowerCase() === 'await';
  if (awaitMode && !created.createdUrl) {
    throw new Error(
      'Could not resolve the created Meshy task ID for texturing. Refusing to download an unrelated latest asset.'
    );
  }

  output.data = {
    ...toRecord(output.data),
    prompt: prompt || undefined,
    promptSet: texturePromptResult.promptSet,
    promptFieldType: texturePromptResult.fieldType,
    createdUrl: created.createdUrl,
    taskResolution: created.source,
    downloaded: null,
  };
  return output;
};
