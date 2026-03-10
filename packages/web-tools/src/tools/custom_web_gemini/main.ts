#!/usr/bin/env -S npx ts-node
import type { GeminiToolInput, GeminiToolOutput } from './shared/action-tool-types.js';
import { resolveToolInput } from './shared/args.js';
import fs from 'node:fs';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime.js';
import { runCheckLoginAction } from './actions/check-login.js';
import { runCheckResultAction } from './actions/check-result.js';
import { runUploadImageAction } from './actions/upload-image.js';
import { runSubmitPromptAction } from './actions/submit-prompt.js';

type GeminiAction =
  | GeminiToolInput['action']
  | 'send_chat'
  | 'generate_image'
  | 'attach_image'
  | 'check_status'
  | 'check_login'
  | 'check_result'
  | 'upload_image'
  | 'submit_prompt'
  | 'upload_image_only'
  | 'submit_prompt_only'
  | 'cdp_click_demo'
  | 'google_login_assist';
type LegacyGeminiActionAlias = 'upload_image_only' | 'submit_prompt_only';
type CanonicalGeminiAction = Exclude<GeminiAction, LegacyGeminiActionAlias>;

type NavigationResult = {
  windowId: string;
  appId?: string;
  url?: string;
  title?: string;
  capturePath?: string;
  screenshotPath?: string;
};

type ViewSummary = {
  indexPath?: string;
  indexUri?: string;
  windowId?: string;
};

const BASE_URL = 'https://gemini.google.com/app';
const DEFAULT_WAIT_MS = 1200;
const NAVIGATION_TIMEOUT_MS = 8000;
// Browser tool calls often include frame capture and can exceed 10s; keep this higher to avoid
// client-side IPC timeouts (which can terminate the custom tool even if the backend finishes).
const NAVIGATION_TOOL_TIMEOUT_MS = 30000;

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const parseStringOrNumber = (value: unknown): string | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return parseString(value);
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') return undefined;
  return value;
};

const isTimeoutError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error);
  const normalized = message.toLowerCase();
  return (
    normalized.includes('timed out') ||
    normalized.includes('timeout') ||
    normalized.includes('time out') ||
    normalized.includes('etimedout')
  );
};

