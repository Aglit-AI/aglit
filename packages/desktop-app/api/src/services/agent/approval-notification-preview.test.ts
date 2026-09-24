import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { chromium } from 'playwright';
import sharp from 'sharp';

import {
  APPROVAL_NOTIFICATION_CAPTURE_WAIT_MS,
  buildTerminalApprovalNotificationInput,
  captureApprovalNotificationWithDeadline,
  closeApprovalNotificationCaptureBrowser,
  createApprovalNotificationPreview,
  renderApprovalNotificationHtml,
} from './approval-notification-preview';

const proofDirectory = process.env.AGLIT_APPROVAL_PROOF_DIR;

const makeSessionPath = (name: string): string => {
  if (!proofDirectory) return fs.mkdtempSync(path.join(os.tmpdir(), `approval-${name}-`));
  const sessionPath = path.join(proofDirectory, name);
  fs.mkdirSync(sessionPath, { recursive: true });
  return sessionPath;
};

const cleanSessionPath = (sessionPath: string): void => {
  if (!proofDirectory) fs.rmSync(sessionPath, { recursive: true, force: true });
};

const baseInput = {
  agentId: 'aglit-agle-agent',
  sessionId: 'session-1',
  toolExecutionId: 'tool-1',
  agentName: 'Agle',
  displayName: 'Terminal',
  actionLabel: 'Type',
  approvalRequest: 'Can I run this command?',
  toolReason: 'Checking the release',
  targetLabel: 'Mac development terminal · window 42',
};

