#!/usr/bin/env -S npx ts-node
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';
import { resolveTargetUrl } from './actions/resolve-target-url';
import { runAskAction } from './actions/ask';

type BrowserType = 'chrome' | 'safari' | 'firefox' | 'edge';
type GoogleAnalyticsAction = 'ask';

type GoogleAnalyticsToolInput = {
  action: GoogleAnalyticsAction;
  query: string;
  prompt?: string;
  propertyId?: string;
  windowId?: string;
  browserType?: BrowserType;
  displayNumber?: number;
  waitMs?: number;
  returnView?: boolean;
};

type ViewSummary = {
  indexPath?: string;
  indexUri?: string;
  windowId?: string;
};

type AskResult = {
  advisorOpened: boolean;
  querySubmitted: boolean;
  advisorQuery?: string;
  baselineAssistantText?: string;
  responseFound?: boolean;
  responseText?: string;
  responseHtml?: string;
  openMethod?: string;
  inputMethod?: string;
  submitMethod?: string;
  responseMethod?: string;
  reason?: string;
};

type GoogleAnalyticsToolOutput = {
  success: boolean;
  action: GoogleAnalyticsAction;
  query?: string;
  propertyId?: string;
  url?: string;
  title?: string;
  windowId?: string;
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: ViewSummary;
  data?: AskResult;
  debugHint?: string;
  error?: string;
};

type NavigationResult = {
  windowId: string;
  tabId?: string;
  appId?: string;
  url?: string;
  title?: string;
  capturePath?: string;
  screenshotPath?: string;
};

type NormalizedInput = GoogleAnalyticsToolInput & {
  action: GoogleAnalyticsAction;
  query: string;
  waitMs: number;
  returnView: boolean;
};

const BASE_URL = 'https://analytics.google.com/analytics/web/';
const DEFAULT_WAIT_MS = 800;
const MAX_WAIT_MS = 4000;
const NAVIGATION_TIMEOUT_MS = 95_000;
const BROWSER_NAV_TIMEOUT_MS = 60_000;
const SCRIPT_TIMEOUT_MS = 25_000;
const RESPONSE_POLL_INTERVAL_MS = 3_000;
const RESPONSE_MAX_WAIT_MS = 15_000;
const FOLLOW_UP_POLL_INTERVAL_MS = 3_000;
const FOLLOW_UP_MAX_WAIT_MS = 10_000;
const TOOL_RUNTIME_BUDGET_MS = 40_000;
const ADVISOR_DOM_POLL_SELECTOR = [
  'analytics-chat-panel [data-message-author-role]',
  'analytics-chat-panel [data-author-role]',
  'analytics-chat-panel [data-author]',
  'analytics-chat-panel .markdown',
  'analytics-chat-panel [class*="assistant" i]',
  'analytics-chat-panel [class*="advisor" i]',
  'analytics-chat-panel [class*="response" i]',
  'analytics-chat-panel article',
  'analytics-chat-panel [role="article"]',
].join(', ');
const DOM_QUERY_LIMIT = 160;
const MIN_ANSWER_SCORE = 65;
const STRONG_ANSWER_SCORE = 90;

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') return undefined;
  return value;
};

const parseIdentifier = (value: unknown): string | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return parseString(value);
};

const normalizePropertyId = (value: unknown): string | undefined => {
  const parsed = parseString(value);
  if (!parsed) return undefined;
  return parsed.replace(/^p/i, '');
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'ask') as GoogleAnalyticsAction;
  if (action !== 'ask') {
    throw new Error(
      `Unsupported action "${action}". The required parameter is action="ask" (not "ask_advisor").`
    );
  }

  const query = parseString(raw.query) || parseString(raw.prompt);
  if (!query) {
    throw new Error('query (or prompt) is required for ask action.');
  }

  const waitMs = parseNumber(raw.waitMs);
  const normalizedWaitMs = waitMs && waitMs >= 0 ? Math.min(waitMs, MAX_WAIT_MS) : DEFAULT_WAIT_MS;

  return {
    action,
    query,
    propertyId: normalizePropertyId(raw.propertyId),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as BrowserType | undefined,
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: normalizedWaitMs,
    returnView: parseBoolean(raw.returnView) ?? false,
  };
};

const normalizeAdvisorResponseText = (raw: string): string => {
  const normalized = raw
    .replace(/\bkeyboard_arrow_down\b/gi, ' ')
    .replace(/\bthumb_up\b/gi, ' ')
    .replace(/\bthumb_down\b/gi, ' ')
    .replace(/\bmore_vert\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized) return '';

  const lines = normalized
    .split(/(?<=[.!?])\s+/)
    .map(line => line.trim())
    .filter(Boolean);

  if (lines.length <= 1) {
    return normalized;
  }

  // Drop common interim "thinking/fetching" lines when a final answer line exists.
  const interimPattern =
    /\b(show thinking|fetching|gathering|retrieving|breaking down|analyzing|provide an update|processing|please wait)\b/i;
  const finalLikeLines = lines.filter(line => !interimPattern.test(line));
  return (finalLikeLines.length > 0 ? finalLikeLines : lines).join(' ').trim();
};

const splitAdvisorTextIntoCandidates = (raw: string): string[] => {
  const normalized = normalizeAdvisorResponseText(raw);
  if (!normalized) return [];
  const segments = normalized
    .split(/(?<=[.!?])\s+|\s{2,}|\n+/)
    .map(value => normalizeAdvisorResponseText(value))
    .filter(Boolean);
  if (segments.length === 0) return [normalized];
  return [normalized, ...segments];
};

const hasAnyNumber = (text: string): boolean => /\b\d[\d,]*(?:\.\d+)?\b/.test(text);

const hasMetricKeyword = (text: string): boolean =>
  /\b(new users?|active users?|users?|sessions?|event count|events?)\b/i.test(text);

const hasMetricAnswerPattern = (text: string): boolean =>
  /^\s*\d[\d,]*(?:\.\d+)?\s+(new users?|active users?|users?|sessions?|events?)\b/i.test(text);

const isQuestionLikeText = (text: string): boolean =>
  /\?\s*$/.test(text) || /^(how|why|what|which|when|where|who)\b/i.test(text);

const isLikelyInterimAdvisorText = (text: string): boolean => {
  if (!text) return true;
  const lower = text.toLowerCase();
  if (
    /\b(show thinking|fetching|gathering|retrieving|breaking down|analyzing|provide an update|processing|please wait)\b/.test(
      lower
    )
  ) {
    return true;
  }
  if (/\.\.\.$/.test(text.trim()) && !/\d/.test(text)) {
    return true;
  }
  return false;
};

