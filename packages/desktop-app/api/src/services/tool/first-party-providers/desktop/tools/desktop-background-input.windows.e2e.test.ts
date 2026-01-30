/// <reference types="jest" />
/**
 * Windows E2E test for background input (click/type/scroll) with whitelist.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/desktop-background-input.windows.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 120000;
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
  return null;
};

const extractInputMode = (result: { rawResult?: any }): string | null => {
  const meta = result.rawResult?._meta;
  const dataMode = meta?.data?.inputMode;
  if (typeof dataMode === 'string') {
    return dataMode;
  }
  const resultMode = meta?.result?.inputMode;
  if (typeof resultMode === 'string') {
    return resultMode;
  }
  const metadataMode = result.rawResult?.metadata?.inputMode;
  if (typeof metadataMode === 'string') {
    return metadataMode;
  }
  const method = meta?.data?.method ?? meta?.result?.method ?? result.rawResult?.metadata?.method;
  if (method === 'background_process') {
    return 'background';
  }
  if (typeof meta?.inputMode === 'string') {
    return meta.inputMode;
  }
  return null;
};

DESCRIBE('Desktop background input (Windows)', () => {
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
      id: 'desktop-background-input-windows-e2e',
      name: 'Desktop Background Input Windows E2E',
      shortDescription: 'Windows background input whitelist test agent',
      provider: 'claude',
      toolIds: ['p1_desktop', 'p1_file'],
      systemPrompt: 'You are a test agent for desktop background input.',
    });
    agentId = agent.id;
  }, 30000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'performs background click/type/scroll in Notepad',
    async () => {
      if (process.platform !== 'win32') return;
      if (!serverAvailable || !agentId) return;

      await harness.executeTool('p1_desktop', { action: 'open', appName: 'notepad.exe' }, agentId, {
        sessionId: `open-notepad-${Date.now().toString(36)}`,
      });

      await sleep(1500);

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

      const viewResult = await harness.executeTool(
        'p1_desktop',
        {
          action: 'view',
          appId: notepadAppId,
          appName: notepadAppName,
          format: 'png',
          visionMode: 'sync',
        },
        agentId,
        { sessionId: `view-notepad-${Date.now().toString(36)}` }
      );

      expect(viewResult.success).toBe(true);
      const payload = extractViewPayload(viewResult);
      expect(payload).toBeTruthy();
      const window = payload?.windows?.[0];
      expect(window?.bounds).toBeTruthy();

      const bounds = window.bounds;
      const screenX = Math.round(bounds.x + Math.max(10, Math.min(bounds.width - 10, 40)));
      const screenY = Math.round(bounds.y + Math.max(10, Math.min(bounds.height - 10, 40)));

      const clickResult = await harness.executeTool(
        'p1_desktop',
        {
          action: 'click',
          appId: notepadAppId,
          windowId: window.windowId,
          x: screenX,
          y: screenY,
          useScreenCoordinates: true,
        },
        agentId,
        { sessionId: `click-notepad-${Date.now().toString(36)}` }
      );
      expect(clickResult.success).toBe(true);
      expect(extractInputMode(clickResult)).toBe('background');

      const typeResult = await harness.executeTool(
        'p1_desktop',
        { action: 'type', appId: notepadAppId, text: 'background input test' },
        agentId,
        { sessionId: `type-notepad-${Date.now().toString(36)}` }
      );
      expect(typeResult.success).toBe(true);
      expect(extractInputMode(typeResult)).toBe('background');

      const scrollResult = await harness.executeTool(
        'p1_desktop',
        {
          action: 'scroll',
          appId: notepadAppId,
          windowId: window.windowId,
          direction: 'down',
          amount: 200,
          x: screenX,
          y: screenY,
        },
        agentId,
        { sessionId: `scroll-notepad-${Date.now().toString(36)}` }
      );
      expect(scrollResult.success).toBe(true);
      expect(extractInputMode(scrollResult)).toBe('background');
    },
    TEST_TIMEOUT_MS
  );
});
