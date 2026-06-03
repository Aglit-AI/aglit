import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 1000;
const DEFAULT_OFFSET = 0;
const MAX_OFFSET = 200_000;
const MAX_TYPE_FILTER_COUNT = 12;
const MAX_SEARCH_LENGTH = 160;
const MAX_SOURCE_LENGTH = 120;
const MAX_TAG_LENGTH = 64;
const MAX_TEXT_LENGTH = 500;
const MAX_URL_LENGTH = 4000;
const MAX_TOTAL_OUTPUT_BYTES = 300_000;

const ASSET_TYPES = [
  'image',
  'background_image',
  'video',
  'audio',
  'script',
  'stylesheet',
  'font',
  'document',
] as const;

type PageAssetType = (typeof ASSET_TYPES)[number];

const ASSET_TYPE_SET = new Set<string>(ASSET_TYPES);
const DISALLOWED_URL_PROTOCOLS = ['javascript:', 'vbscript:', 'about:', 'mailto:', 'tel:'];

interface ViewAssetsRawAsset {
  index?: number;
  type?: string;
  url?: string;
  source?: string;
  tag?: string;
  visible?: boolean;
  width?: number;
  height?: number;
  text?: string;
  mimeType?: string;
  initiatorType?: string;
  transferSize?: number;
  durationMs?: number;
}

interface ViewAssetsResult {
  ok: boolean;
  error?: string;
  url?: string;
  title?: string;
  totalDiscovered?: number;
  totalMatched?: number;
  returnedCount?: number;
  offset?: number;
  limit?: number;
  hasMore?: boolean;
  searchQuery?: string;
  truncated?: boolean;
  countsByType?: Record<string, number>;
  assets?: ViewAssetsRawAsset[];
}

interface SanitizedAsset {
  index: number;
  type: PageAssetType;
  url: string;
  source?: string;
  tag?: string;
  visible?: boolean;
  width?: number;
  height?: number;
  text?: string;
  mimeType?: string;
  initiatorType?: string;
  transferSize?: number;
  durationMs?: number;
}