const isNumericOnlyResponse = (text: string): boolean => {
  if (!text) return false;
  const normalized = text.replace(/[,\\s]+/g, '').trim();
  return /^\\d+(\\.\\d+)?$/.test(normalized);
};

const isDefinitiveMetricAnswer = (text: string | undefined): boolean => {
  if (!text) return false;
  const normalized = normalizeAdvisorResponseText(text);
  if (!normalized) return false;
  if (isLikelyInterimAdvisorText(normalized)) return false;
  if (isQuestionLikeText(normalized)) return false;
  if (isNumericOnlyResponse(normalized)) return true;
  return hasAnyNumber(normalized) && hasMetricKeyword(normalized);
};

const scoreAdvisorResponse = (text: string): number => {
  const normalized = normalizeAdvisorResponseText(text);
  if (!normalized) return -1000;

  const lower = normalized.toLowerCase();
  const isInterim = isLikelyInterimAdvisorText(normalized);
  const hasDigits = hasAnyNumber(normalized);
  const hasMetricSignal = hasMetricKeyword(normalized) || /\\bmetric\\b/i.test(normalized);
  const questionLike = isQuestionLikeText(normalized);
  const metricAnswer = hasMetricAnswerPattern(normalized);

  let score = 0;
  score += isInterim ? -55 : 8;
  if (hasDigits) score += 14;
  if (hasMetricSignal) score += 18;
  if (hasDigits && hasMetricSignal) score += 24;
  if (/\\b(last|past)\\s*24\\s*hours?\\b/i.test(lower)) score += 15;
  if (isNumericOnlyResponse(normalized)) score += 80;
  if (metricAnswer) score += 40;
  if (questionLike) score -= 38;
  if (/\b(show me|why did|how does|compare|trend)\b/i.test(lower) && questionLike) score -= 10;
  if (/\\bview\\s+user\\s+acquisition\\b/i.test(lower)) score -= 20;
  if (normalized.length < 12 && !hasDigits) score -= 20;
  if (normalized.length > 280) score -= 15;

  return score;
};

const shouldFollowUpForExactAnswer = (text: string | undefined): boolean => {
  if (!text) return true;
  const normalized = normalizeAdvisorResponseText(text);
  if (!normalized) return true;
  if (isDefinitiveMetricAnswer(normalized)) return false;
  if (scoreAdvisorResponse(normalized) >= MIN_ANSWER_SCORE) return false;
  return true;
};

const buildExactAnswerFollowUpQuery = (originalQuery: string): string => {
  const normalized = originalQuery.replace(/\\s+/g, ' ').trim();
  if (!normalized) {
    return 'Provide the exact numeric answer only, followed by the GA4 metric label.';
  }
  return `Provide the exact numeric answer for: "${normalized}". Reply with only the number and the GA4 metric label used.`;
};

const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const extractMetricValueByLabel = (text: string, label: string): string | undefined => {
  if (!text || !label) return undefined;
  const pattern = new RegExp(`${escapeRegex(label)}\\s+([0-9][0-9.,]*(?:\\s*[KkMm])?)`, 'i');
  const match = text.match(pattern);
  const raw = match?.[1]?.trim();
  return raw || undefined;
};

const extractDateHint = (text: string): string | undefined => {
  if (!text) return undefined;
  const match = text.match(
    /\b(Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|Jan)\s+\d{1,2},\s+\d{4}\s*[–-]\s*(?:\w+\s+\d{1,2},\s+\d{4})\s+Last\s+\d+\s+days\b/i
  );
  if (match?.[0]) return match[0].trim();
  const fallback = text.match(/\bLast\s+\d+\s+days\b/i);
  return fallback?.[0]?.trim();
};

const buildDomFallbackSummaryText = (text: string, query: string): string => {
  const dateHint = extractDateHint(text);
  const metrics: Array<{ key: string; value: string }> = [];
  const pushMetric = (key: string, value?: string) => {
    if (!value) return;
    metrics.push({ key, value });
  };

  pushMetric('agents_views', extractMetricValueByLabel(text, 'Aglit AI - Agents'));
  pushMetric('tools_views', extractMetricValueByLabel(text, 'Aglit AI - Tools'));
  pushMetric('tasks_views', extractMetricValueByLabel(text, 'Aglit AI - Tasks'));
  pushMetric('tool_execution_event_count', extractMetricValueByLabel(text, 'tool_execution'));
  pushMetric('message_sent_event_count', extractMetricValueByLabel(text, 'message_sent'));
  pushMetric('page_view_event_count', extractMetricValueByLabel(text, 'page_view'));
  pushMetric('provider_error_event_count', extractMetricValueByLabel(text, 'provider_error'));
  pushMetric('client_error_event_count', extractMetricValueByLabel(text, 'client_error'));
  pushMetric('download_event_count', extractMetricValueByLabel(text, 'download'));

  const queryHint = normalizeAdvisorResponseText(query).toLowerCase();
  const preferredKeys = queryHint.includes('error')
    ? ['client_error_event_count', 'provider_error_event_count']
    : queryHint.includes('download')
      ? ['download_event_count']
      : queryHint.includes('tool')
        ? ['tool_execution_event_count', 'tools_views']
        : queryHint.includes('agent') || queryHint.includes('create')
          ? ['agents_views']
          : [];
  const preferred = metrics.filter(metric => preferredKeys.includes(metric.key));
  const metricBlock = (preferred.length > 0 ? preferred : metrics)
    .map(metric => `${metric.key}=${metric.value}`)
    .join('; ');

  const excerpt = normalizeAdvisorResponseText(text).slice(0, 900);
  const datePart = dateHint ? `date_hint=${dateHint}; ` : '';
  const metricsPart = metricBlock ? `metrics=${metricBlock}; ` : '';
  return `DOM fallback (Advisor unavailable). ${datePart}${metricsPart}excerpt=${excerpt}`;
};

