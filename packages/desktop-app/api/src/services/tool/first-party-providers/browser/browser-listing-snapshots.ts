import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import sharp from 'sharp';
import { container } from 'tsyringe';

import {
  type EnumeratedWindow,
  enumerateWindows,
  WindowRecordingService,
} from '../../../core/window';
import { PathManager } from '../../../../utils/path-manager';
import type { ToolExecutionContext } from '../../tool-provider-types';

export type BrowserListingKind = 'windows' | 'tabs';

export type BrowserListingWindowInput = {
  browserWindowId: number | string;
  totalTabs?: number;
  activeTabTitle?: string;
  activeTabUrl?: string;
};

export type BrowserWindowPreview = {
  browserWindowId: number | string;
  title?: string;
  totalTabs?: number;
  sessionAssetUri?: string;
  tabStripSessionAssetUri?: string;
};

export type BrowserListingSnapshots = {
  windowPreviews: BrowserWindowPreview[];
  albumSessionAssetUri?: string;
  tabStripSessionAssetUri?: string;
};

export type BrowserListingSnapshotDeps = {
  enumerateWindows?: () => Promise<EnumeratedWindow[]>;
  captureWindow?: (window: EnumeratedWindow) => Promise<Buffer>;
  writeFile?: (filePath: string, data: Buffer) => Promise<void>;
  mkdir?: (dirPath: string) => Promise<void>;
  now?: () => number;
};

const MAX_WINDOWS = 8;
const WINDOW_CAPTURE_WIDTH = 960;
const WINDOW_CAPTURE_HEIGHT = 540;
const TAB_STRIP_FRACTION = 0.16;
const MIN_WINDOW_WIDTH = 220;
const MIN_WINDOW_HEIGHT = 160;
const BROWSER_APP_ID_MARKERS = [
  'com.google.chrome',
  'com.google.chrome.canary',
  'com.apple.safari',
  'com.microsoft.edgemac',
  'org.mozilla.firefox',
  'com.brave.browser',
];
const BROWSER_APP_NAME_PATTERN = /chrome|safari|firefox|edge|brave/i;

const sanitizePathPart = (value: string): string => value.replace(/[^a-zA-Z0-9._-]/g, '-');

const normalizeTitle = (value: unknown): string =>
  typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, ' ') : '';

const isBrowserWindow = (window: EnumeratedWindow): boolean => {
  const appId = (window.appId ?? '').trim().toLowerCase();
  const appName = window.appName ?? '';
  if (BROWSER_APP_ID_MARKERS.some(marker => appId.includes(marker))) {
    return true;
  }
  return BROWSER_APP_NAME_PATTERN.test(appName);
};

const isCapturableWindow = (window: EnumeratedWindow): boolean => {
  const width = window.bounds?.width;
  const height = window.bounds?.height;
  if (
    typeof width === 'number' &&
    typeof height === 'number' &&
    (width < MIN_WINDOW_WIDTH || height < MIN_WINDOW_HEIGHT)
  ) {
    return false;
  }
  if (typeof window.windowLayer === 'number' && window.windowLayer > 8) {
    return false;
  }
  if (typeof window.windowAlpha === 'number' && window.windowAlpha < 0.4) {
    return false;
  }
  return window.isOnScreen !== false;
};