interface SanitizedViewAssetsResult {
  ok: boolean;
  error?: string;
  url: string;
  title: string;
  totalDiscovered: number;
  totalMatched: number;
  returnedCount: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  searchQuery?: string;
  truncated: boolean;
  countsByType: Record<PageAssetType, number>;
  assets: SanitizedAsset[];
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

function sanitizeUrlValue(
  raw: string | undefined,
  options: { includeDataUrls: boolean; includeBlobUrls: boolean }
): string {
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
  if (!options.includeDataUrls && lowered.startsWith('data:')) {
    return '';
  }
  if (!options.includeBlobUrls && lowered.startsWith('blob:')) {
    return '';
  }

  return trimmed.length > MAX_URL_LENGTH ? trimmed.slice(0, MAX_URL_LENGTH) : trimmed;
}

function buildEmptyCountsByType(): Record<PageAssetType, number> {
  return {
    image: 0,
    background_image: 0,
    video: 0,
    audio: 0,
    script: 0,
    stylesheet: 0,
    font: 0,
    document: 0,
  };
}

function sanitizeViewAssetsResult(
  raw: ViewAssetsResult,
  options: {
    includeDataUrls: boolean;
    includeBlobUrls: boolean;
    requestedTypes: Set<PageAssetType>;
  }
): SanitizedViewAssetsResult {
  if (!raw.ok) {
    return {
      ok: false,
      error: clipText(raw.error, 2000) || 'Asset scan failed',
      url: '',
      title: '',
      totalDiscovered: 0,
      totalMatched: 0,
      returnedCount: 0,
      offset: 0,
      limit: DEFAULT_LIMIT,
      hasMore: false,
      truncated: false,
      countsByType: buildEmptyCountsByType(),
      assets: [],
    };
  }

  const sanitizedAssets: SanitizedAsset[] = [];
  const countsByType = buildEmptyCountsByType();

  const candidateAssets = Array.isArray(raw.assets) ? raw.assets : [];
  let nextIndex = 0;
  for (const candidate of candidateAssets) {
    const rawType = typeof candidate.type === 'string' ? candidate.type.trim().toLowerCase() : '';
    if (!ASSET_TYPE_SET.has(rawType)) {
      continue;
    }
    const type = rawType as PageAssetType;
    if (options.requestedTypes.size > 0 && !options.requestedTypes.has(type)) {
      continue;
    }

    const url = sanitizeUrlValue(candidate.url, {
      includeDataUrls: options.includeDataUrls,
      includeBlobUrls: options.includeBlobUrls,
    });
    if (!url) {
      continue;
    }

    const item: SanitizedAsset = {
      index: Number.isFinite(candidate.index) ? Number(candidate.index) : nextIndex,
      type,
      url,
    };
    nextIndex += 1;

    const source = clipText(candidate.source, MAX_SOURCE_LENGTH);
    if (source) {
      item.source = source;
    }

    const tag = clipText(candidate.tag, MAX_TAG_LENGTH);
    if (tag) {
      item.tag = tag.toLowerCase();
    }

    if (typeof candidate.visible === 'boolean') {
      item.visible = candidate.visible;
    }

    const width = sanitizeFiniteNumber(candidate.width);
    if (width !== undefined && width >= 0) {
      item.width = width;
    }

    const height = sanitizeFiniteNumber(candidate.height);
    if (height !== undefined && height >= 0) {
      item.height = height;
    }

    const text = clipText(candidate.text, MAX_TEXT_LENGTH);
    if (text) {
      item.text = text;
    }

    const mimeType = clipText(candidate.mimeType, 180);
    if (mimeType) {
      item.mimeType = mimeType.toLowerCase();
    }

    const initiatorType = clipText(candidate.initiatorType, 120);
    if (initiatorType) {
      item.initiatorType = initiatorType.toLowerCase();
    }

    const transferSize = sanitizeFiniteNumber(candidate.transferSize);
    if (transferSize !== undefined && transferSize >= 0) {
      item.transferSize = transferSize;
    }

    const durationMs = sanitizeFiniteNumber(candidate.durationMs);
    if (durationMs !== undefined && durationMs >= 0) {
      item.durationMs = durationMs;
    }

    sanitizedAssets.push(item);
    countsByType[type] += 1;
  }

  return {
    ok: true,
    url: clipText(raw.url, 2000) || '',
    title: clipText(raw.title, 500) || '',
    totalDiscovered:
      typeof raw.totalDiscovered === 'number' && Number.isFinite(raw.totalDiscovered)
        ? Math.max(0, Math.trunc(raw.totalDiscovered))
        : sanitizedAssets.length,
    totalMatched:
      typeof raw.totalMatched === 'number' && Number.isFinite(raw.totalMatched)
        ? Math.max(0, Math.trunc(raw.totalMatched))
        : sanitizedAssets.length,
    returnedCount:
      typeof raw.returnedCount === 'number' && Number.isFinite(raw.returnedCount)
        ? Math.max(0, Math.trunc(raw.returnedCount))
        : sanitizedAssets.length,
    offset:
      typeof raw.offset === 'number' && Number.isFinite(raw.offset)
        ? Math.max(0, Math.trunc(raw.offset))
        : DEFAULT_OFFSET,
    limit:
      typeof raw.limit === 'number' && Number.isFinite(raw.limit)
        ? Math.max(1, Math.trunc(raw.limit))
        : Math.max(1, sanitizedAssets.length || DEFAULT_LIMIT),
    hasMore:
      typeof raw.hasMore === 'boolean'
        ? raw.hasMore
        : Boolean(
            (typeof raw.totalMatched === 'number' ? raw.totalMatched : sanitizedAssets.length) >
            (typeof raw.offset === 'number' ? raw.offset : DEFAULT_OFFSET) + sanitizedAssets.length
          ),
    searchQuery: clipText(raw.searchQuery, MAX_SEARCH_LENGTH),
    truncated: Boolean(raw.truncated),
    countsByType,
    assets: sanitizedAssets,
  };
}

@singleton()
export class ViewAssetsTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_view_assets';
  }

  get name(): string {
    return 'p1_browser_view_assets';
  }

  get shortDescription(): string {
    return 'List rendered page assets for extraction/download workflows';
  }

  get categories(): string[] {
    return ['Browser', 'Read-only', 'Web', 'Extraction'];
  }

  get providerId(): string {
    return 'system';
  }

  validateArgs(args: Record<string, any>): void {
    if (args.limit !== undefined) {
      const limit = Number(args.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
        throw new Error(`limit must be an integer between 1 and ${MAX_LIMIT}`);
      }
    }
    if (args.offset !== undefined) {
      const offset = Number(args.offset);
      if (!Number.isInteger(offset) || offset < 0 || offset > MAX_OFFSET) {
        throw new Error(`offset must be an integer between 0 and ${MAX_OFFSET}`);
      }
    }
    if (args.search !== undefined) {
      if (typeof args.search !== 'string') {
        throw new Error('search must be a string when provided');
      }
      if (args.search.trim().length > MAX_SEARCH_LENGTH) {
        throw new Error(`search must be at most ${MAX_SEARCH_LENGTH} characters`);
      }
    }

    if (args.types !== undefined) {
      if (!Array.isArray(args.types)) {
        throw new Error(`types must be an array of asset types (${ASSET_TYPES.join(', ')})`);
      }
      if (args.types.length > MAX_TYPE_FILTER_COUNT) {
        throw new Error(`types can include at most ${MAX_TYPE_FILTER_COUNT} values`);
      }
      for (const type of args.types) {
        if (typeof type !== 'string') {
          throw new Error('types must contain strings only');
        }
        const normalized = type.trim().toLowerCase();
        if (!ASSET_TYPE_SET.has(normalized)) {
          throw new Error(`Unsupported asset type "${type}". Allowed: ${ASSET_TYPES.join(', ')}`);
        }
      }
    }

    const booleanArgs = [
      'includeInvisible',
      'includeBackgroundImages',
      'includePerformanceHints',
      'includeDataUrls',
      'includeBlobUrls',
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

  private buildScript(params: {
    limit: number;
    offset: number;
    search: string;
    types: PageAssetType[];
    includeInvisible: boolean;
    includeBackgroundImages: boolean;
    includePerformanceHints: boolean;
    includeDataUrls: boolean;
    includeBlobUrls: boolean;
    backgroundScanLimit: number;
  }): string {
    const payload = JSON.stringify(params);

    return `(() => {
      const params = ${payload};
      const allowedTypes = Array.isArray(params.types) ? new Set(params.types) : null;
      const disallowedPrefixes = ['javascript:', 'vbscript:', 'about:', 'mailto:', 'tel:'];
      const assets = [];
      const seen = new Set();

      const shouldKeepType = (type) => {
        if (!type || typeof type !== 'string') {
          return false;
        }
        if (!allowedTypes || allowedTypes.size === 0) {
          return true;
        }
        return allowedTypes.has(type);
      };

      const normalizeUrl = value => {
        if (typeof value !== 'string') return '';
        const trimmed = value.trim();
        if (!trimmed) return '';
        const lowered = trimmed.toLowerCase();
        if (disallowedPrefixes.some(prefix => lowered.startsWith(prefix))) {
          return '';
        }
        if (!params.includeDataUrls && lowered.startsWith('data:')) {
          return '';
        }
        if (!params.includeBlobUrls && lowered.startsWith('blob:')) {
          return '';
        }
        try {
          return new URL(trimmed, window.location.href).toString();
        } catch {
          return trimmed;
        }
      };

      const isVisible = el => {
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

      const addAsset = entry => {
        if (!entry || typeof entry !== 'object') {
          return;
        }

        const type = typeof entry.type === 'string' ? entry.type : '';
        if (!shouldKeepType(type)) {
          return;
        }

        const normalizedUrl = normalizeUrl(entry.url);
        if (!normalizedUrl) {
          return;
        }

        const key = type + '|' + normalizedUrl;
        if (seen.has(key)) {
          return;
        }
        seen.add(key);

        assets.push({
          index: assets.length,
          type,
          url: normalizedUrl,
          source: typeof entry.source === 'string' ? entry.source : '',
          tag: typeof entry.tag === 'string' ? entry.tag : '',
          visible: typeof entry.visible === 'boolean' ? entry.visible : undefined,
          width: Number.isFinite(entry.width) ? Number(entry.width) : undefined,
          height: Number.isFinite(entry.height) ? Number(entry.height) : undefined,
          text: typeof entry.text === 'string' ? entry.text : '',
          mimeType: typeof entry.mimeType === 'string' ? entry.mimeType : '',
          initiatorType: typeof entry.initiatorType === 'string' ? entry.initiatorType : '',
          transferSize: Number.isFinite(entry.transferSize) ? Number(entry.transferSize) : undefined,
          durationMs: Number.isFinite(entry.durationMs) ? Number(entry.durationMs) : undefined,
        });
      };

      const addSrcSetUrls = (srcsetValue, baseEntry) => {
        if (typeof srcsetValue !== 'string' || !srcsetValue.trim()) {
          return;
        }
        const candidates = srcsetValue.split(',');
        for (const candidate of candidates) {
          const token = candidate.trim().split(/\s+/)[0];
          if (!token) {
            continue;
          }
          addAsset({
            ...baseEntry,
            url: token,
            source: (baseEntry.source || 'unknown') + '.srcset',
          });
        }
      };

      try {
        const images = Array.from(document.querySelectorAll('img'));
        for (const el of images) {
          const visible = isVisible(el);
          if (!params.includeInvisible && !visible) {
            continue;
          }
          addAsset({
            type: 'image',
            url: el.currentSrc || el.src || el.getAttribute('src') || '',
            source: el.currentSrc ? 'img.currentSrc' : 'img.src',
            tag: 'img',
            visible,
            width: Number.isFinite(el.naturalWidth) && el.naturalWidth > 0 ? el.naturalWidth : el.width,
            height: Number.isFinite(el.naturalHeight) && el.naturalHeight > 0 ? el.naturalHeight : el.height,
            text: el.alt || el.getAttribute('title') || '',
          });
          addSrcSetUrls(el.getAttribute('srcset') || el.srcset || '', {
            type: 'image',
            source: 'img',
            tag: 'img',
            visible,
            text: el.alt || '',
          });
        }

        const sourceNodes = Array.from(document.querySelectorAll('picture source[srcset], source[srcset]'));
        for (const source of sourceNodes) {
          const parent = source.parentElement;
          const parentTag = (parent?.tagName || source.tagName || '').toLowerCase();
          const type = parentTag === 'video' ? 'video' : parentTag === 'audio' ? 'audio' : 'image';
          const visible = parent ? isVisible(parent) : isVisible(source);
          if (!params.includeInvisible && !visible) {
            continue;
          }
          addSrcSetUrls(source.getAttribute('srcset') || '', {
            type,
            source: parentTag ? parentTag + '.source' : 'source',
            tag: parentTag || source.tagName.toLowerCase(),
            visible,
          });
        }

        const mediaNodes = Array.from(document.querySelectorAll('video, audio'));
        for (const media of mediaNodes) {
          const type = media.tagName.toLowerCase() === 'audio' ? 'audio' : 'video';
          const visible = isVisible(media);
          if (!params.includeInvisible && !visible) {
            continue;
          }
          addAsset({
            type,
            url: media.currentSrc || media.src || media.getAttribute('src') || '',
            source: type + '.src',
            tag: type,
            visible,
            width: type === 'video' ? media.videoWidth || media.clientWidth : undefined,
            height: type === 'video' ? media.videoHeight || media.clientHeight : undefined,
          });

          const childSources = Array.from(media.querySelectorAll('source[src], source[srcset]'));
          for (const source of childSources) {
            addAsset({
              type,
              url: source.getAttribute('src') || '',
              source: type + '.source',
              tag: 'source',
              visible,
              mimeType: source.getAttribute('type') || '',
            });
            addSrcSetUrls(source.getAttribute('srcset') || '', {
              type,
              source: type + '.source',
              tag: 'source',
              visible,
            });
          }
        }

        const scriptNodes = Array.from(document.querySelectorAll('script[src]'));
        for (const node of scriptNodes) {
          addAsset({
            type: 'script',
            url: node.getAttribute('src') || '',
            source: 'script.src',
            tag: 'script',
            visible: false,
          });
        }

        const linkNodes = Array.from(document.querySelectorAll('link[href]'));
        for (const node of linkNodes) {
          const rel = String(node.getAttribute('rel') || '').toLowerCase();
          const asValue = String(node.getAttribute('as') || '').toLowerCase();
          let type = '';
          if (rel.includes('stylesheet') || asValue === 'style') {
            type = 'stylesheet';
          } else if (asValue === 'font') {
            type = 'font';
          } else if (asValue === 'script') {
            type = 'script';
          } else if (rel.includes('icon')) {
            type = 'image';
          } else if (rel.includes('manifest')) {
            type = 'document';
          }
          if (!type) {
            continue;
          }
          addAsset({
            type,
            url: node.getAttribute('href') || '',
            source: 'link.' + (asValue || rel || 'href'),
            tag: 'link',
            visible: false,
            mimeType: node.getAttribute('type') || '',
          });
        }

        if (params.includeBackgroundImages) {
          const elements = Array.from(document.querySelectorAll('*'));
          const maxCount = Math.max(0, Number(params.backgroundScanLimit) || 0);
          for (let i = 0; i < elements.length && i < maxCount; i += 1) {
            const el = elements[i];
            const visible = isVisible(el);
            if (!params.includeInvisible && !visible) {
              continue;
            }
            let style;
            try {
              style = window.getComputedStyle(el);
            } catch {
              continue;
            }
            const backgroundImage = style?.backgroundImage || '';
            if (!backgroundImage || backgroundImage === 'none') {
              continue;
            }
            const matches = backgroundImage.matchAll(/url\((['\"]?)(.*?)\\1\)/g);
            for (const match of matches) {
              const candidate = match && typeof match[2] === 'string' ? match[2] : '';
              if (!candidate) {
                continue;
              }
              addAsset({
                type: 'background_image',
                url: candidate,
                source: 'css.backgroundImage',
                tag: (el.tagName || '').toLowerCase(),
                visible,
              });
            }
          }
        }

        if (params.includePerformanceHints && typeof performance !== 'undefined') {
          const resources = typeof performance.getEntriesByType === 'function'
            ? performance.getEntriesByType('resource')
            : [];
          for (const entry of resources) {
            const initiatorType = String(entry?.initiatorType || '').toLowerCase();
            let type = '';
            if (initiatorType === 'img' || initiatorType === 'image') {
              type = 'image';
            } else if (initiatorType === 'script') {
              type = 'script';
            } else if (initiatorType === 'css' || initiatorType === 'link') {
              type = 'stylesheet';
            } else if (initiatorType === 'video') {
              type = 'video';
            } else if (initiatorType === 'audio') {
              type = 'audio';
            } else if (initiatorType === 'font') {
              type = 'font';
            }
            if (!type) {
              continue;
            }
            addAsset({
              type,
              url: entry?.name || '',
              source: 'performance',
              tag: '',
              visible: false,
              initiatorType,
              transferSize: Number(entry?.transferSize),
              durationMs: Number(entry?.duration),
            });
          }
        }

        const rawSearchQuery = typeof params.search === 'string' ? params.search.trim() : '';
        const normalizedSearchQuery = rawSearchQuery.toLowerCase();
        const safeOffset = Math.max(0, Number(params.offset) || 0);
        const safeLimit = Math.max(1, Number(params.limit) || 1);

        const matchesSearch = asset => {
          if (!normalizedSearchQuery) {
            return true;
          }
          const fields = [
            typeof asset.url === 'string' ? asset.url : '',
            typeof asset.type === 'string' ? asset.type : '',
            typeof asset.source === 'string' ? asset.source : '',
            typeof asset.tag === 'string' ? asset.tag : '',
            typeof asset.text === 'string' ? asset.text : '',
            typeof asset.mimeType === 'string' ? asset.mimeType : '',
            typeof asset.initiatorType === 'string' ? asset.initiatorType : '',
          ];
          return fields.some(value => value.toLowerCase().includes(normalizedSearchQuery));
        };

        const searchPriority = asset => {
          if (!normalizedSearchQuery) {
            return 0;
          }
          const url = typeof asset.url === 'string' ? asset.url.toLowerCase() : '';
          const mimeType = typeof asset.mimeType === 'string' ? asset.mimeType.toLowerCase() : '';
          const type = typeof asset.type === 'string' ? asset.type.toLowerCase() : '';
          const source = typeof asset.source === 'string' ? asset.source.toLowerCase() : '';
          let score = 0;
          if (type === 'audio' || type === 'video') score += 8;
          if (mimeType.includes('audio') || mimeType.includes('video')) score += 6;
          if (url.includes(normalizedSearchQuery)) score += 4;
          if (source.includes('performance')) score += 2;
          return score;
        };

        const matchedAssets = assets.filter(matchesSearch);
        if (normalizedSearchQuery) {
          matchedAssets.sort((a, b) => {
            const byScore = searchPriority(b) - searchPriority(a);
            if (byScore !== 0) {
              return byScore;
            }
            return (a.index || 0) - (b.index || 0);
          });
        }

        const countsByType = {
          image: 0,
          background_image: 0,
          video: 0,
          audio: 0,
          script: 0,
          stylesheet: 0,
          font: 0,
          document: 0,
        };
        for (const asset of matchedAssets) {
          if (asset && typeof asset.type === 'string' && Object.prototype.hasOwnProperty.call(countsByType, asset.type)) {
            countsByType[asset.type] += 1;
          }
        }

        const paged = matchedAssets.slice(safeOffset, safeOffset + safeLimit);

        return {
          ok: true,
          url: String(window.location?.href || ''),
          title: String(document.title || ''),
          totalDiscovered: assets.length,
          totalMatched: matchedAssets.length,
          returnedCount: paged.length,
          offset: safeOffset,
          limit: safeLimit,
          hasMore: safeOffset + paged.length < matchedAssets.length,
          searchQuery: rawSearchQuery,
          truncated: matchedAssets.length > paged.length,
          countsByType,
          assets: paged,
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
        content: [{ type: 'text', text: 'Asset scan failed: sessionId is required.' }],
        isError: true,
        _meta: { action: 'view_assets', agentId, windowId },
      };
      return { result, skipAutomaticCapture: true };
    }

    const ensured = await this.browserService.ensureSessionForAgent({
      sessionId,
      agentId,
      windowId,
      browserProfileId: args?.browserProfileId,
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
              text: `Asset scan failed: tabIndex ${normalizedIndex} did not resolve to an extension tab id.`,
            },
          ],
          isError: true,
          _meta: {
            action: 'view_assets',
            agentId,
            windowId: resolvedWindowId,
            tabId: normalizedIndex,
          },
        };
        return { result, sessionId, skipAutomaticCapture: true };
      }
    }

    const requestedLimit = Number.isInteger(args.limit) ? Number(args.limit) : DEFAULT_LIMIT;
    const limit = Math.max(1, Math.min(requestedLimit, MAX_LIMIT));
    const requestedOffset = Number.isInteger(args.offset) ? Number(args.offset) : DEFAULT_OFFSET;
    const offset = Math.max(0, Math.min(requestedOffset, MAX_OFFSET));
    const search =
      typeof args.search === 'string' ? args.search.trim().slice(0, MAX_SEARCH_LENGTH) : '';

    const requestedTypes = Array.isArray(args.types)
      ? args.types
          .filter((item: unknown): item is string => typeof item === 'string')
          .map(item => item.trim().toLowerCase())
          .filter((item): item is PageAssetType => ASSET_TYPE_SET.has(item))
      : [];

    const includeInvisible = args.includeInvisible !== false;
    const includeBackgroundImages = args.includeBackgroundImages !== false;
    const includePerformanceHints = args.includePerformanceHints !== false;
    const includeDataUrls = args.includeDataUrls === true;
    const includeBlobUrls = args.includeBlobUrls !== false;

    const script = this.buildScript({
      limit,
      offset,
      search,
      types: requestedTypes,
      includeInvisible,
      includeBackgroundImages,
      includePerformanceHints,
      includeDataUrls,
      includeBlobUrls,
      backgroundScanLimit: includeInvisible ? 4000 : 2500,
    });

    const jsResult = await this.browserService.executeJavaScript(resolvedWindowId, script, {
      tabId: resolvedTabId,
    });

    if (!jsResult.success) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Asset scan failed: ${jsResult.error || 'Unknown browser execution error'}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'view_assets',
          agentId,
          windowId: resolvedWindowId,
          tabId: resolvedTabId,
        },
      };
      return { result, sessionId, skipAutomaticCapture: true };
    }

    const rawResult = (jsResult.returnValue || {}) as ViewAssetsResult;
    const requestedTypeSet = new Set<PageAssetType>(requestedTypes);
    const safeResult = sanitizeViewAssetsResult(rawResult, {
      includeDataUrls,
      includeBlobUrls,
      requestedTypes: requestedTypeSet,
    });

    if (!safeResult.ok) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Asset scan failed: ${safeResult.error || 'Unknown error'}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'view_assets',
          agentId,
          windowId: resolvedWindowId,
          tabId: resolvedTabId,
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
            text: `Asset scan output is too large (${compactJson.length} bytes). Reduce limit or narrow types.`,
          },
        ],
        isError: true,
        _meta: {
          action: 'view_assets',
          agentId,
          windowId: resolvedWindowId,
          tabId: resolvedTabId,
          outputBytes: compactJson.length,
        },
      };
      return { result, sessionId, skipAutomaticCapture: true };
    }

    const countsSummary = ASSET_TYPES.map(
      type => `${type}: ${safeResult.countsByType[type] || 0}`
    ).join(', ');
    const preview = safeResult.assets.slice(0, 8).map((asset, index) => {
      const dimensions =
        typeof asset.width === 'number' && typeof asset.height === 'number'
          ? ` (${asset.width}x${asset.height})`
          : '';
      return `${safeResult.offset + index + 1}. [${asset.type}] ${asset.url}${dimensions}`;
    });

    const summaryLines = [
      `Asset scan completed (${safeResult.returnedCount}/${safeResult.totalMatched} matched; ${safeResult.totalDiscovered} discovered).`,
      `- URL: ${safeResult.url || 'Unknown'}`,
      `- Title: ${safeResult.title || 'Untitled'}`,
      `- Search: ${safeResult.searchQuery || '(none)'}`,
      `- Pagination: offset=${safeResult.offset}, limit=${safeResult.limit}, hasMore=${safeResult.hasMore}`,
      `- Counts: ${countsSummary}`,
      ...(safeResult.truncated ? ['- Result truncated by limit.'] : []),
      ...(preview.length > 0 ? ['- Preview:', ...preview] : []),
    ];

    const result: CallToolResult = {
      content: [{ type: 'text', text: summaryLines.join('\n') }],
      isError: false,
      _meta: {
        action: 'view_assets',
        agentId,
        windowId: resolvedWindowId,
        tabId: resolvedTabId,
        viewAssets: safeResult,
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