const readDomFallbackAnswer = async (
  windowId: string,
  originalQuery: string
): Promise<string | undefined> => {
  const domRead = await runBrowserScript(
    windowId,
    `(() => {
      const text = String(document?.body?.innerText || '').replace(/\\s+/g, ' ').trim();
      return {
        url: location.href,
        title: document.title,
        text: text.slice(0, 12000),
      };
    })()`,
    'Read Google Analytics page text for fast fallback answer',
    12_000
  );

  const text = typeof domRead?.text === 'string' ? domRead.text.trim() : '';
  if (!text) return undefined;
  const summary = buildDomFallbackSummaryText(text, originalQuery);
  const url = typeof domRead?.url === 'string' ? domRead.url : '';
  const title = typeof domRead?.title === 'string' ? domRead.title : '';
  const locationPart = [title, url].filter(Boolean).join(' | ');
  return locationPart ? `${summary} | source=${locationPart}` : summary;
};

const isDebuggerUnavailableTypeError = (message: string): boolean => {
  const normalized = message.trim().toLowerCase();
  if (!normalized) return false;
  const markers = [
    'chrome extension not available',
    'no active tab found',
    'tab not found',
    'no tab with id',
    'cannot attach',
    'already attached',
    'inspected target',
    'target closed',
    'debugger is not attached',
    'no debuggee',
    'detached',
    'session closed',
    'context closed',
  ];
  return markers.some(marker => normalized.includes(marker));
};

const isRetryableTypeFailure = (message: string): boolean => {
  const normalized = message.trim().toLowerCase();
  if (!normalized) return true;
  if (isDebuggerUnavailableTypeError(normalized)) return true;

  const retryableMarkers = [
    'browser type failed',
    'type failed',
    'failed to type',
    'not editable',
    'not focused',
    'focus',
    'input',
    'textarea',
    'keyboard',
    'cdp',
  ];
  return retryableMarkers.some(marker => normalized.includes(marker));
};

const buildTargetUrl = (propertyId?: string): string => {
  if (!propertyId) return BASE_URL;
  return `${BASE_URL}#/p${encodeURIComponent(propertyId)}/reports/intelligenthome`;
};

const runBrowserScript = async (
  windowId: string,
  code: string,
  reason: string,
  timeoutMs: number = SCRIPT_TIMEOUT_MS
): Promise<any> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action: 'execute_javascript', windowId, code, timeout: timeoutMs },
    reason,
    timeoutMs: Math.max(timeoutMs + 5000, 30_000),
  });
  const result = unwrapToolResult(response);
  return (
    (result as any)?.returnValue ??
    (result as any)?.structuredResponse?.result ??
    (result as any)?.result ??
    result
  );
};

const parseTabIdNumber = (tabId?: string): number | undefined => {
  if (!tabId) return undefined;
  const parsed = Number(tabId);
  return Number.isInteger(parsed) ? parsed : undefined;
};

const extractCandidateTexts = (
  text: string,
  originalQueryLower: string,
  seen: Set<string>
): string[] => {
  const noise = [
    "hi, i'm analytics",
    'what can i help',
    'type message',
    'analytics intelligence',
    'try asking',
    'thumb up',
    'thumb down',
  ];
  const out: string[] = [];
  const candidates = splitAdvisorTextIntoCandidates(text);

  for (const candidate of candidates) {
    const normalized = normalizeAdvisorResponseText(candidate);
    if (!normalized || normalized.length < 8) continue;
    const lower = normalized.toLowerCase();
    if (lower === originalQueryLower || lower.startsWith(originalQueryLower)) continue;
    if (noise.some(value => lower.includes(value))) continue;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }

  return out;
};

const readAdvisorCandidatesWithQueryDom = async (
  windowId: string,
  originalQuery: string,
  tabId?: string
): Promise<string[]> => {
  const queryArgs: Record<string, unknown> = {
    action: 'query_dom',
    windowId,
    selector: ADVISOR_DOM_POLL_SELECTOR,
    limit: DOM_QUERY_LIMIT,
    includeText: true,
    includeCoordinates: false,
    visibleOnly: true,
  };
  const tabIdNumber = parseTabIdNumber(tabId);
  if (typeof tabIdNumber === 'number') {
    queryArgs.tabId = tabIdNumber;
  }

  const response = await runTool({
    toolName: 'p1_browser',
    args: queryArgs,
    reason: 'Poll Analytics Advisor text via query_dom',
    timeoutMs: 20_000,
  });

  const raw = unwrapToolResult(response) || {};
  const queryDom =
    raw.queryDom && typeof raw.queryDom === 'object'
      ? raw.queryDom
      : raw.returnValue && typeof raw.returnValue === 'object'
        ? raw.returnValue
        : raw;
  const matches = Array.isArray(queryDom?.matches) ? queryDom.matches : [];
  const seen = new Set<string>();
  const queryLower = normalizeAdvisorResponseText(originalQuery).toLowerCase();
  const candidates: string[] = [];

  for (const match of matches) {
    const text = typeof match?.text === 'string' ? match.text : '';
    const extracted = extractCandidateTexts(text, queryLower, seen);
    if (extracted.length > 0) candidates.push(...extracted);
  }

  return candidates;
};

const navigateTo = async (
  url: string,
  input: NormalizedInput,
  reason: string
): Promise<NavigationResult> => {
  const args = {
    action: 'navigate',
    url,
    timeout_ms: BROWSER_NAV_TIMEOUT_MS,
    ...(input.windowId ? { windowId: input.windowId } : {}),
    ...(input.browserType ? { browserType: input.browserType } : {}),
    ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
    // Keep automation off the user's active tab/window by default.
    openInBackground: true,
    background: true,
    active: false,
  };

  let navResponse: unknown;
  try {
    navResponse = await runTool({
      toolName: 'p1_browser',
      args,
      reason,
      timeoutMs: NAVIGATION_TIMEOUT_MS,
    });
  } catch {
    navResponse = await runTool({
      toolName: 'p1_browser',
      args: { ...args, timeout_ms: 90_000 },
      reason,
      timeoutMs: NAVIGATION_TIMEOUT_MS,
    });
  }

  const navResult = unwrapToolResult(navResponse) || {};
  const windowId = parseIdentifier(navResult.windowId) || input.windowId;
  if (!windowId) {
    throw new Error('Browser windowId missing after navigation.');
  }
  const tabId = parseIdentifier(navResult.tabId) || windowId;

  return {
    windowId,
    tabId,
    appId: parseString(navResult.appId),
    url: parseString(navResult.url) || url,
    title: parseString(navResult.title),
    capturePath: parseString(navResult.capturePath),
    screenshotPath: parseString(navResult.screenshotPath),
  };
};

