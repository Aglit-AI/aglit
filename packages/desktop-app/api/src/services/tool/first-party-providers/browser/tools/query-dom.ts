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

    const booleanArgs = ['includeText', 'includeHtml', 'includeOuterHtml', 'visibleOnly'];
    for (const key of booleanArgs) {
      if (args[key] !== undefined && typeof args[key] !== 'boolean') {
        throw new Error(`${key} must be a boolean when provided`);
      }
    }

    if (args.tabId !== undefined && this.getTabId(args) === undefined) {
      throw new Error('tabId must be a number');
    }
  }

  private buildQueryScript(params: {
    selector: string;
    limit: number;
    attributes: string[];
    includeText: boolean;
    includeHtml: boolean;
    includeOuterHtml: boolean;
    visibleOnly: boolean;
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
    });
    const resolvedWindowId = ensured.windowId ?? windowId;
    const resolvedTabId = this.getTabId(args);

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

    const script = this.buildQueryScript({
      selector,
      limit,
      attributes,
      includeText,
      includeHtml,
      includeOuterHtml,
      visibleOnly,
    });

    const jsResult = await this.browserService.executeJavaScript(resolvedWindowId, script, {
      tabId: resolvedTabId,
    });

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

    const previewMatches = (safeResult.matches || []).slice(0, 5).map((match, index) => {
      const previewText = clipText(match.text || '', 120) || '';
      const href = match.attributes?.href;
      return `${index + 1}. <${match.tagName}> ${previewText}${href ? ` (${href})` : ''}`;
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
