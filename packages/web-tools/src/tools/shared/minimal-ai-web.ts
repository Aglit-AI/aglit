export type MinimalActionContext = {
  toolId: string;
  action: string;
  input: Record<string, unknown>;
};

export type MinimalActionResult = {
  response: string;
  attachments: string[];
  error?: string;
  windowId?: string;
  tabId?: string;
  appId?: string;
};

type RuntimeFns = {
  runTool: (request: {
    toolName: string;
    args: Record<string, unknown>;
    reason: string;
    timeoutMs?: number;
    hiddenFromConversation?: boolean;
  }) => Promise<unknown>;
  unwrapToolResult: (response: unknown) => any;
  sleep: (ms: number) => Promise<void>;
};

type Target = {
  tabId?: string | number;
  windowId?: string;
  appId?: string;
};

export type MinimalToolConfig = {
  appId: string;
  baseUrl: string;
  newChatUrl?: string;
  settingsUrl?: string;
  signInUrl?: string;
  googleAccountChooserUrl?: string;
  composerSelectors: string[];
  responseSelectors: string[];
  uploadSelector?: string;
  sendActions: string[];
  uploadOnlyActions: string[];
  mediaActions: string[];
};

const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const toTabId = (value: unknown): string | number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  const text = toNonEmptyString(value);
  if (!text) return undefined;
  return /^\d+$/.test(text) ? Number(text) : text;
};

const toWindowId = (value: unknown): string | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }
  return toNonEmptyString(value);
};

const parseFileAssetPaths = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value
      .map(entry => toNonEmptyString(entry))
      .filter((entry): entry is string => Boolean(entry));
  }
  const single = toNonEmptyString(value);
  return single ? [single] : [];
};

const toTargetArgs = (target: Target): Record<string, unknown> => ({
  ...(target.windowId ? { windowId: target.windowId } : {}),
  ...(target.tabId !== undefined ? { tabId: target.tabId } : {}),
});

const browserCall = async (
  runtime: RuntimeFns,
  action: string,
  args: Record<string, unknown>,
  reason: string,
  timeoutMs = 30000
): Promise<any> => {
  const response = await runtime.runTool({
    toolName: 'p1_browser',
    args: {
      action,
      ...args,
    },
    reason,
    timeoutMs,
    hiddenFromConversation: true,
  });
  return runtime.unwrapToolResult(response) || {};
};

const extractTargetFromPayload = (payload: unknown): Partial<Target> => {
  if (!payload || typeof payload !== 'object') return {};

  const queue: unknown[] = [payload];
  const visited = new Set<unknown>();
  let scanned = 0;
  const maxScanned = 96;

  while (queue.length > 0 && scanned < maxScanned) {
    const current = queue.shift();
    if (!current || typeof current !== 'object') continue;
    if (visited.has(current)) continue;
    visited.add(current);
    scanned += 1;

    if (Array.isArray(current)) {
      for (const entry of current) queue.push(entry);
      continue;
    }

    const record = current as Record<string, unknown>;
    const tabId =
      toTabId(record.targetTabId) ??
      toTabId(record.tabId) ??
      toTabId(record.tab) ??
      toTabId(record.id);
    const windowId =
      toWindowId(record.targetWindowId) ?? toWindowId(record.windowId) ?? toWindowId(record.window);
    const appId =
      toNonEmptyString(record.appId) ??
      toNonEmptyString(record.browserType) ??
      toNonEmptyString(record.applicationId);

    if (tabId !== undefined || windowId !== undefined || appId !== undefined) {
      return {
        ...(tabId !== undefined ? { tabId } : {}),
        ...(windowId !== undefined ? { windowId } : {}),
        ...(appId ? { appId } : {}),
      };
    }

    for (const key of [
      'targetWindowId',
      'targetTabId',
      'windowId',
      'tabId',
      'window',
      'windows',
      'result',
      '_meta',
      'data',
      'response',
    ]) {
      if (record[key] !== undefined) queue.push(record[key]);
    }

    for (const value of Object.values(record)) {
      if (value && typeof value === 'object') queue.push(value);
    }
  }

  return {};
};

const extractTarget = (value: any, fallback?: Target): Target => {
  const extracted = extractTargetFromPayload(value);
  return {
    tabId: extracted.tabId ?? fallback?.tabId,
    windowId: extracted.windowId ?? fallback?.windowId,
    appId: extracted.appId ?? fallback?.appId,
  };
};

const targetToOutput = (
  target: Target,
  appId: string
): Pick<MinimalActionResult, 'windowId' | 'tabId' | 'appId'> => ({
  windowId: target.windowId || '',
  tabId: target.tabId !== undefined ? String(target.tabId) : '',
  appId: target.appId || appId,
});

