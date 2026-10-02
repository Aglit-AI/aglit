import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { renderTodoNotificationSummaryImage } from './todo-notification-summary-image';

describe('todo notification summary image', () => {
  it('renders a bounded readable PNG for a nonvisual completion with markup and long text', async () => {
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-notification-summary-'));
    try {
      const uri = await renderTodoNotificationSummaryImage({
        sessionPath,
        agentId: 'agent',
        sessionId: 'session',
        todoId: '../todo',
        todoContent: 'Review <report> & "owners"',
        completionSummary: 'Verified the original report. '.repeat(200),
      });
      expect(uri).toMatch(
        /^\/session-assets\/agent\/session\/notification-images\/[a-f0-9]{64}\.png$/
      );
      const file = path.join(sessionPath, 'notification-images', uri!.split('/').pop()!);
      const metadata = await sharp(file).metadata();
      expect(metadata).toMatchObject({ format: 'png', width: 780, height: 780 });
      const statistics = await sharp(file).stats();
      expect(statistics.channels[0].min).toBeLessThan(100);
      expect(statistics.channels[0].mean).toBeGreaterThan(180);
      expect(fs.statSync(file).size).toBeLessThan(300000);
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    } finally {
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  });

  it('does not manufacture a preview for an empty completion', async () => {
    expect(
      await renderTodoNotificationSummaryImage({
        sessionPath: os.tmpdir(),
        agentId: 'agent',
        sessionId: 'session',
        todoId: 'empty',
        todoContent: 'Review',
        completionSummary: ' ',
      })
    ).toBeUndefined();
  });
});
