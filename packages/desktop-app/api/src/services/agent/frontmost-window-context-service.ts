import type { DesktopService } from '../core/desktop-automation-service';
import {
  shouldExcludeFromFrontmost,
  type FrontmostWindowSummary,
  type FrontmostWindowSource,
} from '../core/window/window-recording-service';
import type { DesktopWindow } from '../tool/first-party-providers/desktop/types';
import { ScreenVisionService } from '../vision/screen-vision-service';
import * as logger from '../../utils/logger';

const DEFAULT_MAX_APPS = 10;
const DEFAULT_CACHE_MS = 1200;
const DEFAULT_WAIT_MS = 250;
const FRONTMOST_SCREEN_HINT =
  'Hint: to describe what you see on screen (a photo/UI), use `p1_codex_computer`, read its native API documentation, bind the intended app and capture it with action=capture (returns screenshotPath), then use your built-in core tools to read that screenshot file. ' +
  'If you only need to extract text, use OCR with `p1_file` (action=image_to_text). ' +
  'If you need a specific window, use the documented native window targeting API and verify the exact window in the capture result.';

const parseNumber = (value: string | undefined, fallback: number): number => {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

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

export const buildFrontmostAppsContext = async (options: {
  desktopService: DesktopService;
  screenVisionService: ScreenVisionService;
  maxApps?: number;
  timeoutMs?: number;
  downscaleWidth?: number;
}): Promise<FrontmostWindowSummary | null> => {
  const buildStart = Date.now();
  const { desktopService, screenVisionService } = options;
  void screenVisionService;
  void options.timeoutMs;
  void options.downscaleWidth;
  const maxApps = options.maxApps ?? DEFAULT_MAX_APPS;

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

  const labels: string[] = [];
  appEntries.forEach((entry, appIdx) => {
    labels.push(`${appIdx + 1}. ${entry.name}`);
    entry.windows.forEach(win => {
      const label = formatWindowLabel(win);
      if (!label) {
        return;
      }
      labels.push(`   - ${label}`);
    });
  });
  labels.push(FRONTMOST_SCREEN_HINT);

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