const ensureTab = async (
  runtime: RuntimeFns,
  target: Target,
  url: string,
  reasonPrefix: string
): Promise<Target> => {
  if (target.tabId !== undefined) {
    try {
      const nav = await browserCall(
        runtime,
        'navigate',
        {
          ...toTargetArgs(target),
          url,
          openInBackground: true,
          background: true,
          active: false,
        },
        `${reasonPrefix}: navigate existing tab`
      );
      return extractTarget(nav, target);
    } catch {
      // fall through to open_tab recovery
    }
  }

  const opened = await browserCall(
    runtime,
    'navigate',
    {
      url,
      openInBackground: true,
      background: true,
      active: false,
    },
    `${reasonPrefix}: open new browser tab`
  );
  const resolved = extractTarget(opened, target);
  if (resolved.tabId === undefined) {
    throw new Error(`Failed to resolve tabId for ${url}`);
  }
  return resolved;
};

const focusComposer = async (
  runtime: RuntimeFns,
  target: Target,
  selectors: string[],
  reasonPrefix: string
): Promise<boolean> => {
  const script = `(() => {
    const selectors = ${JSON.stringify(selectors)};
    const visible = (el) => {
      try {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      } catch {
        return true;
      }
    };
    for (const selector of selectors) {
      const el = document.querySelector(selector);
      if (!el || !visible(el)) continue;
      try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
      try { if (typeof el.focus === 'function') el.focus(); } catch {}
      const rect = el.getBoundingClientRect();
      return {
        found: true,
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + Math.min(Math.max(rect.height / 2, 6), 22)),
        w: Math.max(window.innerWidth || 0, document.documentElement?.clientWidth || 0),
        h: Math.max(window.innerHeight || 0, document.documentElement?.clientHeight || 0)
      };
    }
    return { found: false };
  })()`;
  const located = await browserCall(
    runtime,
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: script,
      timeout: 6000,
    },
    `${reasonPrefix}: locate composer`
  );
  const result =
    located?.returnValue ?? located?.result ?? located?.structuredResponse?.result ?? located;
  if (!result || result.found !== true) return false;

  await browserCall(
    runtime,
    'click',
    {
      ...toTargetArgs(target),
      x: result.x,
      y: result.y,
      screenshotWidth: result.w,
      screenshotHeight: result.h,
      clickType: 'left',
    },
    `${reasonPrefix}: focus composer`
  ).catch(() => null);
  return true;
};

const sendPrompt = async (
  runtime: RuntimeFns,
  target: Target,
  prompt: string,
  selectors: string[],
  reasonPrefix: string
): Promise<void> => {
  await focusComposer(runtime, target, selectors, reasonPrefix).catch(() => false);
  await browserCall(
    runtime,
    'type_text',
    {
      ...toTargetArgs(target),
      text: prompt,
      clear_before_type: false,
      submit_command: true,
    },
    `${reasonPrefix}: type+submit`
  );
};

const uploadFiles = async (
  runtime: RuntimeFns,
  target: Target,
  files: string[],
  selector: string,
  reasonPrefix: string
): Promise<string[]> => {
  const attached: string[] = [];
  for (const filePath of files) {
    try {
      await browserCall(
        runtime,
        'select_file',
        {
          ...toTargetArgs(target),
          filePath,
          selector,
        },
        `${reasonPrefix}: upload file`
      );
      attached.push(filePath);
      await runtime.sleep(300);
    } catch {
      // continue best-effort
    }
  }
  return attached;
};

const extractResponseAndUrls = async (
  runtime: RuntimeFns,
  target: Target,
  responseSelectors: string[],
  reasonPrefix: string
): Promise<{ response: string; urls: string[] }> => {
  const script = `(() => {
    const responseSelectors = ${JSON.stringify(responseSelectors)};
    const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    let response = '';
    for (const selector of responseSelectors) {
      const nodes = Array.from(document.querySelectorAll(selector));
      const last = nodes[nodes.length - 1];
      if (!last) continue;
      const text = clean(last.textContent || '');
      if (text) {
        response = text;
        break;
      }
    }
    if (!response) {
      response = clean(document.body?.innerText || '').slice(0, 2000);
    }

    const urls = new Set();
    const addUrl = (raw) => {
      const value = String(raw || '').trim();
      if (!value) return;
      if (/^data:/i.test(value)) return;
      if (/^blob:/i.test(value)) return;
      if (!/^https?:/i.test(value)) return;
      urls.add(value);
    };
    for (const el of Array.from(document.querySelectorAll('img,video,audio,source,a[href]'))) {
      addUrl(el.getAttribute?.('src'));
      addUrl(el.getAttribute?.('href'));
      addUrl(el.getAttribute?.('data-src'));
    }

    return { response, urls: Array.from(urls) };
  })()`;
  const extracted = await browserCall(
    runtime,
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: script,
      timeout: 6000,
    },
    `${reasonPrefix}: extract response`
  ).catch(() => ({}));
  const payload =
    extracted?.returnValue ??
    extracted?.result ??
    extracted?.structuredResponse?.result ??
    extracted;
  const response = toNonEmptyString(payload?.response) || '';
  const urls = Array.isArray(payload?.urls)
    ? payload.urls
        .map((entry: unknown) => toNonEmptyString(entry))
        .filter((entry: string | undefined): entry is string => Boolean(entry))
    : [];
  return { response, urls };
};

