import { type ToolExecutionRecord, createToolPresentation } from '@aglit-ai/types';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

import { resolveDesktopDistDir } from '../../utils/dist-path-resolver';
import { getNonImagePreviewLines } from '../tool/first-party-providers/terminal/terminal-proof-image-service';

const normalizeText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
export type ToolPreviewCaptureInput = {
  execution: ToolExecutionRecord;
  phase: 'request' | 'response';
  approvalRequest?: string;
  sourceImage?: string;
};
const approvalAttentionFlag = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="56" viewBox="0 0 40 56">' +
    '<path d="M8 5v47" fill="none" stroke="#92400e" stroke-linecap="round" stroke-width="4"/>' +
    '<path d="M10 7h27l-8 13 8 13H10z" fill="#f59e0b" stroke="#92400e" stroke-linejoin="round" stroke-width="2"/>' +
    '</svg>'
);

let captureBrowser: Promise<import('playwright').Browser> | null = null;
let captureIdleTimer: ReturnType<typeof setTimeout> | null = null;

// Cold Chromium startup, page load, and screenshot capture on a managed VM can
// exceed the Chrome launch and page-load budgets while other tools are busy.
// Wait for the real preview instead of sending a text-only approval.
export const APPROVAL_NOTIFICATION_CAPTURE_WAIT_MS = 60_000;