const buildDebugHint = (tabId?: string, windowId?: string): string => {
  const target = tabId || windowId || 'the active Analytics tab';
  return `Debug hint: ask always begins with navigation and may open or target a different tab if windowId is omitted. Reuse windowId/tabId ${target} on retries. Do not call list_tabs for recovery; if context is lost, open a fresh Analytics reports URL in background and continue. If progress is unclear, run p1_browser action="query_dom" every 5 seconds on the same tab/window with selector "${ADVISOR_DOM_POLL_SELECTOR}", visibleOnly=true, includeText=true, includeCoordinates=false, limit=${DOM_QUERY_LIMIT}. Prefer the latest line that contains a metric+number (for example: "43 New users").`;
};

const captureView = async (appId: string | undefined, reason: string): Promise<ViewSummary> => {
  if (!appId) return {};

  const response = await runTool({
    toolName: 'p1_desktop',
    args: { action: 'view', appId },
    reason,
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

/**
 * Use p1_browser click action to click an element at its center point.
 */
const browserClick = async (windowId: string, x: number, y: number, reason: string) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action: 'click', windowId, x, y, clickType: 'left' },
    reason,
    timeoutMs: 30_000,
  });
  return unwrapToolResult(response);
};

/**
 * Use p1_browser type_text action to type real keyboard input via CDP.
 * This is far more reliable than synthetic JS events for Angular Material forms.
 */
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
    timeoutMs: 30_000,
  });
  return unwrapToolResult(response);
};

const focusAdvisorInput = async (windowId: string, selector?: string): Promise<boolean> => {
  const focusResult = await runBrowserScript(
    windowId,
    `(async () => {
      const collectRoots = () => {
        const roots = [document];
        const queue = [document];
        const seen = new Set();
        while (queue.length > 0) {
          const root = queue.shift();
          if (!root || seen.has(root)) continue;
          seen.add(root);
          const nodes = root.querySelectorAll ? root.querySelectorAll('*') : [];
          for (const node of nodes) {
            const shadow = node && node.shadowRoot;
            if (shadow && !seen.has(shadow)) {
              roots.push(shadow);
              queue.push(shadow);
            }
          }
        }
        return roots;
      };
      const queryVisibleDeep = selector => {
        const roots = collectRoots();
        for (const root of roots) {
          try {
            const el = root.querySelector(selector);
            if (el && visible(el)) return el;
          } catch {}
        }
        return null;
      };
      const visible = el => {
        if (!(el instanceof HTMLElement)) return false;
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      };
      const selectors = [
        ${JSON.stringify(selector || '')},
        'material-input.chat-input textarea',
        'textarea.textarea.input-area',
        'textarea[placeholder*="Type message" i]',
        'textarea[aria-label*="Type message" i]',
        'textarea[placeholder*="message" i]',
        'textarea',
      ].filter(Boolean);

      for (const sel of selectors) {
        try {
          const el = queryVisibleDeep(sel);
          if (!el || !visible(el)) continue;
          if (el instanceof HTMLElement) {
            el.scrollIntoView({ block: 'center', inline: 'center' });
            el.focus({ preventScroll: true });
          }
          return { ok: true, selector: sel };
        } catch {}
      }
      return { ok: false };
    })()`,
    'Focus Analytics Advisor input without mouse click',
    10_000
  );
  return focusResult?.ok === true;
};

const readLatestAdvisorAssistantText = async (windowId: string): Promise<string> => {
  const result = await runBrowserScript(
    windowId,
    `(() => {
      const clean = s => String(s || '').replace(/\\s+/g, ' ').trim();
      const collectRoots = () => {
        const roots = [document];
        const queue = [document];
        const seen = new Set();
        while (queue.length > 0) {
          const root = queue.shift();
          if (!root || seen.has(root)) continue;
          seen.add(root);
          const nodes = root.querySelectorAll ? root.querySelectorAll('*') : [];
          for (const node of nodes) {
            const shadow = node && node.shadowRoot;
            if (shadow && !seen.has(shadow)) {
              roots.push(shadow);
              queue.push(shadow);
            }
          }
        }
        return roots;
      };
      const queryVisibleDeep = selector => {
        const roots = collectRoots();
        for (const root of roots) {
          try {
            const el = root.querySelector(selector);
            if (el && visible(el)) return el;
          } catch {}
        }
        return null;
      };
      const queryAllVisibleDeep = selector => {
        const roots = collectRoots();
        const matches = [];
        for (const root of roots) {
          try {
            const nodes = Array.from(root.querySelectorAll(selector)).filter(visible);
            if (nodes.length > 0) matches.push(...nodes);
          } catch {}
        }
        return matches;
      };
      const collectDescendantRoots = rootNode => {
        const roots = [rootNode];
        const queue = [rootNode];
        const seen = new Set();
        while (queue.length > 0) {
          const root = queue.shift();
          if (!root || seen.has(root)) continue;
          seen.add(root);
          const nodes = root.querySelectorAll ? root.querySelectorAll('*') : [];
          for (const node of nodes) {
            const shadow = node && node.shadowRoot;
            if (shadow && !seen.has(shadow)) {
              roots.push(shadow);
              queue.push(shadow);
            }
          }
        }
        return roots;
      };
      const visible = el => {
        if (!(el instanceof HTMLElement)) return false;
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      };
      const panelSelectors = [
        'analytics-chat-panel',
        'ads-guide',
        '[class*="analytics-chat" i]',
        '[class*="advisor-panel" i]',
        '[class*="assistant-panel" i]',
        '[data-testid*="advisor" i]',
      ];
      let panelRoot = null;
      for (const sel of panelSelectors) {
        try {
          const el = queryVisibleDeep(sel);
          if (el && visible(el)) {
            panelRoot = el;
            break;
          }
        } catch {}
      }
      if (!panelRoot) return { text: '' };

      const roots = collectDescendantRoots(panelRoot);
      const nodes = [];
      for (const root of roots) {
        try {
          const found = Array.from(
            root.querySelectorAll(
              '[data-message-author-role], [data-author-role], [data-author], [class*="assistant" i], [class*="model" i], [class*="advisor" i], article, [role="article"]'
            )
          ).filter(visible);
          if (found.length > 0) nodes.push(...found);
        } catch {}
      }

      let latest = '';
      for (const node of nodes) {
        const roleRaw = clean(
          node.getAttribute('data-message-author-role') ||
            node.getAttribute('data-author-role') ||
            node.getAttribute('data-author')
        ).toLowerCase();
        const classRaw = clean(node.className || '').toLowerCase();
        const isAssistant =
          roleRaw.includes('assistant') ||
          roleRaw.includes('model') ||
          roleRaw.includes('advisor') ||
          classRaw.includes('assistant') ||
          classRaw.includes('model') ||
          classRaw.includes('advisor');
        if (!isAssistant) continue;
        const text = clean(node.textContent);
        if (text) latest = text;
      }
      return { text: latest };
    })()`,
    'Read baseline Analytics Advisor assistant message',
    10_000
  );
  const raw = typeof result?.text === 'string' ? result.text : '';
  return normalizeAdvisorResponseText(raw);
};