const inferExtensionFromUrl = (url: string): string => {
  try {
    const pathname = new URL(url).pathname;
    const candidate = pathname.split('.').pop()?.toLowerCase();
    if (!candidate || candidate.length > 6) return 'bin';
    return candidate.replace(/[^a-z0-9]/g, '') || 'bin';
  } catch {
    return 'bin';
  }
};

const resolveStreamId = (value: any): string | undefined =>
  toNonEmptyString(value?.downloadStreamId) ||
  toNonEmptyString(value?.streamId) ||
  toNonEmptyString(value?._meta?.downloadStreamId) ||
  toNonEmptyString(value?._meta?.streamId);

const resolveFilePath = (value: any): string | undefined =>
  toNonEmptyString(value?.filePath) || toNonEmptyString(value?._meta?.filePath);

const downloadUrls = async (
  runtime: RuntimeFns,
  target: Target,
  urls: string[],
  reasonPrefix: string,
  maxDownloads = 3
): Promise<string[]> => {
  const attachments: string[] = [];
  const unique = Array.from(new Set(urls)).slice(0, maxDownloads);
  for (let index = 0; index < unique.length; index += 1) {
    const url = unique[index];
    try {
      const ext = inferExtensionFromUrl(url);
      const started = await browserCall(
        runtime,
        'download_file',
        {
          ...toTargetArgs(target),
          url,
          file_name: `asset-${Date.now()}-${index + 1}.${ext}`,
        },
        `${reasonPrefix}: download media`,
        120000
      );
      const directPath = resolveFilePath(started);
      if (directPath) {
        attachments.push(directPath);
        continue;
      }
      const streamId = resolveStreamId(started);
      if (!streamId) continue;

      const deadline = Date.now() + 120000;
      while (Date.now() < deadline) {
        await runtime.sleep(1200);
        const progress = await browserCall(
          runtime,
          'check_download_progress',
          { streamId },
          `${reasonPrefix}: check download progress`,
          60000
        );
        const status =
          toNonEmptyString(progress?.status) || toNonEmptyString(progress?._meta?.status);
        const filePath = resolveFilePath(progress);
        if (status === 'completed' && filePath) {
          attachments.push(filePath);
          break;
        }
        if (status === 'failed' || status === 'cancelled') {
          break;
        }
      }
    } catch {
      // continue best-effort
    }
  }
  return attachments;
};

const IMAGE_PROMPT_PATTERN =
  /\b(image|photo|picture|edit|render|generate|illustration|transparent)\b/i;

const looksLikeImagePrompt = (prompt: string): boolean => IMAGE_PROMPT_PATTERN.test(prompt);

const extractReadyMedia = async (
  runtime: RuntimeFns,
  target: Target,
  responseSelectors: string[],
  reasonPrefix: string,
  timeoutMs = 120_000
): Promise<{ response: string; urls: string[] }> => {
  const pendingPattern = /\b(generating|creating|rendering|processing|preparing|working)\b/i;
  let last: { response: string; urls: string[] } = { response: '', urls: [] };
  let previousSignature = '';
  let stableMatches = 0;
  const deadline = Date.now() + Math.max(1_000, timeoutMs);

  while (Date.now() < deadline) {
    const extracted = await extractResponseAndUrls(
      runtime,
      target,
      responseSelectors,
      reasonPrefix
    );
    last = extracted;
    const normalizedUrls = Array.from(new Set(extracted.urls));
    const signature = normalizedUrls.slice().sort().join('|');
    const hasUrls = normalizedUrls.length > 0;
    const hasPendingText = pendingPattern.test(extracted.response);

    if (hasUrls && !hasPendingText) {
      if (signature === previousSignature) {
        stableMatches += 1;
      } else {
        stableMatches = 0;
        previousSignature = signature;
      }
      if (stableMatches >= 1) {
        return {
          response: extracted.response,
          urls: normalizedUrls,
        };
      }
    } else {
      stableMatches = 0;
      previousSignature = signature;
    }

    await runtime.sleep(1_500);
  }

  return {
    response: last.response,
    urls: Array.from(new Set(last.urls)),
  };
};