export const matchListedWindowsToOsWindows = (
  listedWindows: BrowserListingWindowInput[],
  osWindows: EnumeratedWindow[]
): Array<{ listed: BrowserListingWindowInput; osWindow: EnumeratedWindow | null }> => {
  const remaining = [...osWindows];
  const matches: Array<{ listed: BrowserListingWindowInput; osWindow: EnumeratedWindow | null }> =
    [];

  for (const listed of listedWindows) {
    const listedTitle = normalizeTitle(listed.activeTabTitle);
    let index = -1;
    if (listedTitle) {
      index = remaining.findIndex(window => normalizeTitle(window.title) === listedTitle);
      if (index < 0) {
        index = remaining.findIndex(window => {
          const osTitle = normalizeTitle(window.title);
          return osTitle.includes(listedTitle) || listedTitle.includes(osTitle);
        });
      }
    }
    if (index < 0 && remaining.length > 0) {
      index = 0;
    }
    const osWindow = index >= 0 ? remaining.splice(index, 1)[0] ?? null : null;
    matches.push({ listed, osWindow });
  }

  for (const extra of remaining) {
    matches.push({
      listed: {
        browserWindowId: extra.windowNumber ?? extra.id,
        activeTabTitle: extra.title,
      },
      osWindow: extra,
    });
  }

  return matches.slice(0, MAX_WINDOWS);
};

export const cropTabStripBuffer = async (source: Buffer): Promise<Buffer> => {
  const metadata = await sharp(source, { failOn: 'none' }).metadata();
  const width = metadata.width ?? 0;
  const height = metadata.height ?? 0;
  if (width < 8 || height < 8) {
    return source;
  }
  const stripHeight = Math.max(
    48,
    Math.min(220, Math.round(height * TAB_STRIP_FRACTION))
  );
  return await sharp(source, { failOn: 'none' })
    .extract({
      left: 0,
      top: 0,
      width,
      height: Math.min(stripHeight, height),
    })
    .resize({
      width: 960,
      height: 120,
      fit: 'cover',
      position: 'top',
    })
    .webp({ quality: 84 })
    .toBuffer();
};

const polaroidTile = async (source: Buffer, width: number, height: number): Promise<Buffer> => {
  const framedWidth = width + 16;
  const framedHeight = height + 36;
  const photo = await sharp(source, { failOn: 'none' })
    .resize(width, height, { fit: 'cover', position: 'top' })
    .webp({ quality: 80 })
    .toBuffer();
  return await sharp({
    create: {
      width: framedWidth,
      height: framedHeight,
      channels: 3,
      background: '#fffdf8',
    },
  })
    .composite([{ input: photo, top: 8, left: 8 }])
    .webp({ quality: 82 })
    .toBuffer();
};

export const composeWindowAlbumBuffer = async (images: Buffer[]): Promise<Buffer> => {
  if (images.length === 0) {
    throw new Error('Cannot compose an empty browser window album');
  }
  const tileWidth = images.length === 1 ? 640 : 320;
  const tileHeight = images.length === 1 ? 400 : 200;
  const framedWidth = tileWidth + 16;
  const framedHeight = tileHeight + 36;
  const columns =
    images.length === 1 ? 1 : images.length === 2 ? 2 : Math.min(3, images.length);
  const rows = Math.ceil(images.length / columns);
  const gap = 18;
  const padding = 28;
  const width = padding * 2 + columns * framedWidth + (columns - 1) * gap;
  const height = padding * 2 + rows * framedHeight + (rows - 1) * gap;
  const tiles = await Promise.all(
    images.map(async (image, index) => {
      const tile = await polaroidTile(image, tileWidth, tileHeight);
      return {
        input: tile,
        left: padding + (index % columns) * (framedWidth + gap),
        top: padding + Math.floor(index / columns) * (framedHeight + gap),
      };
    })
  );
  return await sharp({
    create: {
      width,
      height,
      channels: 3,
      background: '#ebe4d6',
    },
  })
    .composite(tiles)
    .webp({ quality: 82 })
    .toBuffer();
};