export async function captureApprovalNotificationWithDeadline<T>(
  capture: () => Promise<T | null>,
  timeoutMs = APPROVAL_NOTIFICATION_CAPTURE_WAIT_MS
): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve()
        .then(capture)
        .catch(() => null),
      new Promise<null>(resolve => {
        timer = setTimeout(() => {
          console.warn(`[tool-preview-capture] Timed out after ${timeoutMs}ms`);
          resolve(null);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function closeApprovalNotificationCaptureBrowser(): Promise<void> {
  if (captureIdleTimer) clearTimeout(captureIdleTimer);
  captureIdleTimer = null;
  const pendingBrowser = captureBrowser;
  captureBrowser = null;
  if (pendingBrowser) await pendingBrowser.then(browser => browser.close()).catch(() => {});
}

const acquireCaptureBrowser = async (attempt = 0): Promise<import('playwright').Browser> => {
  if (captureIdleTimer) clearTimeout(captureIdleTimer);
  captureIdleTimer = null;
  if (!captureBrowser) {
    captureBrowser = import('playwright')
      .then(async ({ chromium }) => {
        // Managed VMs can omit Playwright's browser cache while retaining system Chrome.
        // Skip the guaranteed failing bundled launch instead of spending the capture budget on it.
        const bundledChromium = chromium.executablePath();
        if (fs.existsSync(bundledChromium)) {
          try {
            return await chromium.launch({ headless: true, timeout: 20_000 });
          } catch (error) {
            console.warn(
              '[tool-preview-capture] Bundled Chromium launch failed; trying Chrome:',
              error instanceof Error ? error.message : error
            );
          }
        }
        return chromium.launch({ channel: 'chrome', headless: true, timeout: 20_000 });
      })
      .catch(error => {
        captureBrowser = null;
        throw error;
      });
  }
  const browser = await captureBrowser;
  if (!browser.isConnected()) {
    captureBrowser = null;
    if (attempt >= 1) throw new Error('Approval capture browser disconnected');
    return acquireCaptureBrowser(attempt + 1);
  }
  return browser;
};

const releaseCaptureBrowser = (): void => {
  if (captureIdleTimer) clearTimeout(captureIdleTimer);
  captureIdleTimer = setTimeout(() => {
    void closeApprovalNotificationCaptureBrowser();
  }, 15_000);
  captureIdleTimer.unref?.();
};

/** The caller owns the returned page's isolated context and must close it. */
export async function createToolPreviewCapturePage(
  browser: import('playwright').Browser,
  input: ToolPreviewCaptureInput
): Promise<import('playwright').Page> {
  let context: import('playwright').BrowserContext | null = null;
  try {
    const dist = resolveDesktopDistDir(['preview-capture.html']);
    if (!fs.existsSync(path.join(dist, 'preview-capture.html')))
      throw new Error('Built preview-capture.html is missing');
    context = await browser.newContext({
      viewport: { width: 390, height: 900 },
      deviceScaleFactor: 2,
      serviceWorkers: 'block',
    });
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      const relativePath = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      const candidate = path.resolve(dist, relativePath);
      // No runtime API, external websites, filesystem escape, or arbitrary file reads.
      if (
        url.origin !== new URL('https://preview.aglit.invalid/').origin ||
        !candidate.startsWith(path.resolve(dist) + path.sep) ||
        !(relativePath === 'preview-capture.html' || relativePath.startsWith('assets/'))
      ) {
        await route.abort();
        return;
      }
      try {
        const contentType: Record<string, string> = {
          '.html': 'text/html',
          '.js': 'text/javascript',
          '.css': 'text/css',
          '.woff2': 'font/woff2',
          '.woff': 'font/woff',
          '.png': 'image/png',
          '.svg': 'image/svg+xml',
        };
        await route.fulfill({
          body: await fs.promises.readFile(candidate),
          contentType: contentType[path.extname(candidate)] || 'application/octet-stream',
        });
      } catch {
        await route.abort();
      }
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('https://preview.aglit.invalid/preview-capture.html', {
      waitUntil: 'load',
      timeout: 10_000,
    });
    await page.waitForFunction(
      () => typeof (window as any).__aglitRenderToolPreview === 'function',
      undefined,
      { timeout: 6000 }
    );
    await page.evaluate(value => (window as any).__aglitRenderToolPreview(value), input);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(Array.from(document.images).map(image => image.decode().catch(() => {})));
    });
    if (errors.length) throw new Error(errors.join('; '));
    const preview = page.locator('#tool-preview-capture');
    if (!(await preview.innerText()).trim() && !(await preview.locator('img').count()))
      throw new Error('Empty tool preview');
    if (input.phase === 'response' && !input.sourceImage) {
      const result = input.execution.result;
      const resultText =
        result && typeof result === 'object' && !Array.isArray(result)
          ? ((result as Record<string, unknown>).content ??
            (result as Record<string, unknown>).output)
          : null;
      const auditedBody =
        (await preview.getAttribute('data-audited-response'))?.trim() ||
        (typeof resultText === 'string'
          ? resultText.replace(/\u001b\[[0-?]*[ -/]*[@-~]/gu, '').trim()
          : '');
      const visibleBody = (await preview.innerText()).replace(/\s+/gu, ' ').trim();
      if (
        !auditedBody ||
        !visibleBody.includes(auditedBody.replace(/\s+/gu, ' ').trim().slice(0, 48))
      ) {
        throw new Error('Audited result is not visible in the tool preview');
      }
    }
    return page;
  } catch (error) {
    await context?.close().catch(() => {});
    throw error;
  }
}

/** Render the actual timeline component and production CSS; never reimplement tool markup. */
export async function captureToolPreviewImage(
  input: ToolPreviewCaptureInput,
  outputPath: string,
  notificationImagePath?: string
): Promise<boolean> {
  let browser: import('playwright').Browser | null = null;
  let page: import('playwright').Page | null = null;
  try {
    browser = await acquireCaptureBrowser();
    page = await createToolPreviewCapturePage(browser, input);
    await fs.promises.mkdir(path.dirname(outputPath), { recursive: true });
    await page
      .locator('#tool-preview-capture')
      .screenshot({ path: outputPath, animations: 'disabled', timeout: 8000 });
    if (notificationImagePath) {
      try {
        let flagTop = 14;
        // Keep the same rendered preview and colors in the notification. iOS
        // presents a square thumbnail, so pad the component screenshot without
        // inverting its colors or inventing another tool preview design.
        if (input.sourceImage) {
          const visualProof = await page
            .locator('#tool-preview-capture > img')
            .screenshot({ animations: 'disabled', timeout: 8000 });
          await sharp(visualProof)
            .trim({ background: '#ffffff', threshold: 12 })
            .resize(780, 780, { fit: 'cover', position: 'attention' })
            .png()
            .toFile(notificationImagePath);
        } else {
          const textPreview = await sharp(outputPath)
            .flatten({ background: '#fbfbfc' })
            .resize(740, 740, { fit: 'inside', withoutEnlargement: true })
            .png()
            .toBuffer();
          const { width = 740, height = 740 } = await sharp(textPreview).metadata();
          flagTop = Math.max(14, Math.floor((780 - height) / 2) + 8);
          await sharp({
            create: { width: 780, height: 780, channels: 3, background: '#fbfbfc' },
          })
            .composite([
              {
                input: textPreview,
                left: Math.floor((780 - width) / 2),
                top: Math.floor((780 - height) / 2),
              },
            ])
            .png()
            .toFile(notificationImagePath);
        }
        // A flag on the left draws attention to approvals without repeating the
        // request or modifying the tool preview captured for the session.
        if (input.approvalRequest != null) {
          const flagged = await sharp(notificationImagePath)
            .composite([{ input: approvalAttentionFlag, left: 0, top: flagTop }])
            .png()
            .toBuffer();
          await fs.promises.writeFile(notificationImagePath, flagged);
        }
      } catch (error) {
        console.warn(
          '[tool-preview-capture] Notification crop failed:',
          error instanceof Error ? error.message : error
        );
      }
    }
    return true;
  } catch (error) {
    console.warn('[tool-preview-capture] Failed:', error instanceof Error ? error.message : error);
    return false;
  } finally {
    await page
      ?.context()
      .close()
      .catch(() => {});
    if (browser?.isConnected()) releaseCaptureBrowser();
  }
}

export async function captureFileTextProofImage(input: {
  sourcePath: string;
  outputPath: string;
  displayPath: string;
}): Promise<boolean> {
  const content = (await getNonImagePreviewLines(input.sourcePath)).join('\n');
  if (!content) return false;
  return captureToolPreviewImage(
    {
      phase: 'response',
      execution: {
        id: 'file-proof',
        toolName: 'p1_file',
        isError: false,
        timestamp: new Date(),
        filePath: input.sourcePath,
        presentation: createToolPresentation({
          toolName: 'p1_file',
          displayName: 'File',
          actionLabel: 'Read file',
        }),
        arguments: { action: 'view', path: input.displayPath },
        result: { filePath: input.displayPath, content },
        metadata: {
          displayName: 'File',
          actionLabel: 'Read file',
          result: { filePath: input.displayPath, content },
        },
      } as ToolExecutionRecord,
    },
    input.outputPath
  );
}

const loadOptionalSourceImage = async (sourcePath: string | null): Promise<string | undefined> => {
  if (!sourcePath) return undefined;
  try {
    const image = await sharp(sourcePath)
      .resize(780, 512, { fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer();
    return `data:image/png;base64,${image.toString('base64')}`;
  } catch (error) {
    // A frame can be observed before its writer has finished. The tool preview itself
    // remains useful and must still become the notification image.
    console.warn(
      '[tool-preview-capture] Optional source frame unavailable; rendering tool preview:',
      error instanceof Error ? error.message : error
    );
    return undefined;
  }
};

const resolveScopedAssetPath = (input: {
  imageAssetUri?: string | null;
  agentId: string;
  sessionId: string;
  sessionPath: string;
}): string | null => {
  const uri = normalizeText(input.imageAssetUri);
  const match = uri.match(/^\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/);
  if (!match) return null;
  try {
    const scope = decodeURIComponent(match[1]);
    const sessionId = decodeURIComponent(match[2]);
    const segments = match[3].split('/').map(segment => decodeURIComponent(segment));
    if (
      scope !== input.agentId ||
      sessionId !== input.sessionId ||
      segments.some(segment => !segment || segment === '.' || segment === '..')
    ) {
      return null;
    }
    const root = path.resolve(input.sessionPath);
    const candidate = path.resolve(root, ...segments);
    return candidate.startsWith(`${root}${path.sep}`) && fs.existsSync(candidate)
      ? candidate
      : null;
  } catch {
    return null;
  }
};

export async function createApprovalNotificationPreview(input: {
  agentId: string;
  sessionId: string;
  sessionPath: string;
  toolExecutionId: string;
  execution: ToolExecutionRecord;
  approvalRequest: string;
  sourceImageAssetUri?: string | null;
  sensitiveText?: boolean;
}): Promise<string | null> {
  try {
    const sourcePath = input.sensitiveText
      ? null
      : resolveScopedAssetPath({
          imageAssetUri: input.sourceImageAssetUri,
          agentId: input.agentId,
          sessionId: input.sessionId,
          sessionPath: input.sessionPath,
        });
    const sourceImage = await loadOptionalSourceImage(sourcePath);
    // Redact the complete execution before it crosses into a browser, including nested metadata.
    const execution = input.sensitiveText
      ? ({
          id: input.toolExecutionId,
          toolName: input.execution.toolName,
          result: null,
          isError: false,
          timestamp: input.execution.timestamp,
          filePath: '',
          presentation: createToolPresentation({
            toolName: input.execution.toolName,
            displayName: 'Sensitive action',
            actionLabel: 'Approval required',
          }),
          arguments: { x_aglit_ai_tool_reason: 'Sensitive request details redacted' },
          metadata: {
            displayName: 'Sensitive action',
            actionLabel: 'Approval required',
            toolReason: 'Sensitive request details redacted',
          },
        } as ToolExecutionRecord)
      : input.execution;
    const name = `approval-${input.toolExecutionId.replace(/[^a-zA-Z0-9_-]/g, '-')}.png`;
    const notificationName = name.replace(/\.png$/, '-notification.png');
    const notificationPath = path.join(
      input.sessionPath,
      'approval-notifications',
      notificationName
    );
    const ok = await captureToolPreviewImage(
      {
        execution,
        phase: 'request',
        approvalRequest: input.sensitiveText ? 'Approval required' : input.approvalRequest,
        sourceImage,
      },
      path.join(input.sessionPath, 'approval-notifications', name),
      notificationPath
    );
    return ok
      ? `/session-assets/${encodeURIComponent(input.agentId)}/${encodeURIComponent(input.sessionId)}/approval-notifications/${encodeURIComponent(fs.existsSync(notificationPath) ? notificationName : name)}`
      : null;
  } catch (error) {
    console.warn(
      '[tool-preview-capture] Approval failed:',
      error instanceof Error ? error.message : error
    );
    return null;
  }
}

export type TodoNotificationPreviewInput = {
  agentId: string;
  sessionId: string;
  sessionPath: string;
  todoId: string;
  todoContent: string;
  completionSummary: string;
  sourceImageAssetUri?: string | null;
};

export async function createTodoNotificationPreview(
  input: TodoNotificationPreviewInput
): Promise<string | null> {
  try {
    const sourcePath = resolveScopedAssetPath({
      imageAssetUri: input.sourceImageAssetUri,
      agentId: input.agentId,
      sessionId: input.sessionId,
      sessionPath: input.sessionPath,
    });
    const sourceImage = await loadOptionalSourceImage(sourcePath);
    const name = `todo-${input.todoId.replace(/[^a-zA-Z0-9_-]/g, '-')}.png`;
    const outputPath = path.join(input.sessionPath, 'todo-notifications', name);
    const notificationName = name.replace(/\.png$/, '-notification.png');
    const notificationPath = path.join(input.sessionPath, 'todo-notifications', notificationName);
    const execution = {
      id: input.todoId,
      toolName: 'p1_todo',
      isError: false,
      timestamp: new Date(),
      filePath: '',
      presentation: createToolPresentation({
        toolName: 'p1_todo',
        displayName: 'Todo completed',
        actionLabel: input.todoContent,
      }),
      arguments: { action: 'mark_done', todoId: input.todoId },
      result: { todo: input.todoContent, completionSummary: input.completionSummary },
      metadata: {
        displayName: 'Todo completed',
        actionLabel: input.todoContent,
        result: { completionSummary: input.completionSummary },
      },
    } as ToolExecutionRecord;
    const captured = await captureToolPreviewImage(
      { execution, phase: 'response', sourceImage },
      outputPath,
      notificationPath
    );
    return captured
      ? `/session-assets/${encodeURIComponent(input.agentId)}/${encodeURIComponent(input.sessionId)}/todo-notifications/${encodeURIComponent(fs.existsSync(notificationPath) ? notificationName : name)}`
      : null;
  } catch (error) {
    console.warn(
      '[tool-preview-capture] Todo failed:',
      error instanceof Error ? error.message : error
    );
    return null;
  }
}

/** A capture can finish writing its PNG while Chromium teardown is still pending. */
export async function captureTodoNotificationPreviewWithDeadline(
  input: TodoNotificationPreviewInput,
  timeoutMs = APPROVAL_NOTIFICATION_CAPTURE_WAIT_MS,
  capture: (
    value: TodoNotificationPreviewInput
  ) => Promise<string | null> = createTodoNotificationPreview
): Promise<string | null> {
  const startedAt = Date.now();
  const result = await captureApprovalNotificationWithDeadline(() => capture(input), timeoutMs);
  if (result) return result;

  const name = `todo-${input.todoId.replace(/[^a-zA-Z0-9_-]/g, '-')}-notification.png`;
  const outputPath = path.join(input.sessionPath, 'todo-notifications', name);
  const deadline = Date.now() + 5_000;
  do {
    try {
      const stat = await fs.promises.stat(outputPath);
      if (stat.mtimeMs >= startedAt - 1_000 && stat.size > 0) {
        // A concurrent screenshot write may have created the path without
        // finishing the PNG. Decode it completely before returning its URL.
        await sharp(outputPath).raw().toBuffer();
        console.info('[tool-preview-capture] Recovered completed todo preview after deadline');
        return `/session-assets/${encodeURIComponent(input.agentId)}/${encodeURIComponent(input.sessionId)}/todo-notifications/${encodeURIComponent(name)}`;
      }
    } catch {
      // The capture may still be finishing; poll for a bounded interval.
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  return null;
}