/**
 * Step 1: Open the advisor panel if needed and locate the input element's center point.
 * Returns coordinates so we can use CDP click + type_text instead of synthetic events.
 */
const findAdvisorInput = async (
  windowId: string
): Promise<{
  ok: boolean;
  openMethod: string;
  inputSelector?: string;
  inputCenter?: { x: number; y: number };
  sendCenter?: { x: number; y: number };
  reason?: string;
}> => {
  const code = `(async () => {
    const delay = ms => new Promise(r => setTimeout(r, ms));
    const collectRoots = () => {
      const roots = [document];
      const queue = [document];
      const seen = new Set();
      while (queue.length > 0) {
        const root = queue.shift();
        if (!root || seen.has(root)) continue;
        seen.add(root);
        const nodes = root.querySelectorAll ? root.querySelectorAll('*') : [];
        for (const node of nodes) {
          const shadow = node && node.shadowRoot;
          if (shadow && !seen.has(shadow)) {
            roots.push(shadow);
            queue.push(shadow);
          }
        }
      }
      return roots;
    };
    const visible = el => {
      if (!(el instanceof HTMLElement)) return false;
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
    };
    const center = el => {
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + Math.min(20, r.height / 2)) };
    };

    const findVisible = (selectors, root) => {
      if (root && root.querySelector) {
        for (const sel of selectors) {
          try {
            const el = root.querySelector(sel);
            if (el && visible(el)) return { el, selector: sel };
          } catch {}
        }
        return null;
      }
      const roots = collectRoots();
      for (const sel of selectors) {
        for (const currentRoot of roots) {
          try {
            const el = currentRoot.querySelector(sel);
            if (el && visible(el)) return { el, selector: sel };
          } catch {}
        }
      }
      return null;
    };

    const advisorBtnSels = [
      'button[aria-label*="advisor" i]',
      '[role="button"][aria-label*="advisor" i]',
      'button[aria-label*="Ask Analytics" i]',
      '[role="button"][aria-label*="Ask Analytics" i]',
      'button[title*="advisor" i]',
      '[role="button"][title*="advisor" i]',
      '[data-testid*="advisor" i]',
      'button[aria-label*="gemini" i]',
      '[role="button"][aria-label*="gemini" i]',
      'button[title*="gemini" i]',
    ];

    const inputSels = [
      'material-input.chat-input textarea',
      'textarea.textarea.input-area',
      'textarea[placeholder*="Type message" i]',
      'textarea[aria-label*="Type message" i]',
      'textarea[placeholder*="message" i]',
      'input[placeholder*="Type message" i]',
      'input[placeholder*="message" i]',
      '[role="textbox"][aria-label*="Type message" i]',
      '[contenteditable="true"][aria-label*="Type message" i]',
      '[contenteditable="true"][role="textbox"]',
      '[contenteditable="true"][aria-label*="message" i]',
      '[contenteditable="true"][data-placeholder*="message" i]',
      '[role="textbox"]',
      'textarea[placeholder*="Ask" i]',
      'textarea',
    ];

    const sendSels = [
      'material-button.send-button button',
      'material-button.send-button',
      'material-button[aria-label*="send" i]',
      'button[aria-label*="Send" i]',
      '[role="button"][aria-label*="Send" i]',
      'button[title*="Send" i]',
      'button[data-testid*="send" i]',
    ];

    let openMethod = 'already-open';
    let field = findVisible(inputSels);

    if (!field) {
      const btn = findVisible(advisorBtnSels);
      if (btn) {
        btn.el.click();
        openMethod = 'clicked:' + btn.selector;
        for (let i = 0; i < 4; i++) {
          await delay(250);
          field = findVisible(inputSels);
          if (field) break;
        }
      }
    }

    if (!field) {
      const roots = collectRoots();
      let heuristicButton = null;
      for (const root of roots) {
        const buttons = Array.from(root.querySelectorAll('button, [role="button"], material-button')).filter(visible);
        const candidate = buttons.find(btn => {
          const text = [
            btn.getAttribute('aria-label') || '',
            btn.getAttribute('title') || '',
            btn.textContent || '',
          ].join(' ').toLowerCase();
          return /ask analytics|analytics advisor|advisor|gemini/.test(text);
        });
        if (candidate) {
          heuristicButton = candidate;
          break;
        }
      }
      if (heuristicButton) {
        heuristicButton.click();
        openMethod = 'clicked:heuristic-advisor-button';
        for (let i = 0; i < 8; i++) {
          await delay(250);
          field = findVisible(inputSels);
          if (field) break;
        }
      }
    }

    if (!field) {
      const allTextareas = document.querySelectorAll('textarea').length;
      const allInputs = document.querySelectorAll('input[type="text"], input:not([type])').length;
      const allButtons = document.querySelectorAll('button, [role="button"]').length;
      return {
        ok: false,
        reason: 'Advisor input not found. textareas=' + allTextareas + ' inputs=' + allInputs + ' buttons=' + allButtons + ' url=' + location.href,
      };
    }

    const inputCenter = center(field.el);

    // Also try to find the send button center
    const panelRoot = field.el.closest('analytics-chat-panel, [role="dialog"], aside, section') || document.body;
    let sendCenter = null;
    const send = findVisible(sendSels, panelRoot);
    if (send && send.el instanceof HTMLElement) {
      sendCenter = center(send.el);
    } else {
      // Try finding any button with send/submit text nearby
      const buttons = Array.from(panelRoot.querySelectorAll('button, [role="button"], material-button'));
      const sendBtn = buttons.find(btn => {
        if (!(btn instanceof HTMLElement) || !visible(btn)) return false;
        const text = [
          btn.getAttribute('aria-label') || '',
          btn.getAttribute('title') || '',
          btn.textContent || '',
        ].join(' ').toLowerCase();
        return /send|submit|ask/i.test(text);
      });
      if (sendBtn instanceof HTMLElement) {
        sendCenter = center(sendBtn);
      }
    }

    return {
      ok: true,
      openMethod,
      inputSelector: field.selector,
      inputCenter,
      sendCenter,
    };
  })()`;

  return await runBrowserScript(
    windowId,
    code,
    'Find Analytics Advisor input position',
    SCRIPT_TIMEOUT_MS
  );
};