export const composeTabStripAlbumBuffer = async (images: Buffer[]): Promise<Buffer> => {
  if (images.length === 0) {
    throw new Error('Cannot compose an empty browser tab-strip album');
  }
  const stripWidth = 960;
  const stripHeight = 120;
  const gap = 10;
  const padding = 16;
  const width = padding * 2 + stripWidth;
  const height = padding * 2 + images.length * stripHeight + (images.length - 1) * gap;
  const tiles = await Promise.all(
    images.map(async (image, index) => {
      const strip = await sharp(image, { failOn: 'none' })
        .resize(stripWidth, stripHeight, { fit: 'cover', position: 'top' })
        .webp({ quality: 84 })
        .toBuffer();
      return {
        input: strip,
        left: padding,
        top: padding + index * (stripHeight + gap),
      };
    })
  );
  return await sharp({
    create: {
      width,
      height,
      channels: 3,
      background: '#1f1f23',
    },
  })
    .composite(tiles)
    .webp({ quality: 84 })
    .toBuffer();
};

const resolveAssetTarget = (
  context: ToolExecutionContext | undefined,
  agentId: string | undefined,
  fileName: string
): { localPath: string; sessionAssetUri: string } | null => {
  const sessionId =
    typeof context?.sessionId === 'string' && context.sessionId.trim().length > 0
      ? context.sessionId.trim()
      : '';
  const resolvedAgentId =
    (typeof agentId === 'string' && agentId.trim().length > 0 ? agentId.trim() : '') ||
    (typeof context?.agentId === 'string' ? context.agentId.trim() : '');
  if (!resolvedAgentId || !sessionId || sessionId === 'hidden') {
    return null;
  }
  const safeAgentId = sanitizePathPart(resolvedAgentId);
  const safeSessionId = sanitizePathPart(sessionId);
  const relativePath = path.join('browser', 'listings', fileName);
  return {
    localPath: path.join(
      PathManager.getUserDataPath(),
      'agents',
      safeAgentId,
      'sessions',
      safeSessionId,
      relativePath
    ),
    sessionAssetUri:
      `/session-assets/${encodeURIComponent(safeAgentId)}/${encodeURIComponent(safeSessionId)}/` +
      relativePath.split(path.sep).map(encodeURIComponent).join('/'),
  };
};

const defaultEnumerateWindows = async (): Promise<EnumeratedWindow[]> => {
  return await enumerateWindows({ includeOffScreen: false });
};

const defaultCaptureWindow = async (window: EnumeratedWindow): Promise<Buffer> => {
  let windowRecordingService: WindowRecordingService;
  try {
    windowRecordingService = container.resolve(WindowRecordingService);
  } catch {
    windowRecordingService = new WindowRecordingService();
  }
  return await windowRecordingService.captureWindowScreenshotBuffer(
    {
      id: window.id,
      numericId: window.windowNumber ?? window.id,
      title: window.title,
      appName: window.appName,
      appId: window.appId,
      bounds: window.bounds,
      isOnScreen: window.isOnScreen,
    },
    {
      format: 'webp',
      quality: 80,
      width: WINDOW_CAPTURE_WIDTH,
      height: WINDOW_CAPTURE_HEIGHT,
      allowFocus: false,
    }
  );
};

export const windowsFromTabs = (
  tabs: Array<{ windowId?: number | string; title?: string; url?: string; isActive?: boolean }>
): BrowserListingWindowInput[] => {
  const grouped = new Map<number | string, BrowserListingWindowInput & { activeFound?: boolean }>();
  for (const tab of tabs) {
    const browserWindowId =
      typeof tab.windowId === 'number' || typeof tab.windowId === 'string'
        ? tab.windowId
        : 'unknown';
    const existing = grouped.get(browserWindowId);
    if (!existing) {
      grouped.set(browserWindowId, {
        browserWindowId,
        totalTabs: 1,
        ...(tab.isActive || grouped.size === 1
          ? {
              activeTabTitle: tab.title,
              activeTabUrl: tab.url,
            }
          : {}),
        activeFound: tab.isActive === true,
      });
      continue;
    }
    existing.totalTabs = (existing.totalTabs ?? 0) + 1;
    if (tab.isActive === true || !existing.activeFound) {
      existing.activeTabTitle = tab.title;
      existing.activeTabUrl = tab.url;
      existing.activeFound = tab.isActive === true;
    }
  }
  return Array.from(grouped.values()).map(({ activeFound: _activeFound, ...window }) => window);
};

