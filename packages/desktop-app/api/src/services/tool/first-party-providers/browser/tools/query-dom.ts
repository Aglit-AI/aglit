import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 200;
const MAX_SELECTOR_LENGTH = 1000;
const MAX_ATTRIBUTE_COUNT = 12;
const MAX_ATTR_VALUE_LENGTH = 2000;
const MAX_TEXT_LENGTH = 4000;
const MAX_HTML_LENGTH = 8000;
const MAX_TOTAL_OUTPUT_BYTES = 256_000;

const ALLOWED_ATTRIBUTES = new Set([
  'href',
  'src',
  'alt',
  'title',
  'id',
  'class',
  'name',
  'value',
  'role',
  'aria-label',
  'aria-describedby',
  'placeholder',
  'type',
  'width',
  'height',
]);

const URL_ATTRIBUTES = new Set(['href', 'src']);
const DISALLOWED_URL_PROTOCOLS = ['javascript:', 'data:', 'vbscript:'];

interface QueryDomMatch {
  index: number;
  tagName: string;
  text?: string;
  html?: string;
  outerHtml?: string;
  attributes?: Record<string, string>;
  visible?: boolean;
  x?: number;
  y?: number;
  center?: { x: number; y: number };
  bounds?: {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  };
}

interface QueryDomResult {
  ok: boolean;
  error?: string;
  url?: string;
  title?: string;
  totalMatched?: number;
  returnedCount?: number;
  truncated?: boolean;
  matches?: QueryDomMatch[];
}

function resolveWebsiteHost(value: string | undefined): string | undefined {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return undefined;
  }
  try {
    return new URL(value).host || undefined;
  } catch {
    return undefined;
  }
}

function resolveWebsiteAppIcon(value: string | undefined): string | undefined {
  const host = resolveWebsiteHost(value);
  if (!host) {
    return undefined;
  }
  return `https://www.google.com/s2/favicons?sz=64&domain_url=${encodeURIComponent(`https://${host}`)}`;
}

function clipText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return '';
  }
  if (normalized.length <= maxLength) {
    return normalized;
  }
  return `${normalized.slice(0, maxLength)}...`;
}

function sanitizeFiniteNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined;
  }
  return Math.round(value * 1000) / 1000;
}

function sanitizePoint(value: unknown): { x: number; y: number } | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const x = sanitizeFiniteNumber(record.x);
  const y = sanitizeFiniteNumber(record.y);
  if (x === undefined || y === undefined) {
    return undefined;
  }
  return { x, y };
}

function sanitizeBounds(value: unknown):
  | {
      left: number;
      top: number;
      right: number;
      bottom: number;
      width: number;
      height: number;
    }
  | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const left = sanitizeFiniteNumber(record.left);
  const top = sanitizeFiniteNumber(record.top);
  const right = sanitizeFiniteNumber(record.right);
  const bottom = sanitizeFiniteNumber(record.bottom);
  const width = sanitizeFiniteNumber(record.width);
  const height = sanitizeFiniteNumber(record.height);
  if (
    left === undefined ||
    top === undefined ||
    right === undefined ||
    bottom === undefined ||
    width === undefined ||
    height === undefined
  ) {
    return undefined;
  }
  return { left, top, right, bottom, width, height };
}

