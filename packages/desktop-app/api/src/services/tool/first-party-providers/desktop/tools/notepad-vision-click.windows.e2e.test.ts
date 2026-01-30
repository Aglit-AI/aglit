/// <reference types="jest" />
/**
 * Windows E2E test: open Notepad, type hello world, use vision OCR to click after "o", type bye.
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/notepad-vision-click.windows.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';
import fs from 'fs';

const TEST_TIMEOUT_MS = 120000;
const shouldRun = process.env.RUN_NOTEPAD_VISION_CLICK_E2E === 'true';
const DESCRIBE = process.platform === 'win32' && shouldRun ? describe : describe.skip;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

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
        // ignore
      }
    }
  }
  return null;
};

type Bounds = { x: number; y: number; width: number; height: number };

const toBounds = (value: any): Bounds | null => {
  if (!value) return null;
  if (
    typeof value.x === 'number' &&
    typeof value.y === 'number' &&
    typeof value.width === 'number' &&
    typeof value.height === 'number'
  ) {
    return value as Bounds;
  }
  if (Array.isArray(value) && value.length >= 4) {
    const [x, y, width, height] = value;
    if ([x, y, width, height].every(v => typeof v === 'number' && Number.isFinite(v))) {
      return { x, y, width, height };
    }
  }
  if (
    typeof value.left === 'number' &&
    typeof value.top === 'number' &&
    typeof value.right === 'number' &&
    typeof value.bottom === 'number'
  ) {
    return {
      x: value.left,
      y: value.top,
      width: value.right - value.left,
      height: value.bottom - value.top,
    };
  }
  return null;
};

const findTextBounds = (node: any, query: string): Bounds | null => {
  const stack: any[] = [node];
  const lowerQuery = query.toLowerCase();
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || typeof current !== 'object') continue;

    const text =
      typeof current.text === 'string'
        ? current.text.toLowerCase()
        : typeof current.t === 'string'
          ? current.t.toLowerCase()
          : null;
    if (text && text.includes(lowerQuery)) {
      const bounds = toBounds(current.bounds) ?? toBounds(current.bbox) ?? toBounds(current.b);
      if (bounds) return bounds;
    }

    for (const value of Object.values(current)) {
      if (Array.isArray(value)) {
        for (const entry of value) {
          stack.push(entry);
        }
      } else if (value && typeof value === 'object') {
        stack.push(value);
      }
    }
  }
  return null;
};

const pickVisionBounds = (
  elements: Array<{ b?: number[]; t?: string }>,
  size?: number[]
): Bounds | null => {
  if (!Array.isArray(elements) || elements.length === 0) {
    return null;
  }
  const height = Array.isArray(size) && size.length > 1 ? size[1] : null;
  const normalized = elements
    .map(el => {
      if (!el?.b || !Array.isArray(el.b) || el.b.length < 4) {
        return null;
      }
      const text = typeof el.t === 'string' ? el.t : '';
      return {
        text,
        lower: text.toLowerCase(),
        bounds: { x: el.b[0], y: el.b[1], width: el.b[2], height: el.b[3] } as Bounds,
      };
    })
    .filter(Boolean) as Array<{ text: string; lower: string; bounds: Bounds }>;

  const preferred =
    normalized.find(entry => entry.lower.includes('hello')) ??
    normalized.find(entry => entry.lower.includes('helo')) ??
    normalized.find(entry => entry.lower.includes('desktop'));
  if (preferred) {
    return preferred.bounds;
  }

  const contentCandidates = normalized.filter(entry => {
    if (height !== null) {
      if (entry.bounds.y < 70 || entry.bounds.y > height - 50) {
        return false;
      }
    }
    return entry.bounds.width > 80;
  });

  if (contentCandidates.length === 0) {
    return null;
  }

  contentCandidates.sort((a, b) => b.bounds.width - a.bounds.width);
  return contentCandidates[0].bounds;
};

DESCRIBE('Notepad vision click (Windows)', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    if (process.platform !== 'win32') {
      return;
    }

    // Ensure OCR language is set so the vision worker emits text elements.
    process.env.AGLIT_VISION_OCR_LANG = process.env.AGLIT_VISION_OCR_LANG || 'en';

    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('⚠️ Server not available - start with pnpm run dev');
      return;
    }

    const agent = await harness.createTestAgent({
      id: 'desktop-notepad-vision-click-e2e',
      name: 'Desktop Notepad Vision Click E2E',
      shortDescription: 'Windows Notepad vision click demo',
      provider: 'claude',
      toolIds: ['p1_desktop', 'p1_file'],
      systemPrompt: 'You are a test agent for desktop vision tools.',
    });
    agentId = agent.id;
  }, 30000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'types hello world, clicks after "o" using vision OCR, then types bye',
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
      const apps = listResult.rawResult?._meta?.apps ?? listResult.rawResult?.apps ?? [];
      const notepadEntry = apps.find(app => {
        const name = String(app?.name || '').toLowerCase();
        const appId = String(app?.appId || '').toLowerCase();
        return name.includes('notepad') || appId.includes('notepad');
      });
      const notepadAppId = String(notepadEntry?.appId || 'notepad.exe');
      const notepadAppName = String(notepadEntry?.name || 'Notepad');

      const windowListResult = await harness.executeTool(
        'p1_desktop',
        { action: 'list', appId: notepadAppId },
        agentId,
        { sessionId: `list-notepad-windows-${Date.now().toString(36)}` }
      );
      const windowMeta = windowListResult.rawResult?._meta ?? {};
      const windowPayload =
        (windowMeta.result as Record<string, any>) ??
        (windowMeta.data as Record<string, any>) ??
        {};
      const windows = Array.isArray(windowPayload.windows)
        ? windowPayload.windows
        : Array.isArray(windowListResult.rawResult?.windows)
          ? windowListResult.rawResult.windows
          : [];
      expect(windows.length).toBeGreaterThan(0);
      const primaryWindow = windows[0] ?? {};
      const notepadWindowId = String(primaryWindow.windowId ?? '');
      const notepadWindowBounds =
        primaryWindow.bounds && typeof primaryWindow.bounds === 'object'
          ? primaryWindow.bounds
          : null;

      await harness.executeTool(
        'p1_desktop',
        {
          action: 'focus',
          appId: notepadAppId,
          appName: notepadAppName,
          windowId: notepadWindowId,
        },
        agentId,
        { sessionId: `focus-notepad-${Date.now().toString(36)}` }
      );

      if (notepadWindowBounds) {
        const clickX = Math.round(
          notepadWindowBounds.x + Math.max(40, notepadWindowBounds.width * 0.25)
        );
        const clickY = Math.round(
          notepadWindowBounds.y + Math.max(120, notepadWindowBounds.height * 0.25)
        );
        await harness.executeTool(
          'p1_desktop',
          {
            action: 'click',
            appId: notepadAppId,
            windowId: notepadWindowId,
            x: clickX,
            y: clickY,
            useScreenCoordinates: true,
          },
          agentId,
          { sessionId: `click-notepad-${Date.now().toString(36)}` }
        );
      }

      await harness.executeTool(
        'p1_desktop',
        { action: 'type', appId: notepadAppId, windowId: notepadWindowId, text: 'hello world' },
        agentId,
        { sessionId: `type-hello-${Date.now().toString(36)}` }
      );

      await sleep(800);

      let viewResult: any = null;
      let win: any = null;
      let bounds: Bounds | null = null;
      let debugIndexData: any | null = null;

      for (let attempt = 0; attempt < 3 && !bounds; attempt += 1) {
        viewResult = await harness.executeTool(
          'p1_desktop',
          {
            action: 'view',
            appId: notepadAppId,
            appName: notepadAppName,
            windowId: notepadWindowId,
            format: 'png',
            visionMode: 'sync',
            downscaleWidth: null,
            skipFocus: false,
          },
          agentId,
          { sessionId: `view-notepad-${Date.now().toString(36)}-${attempt}` }
        );

        const payload = extractViewPayload(viewResult);
        expect(payload).toBeTruthy();
        win = payload?.windows?.[0];
        const inlineVision = Array.isArray(win?.vision?.e) ? win.vision.e : null;
        if (inlineVision) {
          bounds = pickVisionBounds(inlineVision, win?.vision?.s);
        }

        if (!bounds && win?.vision?.indexPath) {
          const indexPath = win.vision.indexPath;
          if (fs.existsSync(indexPath)) {
            debugIndexData = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
            bounds = findTextBounds(debugIndexData, 'hello');
          }
        }

        if (!bounds) {
          await sleep(600);
        }
      }

      if (!bounds) {
        const sampleTexts: string[] = [];
        const stack: any[] = debugIndexData ? [debugIndexData] : [];
        const visionElements = Array.isArray(win?.vision?.e) ? win.vision.e : [];
        const visionTextCount = visionElements.filter(
          (el: any) => typeof el?.t === 'string'
        ).length;
        const visionTotal = visionElements.length;
        let indexElementCount = 0;
        let indexTextCount = 0;
        if (debugIndexData && Array.isArray(debugIndexData.e)) {
          indexElementCount = debugIndexData.e.length;
          indexTextCount = debugIndexData.e.filter((el: any) => typeof el?.t === 'string').length;
        } else if (debugIndexData && Array.isArray(debugIndexData.elements)) {
          indexElementCount = debugIndexData.elements.length;
          indexTextCount = debugIndexData.elements.filter(
            (el: any) => typeof el?.text === 'string'
          ).length;
        }
        while (stack.length > 0 && sampleTexts.length < 20) {
          const current = stack.pop();
          if (!current || typeof current !== 'object') continue;
          const text =
            typeof current.text === 'string'
              ? current.text
              : typeof current.t === 'string'
                ? current.t
                : null;
          if (text && text.trim().length > 0) {
            sampleTexts.push(text.slice(0, 80));
          }
          for (const value of Object.values(current)) {
            if (Array.isArray(value)) {
              for (const entry of value) stack.push(entry);
            } else if (value && typeof value === 'object') {
              stack.push(value);
            }
          }
        }
        console.log('⚠️ OCR text sample:', sampleTexts);
        console.log('⚠️ Vision element counts:', {
          visionTotal,
          visionTextCount,
          indexElementCount,
          indexTextCount,
        });
      }
      expect(bounds).toBeTruthy();

      const clickX = Math.round(win.bounds.x + (bounds?.x ?? 0) + (bounds?.width ?? 0) - 4);
      const clickY = Math.round(win.bounds.y + (bounds?.y ?? 0) + (bounds?.height ?? 0) / 2);

      const clickResult = await harness.executeTool(
        'p1_desktop',
        {
          action: 'click',
          appId: notepadAppId,
          windowId: win.windowId,
          x: clickX,
          y: clickY,
          useScreenCoordinates: true,
        },
        agentId,
        { sessionId: `click-after-hello-${Date.now().toString(36)}` }
      );
      expect(clickResult.success).toBe(true);

      const typeResult = await harness.executeTool(
        'p1_desktop',
        { action: 'type', appId: notepadAppId, text: 'bye' },
        agentId,
        { sessionId: `type-bye-${Date.now().toString(36)}` }
      );
      expect(typeResult.success).toBe(true);
    },
    TEST_TIMEOUT_MS
  );
});