export async function captureBrowserListingSnapshots(
  input: {
    kind: BrowserListingKind;
    windows: BrowserListingWindowInput[];
    context?: ToolExecutionContext;
    agentId?: string;
    browserWindowId?: number;
  },
  deps: BrowserListingSnapshotDeps = {}
): Promise<BrowserListingSnapshots> {
  const empty: BrowserListingSnapshots = { windowPreviews: [] };
  try {
    const enumerate = deps.enumerateWindows ?? defaultEnumerateWindows;
    const capture = deps.captureWindow ?? defaultCaptureWindow;
    const writeFile = deps.writeFile ?? fs.writeFile;
    const mkdir = deps.mkdir ?? ((dirPath: string) => fs.mkdir(dirPath, { recursive: true }).then(() => undefined));
    const now = deps.now ?? Date.now;

    const osWindows = (await enumerate())
      .filter(isBrowserWindow)
      .filter(isCapturableWindow);
    if (osWindows.length === 0) {
      return empty;
    }

    const listed =
      typeof input.browserWindowId === 'number'
        ? input.windows.filter(window => Number(window.browserWindowId) === input.browserWindowId)
        : input.windows;
    const matched = matchListedWindowsToOsWindows(
      listed.length > 0 ? listed : input.windows,
      osWindows
    );

    const windowPreviews: BrowserWindowPreview[] = [];
    const windowImages: Buffer[] = [];
    const tabStripImages: Buffer[] = [];
    const stamp = now();

    for (const [index, pair] of matched.entries()) {
      if (!pair.osWindow) {
        windowPreviews.push({
          browserWindowId: pair.listed.browserWindowId,
          title: pair.listed.activeTabTitle,
          totalTabs: pair.listed.totalTabs,
        });
        continue;
      }
      let windowBuffer: Buffer;
      try {
        windowBuffer = await capture(pair.osWindow);
      } catch {
        windowPreviews.push({
          browserWindowId: pair.listed.browserWindowId,
          title: pair.listed.activeTabTitle ?? pair.osWindow.title,
          totalTabs: pair.listed.totalTabs,
        });
        continue;
      }

      const windowTarget = resolveAssetTarget(
        input.context,
        input.agentId,
        `window-${stamp}-${index}.webp`
      );
      const tabStripTarget = resolveAssetTarget(
        input.context,
        input.agentId,
        `tabs-${stamp}-${index}.webp`
      );
      const preview: BrowserWindowPreview = {
        browserWindowId: pair.listed.browserWindowId,
        title: pair.listed.activeTabTitle ?? pair.osWindow.title,
        totalTabs: pair.listed.totalTabs,
      };

      if (windowTarget) {
        await mkdir(path.dirname(windowTarget.localPath));
        await writeFile(windowTarget.localPath, windowBuffer);
        preview.sessionAssetUri = windowTarget.sessionAssetUri;
      }
      windowImages.push(windowBuffer);

      try {
        const tabStripBuffer = await cropTabStripBuffer(windowBuffer);
        if (tabStripTarget) {
          await mkdir(path.dirname(tabStripTarget.localPath));
          await writeFile(tabStripTarget.localPath, tabStripBuffer);
          preview.tabStripSessionAssetUri = tabStripTarget.sessionAssetUri;
        }
        tabStripImages.push(tabStripBuffer);
      } catch {
        // Keep the full-window snapshot even if the tab-strip crop fails.
      }

      windowPreviews.push(preview);
    }

    const snapshots: BrowserListingSnapshots = { windowPreviews };
    const albumTarget = resolveAssetTarget(
      input.context,
      input.agentId,
      input.kind === 'tabs' ? `tab-strip-album-${stamp}.webp` : `window-album-${stamp}.webp`
    );
    if (albumTarget && (input.kind === 'tabs' ? tabStripImages.length > 0 : windowImages.length > 0)) {
      const albumBuffer =
        input.kind === 'tabs'
          ? await composeTabStripAlbumBuffer(tabStripImages)
          : await composeWindowAlbumBuffer(windowImages);
      await mkdir(path.dirname(albumTarget.localPath));
      await writeFile(albumTarget.localPath, albumBuffer);
      if (input.kind === 'tabs') {
        snapshots.tabStripSessionAssetUri = albumTarget.sessionAssetUri;
        snapshots.albumSessionAssetUri = albumTarget.sessionAssetUri;
      } else {
        snapshots.albumSessionAssetUri = albumTarget.sessionAssetUri;
      }
    }
    if (!snapshots.tabStripSessionAssetUri && tabStripImages.length === 1) {
      snapshots.tabStripSessionAssetUri = windowPreviews.find(
        preview => preview.tabStripSessionAssetUri
      )?.tabStripSessionAssetUri;
    }
    return snapshots;
  } catch (error) {
    console.warn(
      '[browser-listing-snapshots] Failed to capture browser listing snapshots:',
      error instanceof Error ? error.message : error
    );
    return empty;
  }
}

