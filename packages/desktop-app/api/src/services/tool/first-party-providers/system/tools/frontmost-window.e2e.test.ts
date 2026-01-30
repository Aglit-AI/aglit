/// <reference types="jest" />
/**
 * E2E test: Verify SCK z-order places iTerm frontmost when iTerm is frontmost.
 *
 * Prerequisites:
 *   - macOS only
 *   - Screen recording permission granted for Aglit AI
 *   - iTerm2 is the frontmost window before running
 *   - RUN_DESKTOP_WINDOWS_E2E=true
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js \
 *     packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/frontmost-window.e2e.test.ts --runInBand
 */

import { ScreenCaptureKitWorker } from '../../../../core/screen-capture-kit-worker';

const TEST_TIMEOUT_MS = 30000;
const shouldRunE2E = process.env.RUN_DESKTOP_WINDOWS_E2E === 'true';
const describeWindows = shouldRunE2E ? describe : describe.skip;

const SYSTEM_UI_APPS = new Set([
  'control center',
  'controlcenter',
  'notification center',
  'notificationcenter',
  'system preferences',
  'systempreferences',
  'system settings',
  'systemsettings',
  'spotlight',
  'siri',
  'dock',
  'window server',
  'windowserver',
  'loginwindow',
  'screencaptureui',
  'universalcontrol',
]);

const ITERM_BUNDLE_IDS = new Set(['com.googlecode.iterm2', 'com.iterm2.iterm2']);

const shouldExclude = (appId: string | null, appName: string | null): boolean => {
  const appIdLower = (appId ?? '').toLowerCase();
  const ownerLower = (appName ?? '').toLowerCase();
  const devAppId = (process.env.AGLIT_DEV_BUNDLE_ID || '').toLowerCase();
  if (SYSTEM_UI_APPS.has(ownerLower) || SYSTEM_UI_APPS.has(ownerLower.replace(/\s+/g, ''))) {
    return true;
  }
  if (appIdLower === 'ai.aglit.desktop') return true;
  if (devAppId && appIdLower === devAppId) return true;
  if (appIdLower === 'ai.aglit-dev.desktop') return true;
  if (appIdLower === 'com.github.electron') return true;
  if (ownerLower === 'electron') return true;
  return false;
};

const normalize = (value?: string | null): string =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

describeWindows('Frontmost window (SCK z-order)', () => {
  let worker: ScreenCaptureKitWorker | null = null;

  beforeAll(async () => {
    if (process.platform !== 'darwin') {
      console.log('⏭️ Skipping - macOS only');
      return;
    }
    worker = new ScreenCaptureKitWorker();
    void worker.warm();
  }, TEST_TIMEOUT_MS);

  afterAll(async () => {
    if (worker) {
      await worker.dispose();
    }
  });

  const listWindowsWithRetry = async (): Promise<
    ReturnType<ScreenCaptureKitWorker['listWindows']>
  > => {
    let attempts = 0;
    let lastError: unknown;
    while (attempts < 2) {
      if (!worker) {
        worker = new ScreenCaptureKitWorker();
      }
      try {
        return await worker.listWindows({ includeOffScreen: false, fresh: true });
      } catch (error) {
        lastError = error;
        try {
          await worker.dispose();
        } catch {
          // Ignore dispose failures and retry once.
        }
        worker = null;
        attempts += 1;
      }
    }
    throw lastError ?? new Error('Failed to list windows via ScreenCaptureKit.');
  };

  it(
    'reports iTerm as the frontmost window (z-order)',
    async () => {
      if (!worker) {
        console.log('⏭️ Skipping - ScreenCaptureKit worker unavailable');
        return;
      }

      const result = await listWindowsWithRetry();
      console.log('SCK list_windows response:', JSON.stringify(result, null, 2));
      const windows = result.windows ?? [];
      const filtered = windows.filter(
        win => !shouldExclude(win.appBundleId ?? null, win.appName ?? null)
      );

      expect(filtered.length).toBeGreaterThan(0);

      const ordered = [...filtered].sort((a, b) => {
        const left = a.zOrderIndex ?? Number.MAX_SAFE_INTEGER;
        const right = b.zOrderIndex ?? Number.MAX_SAFE_INTEGER;
        return left - right;
      });
      const frontmost = ordered[0];

      const appName = normalize(frontmost.appName);
      const bundleId = normalize(frontmost.appBundleId);
      const isITerm =
        appName.includes('iterm') || ITERM_BUNDLE_IDS.has(bundleId) || bundleId.includes('iterm');

      if (!isITerm) {
        const topNames = ordered
          .slice(0, 5)
          .map(win => `${win.appName ?? 'Unknown'} (${win.appBundleId ?? 'no-bundle'})`)
          .join(', ');
        throw new Error(
          `Expected iTerm frontmost but got "${frontmost.appName ?? 'Unknown'}" (${frontmost.appBundleId ?? 'no-bundle'}). Top windows: ${topNames}`
        );
      }
    },
    TEST_TIMEOUT_MS
  );
});