function sanitizeUrlValue(raw: string | null, baseUrl?: string): string {
  if (typeof raw !== 'string') {
    return '';
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return '';
  }

  const lowered = trimmed.toLowerCase();
  if (DISALLOWED_URL_PROTOCOLS.some(prefix => lowered.startsWith(prefix))) {
    return '';
  }

  try {
    const parsed = new URL(trimmed, baseUrl || 'https://example.com');
    const protocol = parsed.protocol.toLowerCase();
    if (DISALLOWED_URL_PROTOCOLS.some(prefix => protocol === prefix)) {
      return '';
    }
    if (trimmed.startsWith('/') || trimmed.startsWith('./') || trimmed.startsWith('../')) {
      return trimmed;
    }
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

function sanitizeAttributeMap(
  attributes: Record<string, unknown> | undefined,
  baseUrl?: string
): Record<string, string> | undefined {
  if (!attributes || typeof attributes !== 'object') {
    return undefined;
  }

  const safe: Record<string, string> = {};
  for (const [key, value] of Object.entries(attributes)) {
    const attrName = key.trim().toLowerCase();
    if (!ALLOWED_ATTRIBUTES.has(attrName)) {
      continue;
    }
    if (typeof value !== 'string' && value !== null) {
      continue;
    }

    if (URL_ATTRIBUTES.has(attrName)) {
      safe[attrName] = sanitizeUrlValue(value, baseUrl);
      continue;
    }

    if (typeof value !== 'string') {
      safe[attrName] = '';
      continue;
    }

    const clipped =
      value.length > MAX_ATTR_VALUE_LENGTH ? value.slice(0, MAX_ATTR_VALUE_LENGTH) : value;
    safe[attrName] = clipText(clipped, MAX_ATTR_VALUE_LENGTH) ?? '';
  }

  return Object.keys(safe).length > 0 ? safe : undefined;
}

function sanitizeMatches(raw: QueryDomResult): QueryDomResult {
  if (!raw.ok) {
    return {
      ok: false,
      error: clipText(raw.error, 2000) || 'DOM query failed',
    };
  }

  const baseUrl = typeof raw.url === 'string' ? raw.url : undefined;
  const normalizedMatches: QueryDomMatch[] = Array.isArray(raw.matches)
    ? raw.matches.map((match, index) => ({
        index: typeof match.index === 'number' ? match.index : index,
        tagName: clipText(match.tagName, 128) || 'unknown',
        text: clipText(match.text, MAX_TEXT_LENGTH),
        html: clipText(match.html, MAX_HTML_LENGTH),
        outerHtml: clipText(match.outerHtml, MAX_HTML_LENGTH),
        attributes: sanitizeAttributeMap(match.attributes, baseUrl),
        visible: typeof match.visible === 'boolean' ? match.visible : undefined,
        x: sanitizeFiniteNumber(match.x),
        y: sanitizeFiniteNumber(match.y),
        center: sanitizePoint(match.center),
        bounds: sanitizeBounds(match.bounds),
      }))
    : [];

  return {
    ok: true,
    url: clipText(raw.url, 2000) || '',
    title: clipText(raw.title, 500) || '',
    totalMatched:
      typeof raw.totalMatched === 'number' ? raw.totalMatched : normalizedMatches.length,
    returnedCount:
      typeof raw.returnedCount === 'number' ? raw.returnedCount : normalizedMatches.length,
    truncated: Boolean(raw.truncated),
    matches: normalizedMatches,
  };
}

@singleton()
export class QueryDomTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_query_dom';
  }

  get name(): string {
    return 'p1_browser_query_dom';
  }

  get shortDescription(): string {
    return 'Read-only DOM query using CSS selectors';
  }

  get categories(): string[] {
    return ['Browser', 'Read-only', 'Web'];
  }

  get providerId(): string {
    return 'system';
  }

  validateArgs(args: Record<string, any>): void {
    const selector = typeof args.selector === 'string' ? args.selector.trim() : '';
    if (!selector) {
      throw new Error('selector is required and must be a non-empty CSS selector string');
    }
    if (selector.length > MAX_SELECTOR_LENGTH) {
      throw new Error(`selector is too long (max ${MAX_SELECTOR_LENGTH} characters)`);
    }

    if (args.limit !== undefined) {
      const limit = Number(args.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
        throw new Error(`limit must be an integer between 1 and ${MAX_LIMIT}`);
      }
    }

    if (args.attributes !== undefined) {
      if (!Array.isArray(args.attributes)) {
        throw new Error('attributes must be an array of allowed attribute names');
      }
      if (args.attributes.length > MAX_ATTRIBUTE_COUNT) {
        throw new Error(`attributes must contain at most ${MAX_ATTRIBUTE_COUNT} items`);
      }
      for (const attr of args.attributes) {
        if (typeof attr !== 'string') {
          throw new Error('attributes must only contain strings');
        }
        const normalized = attr.trim().toLowerCase();
        if (!ALLOWED_ATTRIBUTES.has(normalized)) {
          throw new Error(
            `Unsupported attribute "${attr}". Allowed: ${Array.from(ALLOWED_ATTRIBUTES).join(', ')}`
          );
        }
      }
    }

    const booleanArgs = [
      'includeText',
      'includeHtml',
      'includeOuterHtml',
      'visibleOnly',
      'includeCoordinates',
    ];
    for (const key of booleanArgs) {
      if (args[key] !== undefined && typeof args[key] !== 'boolean') {
        throw new Error(`${key} must be a boolean when provided`);
      }
    }

    if (args.tabId !== undefined && this.getTabId({ tabId: args.tabId }) === undefined) {
      throw new Error('tabId must be a number');
    }
    if (args.tabIndex !== undefined && this.getTabId({ tabId: args.tabIndex }) === undefined) {
      throw new Error('tabIndex must be a number');
    }
  }

  private resolveRequestedTabIdentifier(args: Record<string, any>): number | undefined {
    const tabId = this.getTabId({ tabId: args?.tabId });
    if (typeof tabId === 'number') {
      return tabId;
    }
    return this.getTabId({ tabId: args?.tabIndex });
  }

  private buildQueryScript(params: {
    selector: string;
    limit: number;
    attributes: string[];
    includeText: boolean;
    includeHtml: boolean;
    includeOuterHtml: boolean;
    visibleOnly: boolean;
    includeCoordinates: boolean;
  }): string {
    const payload = JSON.stringify(params);
    return `(() => {
      const params = ${payload};
      const normalizeText = (value, maxLength) => {
        if (typeof value !== 'string') return '';
        const normalized = value.replace(/\\s+/g, ' ').trim();
        if (!normalized) return '';
        return normalized.length > maxLength ? normalized.slice(0, maxLength) + '...' : normalized;
      };
      const normalizeHtml = (value, maxLength) => {
        if (typeof value !== 'string') return '';
        return value.length > maxLength ? value.slice(0, maxLength) + '...' : value;
      };
      const isVisible = (el) => {
        try {
          const style = window.getComputedStyle(el);
          if (!style || style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
            return false;
          }
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        } catch {
          return true;
        }
      };
      const clampCoordinate = (value, min, max) => {
        if (!Number.isFinite(value)) return 0;
        if (!Number.isFinite(min) || !Number.isFinite(max) || max < min) return value;
        if (value < min) return min;
        if (value > max) return max;
        return value;
      };
      try {
        const allMatches = Array.from(document.querySelectorAll(params.selector));
        const filtered = params.visibleOnly ? allMatches.filter(isVisible) : allMatches;
        const selected = filtered.slice(0, params.limit);
        const matches = selected.map((el, index) => {
          const item = {
            index,
            tagName: (el.tagName || '').toLowerCase(),
          };
          if (params.includeText) {
            item.text = normalizeText(el.textContent || '', ${MAX_TEXT_LENGTH});
          }
          if (params.includeHtml) {
            item.html = normalizeHtml(el.innerHTML || '', ${MAX_HTML_LENGTH});
          }
          if (params.includeOuterHtml) {
            item.outerHtml = normalizeHtml(el.outerHTML || '', ${MAX_HTML_LENGTH});
          }
          if (params.attributes.length > 0) {
            const attrs = {};
            for (const attr of params.attributes) {
              attrs[attr] = el.hasAttribute(attr) ? el.getAttribute(attr) : null;
            }
            item.attributes = attrs;
          }
          if (params.includeCoordinates) {
            const visible = isVisible(el);
            item.visible = visible;
            try {
              const rect = el.getBoundingClientRect();
              if (
                rect &&
                Number.isFinite(rect.left) &&
                Number.isFinite(rect.top) &&
                Number.isFinite(rect.width) &&
                Number.isFinite(rect.height)
              ) {
                const viewportWidth =
                  Number(window.innerWidth) ||
                  Number(document.documentElement?.clientWidth) ||
                  0;
                const viewportHeight =
                  Number(window.innerHeight) ||
                  Number(document.documentElement?.clientHeight) ||
                  0;

                const centerX = rect.left + rect.width / 2;
                const centerY = rect.top + rect.height / 2;
                const maxX = viewportWidth > 0 ? viewportWidth - 1 : centerX;
                const maxY = viewportHeight > 0 ? viewportHeight - 1 : centerY;
                const clickX = clampCoordinate(centerX, 0, maxX);
                const clickY = clampCoordinate(centerY, 0, maxY);

                item.x = clickX;
                item.y = clickY;
                item.center = { x: clickX, y: clickY };
                item.bounds = {
                  left: rect.left,
                  top: rect.top,
                  right: rect.right,
                  bottom: rect.bottom,
                  width: rect.width,
                  height: rect.height,
                };
              }
            } catch {
              // Ignore geometry extraction failures for individual nodes.
            }
          }
          return item;
        });
        return {
          ok: true,
          url: String(window.location?.href || ''),
          title: String(document.title || ''),
          totalMatched: filtered.length,
          returnedCount: matches.length,
          truncated: filtered.length > params.limit,
          matches,
        };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    })()`;
  }

  protected async executeWithBrowser(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const agentId = this.resolveAgentId(args, context);
    const sessionId = context?.sessionId;
    const windowId = this.getBrowserTabOrWindowId(args, context);

    if (!sessionId) {
      const result: CallToolResult = {
        content: [{ type: 'text', text: 'DOM query failed: sessionId is required.' }],
        isError: true,
        _meta: { action: 'query_dom', agentId, windowId },
      };
      return { result, skipAutomaticCapture: true };
    }

    const ensured = await this.browserService.ensureSessionForAgent({
      sessionId,
      agentId,
      windowId,
      browserProfileId: args?.browserProfileId,
      tabId: this.getTabId(args, context),
      suppressControlIndicator:
        context?.suppressControlIndicator === true || context?.isRemoteSession === true,
    });
    const resolvedWindowId = ensured.windowId ?? windowId;
    const requestedTabId = this.resolveRequestedTabIdentifier(args);
    let resolvedTabId = requestedTabId;
    if (
      ensured.runtime === 'extension' &&
      args?.tabId === undefined &&
      typeof args?.tabIndex === 'number' &&
      Number.isFinite(args.tabIndex)
    ) {
      const normalizedIndex = Math.trunc(args.tabIndex);
      const tabs = await this.browserService.getAllPages(sessionId);
      const tabFromIndex = tabs.find(tab => tab.index === normalizedIndex);
      if (typeof tabFromIndex?.tabId === 'number') {
        resolvedTabId = tabFromIndex.tabId;
      } else {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `DOM query failed: tabIndex ${normalizedIndex} did not resolve to an extension tab id.`,
            },
          ],
          isError: true,
          _meta: {
            action: 'query_dom',
            agentId,
            windowId: resolvedWindowId,
            tabId: normalizedIndex,
            selector: String(args.selector ?? ''),
          },
        };
        return { result, sessionId, skipAutomaticCapture: true };
      }
    }

    const selector = String(args.selector).trim();
    const requestedLimit = Number.isInteger(args.limit) ? args.limit : DEFAULT_LIMIT;
    const limit = Math.max(1, Math.min(requestedLimit, MAX_LIMIT));
    const attributes = Array.isArray(args.attributes)
      ? args.attributes
          .filter((item: unknown): item is string => typeof item === 'string')
          .map(item => item.trim().toLowerCase())
          .filter(item => ALLOWED_ATTRIBUTES.has(item))
      : [];

    const includeText = args.includeText !== false;
    const includeHtml = args.includeHtml === true;
    const includeOuterHtml = args.includeOuterHtml === true;
    const visibleOnly = args.visibleOnly === true;
    const includeCoordinates = args.includeCoordinates !== false;

    const queryParams = {
      selector,
      limit,
      attributes,
      includeText,
      includeHtml,
      includeOuterHtml,
      visibleOnly,
      includeCoordinates,
    };
    const structuredResult =
      ensured.runtime === 'extension'
        ? await this.browserService.executeStructuredDomAction(sessionId, {
            action: 'query',
            tabId: resolvedTabId,
            ...queryParams,
          })
        : null;
    const jsResult = structuredResult
      ? {
          success: structuredResult.success,
          returnValue: structuredResult.result,
          error: structuredResult.error,
        }
      : await this.browserService.executeJavaScript(
          resolvedWindowId,
          this.buildQueryScript(queryParams),
          { tabId: resolvedTabId }
        );

    if (!jsResult.success) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `DOM query failed: ${jsResult.error || 'Unknown browser execution error'}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'query_dom',
          agentId,
          windowId: resolvedWindowId,
          tabId: resolvedTabId,
          selector,
        },
      };
      return { result, sessionId, skipAutomaticCapture: true };
    }

    const rawResult = (jsResult.returnValue || {}) as QueryDomResult;
    const safeResult = sanitizeMatches(rawResult);
    if (!safeResult.ok) {
      const result: CallToolResult = {
        content: [
          { type: 'text', text: `DOM query failed: ${safeResult.error || 'Unknown error'}` },
        ],
        isError: true,
        _meta: {
          action: 'query_dom',
          agentId,
          windowId: resolvedWindowId,
          tabId: resolvedTabId,
          selector,
        },
      };
      return { result, sessionId, skipAutomaticCapture: true };
    }

    const compactJson = JSON.stringify(safeResult);
    if (compactJson.length > MAX_TOTAL_OUTPUT_BYTES) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `DOM query output is too large (${compactJson.length} bytes). Narrow your selector or reduce limit.`,
          },
        ],
        isError: true,
        _meta: {
          action: 'query_dom',
          agentId,
          windowId: resolvedWindowId,
          tabId: resolvedTabId,
          selector,
          outputBytes: compactJson.length,
        },
      };
      return { result, sessionId, skipAutomaticCapture: true };
    }

    const pages = await this.browserService.getAllPages(sessionId);
    const activePage =
      (typeof resolvedTabId === 'number'
        ? pages.find(page => page.tabId === resolvedTabId)
        : undefined) ??
      pages.find(page => page.isActive) ??
      pages[0];

    const previewMatches = (safeResult.matches || []).slice(0, 5).map((match, index) => {
      const previewText = clipText(match.text || '', 120) || '';
      const href = match.attributes?.href;
      const coordinates =
        typeof match.x === 'number' && typeof match.y === 'number'
          ? ` @ (${match.x}, ${match.y})`
          : '';
      return `${index + 1}. <${match.tagName}> ${previewText}${href ? ` (${href})` : ''}${coordinates}`;
    });

    const summaryLines = [
      `🔎 DOM query completed (${safeResult.returnedCount}/${safeResult.totalMatched} returned).`,
      `• Selector: \`${selector}\``,
      `• URL: ${safeResult.url || 'Unknown'}`,
      `• Title: ${safeResult.title || 'Untitled'}`,
      ...(safeResult.truncated ? ['• Result truncated by limit.'] : []),
      ...(previewMatches.length > 0 ? ['• Preview:', ...previewMatches] : []),
    ];

    const result: CallToolResult = {
      content: [{ type: 'text', text: summaryLines.join('\n') }],
      isError: false,
      _meta: {
        action: 'query_dom',
        agentId,
        windowId: resolvedWindowId,
        tabId: resolvedTabId,
        url: safeResult.url,
        ...(resolveWebsiteHost(safeResult.url)
          ? { website: resolveWebsiteHost(safeResult.url) }
          : {}),
        title: safeResult.title,
        tabName: safeResult.title,
        ...(resolveWebsiteAppIcon(safeResult.url ?? activePage?.url)
          ? { appIcon: resolveWebsiteAppIcon(safeResult.url ?? activePage?.url) }
          : {}),
        selector,
        queryDom: safeResult,
        returnValue: safeResult,
      },
    };

    return {
      result,
      sessionId,
      skipAutomaticCapture: true,
    };
  }
}
