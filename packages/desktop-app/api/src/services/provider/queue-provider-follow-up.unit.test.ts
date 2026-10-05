/** @jest-environment node */
import 'reflect-metadata';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as crypto from 'crypto';
import {
  appendSessionTimelineEntry,
  readAllSessionTimelineEntries,
} from '../chat/session-timeline-log';
import { PendingUserMessageService } from '../chat/pending-user-message-service';
import { queueProviderFollowUp } from './queue-provider-follow-up';

describe('active-provider follow-up persistence', () => {
  let sessionPath: string;
  beforeEach(() => {
    sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'followup-'));
  });
  afterEach(() => fs.rmSync(sessionPath, { recursive: true, force: true }));
  function fixture(messageId = crypto.randomUUID()) {
    const mailbox = new PendingUserMessageService();
    const sessionId = crypto.randomUUID();
    const logMessage = jest.fn(async (metadata: Record<string, unknown>) => {
      appendSessionTimelineEntry(sessionPath, {
        role: 'user',
        content: 'Inspect this proof',
        timestamp: new Date().toISOString(),
        metadata,
      });
    });
    const deliver = jest.fn((message: string) =>
      mailbox.queue(sessionId, message, { idempotencyKey: messageId })
    );
    return {
      mailbox,
      options: {
        agentId: 'test-agent',
        sessionId,
        sessionPath,
        messageId,
        message: 'Inspect this proof',
        attachments: [
          {
            name: 'proof.png',
            mimeType: 'image/png',
            base64: Buffer.from('image bytes').toString('base64'),
          },
        ],
        metadata: { source: 'queued_user_message' },
        logMessage,
        deliver,
        dispatcher: {
          prepare: jest.fn(async () => ({ id: messageId })),
          ready: jest.fn(async () => undefined),
          dispatch: jest.fn(async () => false),
        } as any,
      },
    };
  }
  it('persists one attachment and one turn across simultaneous retries and retry after consumption', async () => {
    const { mailbox, options } = fixture();
    await Promise.all(Array.from({ length: 6 }, () => queueProviderFollowUp(options)));
    const entry = readAllSessionTimelineEntries(sessionPath)[0];
    const attachment = (entry.metadata?.attachments as any[])[0];
    const filePath = path.join(sessionPath, attachment.relativePath);
    expect(fs.readFileSync(filePath, 'utf8')).toBe('image bytes');
    expect(attachment.sessionAssetUri).toBe(
      `/session-assets/test-agent/${options.sessionId}/${attachment.relativePath}`
    );
    expect(mailbox.consumePending(options.sessionId)).toContain(filePath);
    await queueProviderFollowUp(options);
    expect(mailbox.consumePending(options.sessionId)).toBeNull();
    expect(options.deliver).toHaveBeenCalledTimes(1);
    expect(options.logMessage).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(path.join(sessionPath, 'attachments'))).toHaveLength(1);
  });
  it('deduplicates persisted turns outside the recent timeline tail without relying on memory', async () => {
    const { options } = fixture();
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content: options.message,
      timestamp: new Date().toISOString(),
      metadata: { clientMessageId: options.messageId },
    });
    for (let i = 0; i < 300; i++)
      appendSessionTimelineEntry(sessionPath, {
        role: 'assistant',
        content: 'working',
        timestamp: new Date().toISOString(),
      });
    await queueProviderFollowUp(options);
    expect(options.deliver).not.toHaveBeenCalled();
    expect(options.logMessage).not.toHaveBeenCalled();
  });
  it('allows intentional identical text with a new client ID', async () => {
    const { options } = fixture();
    await queueProviderFollowUp(options);
    await queueProviderFollowUp({ ...options, messageId: crypto.randomUUID() });
    expect(options.logMessage).toHaveBeenCalledTimes(2);
  });
  it('does not acknowledge or queue text when its attachment cannot be saved', async () => {
    const { options } = fixture();
    fs.writeFileSync(path.join(sessionPath, 'attachments'), 'not a directory');
    await expect(queueProviderFollowUp(options)).rejects.toThrow();
    expect(options.deliver).not.toHaveBeenCalled();
    expect(options.logMessage).not.toHaveBeenCalled();
    fs.unlinkSync(path.join(sessionPath, 'attachments'));
    await queueProviderFollowUp(options);
    expect(options.logMessage).toHaveBeenCalledTimes(1);
  });
});
