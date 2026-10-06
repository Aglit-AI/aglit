import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Browser } from 'playwright';
import sharp from 'sharp';
import { createToolPresentation, type ToolExecutionRecord } from '@aglit-ai/types';
import {
  captureApprovalNotificationWithDeadline,
  captureFileTextProofImage,
  closeApprovalNotificationCaptureBrowser,
  createApprovalNotificationPreview,
  createTodoNotificationPreview,
  createToolPreviewCapturePage,
} from './approval-notification-preview';

const directory =
  process.env.AGLIT_APPROVAL_PROOF_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'shared-preview-'));
const execution = (
  toolName: string,
  args: Record<string, unknown>,
  result: unknown = null
): ToolExecutionRecord => ({
  id: 'preview-test',
  toolName,
  arguments: args,
  result,
  isError: false,
  timestamp: new Date(),
  filePath: '',
  presentation: createToolPresentation({
    toolName,
    displayName: 'Audited tool',
    actionLabel: 'Audited action',
  }),
  metadata: { result },
});
let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true, channel: 'chrome' });
}, 15000);
afterAll(async () => {
  await browser?.close();
  await closeApprovalNotificationCaptureBrowser();
  if (!process.env.AGLIT_APPROVAL_PROOF_DIR) fs.rmSync(directory, { recursive: true, force: true });
});

