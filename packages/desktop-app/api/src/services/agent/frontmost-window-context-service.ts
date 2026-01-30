import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { DesktopService } from '../core/desktop-automation-service';
import {
  shouldExcludeFromFrontmost,
  type FrontmostWindowSummary,
  type FrontmostWindowSource,
} from '../core/window/window-recording-service';
import type { DesktopWindow } from '../tool/first-party-providers/desktop/types';
import { ScreenVisionPayload, ScreenVisionService } from '../vision/screen-vision-service';
import * as logger from '../../utils/logger';

const DEFAULT_MAX_APPS = 5;
const DEFAULT_TIMEOUT_MS = 3000;
const DEFAULT_DOWNSCALE_WIDTH = 960;
const DEFAULT_MAX_TAGS = 16;
const DEFAULT_MAX_TEXT_LENGTH = 140;
const DEFAULT_CACHE_MS = 1200;
const DEFAULT_WAIT_MS = 250;

const parseNumber = (value: string | undefined, fallback: number): number => {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const normalizeTagText = (value: string, maxLength: number): string => {
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed) {
    return '';
  }
  if (trimmed.length <= maxLength) {
    return trimmed;
  }
  return `${trimmed.slice(0, Math.max(0, maxLength - 3))}...`;
};

const escapeAttribute = (value: string): string => value.replace(/"/g, "'");

const formatWindowLabel = (win: FrontmostWindowSource): string | null => {
  const title =
    typeof win.title === 'string' && win.title.trim().length > 0 ? win.title.trim() : null;
  const windowId = typeof win.id === 'number' ? win.id : (win.numericId ?? null);

  if (title && windowId) {
    return `"${title}" (Window Id ${windowId})`;
  }
  if (title) {
    return `"${title}"`;
  }
  if (windowId) {
    return `Window Id ${windowId}`;
  }
  return null;
};

const buildVisionTags = (
  payload: ScreenVisionPayload,
  options: { maxTags: number; maxTextLength: number }
): string[] => {
  const tags: string[] = [];
  const seen = new Set<string>();

  const pushTag = (tag: string) => {
    if (!tag || seen.has(tag)) {
      return;
    }
    tags.push(tag);
    seen.add(tag);
  };

  for (const element of payload.e) {
    if (tags.length >= options.maxTags) {
      break;
    }
    if (element.t) {
      const text = normalizeTagText(element.t, options.maxTextLength);
      if (text) {
        pushTag(`<text>${text}</text>`);
      }
      continue;
    }
    if (!element.l) {
      continue;
    }
    const label = normalizeTagText(element.l, options.maxTextLength);
    if (!label) {
      continue;
    }
    const escaped = escapeAttribute(label);
    if (element.k === 'image') {
      pushTag(`<img label="${escaped}">`);
    } else if (element.k === 'icon') {
      pushTag(`<symbol label="${escaped}">`);
    } else if (element.k === 'button') {
      pushTag(`<button label="${escaped}">`);
    } else {
      pushTag(`<object label="${escaped}">`);
    }
  }

  return tags;
};

const withTimeout = async <T>(promise: Promise<T>, timeoutMs: number, label: string) => {
  if (timeoutMs <= 0) {
    throw new Error(`${label} timed out`);
  }
  return await new Promise<T>((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    promise
      .then(result => {
        clearTimeout(timeoutId);
        resolve(result);
      })
      .catch(error => {
        clearTimeout(timeoutId);
        reject(error);
      });
  });
};

const withSoftTimeout = async <T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> => {
  if (timeoutMs <= 0) {
    return null;
  }
  return await new Promise(resolve => {
    const timeoutId = setTimeout(() => resolve(null), timeoutMs);
    promise
      .then(result => {
        clearTimeout(timeoutId);
        resolve(result);
      })
      .catch(() => {
        clearTimeout(timeoutId);
        resolve(null);
      });
  });
};

type FrontmostContextCacheEntry = {
  summary: FrontmostWindowSummary;
  updatedAt: number;
};

let cachedFrontmostContext: FrontmostContextCacheEntry | null = null;
let inflightFrontmostContext: Promise<FrontmostWindowSummary | null> | null = null;
const sessionFrontmostCache = new Map<string, FrontmostContextCacheEntry>();

const captureAndAnalyzeWindow = async (
  desktopService: DesktopService,
  screenVisionService: ScreenVisionService,
  windowInfo: DesktopWindow,
  tempDir: string,
  downscaleWidth: number,
  deadlineMs: number
): Promise<string[] | null> => {
  const capturer = desktopService.desktopCapturerService;
  if (!capturer) {
    return null;
  }
  const windowId = windowInfo.id ?? windowInfo.numericId;
  if (!windowId) {
    return null;
  }

  const screenshotPath = path.join(tempDir, `window-${windowId}.webp`);
  const outputDir = path.join(tempDir, `vision-${windowId}`);
  await fs.promises.mkdir(outputDir, { recursive: true });

  const capturePromise = capturer.captureWindowScreenshot(
    {
      id: String(windowInfo.id),
      numericId: windowInfo.numericId ?? windowInfo.id,
      title: windowInfo.title,
      appName: windowInfo.ownerName,
      appId: windowInfo.appId,
      bounds: windowInfo.bounds,
    },
    screenshotPath,
    {
      format: 'webp',
      quality: 70,
      width: downscaleWidth,
      allowFocus: false,
    }
  );

  const captureTimeout = Math.max(0, deadlineMs - Date.now());
  await withTimeout(capturePromise, captureTimeout, `Frontmost window capture ${windowId}`);

  const analyzePromise = screenVisionService.analyzeScreenshot({
    imagePath: screenshotPath,
    outputDir,
    downscaleWidth,
  });

  const analyzeTimeout = Math.max(0, deadlineMs - Date.now());
  const result = await withTimeout(
    analyzePromise,
    analyzeTimeout,
    `Frontmost window vision ${windowId}`
  );

  return buildVisionTags(result.payload, {
    maxTags: parseNumber(process.env.AGLIT_FRONTMOST_VISION_MAX_TAGS, DEFAULT_MAX_TAGS),
    maxTextLength: parseNumber(
      process.env.AGLIT_FRONTMOST_VISION_MAX_TEXT_LENGTH,
      DEFAULT_MAX_TEXT_LENGTH
    ),
  });
};

export const buildFrontmostAppsContext = async (options: {
  desktopService: DesktopService;
  screenVisionService: ScreenVisionService;
  maxApps?: number;
  timeoutMs?: number;
  downscaleWidth?: number;
}): Promise<FrontmostWindowSummary | null> => {
  const buildStart = Date.now();
  const { desktopService, screenVisionService } = options;
  const maxApps = options.maxApps ?? DEFAULT_MAX_APPS;
  const timeoutMs =
    options.timeoutMs ??
    parseNumber(process.env.AGLIT_FRONTMOST_VISION_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);
  const downscaleWidth =
    options.downscaleWidth ??
    parseNumber(process.env.AGLIT_FRONTMOST_VISION_DOWNSCALE_WIDTH, DEFAULT_DOWNSCALE_WIDTH);

  const windows = await desktopService.getWindows();
  if (!Array.isArray(windows) || windows.length === 0) {
    logger.info(`[FrontmostVision] build skipped: no windows (total=${Date.now() - buildStart}ms)`);
    return null;
  }

  const candidates = windows.filter(
    win => (win.appId || win.ownerName) && !shouldExcludeFromFrontmost(win)
  );
  if (candidates.length === 0) {
    logger.info(
      `[FrontmostVision] build skipped: no candidates (total=${Date.now() - buildStart}ms)`
    );
    return null;
  }

  const ordered = [...candidates].sort((a, b) => {
    const aOrder = a.zOrderIndex ?? 999;
    const bOrder = b.zOrderIndex ?? 999;
    return aOrder - bOrder;
  });

  const appEntries: Array<{ key: string; name: string; windows: DesktopWindow[] }> = [];
  const appIndex = new Map<string, number>();
  for (const win of ordered) {
    const appName = win.ownerName || win.appId;
    if (!appName) {
      continue;
    }
    const key = appName.toLowerCase();
    let index = appIndex.get(key);
    if (index === undefined) {
      if (appEntries.length >= maxApps) {
        continue;
      }
      appEntries.push({ key, name: appName, windows: [] });
      index = appEntries.length - 1;
      appIndex.set(key, index);
    }
    if (index < maxApps) {
      appEntries[index].windows.push(win);
    }
  }

  if (appEntries.length === 0) {
    logger.info(
      `[FrontmostVision] build skipped: no app entries (total=${Date.now() - buildStart}ms)`
    );
    return null;
  }

  screenVisionService.prewarmWorker();

  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'aglit-frontmost-'));
  const deadline = Date.now() + timeoutMs;
  const visionResults = new Map<number, string[]>();
  let timeoutHit = false;

  try {
    const tasks = appEntries
      .map(entry => entry.windows[0])
      .filter(Boolean)
      .map(async windowInfo => {
        const windowId = windowInfo.id ?? windowInfo.numericId;
        if (!windowId) {
          return;
        }
        const remainingMs = Math.max(0, deadline - Date.now());
        if (remainingMs <= 0) {
          timeoutHit = true;
          return;
        }
        try {
          const tags = await captureAndAnalyzeWindow(
            desktopService,
            screenVisionService,
            windowInfo,
            tempDir,
            downscaleWidth,
            deadline
          );
          if (tags && tags.length > 0) {
            visionResults.set(windowId, tags);
          }
        } catch (error) {
          if (String(error).includes('timed out')) {
            timeoutHit = true;
          }
        }
      });

    await Promise.allSettled(tasks);
  } finally {
    fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }

  if (timeoutHit) {
    console.error(
      `[FrontmostVision] Timed out while building context (timeout=${timeoutMs}ms, apps=${appEntries.length}).`
    );
  }

  const labels: string[] = [];
  appEntries.forEach((entry, appIdx) => {
    labels.push(`${appIdx + 1}. ${entry.name}`);
    entry.windows.forEach(win => {
      const label = formatWindowLabel(win);
      if (!label) {
        return;
      }
      labels.push(`   - ${label}`);
      const tags = visionResults.get(win.id ?? win.numericId ?? -1);
      if (tags && tags.length > 0) {
        labels.push(`     ${tags.join(' ')}`);
      }
    });
  });

  const primary = ordered[0];
  const primaryTitle =
    typeof primary?.title === 'string' && primary.title.trim().length > 0
      ? primary.title.trim()
      : null;

  logger.info(
    `[FrontmostVision] build complete total=${Date.now() - buildStart}ms apps=${appEntries.length} windows=${ordered.length}`
  );
  return {
    label: labels.join('\n'),
    title: primaryTitle,
  };
};

