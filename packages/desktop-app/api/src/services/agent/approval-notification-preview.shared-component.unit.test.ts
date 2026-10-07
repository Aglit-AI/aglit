/** @jest-environment node */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

let mockDirectory: string;
let mockRenderedInput: any;
const mockScreenshot = jest.fn(async ({ path: outputPath }: { path: string }) => {
  // Distinct edge and center colors make image-only crops observable.
  await sharp({
    create: { width: 780, height: 420, channels: 3, background: '#123456' },
  })
    .composite([
      {
        input: await sharp({
          create: {
            width: 400,
            height: 200,
            channels: 3,
            background: '#ff00ff',
          },
        })
          .png()
          .toBuffer(),
        left: 190,
        top: 110,
      },
    ])
    .png()
    .toFile(outputPath);
});
jest.mock('@aglit-ai/types', () => ({
  createToolPresentation: (value: any) => value,
}));
jest.mock(
  '../../utils/dist-path-resolver',
  () => ({ resolveDesktopDistDir: () => mockDirectory }),
  { virtual: true }
);
jest.mock('../tool/first-party-providers/terminal/terminal-proof-image-service', () => ({
  getNonImagePreviewLines: () => [],
}));
jest.mock('playwright', () => ({
  chromium: {
    executablePath: () => '/unavailable-bundled-chromium',
    launch: async () => ({
      isConnected: () => true,
      close: async () => {},
      newContext: async () => {
        const context = {
          route: async () => {},
          close: async () => {},
          newPage: async () => ({
            on: () => {},
            goto: async () => {},
            waitForFunction: async () => {},
            evaluate: async (_fn: unknown, input?: unknown) => {
              if (input) mockRenderedInput = input;
            },
            context: () => context,
            locator: () => ({
              innerText: async () => 'Verify the result The result was verified',
              getAttribute: async () => 'Verify the result',
              locator: () => ({ count: async () => 1 }),
              screenshot: mockScreenshot,
            }),
          }),
        };
        return context;
      },
    }),
  },
}));

import {
  closeApprovalNotificationCaptureBrowser,
  createTodoNotificationPreview,
  captureToolPreviewImage,
} from './approval-notification-preview';

beforeEach(() => {
  mockDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-notification-unit-'));
  fs.writeFileSync(path.join(mockDirectory, 'preview-capture.html'), 'test capture entry');
  mockScreenshot.mockClear();
});
afterEach(async () => {
  await closeApprovalNotificationCaptureBrowser();
  fs.rmSync(mockDirectory, { recursive: true, force: true });
});

async function expectCompleteComponent(originalPath: string, notificationPath: string) {
  const original = await sharp(originalPath)
    .flatten({ background: '#fbfbfc' })
    .resize(740, 740, { fit: 'inside', withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const attachment = await sharp(notificationPath)
    .removeAlpha()
    .extract({
      left: Math.floor((780 - original.info.width) / 2),
      top: Math.floor((780 - original.info.height) / 2),
      width: original.info.width,
      height: original.info.height,
    })
    .raw()
    .toBuffer();
  expect(attachment.equals(original.data)).toBe(true);
}

it.each([false, true])(
  'preserves the complete component with source image=%s and approval context',
  async hasImage => {
    const original = path.join(mockDirectory, 'original.png');
    const attachment = path.join(mockDirectory, 'notification.png');
    expect(
      await captureToolPreviewImage(
        {
          execution: {
            toolName: 'p1_browser',
            arguments: { action: 'view' },
          } as any,
          phase: 'request',
          approvalRequest: 'Review the action',
          ...(hasImage ? { sourceImage: 'data:image/png;base64,c2NvcGVk' } : {}),
        },
        original,
        attachment
      )
    ).toBe(true);
    expect(mockScreenshot).toHaveBeenCalledTimes(1);
    await expectCompleteComponent(original, attachment);
  }
);

it('passes the completed todo and scoped proof in the real todo response shape', async () => {
  await sharp({
    create: { width: 20, height: 20, channels: 3, background: '#ff00ff' },
  })
    .png()
    .toFile(path.join(mockDirectory, 'proof.png'));
  expect(
    await createTodoNotificationPreview({
      agentId: 'agent',
      sessionId: 'session',
      sessionPath: mockDirectory,
      todoId: 'todo-1',
      todoContent: 'Verify the result',
      completionSummary: 'The result was verified',
      sourceImageAssetUri: '/session-assets/agent/session/proof.png',
    })
  ).toContain('/todo-notifications/todo-todo-1-notification.png');
  expect(mockRenderedInput.sourceImage).toBeUndefined();
  expect(mockRenderedInput.execution.result).toEqual({
    todoId: 'todo-1',
    content: 'Verify the result',
    status: 'completed',
    completionSummary: 'The result was verified',
    proof: { imageAssetUri: expect.stringMatching(/^data:image\/png;base64,/) },
  });
  expect(mockRenderedInput.execution.metadata.result).toBeUndefined();
  expect(mockRenderedInput.execution.metadata.toolReason).toBe('Verify the result');
  await expectCompleteComponent(
    path.join(mockDirectory, 'todo-notifications/todo-todo-1.png'),
    path.join(mockDirectory, 'todo-notifications/todo-todo-1-notification.png')
  );
});