describe('production tool preview capture', () => {
  it('renders the audited run body and bounded patch content in the live preview component', async () => {
    await fs.promises.mkdir(directory, { recursive: true });
    const run = execution(
      'p1_employee',
      { action: 'get_run' },
      {
        success: true,
        action: 'get_run',
        activity: {
          status: 'available',
          messages: [{ role: 'assistant', text: 'Provider is responding.' }],
        },
        run: { status: 'running' },
      }
    );
    run.metadata = { result: 'Verify provider progress' };
    const page = await createToolPreviewCapturePage(browser, { execution: run, phase: 'response' });
    try {
      const preview = page.locator('#tool-preview-capture');
      expect(await preview.innerText()).toContain('Provider is responding.');
      expect(await preview.innerText()).not.toContain('Verify provider progress');
      await preview.screenshot({ path: path.join(directory, 'audited-run-rendered.png') });
    } finally {
      await page.context().close();
    }
    const sourcePatch = process.env.AGLIT_NOTIFICATION_PATCH_PATH;
    const patchContent = sourcePatch
      ? fs.readFileSync(sourcePatch, 'utf8').split('\n').slice(0, 15).join('\n')
      : 'diff --git a/original.ts b/original.ts\n+const auditedPatch = true;';
    const patch = execution(
      'p1_file',
      { action: 'view', path: sourcePatch || 'review.patch' },
      {
        content: patchContent,
      }
    );
    const patchPage = await createToolPreviewCapturePage(browser, {
      execution: patch,
      phase: 'response',
    });
    try {
      const preview = patchPage.locator('#tool-preview-capture');
      expect(await preview.innerText()).toContain(sourcePatch ? 'hasAuditedBody' : 'auditedPatch');
      await preview.screenshot({ path: path.join(directory, 'patch-rendered.png') });
      const metadata = await sharp(path.join(directory, 'patch-rendered.png')).metadata();
      expect(metadata.width).toBe(780);
      expect(metadata.height).toBeLessThan(1600);
    } finally {
      await patchPage.context().close();
    }
    const terminal = execution(
      'p1_terminal',
      { action: 'type', text: 'pnpm test' },
      { output: '\u001b[32mPASS focused regression\u001b[0m' }
    );
    terminal.result = '**Input Sent to Terminal**\n\nSession: internal-session';
    terminal.metadata = {
      result: { output: '> pnpm test\nPASS \u001b[32mfocused\u001b[0m regression' },
    };
    const terminalPage = await createToolPreviewCapturePage(browser, {
      execution: terminal,
      phase: 'response',
    });
    try {
      expect(await terminalPage.locator('#tool-preview-capture').innerText()).toContain(
        'PASS \u001b[32mfocused\u001b[0m regression'
      );
      expect(await terminalPage.locator('#tool-preview-capture').innerText()).not.toContain(
        'Input Sent to Terminal'
      );
      expect(await terminalPage.locator('#tool-preview-capture').innerText()).not.toContain(
        'internal-session'
      );
    } finally {
      await terminalPage.context().close();
    }
  }, 30000);
  it.each([
    [
      'terminal-request',
      execution('p1_terminal', { action: 'type', text: 'printf "hello <world>\\n"' }),
      'request',
      'hello <world>',
    ],
    [
      'terminal-result',
      execution(
        'p1_terminal',
        { action: 'type', text: 'pnpm test' },
        { output: 'PASS shared preview regression' }
      ),
      'response',
      'PASS shared preview regression',
    ],
    [
      'file',
      execution(
        'p1_file',
        { action: 'view', path: '/tmp/report.log' },
        { filePath: '/tmp/report.log', content: 'Verified actual file contents\nsecond line' }
      ),
      'response',
      'Verified actual file contents',
    ],
    [
      'browser',
      execution('p1_browser', { action: 'type_text', text: 'Reviewed input', selector: '#name' }),
      'request',
      'Reviewed input',
    ],
    [
      'desktop',
      execution('p1_desktop', { action: 'type', text: 'Desktop input' }),
      'request',
      'Desktop input',
    ],
    [
      'task',
      execution(
        'p1_task',
        { action: 'get_run' },
        { activity: { status: 'available' }, run: { status: 'running' } }
      ),
      'response',
      'running',
    ],
  ] as const)(
    'uses the same tool renderer for %s',
    async (name, record, phase, expected) => {
      const page = await createToolPreviewCapturePage(browser, { execution: record, phase });
      try {
        expect(await page.locator('#tool-preview-capture').innerText()).toContain(expected);
        expect(await page.locator('#tool-preview-capture').innerText()).toContain('Audited tool');
        expect(
          await page
            .locator('#tool-preview-capture')
            .evaluate(node => node.scrollWidth <= node.clientWidth + 1)
        ).toBe(true);
        await page
          .locator('#tool-preview-capture')
          .screenshot({ path: path.join(directory, `${name}.png`) });
        expect((await sharp(path.join(directory, `${name}.png`)).metadata()).width).toBe(780);
      } finally {
        await page.context().close();
      }
    },
    20000
  );

  it('keeps browser proof images visible inside interactive preview wrappers', async () => {
    const data = await sharp({
      create: { width: 320, height: 160, channels: 3, background: '#ff00ff' },
    })
      .png()
      .toBuffer();
    const image = 'data:image/png;base64,' + data.toString('base64');
    const record = execution('p1_browser', { action: 'view' }, { screenshotPath: image });
    record.metadata = {
      latestFrame: { type: 'visual', path: image, timestamp: Date.now() },
      result: { screenshotPath: image },
    };
    const page = await createToolPreviewCapturePage(browser, {
      execution: record,
      phase: 'response',
    });
    try {
      const visibleImages = await page.locator('#tool-preview-capture img').evaluateAll(
        nodes =>
          nodes.filter(node => {
            const rect = node.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          }).length
      );
      expect(visibleImages).toBeGreaterThan(0);
      await page
        .locator('#tool-preview-capture')
        .screenshot({ path: path.join(directory, 'browser-image.png') });
      const { data: pixels, info } = await sharp(path.join(directory, 'browser-image.png'))
        .raw()
        .toBuffer({ resolveWithObject: true });
      let magenta = 0;
      for (let i = 0; i < pixels.length; i += info.channels)
        if (pixels[i] > 220 && pixels[i + 1] < 60 && pixels[i + 2] > 180) magenta++;
      expect(magenta).toBeGreaterThan(1000);
    } finally {
      await page.context().close();
    }
  });

  it('expands multiline terminal content instead of clipping a static image', async () => {
    const command = Array.from(
      { length: 24 },
      (_, i) => `printf 'line ${i + 1}: exact reviewed command'`
    ).join('\n');
    const page = await createToolPreviewCapturePage(browser, {
      execution: execution('p1_terminal', { action: 'type', text: command }),
      phase: 'request',
    });
    try {
      expect(await page.locator('#tool-preview-capture').innerText()).toContain(
        'line 24: exact reviewed command'
      );
      const clipped = await page
        .locator('#tool-preview-capture')
        .evaluate(root =>
          Array.from(root.querySelectorAll('pre')).some(
            node => node.scrollHeight > node.clientHeight + 1
          )
        );
      expect(clipped).toBe(false);
      await page
        .locator('#tool-preview-capture')
        .screenshot({ path: path.join(directory, 'multiline.png') });
    } finally {
      await page.context().close();
    }
  });

  it('does not allow the isolated renderer to call a runtime, external URL, or arbitrary local file', async () => {
    const page = await createToolPreviewCapturePage(browser, {
      execution: execution('p1_terminal', { action: 'type', text: 'echo safe' }),
      phase: 'request',
    });
    try {
      const blocked = await page.evaluate(async () =>
        Promise.all(
          [
            'https://example.com/',
            'https://preview.aglit.invalid/api/agents',
            'https://preview.aglit.invalid/../package.json',
          ].map(async url => {
            try {
              await fetch(url);
              return false;
            } catch {
              return true;
            }
          })
        )
      );
      expect(blocked).toEqual([true, true, true]);
    } finally {
      await page.context().close();
    }
  });

  it('captures an inspected file using the canonical file response body', async () => {
    const sourcePath = path.join(directory, 'actual.log');
    fs.writeFileSync(sourcePath, 'REAL_FILE_EVIDENCE\nPASS all checks');
    expect(
      await captureFileTextProofImage({
        sourcePath,
        outputPath: path.join(directory, 'actual-file.png'),
        displayPath: sourcePath,
      })
    ).toBe(true);
  }, 20000);

  it('keeps cold and warm approval captures within the delivery deadline', async () => {
    for (const state of ['cold', 'warm']) {
      if (state === 'cold') await closeApprovalNotificationCaptureBrowser();
      const image = await captureApprovalNotificationWithDeadline(() =>
        createApprovalNotificationPreview({
          agentId: 'agent',
          sessionId: 'session',
          sessionPath: directory,
          toolExecutionId: state,
          execution: execution('p1_terminal', { action: 'type', text: 'echo approved' }),
          approvalRequest: 'Run this reviewed command?',
        })
      );
      expect(image).toBe(
        `/session-assets/agent/session/approval-notifications/approval-${state}-notification.png`
      );
      const { data, info } = await sharp(
        path.join(directory, `approval-notifications/approval-${state}-notification.png`)
      )
        .raw()
        .toBuffer({ resolveWithObject: true });
      let amberPixels = 0;
      for (let y = 0; y < info.height; y++) {
        for (let x = 0; x < 40; x++) {
          const index = (y * info.width + x) * info.channels;
          if (data[index] > 220 && data[index + 1] > 110 && data[index + 2] < 60) amberPixels++;
        }
      }
      expect(amberPixels).toBeGreaterThan(300);
    }
  }, 25000);

  it('uses a focused preview image for approval context while retaining the full preview', async () => {
    const source = path.join(directory, 'approval-proof.png');
    await sharp({ create: { width: 120, height: 200, channels: 3, background: '#202020' } })
      .png()
      .toFile(source);
    const uri = await createApprovalNotificationPreview({
      agentId: 'agent',
      sessionId: 'session',
      sessionPath: directory,
      toolExecutionId: 'visual',
      execution: execution('p1_browser', { action: 'view' }),
      approvalRequest: 'Review this action?',
      sourceImageAssetUri: '/session-assets/agent/session/approval-proof.png',
    });
    expect(uri).toBe(
      '/session-assets/agent/session/approval-notifications/approval-visual-notification.png'
    );
    expect(fs.existsSync(path.join(directory, 'approval-notifications/approval-visual.png'))).toBe(
      true
    );
  }, 20000);

  it('renders the shared approval tool preview when no image is supplied', async () => {
    const shareExecution = execution('custom_web_google_sheets', {
      action: 'share_sheet',
      spreadsheetId: 'test-sheet-id',
      email: 'example@example.com',
      role: 'writer',
    });
    const page = await createToolPreviewCapturePage(browser, {
      execution: shareExecution,
      phase: 'request',
      approvalRequest: 'Share this verification sheet?',
    });
    try {
      const text = await page.locator('#tool-preview-capture').innerText();
      expect(text).toContain('share_sheet');
      expect(text).not.toContain('Share this verification sheet?');
      expect(text).toContain('Spreadsheet Id');
      expect(text).toContain('test-sheet-id');
    } finally {
      await page.context().close();
    }
    const uri = await createApprovalNotificationPreview({
      agentId: 'agent',
      sessionId: 'session',
      sessionPath: directory,
      toolExecutionId: 'sheet-share',
      execution: shareExecution,
      approvalRequest: 'Share this verification sheet?',
    });
    expect(uri).toBe(
      '/session-assets/agent/session/approval-notifications/approval-sheet-share-notification.png'
    );
    expect(
      fs.existsSync(
        path.join(directory, 'approval-notifications/approval-sheet-share-notification.png')
      )
    ).toBe(true);
  }, 20000);

  it('renders the shared approval tool preview when an optional frame is incomplete', async () => {
    fs.writeFileSync(path.join(directory, 'incomplete-frame.png'), 'unfinished image');
    const uri = await createApprovalNotificationPreview({
      agentId: 'agent',
      sessionId: 'session',
      sessionPath: directory,
      toolExecutionId: 'incomplete-frame',
      execution: execution('custom_web_google_sheets', { action: 'share_sheet' }),
      approvalRequest: 'Share this verification sheet?',
      sourceImageAssetUri: '/session-assets/agent/session/incomplete-frame.png',
    });
    expect(uri).toContain('approval-incomplete-frame-notification.png');
  }, 20000);

  it('omits sensitive screenshot data and nested execution secrets', async () => {
    const source = path.join(directory, 'private.png');
    await sharp({ create: { width: 100, height: 100, channels: 3, background: '#ff00ff' } })
      .png()
      .toFile(source);
    const uri = await createApprovalNotificationPreview({
      agentId: 'agent',
      sessionId: 'session',
      sessionPath: directory,
      toolExecutionId: 'redacted',
      execution: execution(
        'p1_browser',
        { action: 'type_text', text: 'SUPER_SECRET' },
        { password: 'NESTED_SECRET' }
      ),
      approvalRequest: 'Allow the sensitive action?',
      sensitiveText: true,
      sourceImageAssetUri: '/session-assets/agent/session/private.png',
    });
    expect(uri).toContain('approval-redacted-notification.png');
    const { data, info } = await sharp(
      path.join(directory, 'approval-notifications/approval-redacted-notification.png')
    )
      .raw()
      .toBuffer({ resolveWithObject: true });
    let magenta = 0;
    for (let i = 0; i < data.length; i += info.channels)
      if (data[i] > 220 && data[i + 1] < 60 && data[i + 2] > 180) magenta++;
    expect(magenta).toBe(0);
  }, 20000);

  it('captures todo completion and its scoped image proof as one preview image', async () => {
    const source = path.join(directory, 'todo-proof.png');
    await sharp({ create: { width: 160, height: 320, channels: 3, background: '#ffffff' } })
      .composite([
        {
          input: await sharp({
            create: { width: 70, height: 240, channels: 3, background: '#ff00ff' },
          })
            .png()
            .toBuffer(),
          left: 45,
          top: 40,
        },
      ])
      .png()
      .toFile(source);
    const uri = await createTodoNotificationPreview({
      agentId: 'agent',
      sessionId: 'session',
      sessionPath: directory,
      todoId: 'todo-1',
      todoContent: 'Verify result page',
      completionSummary: 'Result page loaded',
      sourceImageAssetUri: '/session-assets/agent/session/todo-proof.png',
    });
    expect(uri).toBe(
      '/session-assets/agent/session/todo-notifications/todo-todo-1-notification.png'
    );
    expect(fs.existsSync(path.join(directory, 'todo-notifications/todo-todo-1.png'))).toBe(true);
    const { data, info } = await sharp(
      path.join(directory, 'todo-notifications/todo-todo-1-notification.png')
    )
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(info.width).toBe(780);
    expect(info.height).toBe(780);
    let magenta = 0;
    for (let i = 0; i < data.length; i += info.channels)
      if (data[i] > 220 && data[i + 1] < 60 && data[i + 2] > 180) magenta++;
    expect(magenta).toBeGreaterThan(1000);
    // Preserve the complete canonical component, including its text and frame,
    // rather than replacing it with an attention-cropped source image.
    const original = await sharp(path.join(directory, 'todo-notifications/todo-todo-1.png'))
      .flatten({ background: '#fbfbfc' })
      .resize(740, 740, { fit: 'inside', withoutEnlargement: true })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const centered = await sharp(
      path.join(directory, 'todo-notifications/todo-todo-1-notification.png')
    )
      .removeAlpha()
      .extract({
        left: Math.floor((780 - original.info.width) / 2),
        top: Math.floor((780 - original.info.height) / 2),
        width: original.info.width,
        height: original.info.height,
      })
      .raw()
      .toBuffer();
    expect(centered.equals(original.data)).toBe(true);
  }, 20000);

  it('makes text-only todo previews visible as square notification thumbnails', async () => {
    const uri = await createTodoNotificationPreview({
      agentId: 'agent',
      sessionId: 'session',
      sessionPath: directory,
      todoId: 'text-only',
      todoContent: 'Verify the result',
      completionSummary: 'The result was verified',
    });
    expect(uri).toBe(
      '/session-assets/agent/session/todo-notifications/todo-text-only-notification.png'
    );
    expect(fs.existsSync(path.join(directory, 'todo-notifications/todo-text-only.png'))).toBe(true);
    const { data, info } = await sharp(
      path.join(directory, 'todo-notifications/todo-text-only-notification.png')
    )
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(info.width).toBe(780);
    expect(info.height).toBe(780);
    expect(Array.from(data.subarray(0, 3))).toEqual([251, 251, 252]);
    const original = await sharp(path.join(directory, 'todo-notifications/todo-text-only.png'))
      .flatten({ background: '#fbfbfc' })
      .resize(740, 740, { fit: 'inside', withoutEnlargement: true })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const centered = await sharp(
      path.join(directory, 'todo-notifications/todo-text-only-notification.png')
    )
      .extract({
        left: Math.floor((780 - original.info.width) / 2),
        top: Math.floor((780 - original.info.height) / 2),
        width: original.info.width,
        height: original.info.height,
      })
      .flatten({ background: '#fbfbfc' })
      .raw()
      .toBuffer();
    expect(centered.equals(original.data)).toBe(true);
  }, 20000);

  it('falls back promptly when capture stalls or fails', async () => {
    expect(
      await captureApprovalNotificationWithDeadline(() => new Promise(() => {}), 40)
    ).toBeNull();
    expect(
      await captureApprovalNotificationWithDeadline(async () => {
        throw Error('unavailable');
      })
    ).toBeNull();
  });
});
