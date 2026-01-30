/// <reference types="jest" />
/**
 * E2E test: Window enumeration parity + latency (SCK vs JXA).
 *
 * Prerequisites:
 *   - Screen recording permission granted for Aglit AI
 *   - RUN_DESKTOP_WINDOWS_E2E=true
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js \
 *     packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/desktop-session-tool.e2e.test.ts --runInBand
 */

import { ScreenCaptureKitWorker } from '../../../../core/screen-capture-kit-worker';
import { enumerateWindows } from '../../../../core/window/window-management-service';

const TEST_TIMEOUT_MS = 30000;
const shouldRunE2E = process.env.RUN_DESKTOP_WINDOWS_E2E === 'true';
const describeWindows = shouldRunE2E ? describe : describe.skip;

const MAX_SCK_LATENCY_MS = Number(process.env.AGLIT_SCK_LIST_WINDOWS_MAX_MS ?? 1000);
const MAX_JXA_LATENCY_MS = Number(process.env.AGLIT_JXA_LIST_WINDOWS_MAX_MS ?? 2000);
const MIN_MATCH_RATIO = Number(process.env.AGLIT_WINDOW_ENUM_MATCH_RATIO ?? 0.5);

const normalize = (value?: string | null): string =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

const buildJxaIndex = (windows: any[]) => {
  const byAppId = new Map<string, Set<string>>();
  const byAppName = new Map<string, Set<string>>();

  for (const win of windows) {
    const appId = normalize(win.appId);
    const appName = normalize(win.appName || win.ownerName);
    const title = normalize(win.title);

    if (appId) {
      if (!byAppId.has(appId)) {
        byAppId.set(appId, new Set());
      }
      if (title) {
        byAppId.get(appId)?.add(title);
      }
    }

    if (appName) {
      if (!byAppName.has(appName)) {
        byAppName.set(appName, new Set());
      }
      if (title) {
        byAppName.get(appName)?.add(title);
      }
    }
  }

  return { byAppId, byAppName };
};

const hasTitleMatch = (title: string, candidates: Set<string> | undefined): boolean => {
  if (!title) {
    return true;
  }
  if (!candidates || candidates.size === 0) {
    return true;
  }
  for (const candidate of candidates) {
    if (candidate.includes(title) || title.includes(candidate)) {
      return true;
    }
  }
  return false;
};

describeWindows('Desktop window enumeration (SCK vs JXA)', () => {
  let worker: ScreenCaptureKitWorker | null = null;

  beforeAll(async () => {
    if (process.platform !== 'darwin') {
      console.log('⏭️ Skipping - macOS only');
      return;
    }
    worker = new ScreenCaptureKitWorker();
    await worker.warm();
  }, TEST_TIMEOUT_MS);

  afterAll(async () => {
    if (worker) {
      await worker.dispose();
    }
  });

  it(
    'returns fresh SCK windows under latency budget',
    async () => {
      if (!worker) {
        console.log('⏭️ Skipping - ScreenCaptureKit worker unavailable');
        return;
      }

      const warmup = await worker.listWindows({ includeOffScreen: false, fresh: true });
      if (!warmup?.windows?.length) {
        throw new Error('SCK warmup returned no windows');
      }

      const start = Date.now();
      const result = await worker.listWindows({ includeOffScreen: false, fresh: true });
      const elapsedMs = Date.now() - start;

      console.log(`   SCK list windows latency: ${elapsedMs}ms`);
      expect(elapsedMs).toBeLessThanOrEqual(MAX_SCK_LATENCY_MS);
      expect(result.windows.length).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS
  );

  it(
    'has parity with JXA window enumeration',
    async () => {
      if (!worker) {
        console.log('⏭️ Skipping - ScreenCaptureKit worker unavailable');
        return;
      }

      const sckStart = Date.now();
      const sckResult = await worker.listWindows({ includeOffScreen: false, fresh: true });
      const sckElapsedMs = Date.now() - sckStart;

      console.log(`   SCK list windows latency: ${sckElapsedMs}ms`);
      expect(sckElapsedMs).toBeLessThanOrEqual(MAX_SCK_LATENCY_MS);

      const jxaStart = Date.now();
      const jxaWindows = await enumerateWindows();
      const jxaElapsedMs = Date.now() - jxaStart;

      console.log(`   JXA list windows latency: ${jxaElapsedMs}ms`);
      expect(jxaElapsedMs).toBeLessThanOrEqual(MAX_JXA_LATENCY_MS);

      const sckWindows = sckResult.windows ?? [];
      expect(sckWindows.length).toBeGreaterThan(0);
      expect(jxaWindows.length).toBeGreaterThan(0);

      const { byAppId, byAppName } = buildJxaIndex(jxaWindows);
      const candidates = sckWindows.filter(
        win => normalize(win.appBundleId) || normalize(win.appName)
      );
      if (candidates.length === 0) {
        console.log('⚠️ No SCK windows with app metadata - skipping parity check');
        return;
      }

      let matchCount = 0;
      for (const win of candidates) {
        const appId = normalize(win.appBundleId);
        const appName = normalize(win.appName);
        const title = normalize(win.title);

        if (appId && byAppId.has(appId)) {
          if (hasTitleMatch(title, byAppId.get(appId))) {
            matchCount += 1;
            continue;
          }
        }

        if (appName && byAppName.has(appName)) {
          if (hasTitleMatch(title, byAppName.get(appName))) {
            matchCount += 1;
          }
        }
      }

      const requiredMatches = Math.max(1, Math.ceil(candidates.length * MIN_MATCH_RATIO));
      console.log(
        `   Parity matches: ${matchCount}/${candidates.length} (required >= ${requiredMatches})`
      );
      expect(matchCount).toBeGreaterThanOrEqual(requiredMatches);
    },
    TEST_TIMEOUT_MS
  );
});
