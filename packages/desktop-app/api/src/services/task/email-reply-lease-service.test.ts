/// <reference types="jest" />

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { EmailReplyLeaseService } from './email-reply-lease-service';

describe('EmailReplyLeaseService security model', () => {
  let tempRoot: string;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-email-reply-lease-'));
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  it('issues and validates a lease for the owning device', () => {
    const service = new EmailReplyLeaseService(tempRoot);
    const token = service.createReplyLeaseToken({
      sessionId: 'session-1',
      threadId: 'thread-1',
      deviceId: 'device-alpha',
      version: 1,
    });

    expect(typeof token).toBe('string');
    expect(
      service.validateReplyLease({
        ownerDeviceId: 'device-alpha',
        replyLeaseToken: token,
        replyLeaseVersion: 1,
        currentDeviceId: 'device-alpha',
        sessionId: 'session-1',
        threadId: 'thread-1',
      })
    ).toBeNull();
  });

  it('rejects a lease when another device attempts to use it', () => {
    const service = new EmailReplyLeaseService(tempRoot);
    const token = service.createReplyLeaseToken({
      sessionId: 'session-2',
      threadId: 'thread-2',
      deviceId: 'device-alpha',
      version: 1,
    });

    expect(
      service.validateReplyLease({
        ownerDeviceId: 'device-alpha',
        replyLeaseToken: token,
        replyLeaseVersion: 1,
        currentDeviceId: 'device-bravo',
        sessionId: 'session-2',
        threadId: 'thread-2',
      })
    ).toContain('device-alpha');
  });

  it('rejects a tampered token payload', () => {
    const service = new EmailReplyLeaseService(tempRoot);
    const token = service.createReplyLeaseToken({
      sessionId: 'session-3',
      threadId: 'thread-3',
      deviceId: 'device-alpha',
      version: 1,
    })!;
    const [payload, signature] = token.split('.');
    const tamperedPayload = `${payload}x.${signature}`;

    expect(
      service.validateReplyLease({
        ownerDeviceId: 'device-alpha',
        replyLeaseToken: tamperedPayload,
        replyLeaseVersion: 1,
        currentDeviceId: 'device-alpha',
        sessionId: 'session-3',
        threadId: 'thread-3',
      })
    ).toBe('Reply lease token is invalid.');
  });

  it('rejects session mismatch even with a valid signature', () => {
    const service = new EmailReplyLeaseService(tempRoot);
    const token = service.createReplyLeaseToken({
      sessionId: 'session-4',
      threadId: 'thread-4',
      deviceId: 'device-alpha',
      version: 1,
    });

    expect(
      service.validateReplyLease({
        ownerDeviceId: 'device-alpha',
        replyLeaseToken: token,
        replyLeaseVersion: 1,
        currentDeviceId: 'device-alpha',
        sessionId: 'session-wrong',
        threadId: 'thread-4',
      })
    ).toContain('session mismatch');
  });

  it('rejects thread mismatch even with a valid signature', () => {
    const service = new EmailReplyLeaseService(tempRoot);
    const token = service.createReplyLeaseToken({
      sessionId: 'session-5',
      threadId: 'thread-5',
      deviceId: 'device-alpha',
      version: 1,
    });

    expect(
      service.validateReplyLease({
        ownerDeviceId: 'device-alpha',
        replyLeaseToken: token,
        replyLeaseVersion: 1,
        currentDeviceId: 'device-alpha',
        sessionId: 'session-5',
        threadId: 'thread-wrong',
      })
    ).toContain('thread mismatch');
  });

  it('rejects lease version mismatch', () => {
    const service = new EmailReplyLeaseService(tempRoot);
    const token = service.createReplyLeaseToken({
      sessionId: 'session-6',
      threadId: 'thread-6',
      deviceId: 'device-alpha',
      version: 1,
    });

    expect(
      service.validateReplyLease({
        ownerDeviceId: 'device-alpha',
        replyLeaseToken: token,
        replyLeaseVersion: 2,
        currentDeviceId: 'device-alpha',
        sessionId: 'session-6',
        threadId: 'thread-6',
      })
    ).toContain('version mismatch');
  });
});