const runCheckLogin = async (
  runtime: RuntimeFns,
  target: Target,
  composerSelectors: string[],
  reasonPrefix: string
): Promise<{ response: string; loggedIn: boolean }> => {
  const script = `(() => {
    const composerSelectors = ${JSON.stringify(composerSelectors)};
    const hasVisibleComposer = composerSelectors.some((selector) => {
      const el = document.querySelector(selector);
      if (!el) return false;
      try {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      } catch {
        return true;
      }
    });
    const text = String(document.body?.innerText || '').toLowerCase();
    const hasLoginCue = /log in|login|sign in|continue with google/.test(text);
    const loginByUrl = /(signin|login|auth|accounts\\.google\\.com)/i.test(location.href);
    const loggedIn = hasVisibleComposer || (!loginByUrl && !hasLoginCue);
    return { loggedIn, hasVisibleComposer, hasLoginCue, loginByUrl, url: location.href, title: document.title };
  })()`;
  const result = await browserCall(
    runtime,
    'execute_javascript',
    { ...toTargetArgs(target), code: script, timeout: 1200 },
    `${reasonPrefix}: check login`
  ).catch(() => ({}));
  const payload = result?.returnValue ?? result?.result ?? result;
  const loggedIn = payload?.loggedIn === true;
  const url = toNonEmptyString(payload?.url) || '';
  return {
    response: loggedIn ? `Looks logged in (${url})` : `Login required (${url})`,
    loggedIn,
  };
};

const waitForCondition = async <T>(
  runtime: RuntimeFns,
  timeoutMs: number,
  intervalMs: number,
  check: () => Promise<T | null | undefined>
): Promise<T | null> => {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (Date.now() < deadline) {
    const value = await check();
    if (value) {
      return value;
    }
    await runtime.sleep(intervalMs);
  }
  return null;
};

const runListGoogleAccounts = async (
  runtime: RuntimeFns,
  target: Target,
  reasonPrefix: string
): Promise<string> => {
  const script = `(() => {
    const emails = new Set();
    const candidates = Array.from(document.querySelectorAll('[data-identifier], [data-email], [aria-label], div, span'));
    for (const el of candidates) {
      const text = String(el.getAttribute?.('data-identifier') || el.getAttribute?.('data-email') || el.getAttribute?.('aria-label') || el.textContent || '');
      const match = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/ig);
      if (match) {
        for (const email of match) emails.add(email);
      }
    }
    return { emails: Array.from(emails) };
  })()`;
  const result = await browserCall(
    runtime,
    'execute_javascript',
    { ...toTargetArgs(target), code: script, timeout: 5000 },
    `${reasonPrefix}: list Google accounts`
  ).catch(() => ({}));
  const payload = result?.returnValue ?? result?.result ?? result;
  const emails = Array.isArray(payload?.emails)
    ? payload.emails
        .map((entry: unknown) => toNonEmptyString(entry))
        .filter((entry: string | undefined): entry is string => Boolean(entry))
    : [];
  if (emails.length === 0) return 'No Google accounts detected on page.';
  return `Google accounts: ${emails.join(', ')}`;
};

type LocatedControl = {
  found: boolean;
  x?: number;
  y?: number;
  viewportWidth?: number;
  viewportHeight?: number;
  label?: string | null;
  email?: string | null;
};

