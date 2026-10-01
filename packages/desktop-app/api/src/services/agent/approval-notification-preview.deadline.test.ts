import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

import { captureTodoNotificationPreviewWithDeadline } from './approval-notification-preview';

const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-preview-deadline-'));
afterEach(() => fs.rmSync(sessionPath, { recursive: true, force: true }));

it('uses a completed preview written just after capture times out', async () => {
  const input = {
    agentId: 'agent-1',
    sessionId: 'session-1',
    sessionPath,
    todoId: 'todo-1',
    todoContent: 'Verify the feature',
    completionSummary: 'Verified',
  };
  const outputPath = path.join(sessionPath, 'todo-notifications', 'todo-todo-1-notification.png');
  const image = await captureTodoNotificationPreviewWithDeadline(input, 20, async () => {
    await new Promise(resolve => setTimeout(resolve, 50));
    await fs.promises.mkdir(path.dirname(outputPath), { recursive: true });
    await sharp({ create: { width: 8, height: 8, channels: 3, background: '#ffffff' } })
      .png()
      .toFile(outputPath);
    await new Promise(resolve => setTimeout(resolve, 100));
    return `/session-assets/${input.agentId}/${input.sessionId}/todo-notifications/todo-todo-1-notification.png`;
  });
  expect(image).toBe(
    '/session-assets/agent-1/session-1/todo-notifications/todo-todo-1-notification.png'
  );
});