const runToolWithTimeout = async <T>(promise: Promise<T>, timeoutMs: number): Promise<T> => {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let didTimeout = false;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      didTimeout = true;
      reject(new Error(`Timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
    if (didTimeout) {
      void promise.catch(() => undefined);
    }
  }
};

type NormalizedInput = Omit<GeminiToolInput, 'action'> & {
  action: CanonicalGeminiAction;
  waitMs: number;
  returnView: boolean;
  openFirst: boolean;
  waitForResponse: boolean;
  responseTimeoutMs: number;
  imagePath?: string;
  continueUrl?: string;
  useBrowserActions: boolean;
  // CDP click demo fast-path: allow the caller (E2E) to pre-install the DOM and
  // compute points so this action can stay within the custom tool runtime limit.
  demoSkipSetup: boolean;
  demoPoints?: {
    textarea?: { x: number; y: number };
    button?: { x: number; y: number };
  };
  demoClickButton: boolean;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const parsedAction = (parseString(raw.action) || 'open') as GeminiAction;
  const allowed: GeminiAction[] = [
    'open',
    'ask',
    'search_conversations',
    'send_chat',
    'generate_image',
    'attach_image',
    'check_status',
    'check_login',
    'check_result',
    'upload_image',
    'submit_prompt',
    'upload_image_only',
    'submit_prompt_only',
    'new_chat',
    'open_settings',
    'cdp_click_demo',
    'google_login_assist',
  ];
  if (!allowed.includes(parsedAction)) {
    throw new Error(`Unsupported action "${parsedAction}".`);
  }
  const action: CanonicalGeminiAction =
    parsedAction === 'upload_image_only'
      ? 'upload_image'
      : parsedAction === 'submit_prompt_only'
        ? 'submit_prompt'
        : (parsedAction as CanonicalGeminiAction);

  const waitMs = parseNumber(raw.waitMs) ?? parseNumber(raw.wait_ms) ?? parseNumber(raw.waitMS);
  const waitForResponse =
    parseBoolean(raw.waitForResponse) ??
    parseBoolean(raw.wait_for_response) ??
    parseBoolean(raw.wait_for_response);
  const responseTimeoutMs =
    parseNumber(raw.responseTimeoutMs) ?? parseNumber(raw.response_timeout_ms);
  const useBrowserActions =
    parseBoolean(raw.useBrowserActions) ??
    parseBoolean(raw.use_browser_actions) ??
    parseBoolean(raw.useBrowserToolActions) ??
    false;

  const parsePoint = (value: unknown): { x: number; y: number } | undefined => {
    if (!value || typeof value !== 'object') return undefined;
    const x = parseNumber((value as any).x);
    const y = parseNumber((value as any).y);
    if (typeof x !== 'number' || typeof y !== 'number') return undefined;
    return { x, y };
  };

  const parseDemoPoints = (value: unknown): NormalizedInput['demoPoints'] | undefined => {
    if (!value || typeof value !== 'object') return undefined;
    const textarea = parsePoint((value as any).textarea);
    const button = parsePoint((value as any).button);
    if (!textarea && !button) return undefined;
    return { ...(textarea ? { textarea } : {}), ...(button ? { button } : {}) };
  };

  const demoSkipSetup =
    parseBoolean((raw as any).demoSkipSetup) ??
    parseBoolean((raw as any).demo_skip_setup) ??
    parseBoolean((raw as any).skipSetup) ??
    parseBoolean((raw as any).skip_setup) ??
    false;
  const demoClickButton =
    parseBoolean((raw as any).demoClickButton) ??
    parseBoolean((raw as any).demo_click_button) ??
    parseBoolean((raw as any).clickButton) ??
    parseBoolean((raw as any).click_button) ??
    false;
  const demoPoints =
    parseDemoPoints((raw as any).demoPoints) ??
    parseDemoPoints((raw as any).demo_points) ??
    parseDemoPoints((raw as any).points);

  return {
    action,
    prompt: parseString(raw.prompt),
    query: parseString(raw.query),
    windowId: parseStringOrNumber(raw.windowId) ?? parseStringOrNumber(raw.window_id),
    browserType: (parseString(raw.browserType) ??
      parseString(raw.browser_type)) as GeminiToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber) ?? parseNumber(raw.display_number),
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    returnView: parseBoolean(raw.returnView) ?? parseBoolean(raw.return_view) ?? false,
    openFirst: parseBoolean(raw.openFirst) ?? parseBoolean(raw.open_first) ?? false,
    waitForResponse: waitForResponse ?? false,
    responseTimeoutMs: responseTimeoutMs ?? 30000,
    imagePath:
      parseString(raw.imagePath) ??
      parseString(raw.image_path) ??
      parseString((raw as any).imageFilePath),
    continueUrl: parseString((raw as any).continueUrl),
    useBrowserActions,
    demoSkipSetup,
    demoPoints,
    demoClickButton,
  };
};

const CDP_DEMO_HTML = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>CDP Click Demo</title>
    <style>
      body { font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif; padding: 24px; }
      textarea { width: min(720px, 92vw); height: 140px; font-size: 16px; padding: 12px; }
      button { margin-top: 12px; padding: 10px 14px; font-size: 16px; }
      pre { margin-top: 14px; background: #111; color: #f8f8f2; padding: 10px; border-radius: 8px; width: min(720px, 92vw); overflow: auto; }
    </style>
  </head>
  <body>
    <h1>CDP Click Demo</h1>
    <p>Used by custom_web_gemini to validate p1_browser click + type_text (submit_command=true).</p>
    <textarea id="t" placeholder="Click here, then type and press Enter"></textarea>
    <br />
    <button id="b">Click Me</button>
    <pre id="out"></pre>
    <script>
      const out = document.getElementById('out');
      const t = document.getElementById('t');
      const b = document.getElementById('b');
      const render = () => {
        out.textContent = JSON.stringify({
          enter: document.body.dataset.enter || null,
          clicked: document.body.dataset.clicked || null,
          value: t.value
        }, null, 2);
      };
      t.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          document.body.dataset.enter = '1';
          render();
        }
      });
      b.addEventListener('click', () => {
        document.body.dataset.clicked = '1';
        render();
      });
      render();
	</script>
  </body>
</html>`;

const installCdpDemoDom = async (windowId: string) => {
  // Keep this short and deterministic. We inject into about:blank to avoid data: URL length/permission issues.
  const script = `(() => {
    document.open();
    document.write(${JSON.stringify(CDP_DEMO_HTML)});
    document.close();
    return { ok: true, title: document.title };
  })()`;
  return runBrowserScript(windowId, script, 'Install CDP demo DOM', 4000);
};

const getElementCenter = async (windowId: string, selector: string, reason: string) => {
  const script = `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return { ok: false, error: 'Element not found' };
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    const x = Math.round(r.left + r.width / 2);
    const y = Math.round(r.top + Math.min(20, r.height / 2));
    return { ok: true, x, y, width: r.width, height: r.height };
  })()`;
  const result = await runBrowserScript(windowId, script, reason, 4000);
  if (
    !result ||
    result.ok !== true ||
    typeof result.x !== 'number' ||
    typeof result.y !== 'number'
  ) {
    const err =
      typeof result?.error === 'string' ? result.error : 'Failed to compute element center';
    throw new Error(err);
  }
  return { x: result.x as number, y: result.y as number };
};

const browserClick = async (windowId: string, x: number, y: number, reason: string) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action: 'click', windowId, x, y, clickType: 'left' },
    reason,
    timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
  });
  return unwrapToolResult(response);
};

