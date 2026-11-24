import { type ToolExecutionRecord, createToolPresentation } from '@aglit-ai/types';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { BrowserWindow } from 'electron';

import { resolveDesktopDistDir } from '../../utils/dist-path-resolver';
import { getNonImagePreviewLines } from '../tool/first-party-providers/terminal/terminal-proof-image-service';

const normalizeText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
export function isAuditedToolPreviewBodyVisible(auditedBody: string, visibleBody: string): boolean {
  const normalize = (value: string) =>
    value
      .replace(/\u001b\[[0-?]*[ -/]*[@-~]/gu, '')
      .replace(/\s+/gu, ' ')
      .trim();
  const expected = normalize(auditedBody).slice(0, 48);
  return expected.length > 0 && normalize(visibleBody).includes(expected);
}

export type ToolPreviewCaptureInput = {
  execution: ToolExecutionRecord;
  phase: 'request' | 'response';
  approvalRequest?: string;
  sourceImage?: string;
};

const activeCaptureWindows = new Set<BrowserWindow>();

// Component page load and screenshot capture on a managed VM can
// exceed a short page-load budget while other tools are busy.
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
  for (const window of activeCaptureWindows) if (!window.isDestroyed()) window.destroy();
  activeCaptureWindows.clear();
}

/** Render only the installed shared component. No external browser, runtime API,
 * network request, user profile or arbitrary local HTML is permitted. */
let previewQueue: Promise<void> = Promise.resolve();
let pendingPreviewCaptures = 0;
const MAX_PENDING_PREVIEW_CAPTURES = 8;
async function captureToolPreviewBuffer(input: ToolPreviewCaptureInput): Promise<Buffer> {
  // Captures are serialized. One todo completion needs two (its proof and its
  // notification) while other chats queue approval and terminal previews, so a
  // cap of two rejected ordinary contention. Bound the backlog instead; each
  // capture keeps its own 25s render deadline.
  if (pendingPreviewCaptures >= MAX_PENDING_PREVIEW_CAPTURES) {
    throw new Error(`Notification preview queue is full (${pendingPreviewCaptures} waiting).`);
  }
  pendingPreviewCaptures++;
  const operation = previewQueue.then(() => renderToolPreviewBuffer(input));
  previewQueue = operation.then(() => {}, () => {});
  try { return await operation; } finally { pendingPreviewCaptures--; }
}

