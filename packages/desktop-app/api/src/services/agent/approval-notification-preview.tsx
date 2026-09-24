import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';

import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

import { TerminalActionTimelinePreview } from './terminal-action-preview';

type ApprovalPreviewProps = {
  agentName: string;
  displayName: string;
  actionLabel: string;
  approvalRequest: string;
  toolReason: string;
  toolArgs: string;
  targetLabel?: string;
  terminalPreview?: {
    action: string;
    command?: string;
    output?: string;
  };
  sourceImage?: string;
};

const normalizeText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

export const buildTerminalApprovalNotificationInput = (input: {
  args: Record<string, unknown>;
  previewPayload?: Record<string, unknown> | null;
  sensitiveText: boolean;
}): NonNullable<ApprovalPreviewProps['terminalPreview']> => {
  if (input.sensitiveText) {
    return {
      action: normalizeText(input.args.action) || 'view',
      command: 'Sensitive command redacted',
    };
  }
  return {
    action: normalizeText(input.args.action) || 'view',
    command: normalizeText(input.args.text) || normalizeText(input.args.command) || undefined,
    output:
      normalizeText(input.previewPayload?.output) ||
      normalizeText(input.previewPayload?.content) ||
      undefined,
  };
};

function ApprovalNotificationContent({
  agentName,
  displayName,
  actionLabel,
  approvalRequest,
  toolReason,
  toolArgs,
  targetLabel,
  terminalPreview,
  sourceImage,
}: ApprovalPreviewProps) {
  return (
    <main id="approval-preview">
      {sourceImage ? (
        <img className="proof-image" src={sourceImage} alt="Approval context" />
      ) : null}
      <section className="approval-details">
        <header>
          <span className="approval-icon">?</span>
          <div>
            <strong>{agentName} needs approval</strong>
            <div className="subtitle">
              {displayName} · {actionLabel}
            </div>
          </div>
        </header>
        <div className="section-label">REQUEST</div>
        <h1>{approvalRequest}</h1>
        {targetLabel ? (
          <div className="detail-row">
            <b>Target / device</b>
            <span>{targetLabel}</span>
          </div>
        ) : null}
        {toolReason ? (
          <div className="reason">
            <div className="section-label">REASON</div>
            <p>{toolReason}</p>
          </div>
        ) : null}
        {terminalPreview ? (
          <div className="terminal-preview">
            <div className="section-label">TOOL REQUEST</div>
            <TerminalActionTimelinePreview
              action={terminalPreview.action}
              command={terminalPreview.command}
              output={terminalPreview.output}
              isResponse={Boolean(terminalPreview.output)}
              terminalLabel={targetLabel}
            />
          </div>
        ) : toolArgs ? (
          <div className="detail-row">
            <b>Tool request</b>
            <span>{toolArgs}</span>
          </div>
        ) : null}
        <footer>Open the chat to review the full request and respond.</footer>
      </section>
    </main>
  );
}

const CAPTURE_CSS = `
  * { box-sizing: border-box; }
  html, body { margin: 0; background: #fff; font-family: Arial, sans-serif; color: #171717; }
  #approval-preview { width: 800px; display: flex; flex-direction: column; background: #fff; }
  .proof-image { display: block; max-height: 360px; width: 100%; object-fit: contain; background: #020617; }
  .approval-details { padding: 35px 40px 24px; }
  header { display: flex; align-items: center; gap: 15px; padding-bottom: 26px; border-bottom: 1px solid #e5e5e5; }
  header strong { font-size: 25px; }
  .approval-icon { display: grid; place-items: center; width: 42px; height: 42px; flex-shrink: 0; border-radius: 12px; background: #eff6ff; color: #2563eb; font-size: 27px; font-weight: 700; }
  .subtitle { margin-top: 5px; font-size: 18px; color: #525252; }
  .section-label { margin: 24px 0 10px; color: #737373; font-size: 17px; font-weight: 700; letter-spacing: .02em; }
  h1 { margin: 0 0 15px; font-size: 27px; line-height: 1.35; overflow-wrap: anywhere; }
  .detail-row { display: flex; gap: 15px; padding: 12px 0; border-top: 1px solid #e5e5e5; font-size: 22px; }
  .detail-row b { min-width: 150px; color: #525252; }
  .detail-row span { white-space: pre-wrap; overflow-wrap: anywhere; }
  .terminal-preview .section-label { margin-bottom: 12px; }
  .terminal-preview [aria-label] { min-width: 0; border-radius: 10px; border: 1px solid #262626; background: #0a0a0a; box-shadow: inset 0 1px 4px #0005; overflow: visible; }
  .terminal-preview [aria-label] > div { padding: 20px; font: 24px/1.45 Menlo, Consolas, monospace; }
  .terminal-preview [aria-label] > div > div:first-child { display: grid; grid-template-columns: auto 1fr; color: #f5f5f5; }
  .terminal-preview [aria-label] span { color: #34d399; padding-right: 8px; }
  .terminal-preview [aria-label] div[title] { white-space: pre-wrap; overflow-wrap: anywhere; }
  .terminal-preview [aria-label] pre { margin: 15px 0 0; max-height: none; overflow: visible; white-space: pre-wrap; overflow-wrap: anywhere; font: 21px/1.45 Menlo, Consolas, monospace; color: #d4d4d4; }
  .reason p { font-size: 22px; line-height: 1.4; white-space: pre-wrap; overflow-wrap: anywhere; margin: 0; color: #404040; }
  footer { margin-top: 30px; border-top: 1px solid #e5e5e5; padding-top: 20px; color: #737373; font-size: 17px; }
`;

