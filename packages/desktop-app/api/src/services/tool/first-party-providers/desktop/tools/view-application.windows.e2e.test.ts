/// <reference types="jest" />
/**
 * Windows E2E test for desktop view + image_to_text OCR flow.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 * Optional:
 *   - DESKTOP_E2E_APP=blender.exe (or ollama.exe, notepad.exe, etc.)
 *   - REQUIRE_DESKTOP_VISION=true to fail when OCR payload is missing
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/view-application.windows.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 120000;
const REQUIRE_VISION = process.env.REQUIRE_DESKTOP_VISION === 'true';
const DESCRIBE = process.platform === 'win32' ? describe : describe.skip;

const DEFAULT_APP_CANDIDATES = [
  process.env.DESKTOP_E2E_APP,
  'spotify.exe',
  'ollama.exe',
  'blender.exe',
  'notepad.exe',
].filter(Boolean) as string[];

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const extractApps = (result: { rawResult?: any }): any[] => {
  const apps = result.rawResult?._meta?.apps ?? result.rawResult?.apps;
  return Array.isArray(apps) ? apps : [];
};

const extractViewPayload = (result: { rawResult?: any; response?: string }): any | null => {
  const meta = result.rawResult?._meta;
  if (meta && Array.isArray(meta.windows)) {
    return meta;
  }
  if (meta && Array.isArray(meta.displays)) {
    return { ...meta, windows: meta.displays };
  }
  const metadata = result.rawResult?.metadata;
  if (metadata && Array.isArray(metadata.windows)) {
    return metadata;
  }
  if (metadata && Array.isArray(metadata.displays)) {
    return { ...metadata, windows: metadata.displays };
  }
  const content = Array.isArray(result.rawResult?.content) ? result.rawResult.content : [];
  for (const chunk of content) {
    if (chunk?.type === 'text' && typeof chunk.text === 'string') {
      try {
        const parsed = JSON.parse(chunk.text);
        if (parsed && Array.isArray(parsed.windows)) {
          return parsed;
        }
        if (parsed && Array.isArray(parsed.displays)) {
          return { ...parsed, windows: parsed.displays };
        }
      } catch {
        // Continue to next chunk.
      }
    }
  }
  if (typeof result.response === 'string' && result.response.trim().length > 0) {
    try {
      const parsed = JSON.parse(result.response);
      if (parsed && Array.isArray(parsed.windows)) {
        return parsed;
      }
      if (parsed && Array.isArray(parsed.displays)) {
        return { ...parsed, windows: parsed.displays };
      }
    } catch {
      // Non-JSON response.
    }
  }
  return null;
};

const extractScreenshotPath = (result: { rawResult?: any }): string | null => {
  const metaPath = result.rawResult?._meta?.screenshotPath ?? result.rawResult?.screenshotPath;
  if (typeof metaPath === 'string' && metaPath.length > 0) {
    return metaPath;
  }
  const displays = result.rawResult?._meta?.displays;
  if (Array.isArray(displays) && displays[0]?.screenshot?.screenshotPath) {
    return displays[0].screenshot.screenshotPath;
  }
  const metadataPath = result.rawResult?.metadata?.screenshotPath;
  if (typeof metadataPath === 'string' && metadataPath.length > 0) {
    return metadataPath;
  }
  const metadataDisplays = result.rawResult?.metadata?.displays;
  if (Array.isArray(metadataDisplays) && metadataDisplays[0]?.screenshot?.screenshotPath) {
    return metadataDisplays[0].screenshot.screenshotPath;
  }
  const content = Array.isArray(result.rawResult?.content) ? result.rawResult.content : [];
  for (const chunk of content) {
    const resourcePath = chunk?._meta?.screenshotPath ?? chunk?.screenshotPath;
    if (typeof resourcePath === 'string' && resourcePath.length > 0) {
      return resourcePath;
    }
  }
  return null;
};

const parseImageToTextPayload = (text: string): Record<string, any> | null => {
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const resolveAppFromList = (
  apps: any[],
  candidate: string
): { appId: string; appName: string } | null => {
  const lowered = candidate.toLowerCase();
  const base = lowered.replace(/\.exe$/i, '');
  const entry = apps.find(app => {
    const name = String(app?.name || '').toLowerCase();
    const appId = String(app?.appId || '').toLowerCase();
    return (
      name.includes(base) ||
      appId.includes(base) ||
      name.includes(lowered) ||
      appId.includes(lowered)
    );
  });
  if (!entry) {
    return null;
  }
  return {
    appId: String(entry.appId || candidate),
    appName: String(entry.name || candidate),
  };
};

DESCRIBE('Desktop view + OCR (Windows)', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    if (process.platform !== 'win32') {
      return;
    }

    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('⚠️ Server not available - start with pnpm run dev');
      return;
    }

    const agent = await harness.createTestAgent({
      id: 'desktop-view-windows-e2e',
      name: 'Desktop View Windows E2E',
      shortDescription: 'Windows desktop view/OCR test agent',
      provider: 'claude',
      toolIds: ['p1_desktop', 'p1_file'],
      systemPrompt: 'You are a test agent for desktop view.',
    });
    agentId = agent.id;
  }, 30000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'captures app view with OCR payload when available',
    async () => {
      if (process.platform !== 'win32') return;
      if (!serverAvailable || !agentId) return;

      let viewResult: any = null;
      let selectedApp = '';
      let lastError = '';
      const describeResult = (result: any): Record<string, unknown> => {
        const rawResult = result?.rawResult ?? {};
        return {
          rawKeys: Object.keys(rawResult),
          metaKeys: Object.keys(rawResult?._meta ?? {}),
          metadataKeys: Object.keys(rawResult?.metadata ?? {}),
          isError: rawResult?.isError,
          isErrorType: typeof rawResult?.isError,
          contentPreview: Array.isArray(rawResult?.content)
            ? rawResult.content
                .slice(0, 1)
                .map((chunk: any) => (chunk?.text ? String(chunk.text).slice(0, 200) : chunk?.type))
            : null,
        };
      };

      for (const candidate of DEFAULT_APP_CANDIDATES) {
        if (!candidate) {
          continue;
        }

        // Try to open the app (best-effort).
        await harness.executeTool('p1_desktop', { action: 'open', appName: candidate }, agentId, {
          sessionId: `open-${candidate}-${Date.now().toString(36)}`,
        });

        await sleep(1500);

        const listResult = await harness.executeTool('p1_desktop', { action: 'list' }, agentId, {
          sessionId: `list-${candidate}-${Date.now().toString(36)}`,
        });

        const appEntry = resolveAppFromList(extractApps(listResult), candidate);
        if (!appEntry) {
          lastError = `App not found in list for ${candidate}`;
          continue;
        }

        await harness.executeTool(
          'p1_desktop',
          { action: 'focus', appId: appEntry.appId, appName: appEntry.appName },
          agentId,
          { sessionId: `focus-${candidate}-${Date.now().toString(36)}` }
        );

        await sleep(800);

        viewResult = await harness.executeTool(
          'p1_desktop',
          {
            action: 'view',
            appId: appEntry.appId,
            appName: appEntry.appName,
            format: 'png',
            includeScriptingInfo: true,
          },
          agentId,
          { sessionId: `view-${candidate}-${Date.now().toString(36)}` }
        );
        selectedApp = appEntry.appName || candidate;

        if (viewResult?.success) {
          const payload = extractViewPayload(viewResult);
          const screenshotPath = extractScreenshotPath(viewResult);
          if (payload || screenshotPath) {
            break;
          }
          const debugSnapshot = describeResult(viewResult);
          viewResult = null;
          selectedApp = '';
          lastError = `View returned no payload for ${candidate}. Debug: ${JSON.stringify(
            debugSnapshot
          )}`;
        } else if (viewResult) {
          lastError = String(viewResult.error || viewResult.response || lastError);
        }
      }

      if (!viewResult || !viewResult.success) {
        throw new Error(
          `Unable to capture view for any candidate app: ${DEFAULT_APP_CANDIDATES.join(
            ', '
          )}. Last error: ${lastError || 'unknown'}`
        );
      }

      const payload = extractViewPayload(viewResult);
      if (!payload) {
        const screenshotPath = extractScreenshotPath(viewResult);
        if (!screenshotPath) {
          const responsePreview = viewResult?.response
            ? String(viewResult.response).slice(0, 500)
            : 'no response';
          throw new Error(
            `View succeeded for ${selectedApp} but no payload/screenshot was returned. Response: ${responsePreview}`
          );
        }
        return;
      }

      const windows = Array.isArray(payload.windows) ? payload.windows : [];
      expect(windows.length).toBeGreaterThan(0);

      const firstWindow = windows[0] || {};
      expect(typeof firstWindow.screenshotPath).toBe('string');
      expect(typeof firstWindow.screenshotUri).toBe('string');

      const screenshotPath = extractScreenshotPath(viewResult) || firstWindow?.screenshotPath;
      if (typeof screenshotPath !== 'string' || screenshotPath.length === 0) {
        throw new Error(`View succeeded for ${selectedApp} but no screenshot path was returned.`);
      }

      const ocrResult = await harness.executeTool(
        'p1_file',
        { action: 'image_to_text', file_path: screenshotPath },
        agentId,
        { sessionId: `image-to-text-${Date.now().toString(36)}` }
      );

      const ocrPayload = parseImageToTextPayload(ocrResult?.response || '');
      const ocrPresent =
        ocrPayload && Array.isArray(ocrPayload.elements) && ocrPayload.elements.length > 0;
      if (!ocrPresent) {
        const message =
          `⚠️ OCR payload missing for ${selectedApp}. ` +
          `Set REQUIRE_DESKTOP_VISION=true to fail this test.`;
        if (REQUIRE_VISION) {
          throw new Error(message);
        } else {
          console.log(message);
        }
      }
    },
    TEST_TIMEOUT_MS
  );
});