/**
 * Open advisor and submit the query.
 * Primary path: real keyboard typing via p1_browser type_text (CDP) + Enter submit.
 * Fallback path: synthetic execCommand/value-set typing + send click.
 */
const openAndSubmitQuery = async (windowId: string, query: string): Promise<AskResult> => {
  const info = await findAdvisorInput(windowId);

  if (!info || !info.ok || !info.inputCenter) {
    return {
      advisorOpened: false,
      querySubmitted: false,
      reason: info?.reason || 'Failed to find Analytics Advisor input.',
    };
  }

  // Prefer JS focus to avoid stealing foreground focus.
  let focused = false;
  try {
    focused = await focusAdvisorInput(windowId, info.inputSelector);
  } catch {
    focused = false;
  }
  if (!focused) {
    // Fallback only when programmatic focus failed.
    await browserClick(
      windowId,
      info.inputCenter.x,
      info.inputCenter.y,
      'Click Analytics Advisor input as focus fallback'
    );
    await sleep(300);
  }

  let baselineAssistantText = '';
  try {
    baselineAssistantText = await readLatestAdvisorAssistantText(windowId);
  } catch {
    baselineAssistantText = '';
  }

  // Primary path: real typing via CDP-backed browser type_text, then Enter submit.
  let typeError = '';
  try {
    const typeResult = await browserTypeText(
      windowId,
      query,
      { submit: true, clear: true },
      'Type Analytics Advisor query with real keyboard and press Enter'
    );
    typeError =
      (typeof typeResult?.error === 'string' && typeResult.error.trim()) ||
      (typeof typeResult?.message === 'string' && typeResult.message.trim()) ||
      '';
    const hasTypeFailure =
      Boolean(typeError) || typeResult?.isError === true || typeResult?.success === false;

    if (!hasTypeFailure) {
      return {
        advisorOpened: true,
        querySubmitted: true,
        advisorQuery: query,
        baselineAssistantText,
        openMethod: info.openMethod,
        inputMethod: 'type_text',
        submitMethod: 'enter-key',
      };
    }
  } catch (error) {
    typeError = error instanceof Error ? error.message : String(error);
  }

  // Fall back to synthetic typing for any retryable type_text failure.
  if (!isRetryableTypeFailure(typeError)) {
    return {
      advisorOpened: true,
      querySubmitted: false,
      reason: typeError || 'CDP type_text failed and debugger appears to be available.',
      openMethod: info.openMethod,
      inputMethod: 'type_text',
      submitMethod: 'enter-key',
    };
  }

  // Fallback path: synthetic typing script + send click (or Enter if no send button).
  const submitResult = await runBrowserScript(
    windowId,
    `(async () => {
      const delay = ms => new Promise(r => setTimeout(r, ms));
      const query = ${JSON.stringify(query)};
      const collectRoots = () => {
        const roots = [document];
        const queue = [document];
        const seen = new Set();
        while (queue.length > 0) {
          const root = queue.shift();
          if (!root || seen.has(root)) continue;
          seen.add(root);
          const nodes = root.querySelectorAll ? root.querySelectorAll('*') : [];
          for (const node of nodes) {
            const shadow = node && node.shadowRoot;
            if (shadow && !seen.has(shadow)) {
              roots.push(shadow);
              queue.push(shadow);
            }
          }
        }
        return roots;
      };
      const visible = el => {
        if (!(el instanceof HTMLElement)) return false;
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      };
      const center = el => {
        el.scrollIntoView({ block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + Math.min(20, r.height / 2)) };
      };

      // Find the focused input
      const inputSels = [
        'material-input.chat-input textarea',
        'textarea.textarea.input-area',
        'textarea[placeholder*="Type message" i]',
        'textarea[placeholder*="message" i]',
        'textarea',
      ];
      let input = null;
      const roots = collectRoots();
      for (const sel of inputSels) {
        for (const root of roots) {
          try {
            const el = root.querySelector(sel);
            if (el && visible(el)) {
              input = el;
              break;
            }
          } catch {}
        }
        if (input) break;
      }
      if (!input) return { ok: false, reason: 'Input not found after click' };

      // Focus and clear the input
      input.focus();
      if ('value' in input) {
        input.value = '';
      } else {
        input.textContent = '';
      }
      input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      await delay(100);

      // Use execCommand insertText — this triggers Angular's change detection
      document.execCommand('insertText', false, query);
      await delay(200);

      // Verify the text was inserted
      const currentValue = (input.value || input.textContent || '').trim();
      if (!currentValue) {
        // execCommand didn't work, fall back to direct value set + Angular-specific events
        if ('value' in input) {
          input.value = query;
        } else {
          input.textContent = query;
        }
        input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        // Also try Angular's ngModelChange pattern
        const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
          window.HTMLTextAreaElement.prototype, 'value'
        )?.set;
        if (nativeInputValueSetter) {
          nativeInputValueSetter.call(input, query);
          input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        }
        await delay(200);
      }

      // Find the send button
      const sendSels = [
        'material-button.send-button button',
        'material-button.send-button',
        'material-button[aria-label*="send" i]',
        'button[aria-label*="Send" i]',
        '[role="button"][aria-label*="Send" i]',
        'button[title*="Send" i]',
        '[role="button"][title*="Send" i]',
        'button[data-testid*="send" i]',
      ];
      const panelRoot = input.closest('analytics-chat-panel, [role="dialog"], aside, section') || document.body;
      let sendCenter = null;
      let sendSelector = null;
      for (const sel of sendSels) {
        try {
          const el = panelRoot.querySelector(sel);
          if (el && visible(el)) {
            sendCenter = center(el);
            sendSelector = sel;
            break;
          }
        } catch {}
      }
      if (!sendCenter) {
        // Try finding any send-like button
        const buttons = Array.from(panelRoot.querySelectorAll('button, [role="button"], material-button'));
        for (const btn of buttons) {
          if (!(btn instanceof HTMLElement) || !visible(btn)) continue;
          const text = [btn.getAttribute('aria-label')||'', btn.getAttribute('title')||'', btn.textContent||''].join(' ').toLowerCase();
          if (/send|submit/i.test(text)) {
            sendCenter = center(btn);
            sendSelector = 'nearby-send';
            break;
          }
        }
      }

      return {
        ok: true,
        textInserted: currentValue.length > 0 ? 'execCommand' : 'valueSetter',
        sendCenter,
        sendSelector,
        inputValue: (input.value || '').slice(0, 50),
      };
    })()`,
    'Type query and find send button',
    15_000
  );

  if (!submitResult?.ok) {
    return {
      advisorOpened: true,
      querySubmitted: false,
      reason: submitResult?.reason || 'Failed to type query in advisor input.',
    };
  }

  let submitMethod = 'click-send';

  // Click the send button
  if (submitResult.sendCenter) {
    try {
      await browserClick(
        windowId,
        submitResult.sendCenter.x,
        submitResult.sendCenter.y,
        'Click send button'
      );
      submitMethod = 'click-send';
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        advisorOpened: true,
        querySubmitted: false,
        reason: `Failed to click Analytics Advisor send button: ${message}`,
        openMethod: info.openMethod,
        inputMethod: 'synthetic-fallback',
        submitMethod: 'click-send',
      };
    }
  } else {
    // No send button found — submit via synthetic Enter first, then CDP Enter as backup.
    let enterSubmitted = false;
    try {
      const enterResult = await runBrowserScript(
        windowId,
        `(() => {
          const target =
            document.activeElement instanceof HTMLElement
              ? document.activeElement
              : document.querySelector('textarea, input[type="text"], input:not([type])');
          if (!(target instanceof HTMLElement)) return { ok: false, reason: 'No active text input' };
          target.focus({ preventScroll: true });
          const down = new KeyboardEvent('keydown', {
            key: 'Enter',
            code: 'Enter',
            keyCode: 13,
            which: 13,
            bubbles: true,
            composed: true,
          });
          const up = new KeyboardEvent('keyup', {
            key: 'Enter',
            code: 'Enter',
            keyCode: 13,
            which: 13,
            bubbles: true,
            composed: true,
          });
          target.dispatchEvent(down);
          target.dispatchEvent(up);
          return { ok: true };
        })()`,
        'Submit Analytics Advisor query with synthetic Enter key',
        10_000
      );
      enterSubmitted = enterResult?.ok === true;
    } catch {
      enterSubmitted = false;
    }

    if (enterSubmitted) {
      submitMethod = 'enter-key-js';
    } else {
      try {
        await browserTypeText(
          windowId,
          '',
          { submit: true, clear: false },
          'Press Enter to submit'
        );
        submitMethod = 'enter-key';
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          advisorOpened: true,
          querySubmitted: false,
          reason: `Failed to submit Analytics Advisor query: ${message}`,
          openMethod: info.openMethod,
          inputMethod: 'synthetic-fallback',
          submitMethod: 'enter-key',
        };
      }
    }
  }

  return {
    advisorOpened: true,
    querySubmitted: true,
    advisorQuery: query,
    baselineAssistantText,
    openMethod: info.openMethod,
    inputMethod: 'synthetic-fallback',
    submitMethod,
  };
};