const browserTypeText = async (
  windowId: string,
  text: string,
  options: { submit: boolean; clear: boolean },
  reason: string
) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'type_text',
      windowId,
      text,
      submit_command: options.submit,
      clear_before_type: options.clear,
    },
    reason,
    timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
  });
  return unwrapToolResult(response);
};

const navigateTo = async (
  url: string,
  input: NormalizedInput,
  reason: string,
  allowTimeout: boolean
): Promise<NavigationResult> => {
  let navResponse: unknown;
  try {
    const navPromise = runTool({
      toolName: 'p1_browser',
      args: {
        action: 'navigate',
        url,
        timeout_ms: NAVIGATION_TIMEOUT_MS,
        ...(input.windowId ? { windowId: input.windowId } : {}),
        ...(input.browserType ? { browserType: input.browserType } : {}),
        ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
      },
      reason,
      timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
    });
    navResponse = await runToolWithTimeout(navPromise, NAVIGATION_TOOL_TIMEOUT_MS);
  } catch (error) {
    if (allowTimeout && isTimeoutError(error)) {
      let recoveredWindowId = input.windowId;
      if (!recoveredWindowId) {
        try {
          const listPromise = runTool({
            toolName: 'p1_browser',
            args: { action: 'list' },
            reason: 'List browser sessions after timeout',
            timeoutMs: 3000,
          });
          const listResponse = await runToolWithTimeout(listPromise, 3000);
          const listResult = unwrapToolResult(listResponse) || {};
          const browsers = Array.isArray((listResult as any).browsers)
            ? (listResult as any).browsers
            : [];
          const targetSessionId = process.env.AGLIT_SESSION_ID?.trim();
          const match = targetSessionId
            ? browsers.find(
                (browser: any) =>
                  browser?.sessionId === targetSessionId && typeof browser?.windowId === 'string'
              )
            : browsers.find((browser: any) => typeof browser?.windowId === 'string');
          recoveredWindowId =
            typeof match?.windowId === 'string' ? match.windowId.trim() : undefined;
        } catch {
          recoveredWindowId = undefined;
        }
      }
      return {
        windowId: recoveredWindowId || input.windowId || 'pending',
        url,
      };
    }
    throw error;
  }

  const navResult = unwrapToolResult(navResponse) || {};
  const windowId = navResult.windowId || input.windowId;
  if (!windowId) {
    throw new Error('Browser windowId missing after navigation.');
  }

  return {
    windowId,
    appId: navResult.appId,
    url: navResult.url || url,
    title: navResult.title,
    capturePath: navResult.capturePath,
    screenshotPath: navResult.screenshotPath,
  };
};

const runBrowserScript = async (
  windowId: string,
  code: string,
  reason: string,
  timeoutMs: number = 8000
) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action: 'execute_javascript', windowId, code, timeout: timeoutMs },
    reason,
    timeoutMs: Math.max(NAVIGATION_TOOL_TIMEOUT_MS, timeoutMs + 2000),
  });
  const result = unwrapToolResult(response);
  // Browser execute_javascript returns its value in different places depending on provider/capture mode.
  // Prefer the actual script return value when available.
  return (
    (result as any)?.returnValue ??
    (result as any)?.structuredResponse?.result ??
    (result as any)?.result ??
    result
  );
};

const captureView = async (appId: string | undefined, reason: string): Promise<ViewSummary> => {
  if (!appId) return {};
  const response = await runTool({
    toolName: 'p1_desktop',
    args: { action: 'view', appId },
    reason,
    timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
  });
  const viewResult = unwrapToolResult(response) || {};
  const window = Array.isArray(viewResult.windows) ? viewResult.windows[0] : undefined;
  const vision = window?.vision || viewResult.vision || null;
  return {
    indexPath: vision?.indexPath,
    indexUri: vision?.indexUri,
    windowId: window?.windowId || viewResult.windowId,
  };
};

const getPageInfo = async (
  windowId: string,
  reason: string
): Promise<{ url?: string; title?: string }> => {
  try {
    const result = await runBrowserScript(
      windowId,
      '({ url: location.href, title: document.title })',
      reason,
      5000
    );
    if (result && typeof result === 'object') {
      const record = result as Record<string, unknown>;
      return {
        url: parseString(record.url),
        title: parseString(record.title),
      };
    }
  } catch {
    // Ignore page info failures.
  }
  return {};
};