describe('createApprovalNotificationPreview', () => {
  afterAll(async () => {
    await closeApprovalNotificationCaptureBrowser();
  });

  it('returns a real approval image before the notification deadline from cold and warm browsers', async () => {
    const sessionPath = makeSessionPath('deadline-terminal');
    try {
      for (const state of ['cold', 'warm']) {
        if (state === 'cold') await closeApprovalNotificationCaptureBrowser();
        const startedAt = performance.now();
        const image = await captureApprovalNotificationWithDeadline(() =>
          createApprovalNotificationPreview({
            ...baseInput,
            sessionPath,
            toolExecutionId: state,
            terminalPreview: { action: 'type', command: 'printf "approval ready\\n"' },
          })
        );
        const elapsedMs = Math.round(performance.now() - startedAt);
        console.info(`Approval notification ${state}: ${elapsedMs}ms; image=${image ?? 'none'}`);
        expect(image).toContain(`/approval-notifications/approval-${state}.png`);
        expect(elapsedMs).toBeLessThan(APPROVAL_NOTIFICATION_CAPTURE_WAIT_MS);
        expect(
          fs.existsSync(path.join(sessionPath, 'approval-notifications', `approval-${state}.png`))
        ).toBe(true);
      }
    } finally {
      await closeApprovalNotificationCaptureBrowser();
      cleanSessionPath(sessionPath);
    }
  }, 30_000);

  it('delivers redacted text-only approval promptly when image capture stalls', async () => {
    const deliver = jest.fn(async (_toolArgs: string, _image: string | undefined) => undefined);
    const startedAt = performance.now();
    const image = await captureApprovalNotificationWithDeadline(
      () => new Promise<string | null>(() => {}),
      60
    );
    await deliver('Sensitive request details redacted', image ?? undefined);

    expect(performance.now() - startedAt).toBeLessThan(500);
    expect(deliver).toHaveBeenCalledWith('Sensitive request details redacted', undefined);
  });

  it('keeps a completed image and falls back to text on capture rejection', async () => {
    await expect(
      captureApprovalNotificationWithDeadline(async () => '/session-assets/agent/session/image.png')
    ).resolves.toBe('/session-assets/agent/session/image.png');
    await expect(
      captureApprovalNotificationWithDeadline(async () => {
        throw new Error('Browser unavailable');
      })
    ).resolves.toBeNull();
  });

  it('redacts sensitive terminal commands and output before capture', () => {
    const terminalPreview = buildTerminalApprovalNotificationInput({
      args: { action: 'type', text: 'echo secret-password' },
      previewPayload: { output: 'secret-token-from-output' },
      sensitiveText: true,
    });
    const html = renderApprovalNotificationHtml({
      ...baseInput,
      toolArgs: 'Sensitive request details redacted',
      terminalPreview,
    });
    expect(terminalPreview.output).toBeUndefined();
    expect(html).toContain('Sensitive command redacted');
    expect(html).not.toContain('secret-password');
    expect(html).not.toContain('secret-token-from-output');
  });

  it('renders the shared terminal preview markup and escapes user text', () => {
    const html = renderApprovalNotificationHtml({
      ...baseInput,
      toolArgs: '',
      terminalPreview: { action: 'type', command: 'echo <private>\nprintf "done"' },
    });

    expect(html).toContain('Checking the release');
    expect(html).toContain('Mac development terminal');
    expect(html).toContain('aria-label="Mac development terminal');
    expect(html).toContain('echo &lt;private&gt;');
    expect(html).not.toContain('echo <private>');
    expect(html).not.toContain('>Approve<');
  });

  it('captures a short terminal request with legible command, target, and reason', async () => {
    const sessionPath = makeSessionPath('short-terminal');
    try {
      const uri = await createApprovalNotificationPreview({
        ...baseInput,
        sessionPath,
        terminalPreview: { action: 'type', command: 'pnpm deploy:testflight' },
      });

      expect(uri).toBe(
        '/session-assets/aglit-agle-agent/session-1/approval-notifications/approval-tool-1.png'
      );
      const metadata = await sharp(
        path.join(sessionPath, 'approval-notifications', 'approval-tool-1.png')
      ).metadata();
      expect(metadata).toMatchObject({ width: 780, format: 'png' });
      expect(metadata.height).toBeGreaterThan(500);
    } finally {
      cleanSessionPath(sessionPath);
    }
  }, 30_000);

  it('captures all lines of a long command and relevant output without clipping', async () => {
    const sessionPath = makeSessionPath('multiline-terminal');
    try {
      const command = Array.from(
        { length: 18 },
        (_, index) => `printf 'line ${index + 1}: artifact verification'`
      ).join('\n');
      const output = Array.from({ length: 12 }, (_, index) => `verified output ${index + 1}`).join(
        '\n'
      );
      const uri = await createApprovalNotificationPreview({
        ...baseInput,
        sessionPath,
        approvalRequest: 'Can I verify all generated release artifacts?',
        terminalPreview: { action: 'type', command, output },
      });
      expect(uri).not.toBeNull();
      const metadata = await sharp(
        path.join(sessionPath, 'approval-notifications', 'approval-tool-1.png')
      ).metadata();
      expect(metadata.width).toBe(780);
      expect(metadata.height).toBeGreaterThan(900);
      const html = renderApprovalNotificationHtml({
        ...baseInput,
        toolArgs: '',
        terminalPreview: { action: 'type', command, output },
      });
      expect(html).toContain('line 18: artifact verification');
      expect(html).toContain('verified output 12');
    } finally {
      cleanSessionPath(sessionPath);
    }
  }, 30_000);

  it('keeps a nonterminal approval and an exact-session proof image correct', async () => {
    const sessionPath = makeSessionPath('nonterminal');
    try {
      const frameDirectory = path.join(sessionPath, 'live-streams', 'browser');
      fs.mkdirSync(frameDirectory, { recursive: true });
      await sharp(
        Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="500" height="400">
        <rect width="500" height="400" fill="#fff"/>
        <rect width="500" height="70" fill="#dbeafe"/>
        <text x="32" y="46" font-family="Arial" font-size="25" fill="#1e3a8a">Application review</text>
        <text x="32" y="130" font-family="Arial" font-size="19" fill="#334155">Name: Sample Applicant</text>
        <text x="32" y="175" font-family="Arial" font-size="19" fill="#334155">Status: Ready to submit</text>
        <rect x="32" y="225" width="195" height="56" rx="12" fill="#2563eb"/>
        <text x="55" y="260" font-family="Arial" font-size="19" fill="#fff">Submit application</text>
        <rect x="32" y="305" width="440" height="65" fill="#ff00ff"/>
        <text x="45" y="347" font-family="Arial" font-size="23" fill="#000">SECRET FRAME</text>
      </svg>`)
      )
        .png()
        .toFile(path.join(frameDirectory, 'before.png'));

      const uri = await createApprovalNotificationPreview({
        ...baseInput,
        sessionPath,
        agentId: 'root-agent',
        sessionId: 'session-2',
        displayName: 'Browser',
        actionLabel: 'Click',
        approvalRequest: 'Can I submit this form?',
        toolReason: 'Submitting the reviewed application',
        toolArgs: 'Action: click',
        targetLabel: 'Application form',
        sourceImageAssetUri: '/session-assets/root-agent/session-2/live-streams/browser/before.png',
      });

      expect(uri).toContain('/approval-notifications/approval-tool-1.png');
      const outputPath = path.join(sessionPath, 'approval-notifications', 'approval-tool-1.png');
      const metadata = await sharp(outputPath).metadata();
      expect(metadata).toMatchObject({ width: 780, format: 'png' });
      const { data, info } = await sharp(outputPath)
        .extract({ left: 260, top: 20, width: 130, height: 50 })
        .raw()
        .toBuffer({ resolveWithObject: true });
      const red = data.filter((_value, index) => index % info.channels === 0);
      const blue = data.filter((_value, index) => index % info.channels === 2);
      expect(blue.reduce((sum, value) => sum + value, 0) / blue.length).toBeGreaterThan(
        red.reduce((sum, value) => sum + value, 0) / red.length + 25
      );
      const countSecretPixels = async (filePath: string): Promise<number> => {
        const { data: pixels, info: image } = await sharp(filePath)
          .raw()
          .toBuffer({ resolveWithObject: true });
        let count = 0;
        for (let index = 0; index < pixels.length; index += image.channels) {
          if (pixels[index] > 220 && pixels[index + 1] < 60 && pixels[index + 2] > 180) {
            count += 1;
          }
        }
        return count;
      };
      expect(await countSecretPixels(outputPath)).toBeGreaterThan(1_000);

      const sensitiveUri = await createApprovalNotificationPreview({
        ...baseInput,
        sessionPath,
        agentId: 'root-agent',
        sessionId: 'session-2',
        toolExecutionId: 'sensitive-tool',
        displayName: 'Browser',
        actionLabel: 'Click',
        approvalRequest: 'Can I submit this form?',
        toolReason: 'Submitting the reviewed application',
        toolArgs: 'Sensitive request details redacted',
        targetLabel: 'Application form',
        sourceImageAssetUri: '/session-assets/root-agent/session-2/live-streams/browser/before.png',
        sensitiveText: true,
      });
      expect(sensitiveUri).toContain('/approval-notifications/approval-sensitive-tool.png');
      const sensitiveMetadata = await sharp(
        path.join(sessionPath, 'approval-notifications', 'approval-sensitive-tool.png')
      ).metadata();
      expect(sensitiveMetadata.width).toBe(780);
      expect(sensitiveMetadata.height).toBeLessThan(metadata.height! - 300);
      expect(
        await countSecretPixels(
          path.join(sessionPath, 'approval-notifications', 'approval-sensitive-tool.png')
        )
      ).toBe(0);
    } finally {
      cleanSessionPath(sessionPath);
    }
  }, 30_000);

  it('returns no image when both headless capture launches fail', async () => {
    const sessionPath = makeSessionPath('capture-failure');
    await closeApprovalNotificationCaptureBrowser();
    const launch = jest
      .spyOn(chromium, 'launch')
      .mockRejectedValue(new Error('Browser unavailable'));
    try {
      const uri = await createApprovalNotificationPreview({
        ...baseInput,
        sessionPath,
        terminalPreview: { action: 'type', command: 'echo safe' },
      });
      expect(uri).toBeNull();
      expect(launch).toHaveBeenCalledTimes(2);
      expect(
        fs.existsSync(path.join(sessionPath, 'approval-notifications', 'approval-tool-1.png'))
      ).toBe(false);
    } finally {
      launch.mockRestore();
      cleanSessionPath(sessionPath);
    }
  });

  it('uses installed Chrome when bundled Chromium is unavailable', async () => {
    const sessionPath = makeSessionPath('chrome-fallback');
    await closeApprovalNotificationCaptureBrowser();
    const launch = jest
      .spyOn(chromium, 'launch')
      .mockRejectedValueOnce(new Error('Bundled browser missing'));
    try {
      const uri = await createApprovalNotificationPreview({
        ...baseInput,
        sessionPath,
        terminalPreview: { action: 'type', command: 'echo fallback ready' },
      });
      expect(uri).toContain('/approval-notifications/approval-tool-1.png');
      expect(launch).toHaveBeenCalledTimes(2);
      expect(launch.mock.calls[1]?.[0]).toMatchObject({ channel: 'chrome', headless: true });
    } finally {
      launch.mockRestore();
      await closeApprovalNotificationCaptureBrowser();
      cleanSessionPath(sessionPath);
    }
  }, 30_000);
});