export const getFrontmostAppsContext = async (options: {
  desktopService: DesktopService;
  screenVisionService: ScreenVisionService;
  maxApps?: number;
  timeoutMs?: number;
  downscaleWidth?: number;
  cacheMs?: number;
  waitForFreshMs?: number;
  sessionId?: string;
  allowCapture?: boolean;
  captureOnce?: boolean;
}): Promise<FrontmostWindowSummary | null> => {
  const sessionId = typeof options.sessionId === 'string' ? options.sessionId.trim() : '';
  const allowCapture = options.allowCapture ?? true;
  const captureOnce = options.captureOnce === true;
  const resolveStart = Date.now();
  const cacheMs =
    options.cacheMs ?? parseNumber(process.env.AGLIT_FRONTMOST_VISION_CACHE_MS, DEFAULT_CACHE_MS);
  const waitForFreshMs =
    options.waitForFreshMs ??
    parseNumber(process.env.AGLIT_FRONTMOST_VISION_WAIT_MS, DEFAULT_WAIT_MS);
  const now = Date.now();

  if (captureOnce && sessionId) {
    const cachedSession = sessionFrontmostCache.get(sessionId);
    if (cachedSession) {
      const ageMs = now - cachedSession.updatedAt;
      logger.info(
        `[FrontmostVision] session-cache hit session=${sessionId} age=${ageMs}ms total=${Date.now() - resolveStart}ms`
      );
      return cachedSession.summary;
    }
    if (!allowCapture) {
      logger.info(
        `[FrontmostVision] session-cache miss session=${sessionId} capture=disabled total=${Date.now() - resolveStart}ms`
      );
      return null;
    }
  } else if (!allowCapture) {
    logger.info(`[FrontmostVision] capture=disabled total=${Date.now() - resolveStart}ms`);
    return null;
  }

  if (cachedFrontmostContext && now - cachedFrontmostContext.updatedAt <= cacheMs) {
    const ageMs = now - cachedFrontmostContext.updatedAt;
    logger.info(`[FrontmostVision] cache-hit age=${ageMs}ms total=${Date.now() - resolveStart}ms`);
    if (captureOnce && sessionId) {
      sessionFrontmostCache.set(sessionId, {
        summary: cachedFrontmostContext.summary,
        updatedAt: cachedFrontmostContext.updatedAt,
      });
    }
    return cachedFrontmostContext.summary;
  }

  const wasInflight = Boolean(inflightFrontmostContext);
  if (!inflightFrontmostContext) {
    inflightFrontmostContext = buildFrontmostAppsContext(options)
      .then(summary => {
        if (summary) {
          cachedFrontmostContext = {
            summary,
            updatedAt: Date.now(),
          };
        }
        return summary;
      })
      .catch(error => {
        console.warn('[FrontmostVision] Failed to refresh cached context:', error);
        return null;
      })
      .finally(() => {
        inflightFrontmostContext = null;
      });
  }

  const waitStart = Date.now();
  const refreshed = await withSoftTimeout(inflightFrontmostContext, waitForFreshMs);
  const waitMs = Date.now() - waitStart;
  if (refreshed) {
    logger.info(
      `[FrontmostVision] fresh${wasInflight ? '-join' : ''} wait=${waitMs}ms total=${Date.now() - resolveStart}ms`
    );
    if (captureOnce && sessionId) {
      sessionFrontmostCache.set(sessionId, {
        summary: refreshed,
        updatedAt: Date.now(),
      });
    }
    return refreshed;
  }

  if (cachedFrontmostContext) {
    const ageMs = Date.now() - cachedFrontmostContext.updatedAt;
    logger.info(
      `[FrontmostVision] stale-cache age=${ageMs}ms wait=${waitMs}ms total=${Date.now() - resolveStart}ms`
    );
    if (captureOnce && sessionId) {
      sessionFrontmostCache.set(sessionId, {
        summary: cachedFrontmostContext.summary,
        updatedAt: cachedFrontmostContext.updatedAt,
      });
    }
    return cachedFrontmostContext.summary;
  }

  logger.info(`[FrontmostVision] miss wait=${waitMs}ms total=${Date.now() - resolveStart}ms`);
  return null;
};