const listBrowserTabs = async (
  windowId: string
): Promise<Array<{ url?: string; title?: string; active?: boolean }>> => {
  try {
    const response = await runTool({
      toolName: 'p1_browser',
      args: { action: 'list_tabs', windowId },
      reason: 'List browser tabs for Gemini login assist',
      timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
    });
    const result = unwrapToolResult(response) || {};
    const tabs = Array.isArray((result as any)?.tabs) ? (result as any).tabs : [];
    return tabs
      .filter((tab: any) => tab && typeof tab === 'object')
      .map((tab: any) => ({
        url: parseString(tab.url),
        title: parseString(tab.title),
        active: tab.active === true,
      }));
  } catch {
    return [];
  }
};

const clickLoginButton = async (
  windowId: string
): Promise<{ clicked: boolean; label?: string | null }> => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const txt = (el) => String(el?.textContent || '').trim();
  const candidates = Array.from(document.querySelectorAll('a,button,[role="button"],[role="link"]'));
  const pick = candidates.find((el) => {
    const t = lower(txt(el));
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const title = lower(el.getAttribute?.('title') || '');
    const combined = [t, aria, title].join(' ');
    return (
      combined === 'log in' ||
      combined === 'login' ||
      combined === 'sign in' ||
      combined.includes(' log in') ||
      combined.includes(' login') ||
      combined.includes(' sign in')
    );
  });
  if (!pick) return { clicked: false };
  const label = (txt(pick) || pick.getAttribute?.('aria-label') || '').trim();
  try { pick.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  try {
    pick.click();
    return { clicked: true, label: label || null };
  } catch {
    return { clicked: false, label: label || null };
  }
})()`;
  const result = await runBrowserScript(
    windowId,
    script,
    'Gemini login assist: click sign in',
    6000
  );
  if (result && typeof result === 'object') {
    return {
      clicked: (result as any).clicked === true,
      label: parseString((result as any).label) || null,
    };
  }
  return { clicked: false };
};

const clickContinueWithGoogle = async (
  windowId: string
): Promise<{ clicked: boolean; label?: string | null }> => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const txt = (el) => String(el?.textContent || '').trim();
  const candidates = Array.from(document.querySelectorAll('a,button,[role="button"],[role="link"]'));
  const pick = candidates.find((el) => {
    const t = lower(txt(el));
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const title = lower(el.getAttribute?.('title') || '');
    const combined = [t, aria, title].join(' ');
    return (
      combined.includes('google') &&
      (combined.includes('continue') || combined.includes('sign in') || combined.includes('login') || combined.includes('log in'))
    );
  });
  if (!pick) return { clicked: false };
  const label = (txt(pick) || pick.getAttribute?.('aria-label') || '').trim();
  try { pick.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  try {
    pick.click();
    return { clicked: true, label: label || null };
  } catch {
    return { clicked: false, label: label || null };
  }
})()`;
  const result = await runBrowserScript(
    windowId,
    script,
    'Gemini login assist: click continue with Google',
    6000
  );
  if (result && typeof result === 'object') {
    return {
      clicked: (result as any).clicked === true,
      label: parseString((result as any).label) || null,
    };
  }
  return { clicked: false };
};