async function renderToolPreviewBuffer(input: ToolPreviewCaptureInput): Promise<Buffer> {
  const electron = await import('electron');
  if (typeof electron.BrowserWindow !== 'function' || !electron.app?.isReady()) {
    throw new Error('Notification preview requires the running Electron desktop bridge.');
  }
  const candidate = resolveDesktopDistDir(['preview-capture.html']);
  const dist = fs.existsSync(path.join(candidate, 'preview-capture.html')) ? fs.realpathSync(candidate) : null;
  // A source Dev runtime serves this same shared component through its owned
  // Vite server rather than materializing dist. Keep the isolated preview origin
  // and proxy only static modules; no runtime API, cookies or external network.
  let devOrigin: string | null = null;
  let devBasePath = '/';
  if (!dist && process.env.NODE_ENV !== 'production' && process.env.VITE_DEV_SERVER_URL) {
    const url = new URL(process.env.VITE_DEV_SERVER_URL);
    if (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
        url.port && !url.username && !url.password && !url.search && !url.hash &&
        ['/', '/remote-access/'].includes(url.pathname)) {
      devOrigin = url.origin;
      devBasePath = url.pathname;
    }
  }
  if (!dist && !devOrigin) throw new Error('Built preview-capture.html is missing');
  // Electron never destroys a session, and each partition keeps its own network
  // context (and config-watcher thread) for the life of the process. Captures are
  // serialized by previewQueue and fully reset in `finally`, so reuse one in-memory
  // partition instead of leaking one per approval.
  const partition = 'tool-preview-capture';
  const isolated = electron.session.fromPartition(partition, { cache: false });
  const origin = 'https://preview.aglit.invalid';
  const previewUrl = origin + devBasePath + 'preview-capture.html';
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !details.url.startsWith(origin + '/') }));
  await isolated.protocol.handle('https', async request => {
    const url = new URL(request.url);
    const pathname = decodeURIComponent(url.pathname);
    if (devOrigin && !pathname.startsWith(devBasePath)) return new Response(null, { status: 403 });
    const relative = (devOrigin ? pathname.slice(devBasePath.length) : pathname).replace(/^\/+/, '');
    const staticDevModule = devOrigin && (relative.startsWith('@vite/') || relative.startsWith('@id/') || relative === '@react-refresh' ||
      /\.(?:[cm]?[jt]sx?|css|json|woff2?|png|svg)$/.test(relative)) && !relative.split('/').includes('..');
    if (url.origin !== origin || !(relative === 'preview-capture.html' || relative.startsWith('assets/') || staticDevModule)) return new Response(null, { status: 403 });
    try {
      if (devOrigin) {
        const response = await fetch(new URL(url.pathname + url.search, devOrigin), {
          redirect: 'error', signal: AbortSignal.timeout(10000), headers: { accept: '*/*' },
        });
        return new Response(await response.arrayBuffer(), { status: response.status,
          headers: { 'content-type': response.headers.get('content-type') || 'application/octet-stream' } });
      }
      if (!dist) return new Response(null, { status: 404 });
      const file = fs.realpathSync(path.resolve(dist, relative));
      if (!file.startsWith(dist + path.sep)) return new Response(null, { status: 403 });
      const types: Record<string,string> = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.woff2':'font/woff2', '.woff':'font/woff', '.png':'image/png', '.svg':'image/svg+xml' };
      return new Response(new Uint8Array(await fs.promises.readFile(file)), { headers: { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' } });
    } catch { return new Response(null, { status: 404 }); }
  });
  let window: BrowserWindow | null = null;
  let deadline: NodeJS.Timeout | undefined;
  let captureStage = 'load preview';
  let rejectCapture: (error: Error) => void = () => {};
  const expired = new Promise<never>((_resolve, reject) => { rejectCapture = reject; });
  const waitForCapture = <T,>(operation: Promise<T>, stage: string): Promise<T> => {
    captureStage = stage;
    return Promise.race([operation, expired]);
  };
  try {
  window = new electron.BrowserWindow({ width: 390, height: 900, show: false, useContentSize: true,
    webPreferences: { partition, nodeIntegration: false,
      contextIsolation: true, sandbox: true, backgroundThrottling: false, webSecurity: true } });
  activeCaptureWindows.add(window);
  // Only static, code-owned modules run before the proof payload is supplied.
  // Keep initialization failures observable without logging that payload.
  const bootErrors: string[] = [];
  const onBootConsole = (_event: unknown, level: number, message: string) => {
    if (level >= 2 && bootErrors.length < 3) bootErrors.push(message.slice(0, 500));
  };
  window.webContents.on('console-message', onBootConsole);
  deadline = setTimeout(() => {
    rejectCapture(new Error(`Preview capture timed out during ${captureStage}`));
    if (window && !window.isDestroyed()) window.destroy();
  }, 25_000);
  deadline.unref();
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (url !== previewUrl) event.preventDefault(); });
    await waitForCapture(window.loadURL(previewUrl), 'load preview');
    const ready = await waitForCapture(window.webContents.executeJavaScript(`(async () => {
      const deadline = Date.now() + 15000;
      while (typeof window.__aglitRenderToolPreview !== 'function' && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      return typeof window.__aglitRenderToolPreview === 'function';
    })()`), 'initialize renderer');
    window.webContents.removeListener('console-message', onBootConsole);
    if (!ready) throw new Error(`Shared preview renderer unavailable: ${bootErrors.join('; ') || 'module initialization timed out'}`);
    // Electron needs a loaded render frame before device emulation is enabled.
    const { x, y } = window.getBounds();
    window.webContents.enableDeviceEmulation({ screenPosition: 'desktop', viewPosition: { x, y }, screenSize: {width:390,height:900},
      viewSize: {width:390,height:900}, deviceScaleFactor: 2, scale: 1 });
    const inspected = await waitForCapture(window.webContents.executeJavaScript(`(async () => {
      if (typeof window.__aglitRenderToolPreview !== 'function') throw new Error('Shared preview renderer unavailable');
      await window.__aglitRenderToolPreview(${JSON.stringify(input)});
      await document.fonts.ready;
      await Promise.all(Array.from(document.images).map(image => image.decode().catch(() => {})));
      const preview = document.querySelector('#tool-preview-capture');
      if (!preview) throw new Error('Shared preview missing');
      const rect = preview.getBoundingClientRect();
      return { text: preview.innerText, images: preview.querySelectorAll('img').length,
        auditedBody: preview.getAttribute('data-audited-response'),
        rect: {x:Math.floor(rect.x), y:Math.floor(rect.y), width:Math.ceil(rect.width), height:Math.ceil(rect.height)} };
    })()`), 'render audited result');
    if (!inspected.text?.trim() && !inspected.images) throw new Error('Empty tool preview');
    if (input.phase === 'response' && !input.sourceImage) {
      const result = input.execution.result;
      const resultText = result && typeof result === 'object' && !Array.isArray(result)
        ? ((result as Record<string,unknown>).content ?? (result as Record<string,unknown>).output) : null;
      const auditedBody = inspected.auditedBody?.trim() || (typeof resultText === 'string' ? resultText.trim() : '');
      if (!isAuditedToolPreviewBodyVisible(auditedBody, inspected.text)) throw new Error('Audited result is not visible in the tool preview');
    }
    const rect = inspected.rect;
    if (![rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger) || rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.width > 390 || rect.height <= 0 || rect.height > 6000) throw new Error('Invalid preview capture bounds');
    const height = Math.max(900, rect.y + rect.height);
    window.setContentSize(390, height);
    window.webContents.enableDeviceEmulation({ screenPosition:'desktop', viewPosition: { x, y },screenSize:{width:390,height},
      viewSize:{width:390,height},deviceScaleFactor:2,scale:1 });
    await waitForCapture(window.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))'), 'paint preview');
    const image = await waitForCapture(window.webContents.capturePage(rect, { stayHidden: true }), 'capture preview');
    if (image.isEmpty()) throw new Error('Preview capture returned no image');
    return image.toPNG();
  } finally {
    if (deadline) clearTimeout(deadline);
    if (window) { activeCaptureWindows.delete(window); if (!window.isDestroyed()) window.destroy(); }
    isolated.protocol.unhandle('https');
    isolated.webRequest.onBeforeRequest(null);
    // Chromium teardown must not hold the serialized capture queue indefinitely.
    void isolated.clearStorageData().catch(() => {});
  }
}