/**
 * Poll for the advisor response text. The advisor streams its reply, so we
 * poll until we see stable text with data in it.
 */
const pollAdvisorResponse = async (
  windowId: string,
  originalQuery: string,
  _baselineAssistantText?: string,
  options?: {
    maxWaitMs?: number;
    pollIntervalMs?: number;
    tabId?: string;
  }
): Promise<AskResult> => {
  const maxWaitMs = options?.maxWaitMs ?? RESPONSE_MAX_WAIT_MS;
  const pollIntervalMs = options?.pollIntervalMs ?? RESPONSE_POLL_INTERVAL_MS;
  const queryLower = normalizeAdvisorResponseText(originalQuery).toLowerCase();
  const fallbackReadCode = `(() => {
    const root =
      document.querySelector('analytics-chat-panel') ||
      document.querySelector('ads-guide') ||
      document.querySelector('[class*="advisor-panel" i]') ||
      document.querySelector('[class*="analytics-chat" i]');
    if (!root) return { text: '' };
    const text = String(root.innerText || root.textContent || '');
    return { text };
  })()`;

  let bestResponse = '';
  let bestScore = -1000;
  let stableCount = 0;
  const startTime = Date.now();

  while (Date.now() - startTime < maxWaitMs) {
    await sleep(pollIntervalMs);
    const seen = new Set<string>();
    const candidates: string[] = [];

    try {
      const domCandidates = await readAdvisorCandidatesWithQueryDom(
        windowId,
        originalQuery,
        options?.tabId
      );
      if (domCandidates.length > 0) {
        candidates.push(...domCandidates);
        for (const value of domCandidates) seen.add(value);
      }
    } catch {
      // query_dom can fail intermittently for tab attach/recovery; fall back below.
    }

    if (candidates.length === 0) {
      try {
        const fallback = await runBrowserScript(
          windowId,
          fallbackReadCode,
          'Fallback read of Analytics Advisor panel text',
          10_000
        );
        const fallbackText = typeof fallback?.text === 'string' ? fallback.text : '';
        const extracted = extractCandidateTexts(fallbackText, queryLower, seen);
        if (extracted.length > 0) candidates.push(...extracted);
      } catch {
        // Ignore and continue polling.
      }
    }

    if (candidates.length === 0) {
      continue;
    }

    try {
      const scoredCandidates = candidates
        .map(value => ({
          value,
          score: scoreAdvisorResponse(value),
        }))
        .sort((a, b) => b.score - a.score);
      const topCandidate = scoredCandidates[0];
      const text = topCandidate?.value ?? '';
      const textScore = topCandidate?.score ?? -1000;
      const likelyInterim = isLikelyInterimAdvisorText(text);
      const topIsAnswer = isDefinitiveMetricAnswer(text);
      const bestIsAnswer = isDefinitiveMetricAnswer(bestResponse);

      if (
        text &&
        (textScore > bestScore ||
          (topIsAnswer && !bestIsAnswer) ||
          (textScore === bestScore &&
            ((isNumericOnlyResponse(text) && !isNumericOnlyResponse(bestResponse)) ||
              (topIsAnswer && text.length < bestResponse.length))))
      ) {
        bestResponse = text;
        bestScore = textScore;
        stableCount = 0;
      } else if (text === bestResponse && bestResponse.length > 0) {
        stableCount++;
      }

      if (bestScore >= STRONG_ANSWER_SCORE) break;
      if (isDefinitiveMetricAnswer(bestResponse) && stableCount >= 1) break;
      if (!likelyInterim && bestScore >= MIN_ANSWER_SCORE && stableCount >= 1) break;
      if (isDefinitiveMetricAnswer(text)) {
        break;
      }
    } catch {
      // Parsing/scoring failed, keep trying.
    }
  }

  return {
    advisorOpened: true,
    querySubmitted: true,
    advisorQuery: originalQuery,
    responseFound: bestResponse.length > 0,
    responseText: bestResponse || undefined,
    responseMethod: 'query_dom_poll',
    reason: bestResponse
      ? undefined
      : 'Assistant message not found in Analytics Advisor panel after polling.',
  };
};

