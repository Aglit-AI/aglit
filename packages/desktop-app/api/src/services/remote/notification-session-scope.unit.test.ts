import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import { ReadableStream, TransformStream, WritableStream } from 'stream/web';

Object.assign(globalThis, {
  MessageChannel,
  MessagePort,
  ReadableStream,
  WritableStream,
  TransformStream,
});

import { PathManager } from '../../utils/path-manager';
import { resolveNotificationSessionScope } from './notification-session-scope';

describe('resolveNotificationSessionScope', () => {
  const originalRemoteDeviceId = process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
  afterEach(() => {
    jest.restoreAllMocks();
    if (originalRemoteDeviceId === undefined) delete process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
    else process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = originalRemoteDeviceId;
  });

  it('reads the exact agent session workspace and stable managed device identity', () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'notification-session-scope-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(userData);
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = 'device-1';
    const sessionPath = path.join(userData, 'agents', 'agent-1', 'sessions', 'session-1');
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({ workspaceId: 'workspace-1' })
    );
    const storageManager = {
      peek: () => undefined,
      getFullFilePath: (segments: string[]) => path.join(userData, ...segments),
    };

    expect(
      resolveNotificationSessionScope(storageManager as any, 'agent-1', 'session-1')
    ).toEqual({ deviceId: 'device-1', workspaceId: 'workspace-1' });
  });

  it.each([
    [{ userEmail: ' Owner@Example.com ' }, ['owner@example.com']],
    [{ apiKeyEmail: 'key@example.com' }, undefined],
    [{}, undefined],
  ])('uses only the authenticated user as a requester fallback %j', (remoteAuth, recipients) => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'notification-requester-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(userData);
    const sessionPath = path.join(userData, 'agents', 'agent-1', 'sessions', 'session-1');
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(path.join(sessionPath, 'session-config.json'), JSON.stringify({
      workspaceId: 'workspace-1', remoteAuth,
    }));
    try {
      const storage = { peek: () => undefined,
        getFullFilePath: (segments: string[]) => path.join(userData, ...segments) };
      expect(resolveNotificationSessionScope(storage as any, 'agent-1', 'session-1')
        .allowedNotificationRecipientEmails).toEqual(recipients);
    } finally {
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });

  it('fails closed to device-only scope when the session has no workspace', () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'notification-session-unscoped-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(userData);
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = 'device-1';
    const storageManager = {
      peek: () => undefined,
      getFullFilePath: (segments: string[]) => path.join(userData, ...segments),
    };

    expect(
      resolveNotificationSessionScope(storageManager as any, 'agent-1', 'missing-session')
    ).toEqual({ deviceId: 'device-1' });
  });

  it('resolves requester-locked notification recipients from the linked task record', () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'notification-session-task-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(userData);
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = 'device-1';
    const sessionPath = path.join(userData, 'agents', 'agent-1', 'sessions', 'session-1');
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({ workspaceId: 'workspace-1', taskId: 'task-1' })
    );
    fs.writeFileSync(
      path.join(userData, 'tasks.json'),
      JSON.stringify({
        'task:task-1': {
          id: 'task-1',
          requestedByEmail: 'requester@example.com',
          allowedNotificationRecipientEmails: ['teammate@example.com'],
        },
      })
    );
    const storageManager = {
      peek: () => undefined,
      getFullFilePath: (segments: string[]) => path.join(userData, ...segments),
    };

    expect(
      resolveNotificationSessionScope(storageManager as any, 'agent-1', 'session-1')
    ).toEqual({
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      allowedNotificationRecipientEmails: ['requester@example.com', 'teammate@example.com'],
    });
  });

  it('recovers the scoped notification workspace from the linked task', () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'notification-task-workspace-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(userData);
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = 'device-1';
    const sessionPath = path.join(userData, 'agents', 'agent-1', 'sessions', 'session-1');
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({ taskId: 'task-1' })
    );
    fs.writeFileSync(
      path.join(userData, 'tasks.json'),
      JSON.stringify({
        'task:task-1': {
          id: 'task-1',
          workspaceId: 'workspace-from-task',
        },
      })
    );
    const storageManager = {
      peek: () => undefined,
      getFullFilePath: (segments: string[]) => path.join(userData, ...segments),
    };

    expect(
      resolveNotificationSessionScope(storageManager as any, 'agent-1', 'session-1')
    ).toEqual({ deviceId: 'device-1', workspaceId: 'workspace-from-task' });
  });

  it('fails closed when explicit recipients exist without a requester identity', () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'notification-session-fail-closed-'));
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(userData);
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = 'device-1';
    const sessionPath = path.join(userData, 'agents', 'agent-1', 'sessions', 'session-1');
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({ workspaceId: 'workspace-1', taskId: 'task-1' })
    );
    fs.writeFileSync(
      path.join(userData, 'tasks.json'),
      JSON.stringify({
        'task:task-1': {
          id: 'task-1',
          allowedNotificationRecipientEmails: ['teammate@example.com'],
        },
      })
    );
    const storageManager = {
      peek: () => undefined,
      getFullFilePath: (segments: string[]) => path.join(userData, ...segments),
    };

    expect(
      resolveNotificationSessionScope(storageManager as any, 'agent-1', 'session-1')
    ).toEqual({ deviceId: 'device-1', workspaceId: 'workspace-1' });
  });
});
