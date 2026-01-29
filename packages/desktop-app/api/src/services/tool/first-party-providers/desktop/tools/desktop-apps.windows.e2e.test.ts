/// <reference types="jest" />
/**
 * Windows E2E test for desktop tool control on common apps (Notepad + Spotify).
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 * Optional:
 *   - REQUIRE_SPOTIFY_E2E=true to fail if Spotify is not found
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/desktop-apps.windows.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 120000;
const REQUIRE_SPOTIFY = process.env.REQUIRE_SPOTIFY_E2E === 'true';
const DESCRIBE = process.platform === 'win32' ? describe : describe.skip;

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
  const content = Array.isArray(result.rawResult?.content) ? result.rawResult.content : [];
  for (const chunk of content) {
    if (chunk?.type === 'text' && typeof chunk.text === 'string') {
      try {
        const parsed = JSON.parse(chunk.text);
        if (parsed && Array.isArray(parsed.windows)) {
          return parsed;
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
  const content = Array.isArray(result.rawResult?.content) ? result.rawResult.content : [];
  for (const chunk of content) {
    const resourcePath = chunk?._meta?.screenshotPath ?? chunk?.screenshotPath;
    if (typeof resourcePath === 'string' && resourcePath.length > 0) {
      return resourcePath;
    }
  }
  return null;
};

const pickWindowId = (payload: any): string | null => {
  const windows = Array.isArray(payload?.windows) ? payload.windows : [];
  const first = windows[0];
  if (first && typeof first.windowId === 'string') {
    return first.windowId;
  }
  if (first && typeof first.windowId === 'number') {
    return String(first.windowId);
  }
  const available = Array.isArray(payload?.availableWindows) ? payload.availableWindows : [];
  const candidate = available[0];
  if (candidate && typeof candidate.id === 'string') {
    return candidate.id;
  }
  return null;
};

DESCRIBE('Desktop tool control (Windows)', () => {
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
      id: 'desktop-apps-windows-e2e',
      name: 'Desktop Apps Windows E2E',
      shortDescription: 'Windows desktop app control test agent',
      provider: 'claude',
      toolIds: ['p1_desktop', 'p1_file'],
      systemPrompt: 'You are a test agent for desktop tools.',
    });
    agentId = agent.id;
  }, 30000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'controls Notepad (open, focus, type)',
    async () => {
      if (process.platform !== 'win32') return;
      if (!serverAvailable || !agentId) return;

      await harness.executeTool('p1_desktop', { action: 'open', appName: 'notepad.exe' }, agentId, {
        sessionId: `open-notepad-${Date.now().toString(36)}`,
      });

      await sleep(1200);

      const listResult = await harness.executeTool('p1_desktop', { action: 'list' }, agentId, {
        sessionId: `list-notepad-${Date.now().toString(36)}`,
      });
      const apps = extractApps(listResult);
      const notepadEntry = apps.find(app => {
        const name = String(app?.name || '').toLowerCase();
        const appId = String(app?.appId || '').toLowerCase();
        return name.includes('notepad') || appId.includes('notepad');
      });
      const notepadAppId = String(notepadEntry?.appId || 'notepad.exe');
      const notepadAppName = String(notepadEntry?.name || 'Notepad');

      await harness.executeTool(
        'p1_desktop',
        { action: 'focus', appId: notepadAppId, appName: notepadAppName },
        agentId,
        { sessionId: `focus-notepad-${Date.now().toString(36)}` }
      );

      await harness.executeTool(
        'p1_desktop',
        {
          action: 'type',
          appId: notepadAppId,
          text: 'Aglit desktop tools E2E test.',
        },
        agentId,
        { sessionId: `type-notepad-${Date.now().toString(36)}` }
      );
    },
    TEST_TIMEOUT_MS
  );

  it(
    'opens Spotify and captures a view (vision optional)',
    async () => {
      if (process.platform !== 'win32') return;
      if (!serverAvailable || !agentId) return;

      await harness.executeTool('p1_desktop', { action: 'open', appName: 'spotify.exe' }, agentId, {
        sessionId: `open-spotify-${Date.now().toString(36)}`,
      });

      await sleep(2000);

      const viewResult = await harness.executeTool(
        'p1_desktop',
        {
          action: 'view',
          appId: 'spotify.exe',
          visionMode: 'sync',
          format: 'png',
          includeScriptingInfo: true,
        },
        agentId,
        { sessionId: `view-spotify-${Date.now().toString(36)}` }
      );

      if (!viewResult.success) {
        const message = `⚠️ Spotify view failed: ${viewResult.error || viewResult.response}`;
        if (REQUIRE_SPOTIFY) {
          throw new Error(message);
        }
        console.log(message);
        return;
      }

      const payload = extractViewPayload(viewResult);
      if (!payload) {
        const screenshotPath = extractScreenshotPath(viewResult);
        if (REQUIRE_SPOTIFY) {
          expect(screenshotPath).toBeTruthy();
        }
        return;
      }
    },
    TEST_TIMEOUT_MS
  );
});