let captureBrowser: Promise<import('playwright').Browser> | null = null;
let captureIdleTimer: ReturnType<typeof setTimeout> | null = null;

export const APPROVAL_NOTIFICATION_CAPTURE_WAIT_MS = 3_000;

export async function captureApprovalNotificationWithDeadline(
  capture: () => Promise<string | null>,
  timeoutMs = APPROVAL_NOTIFICATION_CAPTURE_WAIT_MS
): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve()
        .then(capture)
        .catch(() => null),
      new Promise<null>(resolve => {
        timer = setTimeout(() => resolve(null), timeoutMs);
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
      .then(async ({ chromium }) =>
        chromium
          .launch({ headless: true, timeout: 4_000 })
          .catch(() => chromium.launch({ channel: 'chrome', headless: true, timeout: 5_000 }))
      )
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

export const renderApprovalNotificationHtml = (input: ApprovalPreviewProps): string =>
  `<!doctype html><html><head><meta charset="utf-8"><style>${CAPTURE_CSS}</style></head><body>${renderToStaticMarkup(createElement(ApprovalNotificationContent, input))}</body></html>`;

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
  agentName: string;
  displayName: string;
  actionLabel?: string | null;
  approvalRequest: string;
  toolReason?: string | null;
  toolArgs?: string | null;
  targetLabel?: string | null;
  terminalPreview?: ApprovalPreviewProps['terminalPreview'];
  sourceImageAssetUri?: string | null;
  sensitiveText?: boolean;
}): Promise<string | null> {
  let browser: import('playwright').Browser | null = null;
  let page: import('playwright').Page | null = null;
  try {
    const sourcePath = input.sensitiveText
      ? null
      : resolveScopedAssetPath({
          imageAssetUri: input.sourceImageAssetUri,
          agentId: input.agentId,
          sessionId: input.sessionId,
          sessionPath: input.sessionPath,
        });
    const sourceImage = sourcePath
      ? `data:image/png;base64,${(await sharp(sourcePath).resize(800, 360, { fit: 'inside' }).png().toBuffer()).toString('base64')}`
      : undefined;
    const html = renderApprovalNotificationHtml({
      agentName: normalizeText(input.agentName) || 'Agent',
      displayName: normalizeText(input.displayName) || 'Tool',
      actionLabel: normalizeText(input.actionLabel) || 'Requested action',
      approvalRequest: normalizeText(input.approvalRequest),
      toolReason: normalizeText(input.toolReason),
      toolArgs: normalizeText(input.toolArgs),
      targetLabel: normalizeText(input.targetLabel),
      terminalPreview: input.terminalPreview,
      sourceImage,
    });
    const outputDirectory = path.join(input.sessionPath, 'approval-notifications');
    await fs.promises.mkdir(outputDirectory, { recursive: true });
    const safeExecutionId = input.toolExecutionId.replace(/[^a-zA-Z0-9_-]/g, '-');
    const fileName = `approval-${safeExecutionId}.png`;
    const outputPath = path.join(outputDirectory, fileName);
    browser = await acquireCaptureBrowser();
    page = await browser.newPage({ viewport: { width: 800, height: 900 }, deviceScaleFactor: 1.5 });
    await page.setContent(html, { waitUntil: 'load', timeout: 2_000 });
    await page
      .locator('#approval-preview')
      .screenshot({ path: outputPath, animations: 'disabled', timeout: 5_000 });
    return `/session-assets/${encodeURIComponent(input.agentId)}/${encodeURIComponent(input.sessionId)}/approval-notifications/${encodeURIComponent(fileName)}`;
  } catch (error) {
    console.warn(
      '[approval-notification-preview] Failed to render approval notification image:',
      error instanceof Error ? error.message : error
    );
    return null;
  } finally {
    await page?.close().catch(() => {});
    if (browser?.isConnected()) releaseCaptureBrowser();
  }
}