const mergePreviewOntoWindow = (
  windowRecord: Record<string, unknown>,
  preview: BrowserWindowPreview | undefined
): Record<string, unknown> => {
  if (!preview) {
    return windowRecord;
  }
  return {
    ...windowRecord,
    ...(preview.sessionAssetUri ? { sessionAssetUri: preview.sessionAssetUri } : {}),
    ...(preview.tabStripSessionAssetUri
      ? { tabStripSessionAssetUri: preview.tabStripSessionAssetUri }
      : {}),
  };
};

export function applyBrowserListingSnapshots(
  result: CallToolResult,
  snapshots: BrowserListingSnapshots,
  kind: BrowserListingKind
): CallToolResult {
  if (snapshots.windowPreviews.length === 0 && !snapshots.albumSessionAssetUri) {
    return result;
  }

  const proofUri =
    kind === 'tabs'
      ? snapshots.tabStripSessionAssetUri ?? snapshots.albumSessionAssetUri
      : snapshots.albumSessionAssetUri ?? snapshots.windowPreviews[0]?.sessionAssetUri;

  const meta = (
    result._meta && typeof result._meta === 'object' ? { ...result._meta } : {}
  ) as Record<string, unknown>;

  if (Array.isArray(meta.windows)) {
    meta.windows = meta.windows.map(windowValue => {
      if (!windowValue || typeof windowValue !== 'object') {
        return windowValue;
      }
      const windowRecord = windowValue as Record<string, unknown>;
      const preview = snapshots.windowPreviews.find(
        candidate => String(candidate.browserWindowId) === String(windowRecord.browserWindowId)
      );
      return mergePreviewOntoWindow(windowRecord, preview);
    });
  }

  meta.windowPreviews = snapshots.windowPreviews;
  if (proofUri) {
    meta.imageAssetUri = proofUri;
    meta.sessionAssetUri = proofUri;
    meta.latestFramePath = proofUri;
  }

  const content = Array.isArray(result.content) ? [...result.content] : [];
  if (proofUri && !content.some(entry => entry?.type === 'resource_link' && entry.uri === proofUri)) {
    content.push({
      type: 'resource_link',
      name: kind === 'tabs' ? 'Browser tabs' : 'Browser windows',
      uri: proofUri,
      description: kind === 'tabs' ? 'Tab-strip snapshot' : 'Window album snapshot',
      _meta: {
        'x-type-subtype': 'image',
        sessionAssetUri: proofUri,
        imageAssetUri: proofUri,
      },
    });
  }

  return {
    ...result,
    content,
    _meta: meta,
  };
}