const locateLoginControl = async (
  runtime: RuntimeFns,
  target: Target,
  reasonPrefix: string
): Promise<LocatedControl> => {
  const script = `(() => {
    const lower = (s) => String(s || '').toLowerCase();
    const normalize = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
    const isVisible = (el) => {
      try {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      } catch {
        return true;
      }
    };
    const isLikelyClickable = (el) => {
      const role = lower(el.getAttribute?.('role') || '');
      const tag = lower(el.tagName || '');
      const cursor = lower(window.getComputedStyle(el).cursor || '');
      return (
        tag === 'a' ||
        tag === 'button' ||
        tag === 'input' ||
        role === 'button' ||
        role === 'link' ||
        cursor === 'pointer' ||
        typeof el.onclick === 'function' ||
        Number(el.tabIndex) >= 0
      );
    };

    const score = (combined, tag) => {
      let value = 0;
      if (combined === 'log in' || combined === 'login' || combined === 'sign in') value += 80;
      if (combined.includes(' log in') || combined.includes(' login') || combined.includes(' sign in')) value += 24;
      if (combined.includes('continue')) value += 10;
      if (tag === 'button') value += 8;
      return value;
    };

    const candidates = Array.from(document.querySelectorAll('a,button,input,[role="button"],[role="link"],div,span'))
      .filter((el) => isVisible(el) && isLikelyClickable(el))
      .map((el) => {
        const text = normalize(el.textContent || '');
        const aria = normalize(el.getAttribute?.('aria-label') || '');
        const title = normalize(el.getAttribute?.('title') || '');
        const valueText = normalize(el.getAttribute?.('value') || '');
        const combined = lower([text, aria, title, valueText].join(' '));
        const matches =
          combined === 'log in' ||
          combined === 'login' ||
          combined === 'sign in' ||
          combined.includes(' log in') ||
          combined.includes(' login') ||
          combined.includes(' sign in');
        if (!matches) return null;
        const rect = el.getBoundingClientRect();
        return {
          el,
          label: text || aria || title || null,
          x: Math.round(rect.left + rect.width / 2),
          y: Math.round(rect.top + rect.height / 2),
          viewportWidth: Math.max(window.innerWidth || 0, document.documentElement?.clientWidth || 0),
          viewportHeight: Math.max(window.innerHeight || 0, document.documentElement?.clientHeight || 0),
          score: score(combined, lower(el.tagName || '')),
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);

    const pick = candidates[0];
    if (!pick) return { found: false };
    return {
      found: true,
      x: pick.x,
      y: pick.y,
      viewportWidth: pick.viewportWidth,
      viewportHeight: pick.viewportHeight,
      label: pick.label,
    };
  })()`;
  const result = await browserCall(
    runtime,
    'execute_javascript',
    { ...toTargetArgs(target), code: script, timeout: 2500 },
    `${reasonPrefix}: locate login button`,
    1800
  ).catch(() => ({}));
  const payload = result?.returnValue ?? result?.result ?? result;
  return payload && typeof payload === 'object' ? (payload as LocatedControl) : { found: false };
};

const locateContinueWithGoogleControl = async (
  runtime: RuntimeFns,
  target: Target,
  reasonPrefix: string
): Promise<LocatedControl> => {
  const script = `(() => {
    const lower = (s) => String(s || '').toLowerCase();
    const normalize = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
    const isVisible = (el) => {
      try {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      } catch {
        return true;
      }
    };
    const isLikelyClickable = (el) => {
      const role = lower(el.getAttribute?.('role') || '');
      const tag = lower(el.tagName || '');
      const cursor = lower(window.getComputedStyle(el).cursor || '');
      return (
        tag === 'a' ||
        tag === 'button' ||
        tag === 'input' ||
        role === 'button' ||
        role === 'link' ||
        cursor === 'pointer' ||
        typeof el.onclick === 'function' ||
        Number(el.tabIndex) >= 0
      );
    };
    const score = (combined, tag) => {
      let value = 0;
      if (combined.includes('continue with google')) value += 90;
      if (combined.includes('google')) value += 36;
      if (combined.includes('continue') || combined.includes('sign in') || combined.includes('login') || combined.includes('log in')) value += 24;
      if (tag === 'button') value += 8;
      return value;
    };

    const candidates = Array.from(document.querySelectorAll('a,button,input,[role="button"],[role="link"],div,span'))
      .filter((el) => isVisible(el) && isLikelyClickable(el))
      .map((el) => {
        const text = normalize(el.textContent || '');
        const aria = normalize(el.getAttribute?.('aria-label') || '');
        const title = normalize(el.getAttribute?.('title') || '');
        const valueText = normalize(el.getAttribute?.('value') || '');
        const combined = lower([text, aria, title, valueText].join(' '));
        const matches =
          combined.includes('google') &&
          (combined.includes('continue') || combined.includes('sign in') || combined.includes('login') || combined.includes('log in'));
        if (!matches) return null;
        const rect = el.getBoundingClientRect();
        return {
          label: text || aria || title || null,
          x: Math.round(rect.left + rect.width / 2),
          y: Math.round(rect.top + rect.height / 2),
          viewportWidth: Math.max(window.innerWidth || 0, document.documentElement?.clientWidth || 0),
          viewportHeight: Math.max(window.innerHeight || 0, document.documentElement?.clientHeight || 0),
          score: score(combined, lower(el.tagName || '')),
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);

    const pick = candidates[0];
    if (!pick) return { found: false };
    return {
      found: true,
      x: pick.x,
      y: pick.y,
      viewportWidth: pick.viewportWidth,
      viewportHeight: pick.viewportHeight,
      label: pick.label,
    };
  })()`;
  const result = await browserCall(
    runtime,
    'execute_javascript',
    { ...toTargetArgs(target), code: script, timeout: 2500 },
    `${reasonPrefix}: locate continue with Google`,
    1800
  ).catch(() => ({}));
  const payload = result?.returnValue ?? result?.result ?? result;
  return payload && typeof payload === 'object' ? (payload as LocatedControl) : { found: false };
};