const checkGeminiLoginState = async (
  windowId: string
): Promise<{ loggedOut: boolean; reason?: string }> => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const body = lower(document.body?.innerText || '');
  const candidates = Array.from(document.querySelectorAll('a,button,[role="button"],[role="link"]'));
  const hasLoginButton = candidates.some((el) => {
    const t = lower(el.textContent || '');
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const combined = [t, aria].join(' ');
    return combined.includes('sign in') || combined.includes('log in') || combined.includes('login');
  });
  if (hasLoginButton) return { loggedOut: true, reason: 'login_button_visible' };
  if (body.includes('sign in') && body.includes('google')) return { loggedOut: true, reason: 'signin_prompt' };
  return { loggedOut: false };
})()`;
  const result = await runBrowserScript(
    windowId,
    script,
    'Gemini login assist: check login state',
    6000
  );
  if (result && typeof result === 'object') {
    return {
      loggedOut: (result as any).loggedOut === true,
      reason: parseString((result as any).reason),
    };
  }
  return { loggedOut: false };
};

const runGoogleLoginAssist = async (
  windowId: string,
  continueUrl: string
): Promise<Record<string, string>> => {
  const tabsBefore = await listBrowserTabs(windowId);
  const clickedLogin = await clickLoginButton(windowId);
  await sleep(700);
  const clickedGoogle = await clickContinueWithGoogle(windowId);
  await sleep(900);

  const tabsAfter = await listBrowserTabs(windowId);
  const beforeSet = new Set(tabsBefore.map(tab => tab.url).filter(Boolean) as string[]);
  const newTabUrls = tabsAfter
    .map(tab => tab.url)
    .filter((url): url is string => Boolean(url))
    .filter(url => !beforeSet.has(url));
  const oauthUrl = newTabUrls.find(url => /accounts\.google\.com|oauth|auth/i.test(url)) || '';

  if (!clickedGoogle.clicked && !oauthUrl) {
    await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'navigate',
        windowId,
        url: `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(continueUrl)}`,
        timeout_ms: NAVIGATION_TIMEOUT_MS,
        openInBackground: true,
      },
      reason: 'Gemini login assist: open Google Account Chooser',
      timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
    }).catch(() => null);
    await sleep(700);
  }

  const pageInfo = await getPageInfo(windowId, 'Gemini login assist page info');
  const loginState = await checkGeminiLoginState(windowId).catch(() => ({
    loggedOut: false,
    reason: undefined,
  }));

  return {
    clickedLogin: String(clickedLogin.clicked),
    clickedLoginLabel: clickedLogin.label || '',
    clickedGoogle: String(clickedGoogle.clicked),
    clickedGoogleLabel: clickedGoogle.label || '',
    oauthUrl,
    currentUrl: pageInfo.url || '',
    currentTitle: pageInfo.title || '',
    loggedOut: String(loginState.loggedOut),
    loginReason: loginState.reason || '',
    needsUserAction: String(Boolean(oauthUrl) || loginState.loggedOut),
  };
};

const sendPrompt = async (
  windowId: string,
  prompt: string,
  options?: { useBrowserActions?: boolean }
) => {
  if (options?.useBrowserActions) {
    try {
      const selector =
        'div[contenteditable="true"][aria-label*="prompt"], div[contenteditable="true"].ql-editor, rich-textarea textarea, textarea, [contenteditable="true"]';
      const { x, y } = await getElementCenter(
        windowId,
        selector,
        'Locate Gemini input (center point)'
      );
      await browserClick(windowId, x, y, 'Browser click Gemini input');
      await browserTypeText(
        windowId,
        prompt,
        { submit: true, clear: true },
        'Browser type Gemini prompt (submit_command)'
      );
      return { sent: true, method: 'browser_type_text' };
    } catch (error) {
      // Fallback to JS-based injection if browser click/type fails (keeps tool usable).
      console.error('[custom_web_gemini] Browser click/type path failed, falling back:', error);
    }
  }

  const script = `(() => {
  const input = document.querySelector('div[contenteditable="true"][aria-label*="prompt"], div[contenteditable="true"].ql-editor, rich-textarea textarea, textarea, [contenteditable="true"]');
  if (!input) {
    return { sent: false, error: 'Input not found' };
  }

  input.focus();
  if (input instanceof HTMLTextAreaElement) {
    input.value = ${JSON.stringify(prompt)};
  } else {
    input.innerText = ${JSON.stringify(prompt)};
  }
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));

  // Try to find the send button
  const button = document.querySelector('button[aria-label*="Send message"], button.send-button, button[aria-label*="Send"], button[data-testid*="send-button"], button[type="submit"]');

  if (button) {
    button.click();
    return { sent: true, method: 'button' };
  }

  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, keyCode: 13, which: 13 }));
  return { sent: true, method: 'enter' };
})()`;

  return runBrowserScript(windowId, script, 'Send Gemini prompt');
};

const waitForResponse = async (
  windowId: string,
  timeoutMs: number = 30000
): Promise<{ response?: string; images?: string[]; error?: string }> => {
  const startTime = Date.now();
  const pollInterval = 1000;

  while (Date.now() - startTime < timeoutMs) {
    const result = await checkResponseStatus(windowId);

    if (result && !result.loading && (result.response || result.images)) {
      return { response: result.response, images: result.images };
    }

    await sleep(pollInterval);
  }

  return { error: 'Response timeout' };
};

const checkResponseStatus = async (
  windowId: string
): Promise<{ loading: boolean; response?: string; images?: string[]; error?: string }> => {
  const script = `(() => {
    const loadingIndicator = document.querySelector('[aria-label*="loading"], .loading, [data-loading="true"], .animate-pulse');
    const responses = document.querySelectorAll('model-response, [data-message-author-role="assistant"], .response-content, .message-content');
    if (!responses.length) {
      return { loading: true };
    }

    const lastResponse = responses[responses.length - 1];
    const text = lastResponse?.textContent?.trim() || '';
    const images = Array.from(lastResponse?.querySelectorAll('img[src*="blob:"], img[src*="data:image"], img.generated-image') || [])
      .map(img => img.src)
      .filter(src => src && src.length > 0);

    return {
      loading: Boolean(loadingIndicator),
      response: text || undefined,
      images: images.length > 0 ? images : undefined
    };
  })()`;

  const result = await runBrowserScript(windowId, script, 'Check Gemini response status');
  if (!result) {
    return { loading: true, error: 'No response data' };
  }
  return result;
};

const checkAttachmentStatus = async (windowId: string) => {
  const script = `(() => {
    const root =
      document.querySelector('form') ||
      document.querySelector('main') ||
      document.body;
    const chips = Array.from(
      root.querySelectorAll(
        '[data-testid*="attachment" i], [aria-label*="attachment" i], [class*="attachment" i], [class*="chip" i]'
      )
    )
      .map(el => (el.getAttribute('aria-label') || el.textContent || '').trim())
      .filter(Boolean)
      .slice(0, 12);

    const previewImages = Array.from(
      root.querySelectorAll('img[src^="blob:"], img[src^="data:image"], img[alt*="attachment" i]')
    )
      .map(img => img.currentSrc || img.src || '')
      .filter(Boolean)
      .slice(0, 12);

    const fileInputs = Array.from(root.querySelectorAll('input[type="file"]'));
    const fileInputHasSelection = fileInputs.some(input => {
      try {
        return !!input.files && input.files.length > 0;
      } catch {
        return false;
      }
    });

    const pendingUpload = Array.from(
      root.querySelectorAll(
        '[aria-busy="true"], [role="progressbar"], [data-testid*="upload" i], [class*="upload" i], [class*="spinner" i], [class*="loading" i]'
      )
    ).some(el => {
      const text = (el.textContent || '').toLowerCase();
      if (!text) return true;
      return /\\b(upload|attach|processing|loading|preparing)\\b/i.test(text);
    });

    return {
      attachmentCount: chips.length,
      attachmentLabels: chips,
      previewImageCount: previewImages.length,
      previewImages,
      fileInputCount: fileInputs.length,
      fileInputHasSelection,
      pendingUpload,
    };
  })()`;

  const result = await runBrowserScript(windowId, script, 'Check Gemini attachment status');
  if (!result || typeof result !== 'object') {
    return {
      attachmentCount: 0,
      attachmentLabels: [],
      previewImageCount: 0,
      previewImages: [],
      fileInputCount: 0,
      fileInputHasSelection: false,
      pendingUpload: false,
    };
  }
  const record = result as Record<string, unknown>;
  return {
    attachmentCount:
      typeof record.attachmentCount === 'number' ? Math.max(0, record.attachmentCount) : 0,
    attachmentLabels: Array.isArray(record.attachmentLabels)
      ? record.attachmentLabels
          .filter(value => typeof value === 'string')
          .map(value => value.trim())
          .filter(Boolean)
      : [],
    previewImageCount:
      typeof record.previewImageCount === 'number' ? Math.max(0, record.previewImageCount) : 0,
    previewImages: Array.isArray(record.previewImages)
      ? record.previewImages
          .filter(value => typeof value === 'string')
          .map(value => value.trim())
          .filter(Boolean)
      : [],
    fileInputCount:
      typeof record.fileInputCount === 'number' ? Math.max(0, record.fileInputCount) : 0,
    fileInputHasSelection: record.fileInputHasSelection === true,
    pendingUpload: record.pendingUpload === true,
  };
};

const searchConversations = async (windowId: string, query: string, openFirst: boolean) => {
  const script = `(() => {
  const normalized = ${JSON.stringify(query.toLowerCase())};
  const scope = document.querySelector('nav, aside, [aria-label*="chat history" i], [data-testid*="sidebar" i]') || document.body;
  const elements = Array.from(scope.querySelectorAll('a, button, [role="button"], [role="link"]'));
  const matches = [];
  const seen = new Set();
  let firstMatchEl = null;

  for (const el of elements) {
    const text = (el.textContent || '').trim();
    if (!text) continue;
    const lower = text.toLowerCase();
    if (!lower.includes(normalized)) continue;
    const href = el instanceof HTMLAnchorElement ? el.href : el.getAttribute('href');
    const key = text + '::' + (href || '');
    if (seen.has(key)) continue;
    seen.add(key);
    matches.push({ title: text, href: href || null });
    if (!firstMatchEl) {
      firstMatchEl = el;
    }
  }

  let opened = false;
  if (${openFirst ? 'true' : 'false'} && firstMatchEl) {
    firstMatchEl.click();
    opened = true;
  }

  return { query: ${JSON.stringify(query)}, count: matches.length, matches, opened };
})()`;

  return runBrowserScript(windowId, script, 'Search Gemini conversations');
};

const attachImage = async (windowId: string, imagePath: string) => {
  if (!fs.existsSync(imagePath)) {
    return { attached: false, error: `Image file not found at ${imagePath}` };
  }

  const openFilePickerScript = `(() => {
  const input = document.querySelector('input[type=\"file\"]');
  if (input) {
    return { found: true, clicked: false };
  }
  const button = document.querySelector('button[aria-label*=\"upload\" i], button[aria-label*=\"attach\" i], button[aria-label*=\"image\" i], button[title*=\"upload\" i], button[title*=\"attach\" i]');
  if (button) {
    button.click();
    return { found: false, clicked: true };
  }
  return { found: false, clicked: false };
})()`;

  const pickerState = await runBrowserScript(windowId, openFilePickerScript, 'Open Gemini upload');
  await sleep(500);

  const selectResponse = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'select_file',
      windowId,
      filePath: imagePath,
      selector: 'input[type=\"file\"]',
    },
    reason: 'Attach image in Gemini',
  });

  const selectResult = unwrapToolResult(selectResponse);
  const attached = Boolean(selectResult?.success ?? true);

  return {
    attached,
    method: pickerState?.clicked ? 'button' : 'direct',
    pickerState,
    selectResult,
  };
};

const openNewChat = async (windowId: string) => {
  const script = `(() => {
  const candidates = [
    'a[href=\"/app\"]',
    'button[aria-label*=\"New chat\" i]',
    'button[aria-label*=\"New\" i]'
  ];
  for (const selector of candidates) {
    const el = document.querySelector(selector);
    if (el) {
      el.click();
      return { clicked: true, selector };
    }
  }
  return { clicked: false };
})()`;

  return runBrowserScript(windowId, script, 'Open Gemini new chat');
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  // For the CDP click demo, prefer reusing an existing browser session instead of launching a new one.
  // This keeps execution under the default tool response soft-timeout (10s) during tests.
  let effectiveWindowId = input.windowId;
  if (input.action === 'cdp_click_demo' && !effectiveWindowId) {
    try {
      const listResponse = await runTool({
        toolName: 'p1_browser',
        args: { action: 'list' },
        reason: 'List browser sessions (cdp_click_demo fast path)',
        timeoutMs: 3000,
      });
      const listResult = unwrapToolResult(listResponse) || {};
      const browsers = Array.isArray((listResult as any).browsers)
        ? (listResult as any).browsers
        : [];
      const match = browsers.find((browser: any) => typeof browser?.windowId === 'string');
      if (typeof match?.windowId === 'string' && match.windowId.trim()) {
        effectiveWindowId = match.windowId.trim();
      }
    } catch {
      effectiveWindowId = input.windowId;
    }
  }

  const navInput: NormalizedInput = effectiveWindowId
    ? { ...input, windowId: effectiveWindowId }
    : input;

  if (input.action === 'check_status') {
    if (!input.windowId) {
      throw new Error('windowId is required for check_status action.');
    }

    const data = await checkResponseStatus(input.windowId);

    const output: GeminiToolOutput = {
      success: true,
      action: input.action,
      windowId: input.windowId,
      data,
    };

    console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
    process.exit(0);
  }

  const targetUrl =
    navInput.action === 'open_settings'
      ? `${BASE_URL}/settings`
      : navInput.action === 'cdp_click_demo'
        ? 'about:blank'
        : BASE_URL;
  const shouldNavigate =
    !navInput.windowId ||
    navInput.action === 'open' ||
    navInput.action === 'open_settings' ||
    navInput.action === 'google_login_assist';
  const nav: NavigationResult = shouldNavigate
    ? await navigateTo(targetUrl, navInput, 'Open Gemini', navInput.action === 'open')
    : (() => {
        if (!navInput.windowId) {
          throw new Error('windowId is required when skipping navigation.');
        }
        return { windowId: navInput.windowId, url: targetUrl };
      })();

  if (navInput.waitMs) {
    await sleep(navInput.waitMs);
  }

  let data: GeminiToolOutput['data'] | undefined;

  if (navInput.action === 'open' || navInput.action === 'check_login') {
    data = await runCheckLoginAction(nav.windowId, checkGeminiLoginState);
  } else if (navInput.action === 'check_result') {
    data = await runCheckResultAction(nav.windowId, {
      checkResponseStatus,
      checkAttachmentStatus,
    });
  } else if (navInput.action === 'upload_image') {
    data = await runUploadImageAction(nav.windowId, navInput.imagePath, {
      attachImage,
      sleep,
      checkAttachmentStatus,
    });
  } else if (navInput.action === 'submit_prompt') {
    data = await runSubmitPromptAction(
      nav.windowId,
      navInput.prompt,
      navInput.useBrowserActions,
      sendPrompt
    );
  } else if (navInput.action === 'attach_image') {
    if (!navInput.imagePath) {
      throw new Error('imagePath is required for attach_image action.');
    }
    if (!navInput.prompt) {
      throw new Error('prompt is required for attach_image action.');
    }
    const attachResult = await attachImage(nav.windowId, navInput.imagePath);
    const sendResult = await sendPrompt(nav.windowId, navInput.prompt, {
      useBrowserActions: navInput.useBrowserActions,
    });
    data = {
      ...attachResult,
      promptSent: Boolean(sendResult?.sent),
      sendResult,
    };

    if (navInput.waitForResponse && sendResult?.sent) {
      await sleep(2000);
      const responseResult = await waitForResponse(nav.windowId, navInput.responseTimeoutMs);
      data = { ...data, ...responseResult };
    }
  } else if (navInput.action === 'new_chat') {
    data = await openNewChat(nav.windowId);
  } else if (navInput.action === 'cdp_click_demo') {
    let title: string | undefined;
    let points = navInput.demoPoints;

    if (!navInput.demoSkipSetup || !points?.textarea) {
      // Keep this fast: execute_javascript capture is expensive, so do DOM install + point lookup in one call.
      const setup = await runBrowserScript(
        nav.windowId,
        `(() => {
          document.open();
          document.write(${JSON.stringify(CDP_DEMO_HTML)});
          document.close();

          const center = (el) => {
            el.scrollIntoView({ block: 'center', inline: 'center' });
            const r = el.getBoundingClientRect();
            return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + Math.min(20, r.height / 2)) };
          };

          const t = document.querySelector('#t');
          const b = document.querySelector('#b');
          if (!t || !b) return { ok: false, error: 'demo elements missing' };

          return { ok: true, textarea: center(t), button: center(b), title: document.title };
        })()`,
        'Setup CDP click demo and compute points',
        8000
      );

      if (!setup || setup.ok !== true) {
        const err = typeof setup?.error === 'string' ? setup.error : 'Failed to setup demo';
        throw new Error(err);
      }

      title = typeof setup?.title === 'string' ? setup.title : undefined;
      points = {
        textarea:
          typeof setup?.textarea?.x === 'number' && typeof setup?.textarea?.y === 'number'
            ? { x: setup.textarea.x, y: setup.textarea.y }
            : undefined,
        button:
          typeof setup?.button?.x === 'number' && typeof setup?.button?.y === 'number'
            ? { x: setup.button.x, y: setup.button.y }
            : undefined,
      };
    }

    const tx = points?.textarea?.x;
    const ty = points?.textarea?.y;
    if (typeof tx !== 'number' || typeof ty !== 'number') {
      throw new Error('Demo textarea point missing');
    }

    await browserClick(nav.windowId, tx, ty, 'Browser click demo textarea');
    await browserTypeText(
      nav.windowId,
      'hello-from-cdp',
      { submit: true, clear: true },
      'Browser type demo text + Enter'
    );

    if (navInput.demoClickButton) {
      const bx = points?.button?.x;
      const by = points?.button?.y;
      if (typeof bx === 'number' && typeof by === 'number') {
        await browserClick(nav.windowId, bx, by, 'Browser click demo button');
      }
    }

    data = {
      title,
      points,
      typed: 'hello-from-cdp',
    };
  } else if (navInput.action === 'ask' || navInput.action === 'send_chat') {
    if (!navInput.prompt) {
      throw new Error('prompt is required for ask/send_chat action.');
    }
    const sendResult = await sendPrompt(nav.windowId, navInput.prompt, {
      useBrowserActions: navInput.useBrowserActions,
    });
    data = { ...sendResult };

    // If waitForResponse is enabled, wait for and capture the response
    if (navInput.waitForResponse && sendResult?.sent) {
      await sleep(2000); // Initial wait for response to start
      const responseResult = await waitForResponse(nav.windowId, navInput.responseTimeoutMs);
      data = { ...data, ...responseResult };
    }
  } else if (navInput.action === 'generate_image') {
    if (!navInput.prompt) {
      throw new Error('prompt is required for generate_image action.');
    }
    // Gemini uses the same chat interface for image generation
    const imagePrompt = navInput.prompt.toLowerCase().includes('generate')
      ? navInput.prompt
      : `Generate an image: ${navInput.prompt}`;

    const sendResult = await sendPrompt(nav.windowId, imagePrompt);
    data = { ...sendResult };

    // Wait for image generation (images can take longer)
    await sleep(3000);
    const responseResult = await waitForResponse(nav.windowId, navInput.responseTimeoutMs || 60000);
    data = { ...data, ...responseResult };
  } else if (navInput.action === 'search_conversations') {
    if (!navInput.query) {
      throw new Error('query is required for search_conversations action.');
    }
    data = await searchConversations(nav.windowId, navInput.query, navInput.openFirst);
  } else if (navInput.action === 'google_login_assist') {
    data = await runGoogleLoginAssist(nav.windowId, navInput.continueUrl || BASE_URL);
  }

  const view = navInput.returnView
    ? await captureView(nav.appId, 'Capture Gemini view')
    : undefined;

  const output: GeminiToolOutput = {
    success: true,
    action: navInput.action,
    prompt: navInput.prompt,
    query: navInput.query,
    url: nav.url,
    title: nav.title,
    windowId: nav.windowId,
    appId: nav.appId,
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    view,
    data,
  };

  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_web_gemini] Failed:', error);
  const output: GeminiToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(1);
});