/** Render the actual timeline component and production CSS; never reimplement tool markup. */
export async function captureToolPreviewImage(
  input: ToolPreviewCaptureInput,
  outputPath: string,
  notificationImagePath?: string
): Promise<boolean> {
  return (await captureToolPreviewImageWithReason(input, outputPath, notificationImagePath)) === null;
}

/** Same capture; returns null on success, otherwise the failure reason (never payload text). */
export async function captureToolPreviewImageWithReason(
  input: ToolPreviewCaptureInput,
  outputPath: string,
  notificationImagePath?: string
): Promise<string | null> {
  try {
    const preview = await captureToolPreviewBuffer(input);
    await fs.promises.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.promises.writeFile(outputPath, preview);
    if (notificationImagePath) {
      try {
        // Preserve the captured component's aspect ratio. A square canvas adds
        // empty borders and shrinks the readable content in expanded notifications.
        await sharp(outputPath)
          .flatten({ background: '#fbfbfc' })
          .resize(780, 780, { fit: 'inside', withoutEnlargement: true })
          .png()
          .toFile(notificationImagePath);
      } catch (error) {
        console.warn(
          '[tool-preview-capture] Notification crop failed:',
          error instanceof Error ? error.message : error
        );
      }
    }
    return null;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    // Desktop logs keep error level only; as a warning every failure was invisible.
    console.error('[tool-preview-capture] Failed:', reason);
    return reason;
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
  employeeId: string;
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
      scope !== input.employeeId ||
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
  employeeId: string;
  sessionId: string;
  sessionPath: string;
  toolExecutionId: string;
  execution: ToolExecutionRecord;
  approvalRequest: string;
  riskScore?: number;
  sourceImageAssetUri?: string | null;
  sensitiveText?: boolean;
}): Promise<string | null> {
  const approvalDirectory = path.join(input.sessionPath, 'approval-notifications');
  const baseName = `approval-${input.toolExecutionId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  const question = input.sensitiveText ? 'Approval required' : input.approvalRequest;
  try {
    await fs.promises.mkdir(approvalDirectory, { recursive: true });
    await fs.promises.writeFile(path.join(approvalDirectory, `${baseName}.json`), `${JSON.stringify({
      tool: input.execution.toolName,
      summary: input.sensitiveText ? 'Sensitive request details redacted' :
        normalizeText(input.execution.metadata?.toolReason) || input.execution.presentation.displayName,
      risk: input.riskScore ?? null,
      question,
    }, null, 2)}\n`, { mode: 0o600 });
  } catch (error) {
    console.warn('[tool-preview-capture] Could not persist approval text:', error instanceof Error ? error.name : 'Error');
  }
  try {
    const sourcePath = input.sensitiveText
      ? null
      : resolveScopedAssetPath({
          imageAssetUri: input.sourceImageAssetUri,
          employeeId: input.employeeId,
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
    const name = `${baseName}.png`;
    const notificationName = `${baseName}-notification.png`;
    const notificationPath = path.join(approvalDirectory, notificationName);
    const ok = await captureToolPreviewImage(
      {
        execution,
        phase: 'request',
        approvalRequest: question,
        sourceImage,
      },
      path.join(approvalDirectory, name),
      notificationPath
    );
    return ok
      ? `/session-assets/${encodeURIComponent(input.employeeId)}/${encodeURIComponent(input.sessionId)}/approval-notifications/${encodeURIComponent(fs.existsSync(notificationPath) ? notificationName : name)}`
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
  employeeId: string;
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
      employeeId: input.employeeId,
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
        displayName: 'Todos',
        actionLabel: 'Complete todo',
      }),
      arguments: { action: 'mark_done', todoId: input.todoId },
      result: {
        todoId: input.todoId,
        content: input.todoContent,
        status: 'completed',
        completionSummary: input.completionSummary,
        ...(sourceImage ? { proof: { imageAssetUri: sourceImage } } : {}),
      },
      metadata: {
        displayName: 'Todos',
        actionLabel: 'Complete todo',
        toolReason: input.todoContent,
      },
    } as ToolExecutionRecord;
    const captured = await captureToolPreviewImage(
      { execution, phase: 'response' },
      outputPath,
      notificationPath
    );
    return captured
      ? `/session-assets/${encodeURIComponent(input.employeeId)}/${encodeURIComponent(input.sessionId)}/todo-notifications/${encodeURIComponent(fs.existsSync(notificationPath) ? notificationName : name)}`
      : null;
  } catch (error) {
    console.warn(
      '[tool-preview-capture] Todo failed:',
      error instanceof Error ? error.message : error
    );
    return null;
  }
}

/** A capture can finish writing its PNG while renderer teardown is still pending. */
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
        return `/session-assets/${encodeURIComponent(input.employeeId)}/${encodeURIComponent(input.sessionId)}/todo-notifications/${encodeURIComponent(name)}`;
      }
    } catch {
      // The capture may still be finishing; poll for a bounded interval.
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  return null;
}