const locateFirstGoogleAccountControl = async (
  runtime: RuntimeFns,
  target: Target,
  reasonPrefix: string
): Promise<LocatedControl> => {
  const script = `(() => {
    const emailRegex = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/i;
    const normalize = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
    const isVisible = (el) => {
      try {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      } catch {
        return true;
      }
    };
    const candidates = Array.from(document.querySelectorAll('[data-identifier],[data-email],[aria-label],[role="link"],a,button,div,li,span'))
      .filter(isVisible);
    for (const el of candidates) {
      const text = normalize(
        el.getAttribute?.('data-identifier') ||
          el.getAttribute?.('data-email') ||
          el.getAttribute?.('aria-label') ||
          el.textContent ||
          ''
      );
      const match = text.match(emailRegex);
      if (!match) continue;
      const rect = el.getBoundingClientRect();
      return {
        found: true,
        email: match[0],
        label: text || match[0],
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + rect.height / 2),
        viewportWidth: Math.max(window.innerWidth || 0, document.documentElement?.clientWidth || 0),
        viewportHeight: Math.max(window.innerHeight || 0, document.documentElement?.clientHeight || 0),
      };
    }
    return { found: false };
  })()`;
  const result = await browserCall(
    runtime,
    'execute_javascript',
    { ...toTargetArgs(target), code: script, timeout: 2500 },
    `${reasonPrefix}: locate first Google account`,
    1800
  ).catch(() => ({}));
  const payload = result?.returnValue ?? result?.result ?? result;
  return payload && typeof payload === 'object' ? (payload as LocatedControl) : { found: false };
};

const clickLocatedControl = async (
  runtime: RuntimeFns,
  target: Target,
  located: LocatedControl,
  reasonPrefix: string
): Promise<boolean> => {
  if (!located.found || typeof located.x !== 'number' || typeof located.y !== 'number') {
    return false;
  }
  await browserCall(
    runtime,
    'click',
    {
      ...toTargetArgs(target),
      x: located.x,
      y: located.y,
      ...(typeof located.viewportWidth === 'number'
        ? { screenshotWidth: located.viewportWidth }
        : {}),
      ...(typeof located.viewportHeight === 'number'
        ? { screenshotHeight: located.viewportHeight }
        : {}),
      clickType: 'left',
    },
    reasonPrefix,
    5000
  ).catch(() => null);
  return true;
};

const loginWithGoogleFirstEmail = async (
  runtime: RuntimeFns,
  target: Target,
  config: MinimalToolConfig,
  reasonPrefix: string
): Promise<{ response: string; error?: string }> => {
  const opened = await ensureTab(runtime, target, config.baseUrl, reasonPrefix);
  target.tabId = opened.tabId;
  target.windowId = opened.windowId;
  target.appId = opened.appId;

  const initialLogin = await runCheckLogin(runtime, target, config.composerSelectors, reasonPrefix);
  if (initialLogin.loggedIn) {
    return { response: initialLogin.response };
  }

  let chosenEmail = '';
  const loginControl = await locateLoginControl(runtime, target, reasonPrefix);
  if (loginControl.found) {
    await clickLocatedControl(runtime, target, loginControl, `${reasonPrefix}: click login button`);
  }
  const firstStage = await waitForCondition(
    runtime,
    10000,
    300,
    async (): Promise<
      | { kind: 'logged_in' }
      | { kind: 'google_button'; control: LocatedControl }
      | { kind: 'google_account'; control: LocatedControl }
      | null
    > => {
      const login = await runCheckLogin(runtime, target, config.composerSelectors, reasonPrefix);
      if (login.loggedIn) return { kind: 'logged_in' };

      const account = await locateFirstGoogleAccountControl(runtime, target, reasonPrefix);
      if (account.found) return { kind: 'google_account', control: account };

      const google = await locateContinueWithGoogleControl(runtime, target, reasonPrefix);
      if (google.found) return { kind: 'google_button', control: google };
      return null;
    }
  );

  if (firstStage?.kind === 'logged_in') {
    return { response: 'Looks logged in.' };
  }

  if (firstStage?.kind === 'google_button') {
    await clickLocatedControl(
      runtime,
      target,
      firstStage.control,
      `${reasonPrefix}: click continue with Google`
    );
  }

  const accountStage =
    firstStage?.kind === 'google_account'
      ? firstStage
      : await waitForCondition(
          runtime,
          10000,
          300,
          async (): Promise<
            { kind: 'logged_in' } | { kind: 'google_account'; control: LocatedControl } | null
          > => {
            const login = await runCheckLogin(
              runtime,
              target,
              config.composerSelectors,
              reasonPrefix
            );
            if (login.loggedIn) return { kind: 'logged_in' };
            const account = await locateFirstGoogleAccountControl(runtime, target, reasonPrefix);
            if (account.found) return { kind: 'google_account', control: account };
            return null;
          }
        );

  if (accountStage?.kind === 'logged_in') {
    return { response: 'Looks logged in.' };
  }

  if (accountStage?.kind === 'google_account') {
    chosenEmail = toNonEmptyString(accountStage.control.email) || '';
    await clickLocatedControl(
      runtime,
      target,
      accountStage.control,
      `${reasonPrefix}: click first Google account`
    );
  }

  const loginResult = await waitForCondition(runtime, 12000, 400, async () => {
    const state = await runCheckLogin(runtime, target, config.composerSelectors, reasonPrefix);
    return state.loggedIn ? state : null;
  });
  if (!loginResult) {
    const latest = await runCheckLogin(runtime, target, config.composerSelectors, reasonPrefix);
    return {
      response:
        latest.response ||
        'Login required. Click the provider login button, then Continue with Google, then select the first account.',
      error: 'not_logged_in',
    };
  }
  return { response: `Logged in with Google account: ${chosenEmail || 'first account'}` };
};