const run = async () => {
  const runStartedAt = Date.now();
  const input = normalizeInput(resolveToolInput());
  const targetUrl = resolveTargetUrl(input.propertyId, buildTargetUrl);

  let nav: NavigationResult | null = null;
  try {
    // Navigate to Google Analytics
    nav = await navigateTo(targetUrl, input, 'Open Google Analytics');
  } catch (error) {
    const output: GoogleAnalyticsToolOutput = {
      success: false,
      action: 'ask',
      query: input.query,
      propertyId: input.propertyId,
      error: error instanceof Error ? error.message : String(error),
    };
    console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
    process.exit(1);
  }

  // Wait for the page to fully load (GA is a heavy SPA)
  await sleep(input.waitMs);
  await runAskAction();

  // Submit the user query directly to Analytics Advisor.
  const submitResult = await openAndSubmitQuery(nav.windowId, input.query);

  if (!submitResult.querySubmitted) {
    let domFallbackResponseText: string | undefined;
    try {
      domFallbackResponseText = await readDomFallbackAnswer(nav.windowId, input.query);
    } catch {
      domFallbackResponseText = undefined;
    }
    const fallbackData: Partial<AskResult> = domFallbackResponseText
      ? {
          responseFound: true,
          responseText: domFallbackResponseText,
          responseMethod: 'dom_fallback',
        }
      : {};

    // Return recoverable state so the agent can continue in-place with this windowId.
    const output: GoogleAnalyticsToolOutput = {
      success: true,
      action: 'ask',
      query: input.query,
      propertyId: input.propertyId,
      url: nav.url,
      title: nav.title,
      windowId: nav.windowId,
      tabId: nav.tabId,
      appId: nav.appId,
      debugHint: buildDebugHint(nav.tabId, nav.windowId),
      data: {
        ...submitResult,
        ...fallbackData,
      },
      ...(domFallbackResponseText
        ? {}
        : { error: submitResult.reason || 'Failed to submit query to Analytics Advisor.' }),
    };
    console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
    process.exit(0);
  }

  // Poll for the response
  const responseResult = await pollAdvisorResponse(
    nav.windowId,
    input.query,
    submitResult.baselineAssistantText,
    { tabId: nav.tabId }
  );

  let finalResponseResult = responseResult;
  // If polling did not yield an answer, recover quickly with a deterministic DOM fallback
  // instead of returning an empty/blocked result to callers.
  const needsFallbackAfterPoll =
    !responseResult.responseFound ||
    !responseResult.responseText ||
    isLikelyInterimAdvisorText(responseResult.responseText) ||
    !hasAnyNumber(responseResult.responseText);

  if (needsFallbackAfterPoll) {
    try {
      const domFallbackResponseText = await readDomFallbackAnswer(nav.windowId, input.query);
      if (domFallbackResponseText) {
        finalResponseResult = {
          ...responseResult,
          responseFound: true,
          responseText: domFallbackResponseText,
          responseMethod: 'dom_fallback_after_poll',
          reason: undefined,
        };
      }
    } catch {
      // Keep the polled response as-is when fallback read fails.
    }
  }

  const shouldFollowUp = shouldFollowUpForExactAnswer(finalResponseResult.responseText);
  const remainingBudgetMs = TOOL_RUNTIME_BUDGET_MS - (Date.now() - runStartedAt);
  if (shouldFollowUp && remainingBudgetMs > FOLLOW_UP_POLL_INTERVAL_MS + 1500) {
    const followUpQuery = buildExactAnswerFollowUpQuery(input.query);
    const followUpSubmit = await openAndSubmitQuery(nav.windowId, followUpQuery);
    if (followUpSubmit.querySubmitted) {
      const followUpResponse = await pollAdvisorResponse(
        nav.windowId,
        followUpQuery,
        followUpSubmit.baselineAssistantText,
        {
          maxWaitMs: Math.min(FOLLOW_UP_MAX_WAIT_MS, Math.max(3_000, remainingBudgetMs - 1000)),
          pollIntervalMs: FOLLOW_UP_POLL_INTERVAL_MS,
          tabId: nav.tabId,
        }
      );
      const primaryScore = scoreAdvisorResponse(responseResult.responseText || '');
      const followUpScore = scoreAdvisorResponse(followUpResponse.responseText || '');
      const primaryAnswer = isDefinitiveMetricAnswer(responseResult.responseText || '');
      const followUpAnswer = isDefinitiveMetricAnswer(followUpResponse.responseText || '');
      if (
        !responseResult.responseFound ||
        (followUpAnswer && !primaryAnswer) ||
        followUpScore > primaryScore ||
        (followUpScore === primaryScore &&
          ((isNumericOnlyResponse(followUpResponse.responseText || '') &&
            !isNumericOnlyResponse(responseResult.responseText || '')) ||
            (followUpAnswer && !primaryAnswer)))
      ) {
        finalResponseResult = {
          ...followUpResponse,
          responseMethod: 'query_dom_poll+auto-followup',
        };
      }
    }
  }

  // Merge submit + response results
  const { baselineAssistantText: _baselineAssistantText, ...submitResultPublic } = submitResult;
  const askResult: AskResult = {
    ...submitResultPublic,
    ...finalResponseResult,
  };

  const view = input.returnView
    ? await captureView(nav.appId, 'Capture Google Analytics view')
    : undefined;

  const output: GoogleAnalyticsToolOutput = {
    success: true,
    action: 'ask',
    query: input.query,
    propertyId: input.propertyId,
    url: nav.url,
    title: nav.title,
    windowId: nav.windowId,
    tabId: nav.tabId,
    appId: nav.appId,
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    view,
    debugHint: buildDebugHint(nav.tabId, nav.windowId),
    data: askResult,
  };

  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_web_google_analytics] Failed:', error);
  const output: GoogleAnalyticsToolOutput = {
    success: false,
    action: 'ask',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(1);
});