export const runMinimalWebAction = async (
  context: MinimalActionContext,
  runtime: RuntimeFns,
  config: MinimalToolConfig
): Promise<MinimalActionResult> => {
  const prompt = toNonEmptyString(context.input.prompt) || '';
  const fileAssetPaths = parseFileAssetPaths(context.input.fileAssetPaths);
  let target: Target = {
    tabId: toTabId(context.input.tabId),
    windowId: toWindowId(context.input.windowId),
  };
  const action = context.action;
  const reasonPrefix = `${context.toolId}:${action}`;

  const openUrl = async (url: string): Promise<void> => {
    target = await ensureTab(runtime, target, url, reasonPrefix);
  };

  if (action === 'open') {
    await openUrl(config.baseUrl);
    return {
      response: `Opened ${config.baseUrl}`,
      attachments: [],
      ...targetToOutput(target, config.appId),
    };
  }
  if (action === 'new_chat') {
    await openUrl(config.newChatUrl || config.baseUrl);
    return {
      response: 'Opened new chat',
      attachments: [],
      ...targetToOutput(target, config.appId),
    };
  }
  if (action === 'open_settings') {
    await openUrl(config.settingsUrl || config.baseUrl);
    return {
      response: 'Opened settings',
      attachments: [],
      ...targetToOutput(target, config.appId),
    };
  }
  if (action === 'login_with_google') {
    const login = await loginWithGoogleFirstEmail(runtime, target, config, reasonPrefix);
    return {
      response: login.response,
      attachments: [],
      ...(login.error ? { error: login.error } : {}),
      ...targetToOutput(target, config.appId),
    };
  }
  if (action === 'google_login_assist') {
    const login = await loginWithGoogleFirstEmail(runtime, target, config, reasonPrefix);
    return {
      response: login.response,
      attachments: [],
      ...(login.error ? { error: login.error } : {}),
      ...targetToOutput(target, config.appId),
    };
  }
  if (action === 'sign_in_assist') {
    await openUrl(config.signInUrl || config.baseUrl);
    return {
      response: 'Opened sign-in page.',
      attachments: [],
      ...targetToOutput(target, config.appId),
    };
  }
  if (action === 'list_google_accounts') {
    await openUrl(config.googleAccountChooserUrl || config.baseUrl);
    const response = await runListGoogleAccounts(runtime, target, reasonPrefix);
    return { response, attachments: [], ...targetToOutput(target, config.appId) };
  }

  await openUrl(config.baseUrl);

  if (action === 'check_login') {
    const login = await runCheckLogin(runtime, target, config.composerSelectors, reasonPrefix);
    return {
      response: login.response,
      attachments: [],
      ...(login.loggedIn ? {} : { error: 'not_logged_in' }),
      ...targetToOutput(target, config.appId),
    };
  }

  if (action === 'search_conversations' || action === 'search_songs' || action === 'list_songs') {
    const searchText = prompt || '';
    const script = `(() => {
      const needle = ${JSON.stringify(searchText.toLowerCase())};
      const links = Array.from(document.querySelectorAll('a[href], button, [role=\"button\"]'))
        .map(el => ({
          text: String(el.textContent || '').replace(/\\s+/g, ' ').trim(),
          href: String(el.getAttribute?.('href') || ''),
        }))
        .filter(entry => entry.text.length > 0);
      const matches = needle
        ? links.filter(entry => entry.text.toLowerCase().includes(needle))
        : links.slice(0, 10);
      return { total: matches.length, preview: matches.slice(0, 10) };
    })()`;
    const found = await browserCall(
      runtime,
      'execute_javascript',
      { ...toTargetArgs(target), code: script, timeout: 6000 },
      `${reasonPrefix}: search`
    ).catch(() => ({}));
    const payload = found?.returnValue ?? found?.result ?? found;
    const total = Number(payload?.total || 0);
    return {
      response: `Found ${Number.isFinite(total) ? total : 0} matches`,
      attachments: [],
      ...targetToOutput(target, config.appId),
    };
  }

  if (config.uploadOnlyActions.includes(action)) {
    const attached = await uploadFiles(
      runtime,
      target,
      fileAssetPaths,
      config.uploadSelector || 'input[type="file"]',
      reasonPrefix
    );
    return {
      response:
        attached.length > 0
          ? `Uploaded ${attached.length} file(s).`
          : 'No file uploaded (missing fileAssetPaths or upload control unavailable).',
      attachments: [],
      ...targetToOutput(target, config.appId),
    };
  }

  if (config.sendActions.includes(action) || action === 'send_message') {
    const login = await runCheckLogin(runtime, target, config.composerSelectors, reasonPrefix);
    if (!login.loggedIn) {
      return {
        response: login.response,
        attachments: [],
        error: 'not_logged_in',
        ...targetToOutput(target, config.appId),
      };
    }

    if (fileAssetPaths.length > 0) {
      await uploadFiles(
        runtime,
        target,
        fileAssetPaths,
        config.uploadSelector || 'input[type="file"]',
        reasonPrefix
      );
      await runtime.sleep(500);
    }
    if (prompt) {
      await sendPrompt(runtime, target, prompt, config.composerSelectors, reasonPrefix);
    }
    const shouldDownload =
      config.mediaActions.includes(action) ||
      (action === 'send_message' && (fileAssetPaths.length > 0 || looksLikeImagePrompt(prompt)));
    let extracted: { response: string; urls: string[] };
    if (shouldDownload) {
      extracted = await extractReadyMedia(
        runtime,
        target,
        config.responseSelectors,
        reasonPrefix,
        120_000
      );
    } else {
      await runtime.sleep(2_200);
      extracted = await extractResponseAndUrls(
        runtime,
        target,
        config.responseSelectors,
        reasonPrefix
      );
    }
    const attachments = shouldDownload
      ? await downloadUrls(runtime, target, extracted.urls, reasonPrefix, 3)
      : [];
    return {
      response: extracted.response || (prompt ? 'Prompt submitted.' : 'Submitted.'),
      attachments,
      ...targetToOutput(target, config.appId),
    };
  }

  if (action === 'imagine') {
    const login = await runCheckLogin(runtime, target, config.composerSelectors, reasonPrefix);
    if (!login.loggedIn) {
      return {
        response: login.response,
        attachments: [],
        error: 'not_logged_in',
        ...targetToOutput(target, config.appId),
      };
    }
    if (prompt) {
      await sendPrompt(runtime, target, prompt, config.composerSelectors, reasonPrefix);
    }
    await runtime.sleep(2500);
    const extracted = await extractResponseAndUrls(
      runtime,
      target,
      config.responseSelectors,
      reasonPrefix
    );
    const attachments = await downloadUrls(runtime, target, extracted.urls, reasonPrefix, 3);
    return {
      response: extracted.response || 'Imagine prompt submitted.',
      attachments,
      ...targetToOutput(target, config.appId),
    };
  }

  if (action === 'check_result' || action === 'check_status' || action === 'download_audio') {
    const extracted = await extractResponseAndUrls(
      runtime,
      target,
      config.responseSelectors,
      reasonPrefix
    );
    const attachments = await downloadUrls(runtime, target, extracted.urls, reasonPrefix, 3);
    return {
      response: extracted.response || 'Checked current result.',
      attachments,
      ...targetToOutput(target, config.appId),
    };
  }

  if (action === 'play_song') {
    if (prompt) {
      await browserCall(
        runtime,
        'navigate',
        { ...toTargetArgs(target), url: prompt },
        `${reasonPrefix}: open song URL`
      ).catch(() => null);
    }
    return {
      response: 'Opened song playback target.',
      attachments: [],
      ...targetToOutput(target, config.appId),
    };
  }

  return {
    response: `Action "${action}" completed with no-op handler.`,
    attachments: [],
    ...targetToOutput(target, config.appId),
  };
};
