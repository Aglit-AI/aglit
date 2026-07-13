/// <reference types="jest" />
import 'reflect-metadata';
import { afterAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { PushNotificationDeliveryResult } from '@aglit-ai/types';
import { PushNotificationService } from './push-notification-service';
import { PathManager } from '../../utils/path-manager';

type SendToUserMock = (
  accessToken: string,
  payload: any,
  sensitivePayload?: Record<string, unknown>,
  options?: { recipientEmails?: string[] }
) => Promise<PushNotificationDeliveryResult[]>;

const originalRemoteAccessDeviceId = process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
const originalManagedDeviceId = process.env.AGLIT_MANAGED_DEVICE_ID;

beforeEach(() => {
  delete process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
  delete process.env.AGLIT_MANAGED_DEVICE_ID;
});

afterAll(() => {
  if (originalRemoteAccessDeviceId === undefined) {
    delete process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
  } else {
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = originalRemoteAccessDeviceId;
  }
  if (originalManagedDeviceId === undefined) {
    delete process.env.AGLIT_MANAGED_DEVICE_ID;
  } else {
    process.env.AGLIT_MANAGED_DEVICE_ID = originalManagedDeviceId;
  }
});

const decryptNotificationPayloadForTest = (
  privateKey: crypto.KeyObject,
  encryptedPayload: {
    senderPublicKey: string;
    envelope: { nonce: string; ciphertext: string };
  }
): Record<string, unknown> => {
  const senderPublicKey = crypto.createPublicKey({
    key: Buffer.from(encryptedPayload.senderPublicKey, 'base64'),
    format: 'der',
    type: 'spki',
  });
  const sharedSecret = crypto.diffieHellman({
    privateKey,
    publicKey: senderPublicKey,
  });
  const aesKey = crypto.createHash('sha256').update(sharedSecret).digest();
  const nonce = Buffer.from(encryptedPayload.envelope.nonce, 'base64');
  const combined = Buffer.from(encryptedPayload.envelope.ciphertext, 'base64');
  const authTag = combined.subarray(combined.length - 16);
  const ciphertext = combined.subarray(0, combined.length - 16);
  const decipher = crypto.createDecipheriv('AES-256-GCM', aesKey, nonce) as crypto.DecipherGCM;
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(plaintext.toString('utf8')) as Record<string, unknown>;
};

const createMockStorageManager = (userDataRoot: string) => {
  return {
    getFullFilePath(pathSegments: string[], options: { ensureParent?: boolean } = {}) {
      const fullPath = path.join(userDataRoot, ...pathSegments.filter(Boolean));
      if (options.ensureParent !== false) {
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      }
      return fullPath;
    },
  };
};

const withNotificationDeviceEnv = async <T>(
  env: { remoteAccessDeviceId?: string | null; managedDeviceId?: string | null },
  callback: () => Promise<T>
): Promise<T> => {
  const originalRemoteAccessDeviceId = process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
  const originalManagedDeviceId = process.env.AGLIT_MANAGED_DEVICE_ID;

  const applyValue = (
    key: 'AGLIT_REMOTE_ACCESS_DEVICE_ID' | 'AGLIT_MANAGED_DEVICE_ID',
    value: string | null | undefined
  ) => {
    if (value === undefined) {
      return;
    }
    if (value === null) {
      delete process.env[key];
      return;
    }
    process.env[key] = value;
  };

  applyValue('AGLIT_REMOTE_ACCESS_DEVICE_ID', env.remoteAccessDeviceId);
  applyValue('AGLIT_MANAGED_DEVICE_ID', env.managedDeviceId);

  try {
    return await callback();
  } finally {
    if (originalRemoteAccessDeviceId === undefined) {
      delete process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
    } else {
      process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = originalRemoteAccessDeviceId;
    }
    if (originalManagedDeviceId === undefined) {
      delete process.env.AGLIT_MANAGED_DEVICE_ID;
    } else {
      process.env.AGLIT_MANAGED_DEVICE_ID = originalManagedDeviceId;
    }
  }
};

describe('PushNotificationService notification image resolution', () => {
  it('resolves global session asset URLs for encrypted mobile notification images', () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-assets-'));
    const storageManager = createMockStorageManager(userDataRoot);
    const service = new PushNotificationService(storageManager as any);
    const proofPath = storageManager.getFullFilePath(
      ['sessions', 'session-1', 'desktop', 'display-1', 'frame.png'],
      { ensureParent: true }
    );
    fs.writeFileSync(proofPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const resolved = (service as any).resolveLocalImageSource(
      'https://device.example/session-assets/sessions/session-1/desktop/display-1/frame.png'
    );

    expect(resolved).toMatchObject({
      localPath: proofPath,
      notificationAssetBaseUrl: 'https://device.example',
      notificationAssetRoutingQuery: '',
      fileName: 'frame.png',
      mimeType: 'image/png',
    });
  });

  it('resolves agent-scoped session asset URLs without collapsing their scope', () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-agent-assets-'));
    const storageManager = createMockStorageManager(userDataRoot);
    const service = new PushNotificationService(storageManager as any);
    const userDataPathSpy = jest
      .spyOn(PathManager, 'getUserDataPath')
      .mockReturnValue(userDataRoot);
    const proofPath = path.join(
      userDataRoot,
      'agents',
      'aglit-agle-agent',
      'sessions',
      'session-1',
      'browser',
      'tab-1',
      'proof.webp'
    );
    fs.mkdirSync(path.dirname(proofPath), { recursive: true });
    fs.writeFileSync(proofPath, Buffer.from([0x52, 0x49, 0x46, 0x46]));

    try {
      const resolved = (service as any).resolveLocalImageSource(
        'https://device.example/session-assets/aglit-agle-agent/session-1/browser/tab-1/proof.webp'
      );

      expect(resolved).toMatchObject({
        localPath: proofPath,
        notificationAssetBaseUrl: 'https://device.example',
        notificationAssetRoutingQuery: '',
        fileName: 'proof.webp',
        mimeType: 'image/webp',
      });
    } finally {
      userDataPathSpy.mockRestore();
    }
  });

  it('preserves the remote-access proxy prefix in encrypted attachment URLs', async () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-rich-prefix-'));
    const storageManager = createMockStorageManager(userDataRoot);
    const service = new PushNotificationService(storageManager as any);
    const agentId = 'aglit-agle-agent';
    const sessionId = 'session-prefixed';
    const relativePath = 'iphone/proof.png';
    const localPath = path.join(
      userDataRoot,
      'agents',
      agentId,
      'sessions',
      sessionId,
      'iphone',
      'proof.png'
    );
    fs.mkdirSync(path.dirname(localPath), { recursive: true });
    fs.writeFileSync(localPath, Buffer.from('image-data'));
    const userDataPathSpy = jest
      .spyOn(PathManager, 'getUserDataPath')
      .mockReturnValue(userDataRoot);

    const { publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const device = {
      deviceId: 'ios-device-prefix',
      encryptionPublicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    } as any;
    try {
      const source = (service as any).resolveLocalImageSource(
        `https://app.aglit.ai/remote-access/api/session-assets/${agentId}/${sessionId}/${relativePath}?deviceId=desktop-1&workspaceId=workspace-1`
      );
      expect(source).toMatchObject({
        localPath,
        notificationAssetBaseUrl: 'https://app.aglit.ai/remote-access/api',
        notificationAssetRoutingQuery: 'deviceId=desktop-1&workspaceId=workspace-1',
      });
      const encryptedUrl = (service as any).createEncryptedNotificationImageUrl(device, source);

      expect(encryptedUrl).toMatch(
        /^https:\/\/app\.aglit\.ai\/remote-access\/api\/notification-assets\/[^?]+\?deviceId=desktop-1&workspaceId=workspace-1&token=/
      );
    } finally {
      userDataPathSpy.mockRestore();
    }
  });
});

describe('PushNotificationService tool approval notifications', () => {
  it('sends backend presentation metadata in the encrypted approval payload', async () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-approval-'));
    const storageManager = createMockStorageManager(userDataRoot);
    const service = new PushNotificationService(storageManager as any);
    const sendToUser = jest.fn<SendToUserMock>(async () => []);
    (service as any).sendToUser = sendToUser;

    await service.sendToolApprovalNotification(
      'access-token',
      'aglit-agle-agent',
      'session-1',
      'tool-execution-1',
      {
        agentName: 'Agle',
        toolName: 'Google Docs',
        toolReason: 'Creating the PRD draft',
        actionLabel: 'Create document',
        appIcon: 'https://docs.example/icon.png',
      }
    );

    expect(sendToUser).toHaveBeenCalledTimes(1);
    const [, payload, sensitivePayload] = sendToUser.mock.calls[0] as [
      string,
      any,
      Record<string, unknown>,
    ];

    expect(payload).toMatchObject({
      type: 'tool_approval_required',
      title: 'Agle needs approval',
      body: 'Needs your approval',
      category: 'tool_approval',
      data: {},
    });
    expect(sensitivePayload).toMatchObject({
      type: 'tool_approval_required',
      title: 'Agle needs approval',
      subtitle: 'Create document',
      body: 'Creating the PRD draft',
      agentId: 'aglit-agle-agent',
      sessionId: 'session-1',
      id: 'tool-execution-1',
      displayName: 'Google Docs',
      toolName: 'Google Docs',
      toolReason: 'Creating the PRD draft',
      actionLabel: 'Create document',
      appIcon: 'https://docs.example/icon.png',
      deepLink: 'aglit-ai://session/aglit-agle-agent/session-1',
    });
  });
});

describe('PushNotificationService clarification notifications', () => {
  it('marks required task input urgent and links back to the same scoped session', async () => {
    const storageManager = createMockStorageManager(
      fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-clarification-'))
    );
    const service = new PushNotificationService(storageManager as any);
    const sendToUser = jest.fn<SendToUserMock>(async () => []);
    (service as any).sendToUser = sendToUser;

    await service.sendTaskClarificationRequiredNotification(
      'access-token',
      'aglit-agle-agent',
      'session-login',
      'Sign in to Google Cloud to continue',
      {
        agentName: 'Agle',
        taskId: 'task-deploy',
        deviceId: 'device-1',
        workspaceId: 'workspace-1',
      }
    );

    const [, payload, sensitivePayload] = sendToUser.mock.calls[0] as [
      string,
      any,
      Record<string, unknown>,
    ];
    expect(payload).toMatchObject({
      type: 'task_clarification_required',
      actionable: true,
      data: { urgent: true, sessionId: 'session-login' },
    });
    expect(sensitivePayload).toMatchObject({
      type: 'task_clarification_required',
      urgent: true,
      taskId: 'task-deploy',
      deepLink:
        'aglit-ai://devices/device-1/workspaces/workspace-1/chats/session-login?agentId=aglit-agle-agent&taskId=task-deploy',
    });
  });

  it('deduplicates identical clarification notifications during the cooldown', async () => {
    const storageManager = createMockStorageManager(
      fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-clarification-dedupe-'))
    );
    const service = new PushNotificationService(storageManager as any);
    const sendToUser = jest.fn<SendToUserMock>(async () => []);
    (service as any).sendToUser = sendToUser;

    const args = [
      'access-token',
      'aglit-agle-agent',
      'session-login',
      'A new MFA code is required',
      { taskId: 'task-deploy' },
    ] as const;
    await service.sendTaskClarificationRequiredNotification(...args);
    await service.sendTaskClarificationRequiredNotification(...args);

    expect(sendToUser).toHaveBeenCalledTimes(1);
  });
});

describe('PushNotificationService session completed notifications', () => {
  it('uses the final message and routing metadata in the APNs fallback payload', async () => {
    await withNotificationDeviceEnv(
      { remoteAccessDeviceId: null, managedDeviceId: null },
      async () => {
        const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-complete-'));
        const storageManager = createMockStorageManager(userDataRoot);
        const service = new PushNotificationService(storageManager as any);
        const sendToUser = jest.fn<SendToUserMock>(async () => []);
        (service as any).sendToUser = sendToUser;

        await service.sendSessionCompletedNotification(
          'access-token',
          'aglit-agle-agent',
          'session-1',
          {
            agentName: 'Agle',
            finalMessage: 'Done. I fixed the mobile notifications and deployed the worker.',
          }
        );

        expect(sendToUser).toHaveBeenCalledTimes(1);
        const [, payload, sensitivePayload] = sendToUser.mock.calls[0] as [
          string,
          any,
          Record<string, unknown>,
        ];
        expect(payload.title).toBe('Agle replied');
        expect(payload.body).toBe(
          'Done. I fixed the mobile notifications and deployed the worker.'
        );
        expect(payload.data).toMatchObject({
          agentId: 'aglit-agle-agent',
          sessionId: 'session-1',
          deepLink: 'aglit-ai://session/aglit-agle-agent/session-1',
        });
        expect(sensitivePayload).toMatchObject({
          title: 'Agle replied',
          body: 'Done. I fixed the mobile notifications and deployed the worker.',
          agentId: 'aglit-agle-agent',
          sessionId: 'session-1',
          deepLink: 'aglit-ai://session/aglit-agle-agent/session-1',
        });
      }
    );
  });

  it('uses the configured managed device id for unscoped session completion links', async () => {
    const originalRemoteAccessDeviceId = process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
    const originalManagedDeviceId = process.env.AGLIT_MANAGED_DEVICE_ID;
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = 'remote-device-1';
    delete process.env.AGLIT_MANAGED_DEVICE_ID;
    try {
      const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-complete-'));
      const storageManager = createMockStorageManager(userDataRoot);
      const service = new PushNotificationService(storageManager as any);
      const sendToUser = jest.fn<SendToUserMock>(async () => []);
      (service as any).sendToUser = sendToUser;

      await service.sendSessionCompletedNotification(
        'access-token',
        'aglit-agle-agent',
        'session-1',
        {
          agentName: 'Agle',
          finalMessage: 'Done.',
        }
      );

      const [, payload, sensitivePayload] = sendToUser.mock.calls[0] as [
        string,
        any,
        Record<string, unknown>,
      ];
      expect(payload.data).toMatchObject({
        deviceId: 'remote-device-1',
        deepLink: 'aglit-ai://session/aglit-agle-agent/session-1?deviceId=remote-device-1',
      });
      expect(sensitivePayload).toMatchObject({
        deviceId: 'remote-device-1',
        deepLink: 'aglit-ai://session/aglit-agle-agent/session-1?deviceId=remote-device-1',
      });
    } finally {
      if (originalRemoteAccessDeviceId === undefined) {
        delete process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
      } else {
        process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = originalRemoteAccessDeviceId;
      }
      if (originalManagedDeviceId === undefined) {
        delete process.env.AGLIT_MANAGED_DEVICE_ID;
      } else {
        process.env.AGLIT_MANAGED_DEVICE_ID = originalManagedDeviceId;
      }
    }
  });

  it('falls back to the generic complete message when finalMessage is blank', async () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-complete-'));
    const storageManager = createMockStorageManager(userDataRoot);
    const service = new PushNotificationService(storageManager as any);
    const sendToUser = jest.fn<SendToUserMock>(async () => []);
    (service as any).sendToUser = sendToUser;

    await service.sendSessionCompletedNotification(
      'access-token',
      'aglit-agle-agent',
      'session-1',
      {
        finalMessage: '   ',
      }
    );

    const [, payload, sensitivePayload] = sendToUser.mock.calls[0] as [
      string,
      any,
      Record<string, unknown>,
    ];
    expect(payload.body).toBe('Your task is complete');
    expect(sensitivePayload.body).toBe('Your task is complete');
  });

  it('sends rich session completion text and image to web push devices', async () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-web-'));
    const storageManager = createMockStorageManager(userDataRoot);
    const service = new PushNotificationService(storageManager as any);
    const originalFetch = globalThis.fetch;
    const originalPushRelayUrl = process.env.AGLIT_PUSH_RELAY_URL;
    let sendRequestBody: any;

    process.env.AGLIT_PUSH_RELAY_URL = 'https://push.example';
    const fetchMock = jest.fn(async (input: unknown, init?: { body?: unknown }) => {
      const url = String(input);
      if (url.endsWith('/api/users/me/push/devices')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            devices: [
              {
                deviceId: 'web-device-1',
                status: 'active',
                platform: 'web',
                service: 'webpush',
                pushToken: 'web-token',
              },
            ],
          }),
        } as Response;
      }
      if (url.endsWith('/api/users/me/push/send')) {
        sendRequestBody = JSON.parse(String(init?.body ?? '{}'));
        return {
          ok: true,
          json: async () => ({
            success: true,
            sent: 1,
            results: [{ deviceId: 'web-device-1', success: true }],
          }),
        } as Response;
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });
    (globalThis as unknown as { fetch: typeof fetch }).fetch = fetchMock as unknown as typeof fetch;

    try {
      await service.sendToUser(
        'access-token',
        {
          type: 'session_completed',
          title: 'Agle replied',
          body: 'Your task is complete',
          data: { agentId: 'aglit-agle-agent', sessionId: 'session-1' },
        } as any,
        {
          title: 'Agle',
          body: 'Done. Proof is attached.',
          imageUrl: 'https://proof.example/session-1.png',
          agentId: 'aglit-agle-agent',
          sessionId: 'session-1',
        }
      );
    } finally {
      (globalThis as unknown as { fetch: typeof fetch }).fetch = originalFetch;
      if (originalPushRelayUrl === undefined) {
        delete process.env.AGLIT_PUSH_RELAY_URL;
      } else {
        process.env.AGLIT_PUSH_RELAY_URL = originalPushRelayUrl;
      }
    }

    expect(sendRequestBody?.perDevicePayloads).toHaveLength(1);
    const webPayload = sendRequestBody.perDevicePayloads[0].payload;
    expect(webPayload).toMatchObject({
      title: 'Agle',
      body: 'Done. Proof is attached.',
      imageUrl: 'https://proof.example/session-1.png',
      data: {
        agentId: 'aglit-agle-agent',
        sessionId: 'session-1',
        title: 'Agle',
        body: 'Done. Proof is attached.',
        imageUrl: 'https://proof.example/session-1.png',
      },
    });
  });

  it('keeps encrypted proof image URLs top-level for native mobile rich notifications', async () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-native-rich-'));
    const storageManager = createMockStorageManager(userDataRoot);
    const service = new PushNotificationService(storageManager as any);
    const userDataPathSpy = jest
      .spyOn(PathManager, 'getUserDataPath')
      .mockReturnValue(userDataRoot);
    const originalFetch = globalThis.fetch;
    const originalPushRelayUrl = process.env.AGLIT_PUSH_RELAY_URL;
    let sendRequestBody: any;

    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
    });
    const encryptionPublicKey = Buffer.from(
      publicKey.export({ type: 'spki', format: 'der' })
    ).toString('base64');
    const proofPath = path.join(
      userDataRoot,
      'agents',
      'aglit-agle-agent',
      'sessions',
      'session-1',
      'browser',
      'tab-1',
      'proof.png'
    );
    fs.mkdirSync(path.dirname(proofPath), { recursive: true });
    fs.writeFileSync(proofPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01]));

    process.env.AGLIT_PUSH_RELAY_URL = 'https://push.example';
    const fetchMock = jest.fn(async (input: unknown, init?: { body?: unknown }) => {
      const url = String(input);
      if (url.endsWith('/api/users/me/push/devices')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            devices: [
              {
                deviceId: 'ios-device-1',
                status: 'active',
                platform: 'ios',
                service: 'apns',
                pushToken: 'a'.repeat(64),
                encryptionPublicKey,
              },
            ],
          }),
        } as Response;
      }
      if (url.endsWith('/api/users/me/push/send')) {
        sendRequestBody = JSON.parse(String(init?.body ?? '{}'));
        return {
          ok: true,
          json: async () => ({
            success: true,
            sent: 1,
            results: [{ deviceId: 'ios-device-1', success: true }],
          }),
        } as Response;
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });
    (globalThis as unknown as { fetch: typeof fetch }).fetch = fetchMock as unknown as typeof fetch;

    try {
      await service.sendToUser(
        'access-token',
        {
          type: 'session_completed',
          title: 'Agle replied',
          body: 'Your task is complete',
          imageUrl:
            'https://device.example/session-assets/aglit-agle-agent/session-1/browser/tab-1/proof.png',
          data: { agentId: 'aglit-agle-agent', sessionId: 'session-1' },
        } as any,
        {
          title: 'Agle',
          body: 'Done. Proof is attached.',
          imageUrl:
            'https://device.example/session-assets/aglit-agle-agent/session-1/browser/tab-1/proof.png',
          agentId: 'aglit-agle-agent',
          sessionId: 'session-1',
        }
      );
    } finally {
      (globalThis as unknown as { fetch: typeof fetch }).fetch = originalFetch;
      userDataPathSpy.mockRestore();
      if (originalPushRelayUrl === undefined) {
        delete process.env.AGLIT_PUSH_RELAY_URL;
      } else {
        process.env.AGLIT_PUSH_RELAY_URL = originalPushRelayUrl;
      }
    }

    expect(sendRequestBody?.perDevicePayloads).toHaveLength(1);
    const nativePayload = sendRequestBody.perDevicePayloads[0].payload;
    expect(nativePayload.imageUrl).toMatch(
      /^https:\/\/device\.example\/notification-assets\/[^?]+\?token=/
    );
    expect(nativePayload.imageUrl).not.toContain('/session-assets/');
    expect(nativePayload.data.encryptedPayload).toBeDefined();
    const decryptedPayload = decryptNotificationPayloadForTest(
      privateKey,
      nativePayload.data.encryptedPayload
    );
    expect(decryptedPayload.imageUrl).toMatch(
      /^https:\/\/device\.example\/notification-assets\/[^?]+\?token=/
    );
    expect(decryptedPayload.proofImageUrl).toBe(
      'https://device.example/session-assets/aglit-agle-agent/session-1/browser/tab-1/proof.png'
    );
  });
});

describe('PushNotificationService recipient authorization fanout', () => {
  it('requests and sends recipient-scoped device fanout through the public API', async () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-recipient-fanout-'));
    const storageManager = createMockStorageManager(userDataRoot);
    const service = new PushNotificationService(storageManager as any);
    const originalFetch = globalThis.fetch;
    const originalPushRelayUrl = process.env.AGLIT_PUSH_RELAY_URL;
    const requests: Array<{ url: string; body?: any }> = [];

    process.env.AGLIT_PUSH_RELAY_URL = 'https://push.example';
    const fetchMock = jest.fn(async (input: unknown, init?: { body?: unknown }) => {
      const url = String(input);
      requests.push({
        url,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (url.includes('/api/users/me/push/devices')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            devices: [
              {
                deviceId: 'web-device-1',
                status: 'active',
                platform: 'web',
                service: 'webpush',
                pushToken: 'web-token',
              },
            ],
          }),
        } as Response;
      }
      if (url.endsWith('/api/users/me/push/send')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            sent: 1,
            results: [{ deviceId: 'web-device-1', success: true }],
          }),
        } as Response;
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });
    (globalThis as unknown as { fetch: typeof fetch }).fetch = fetchMock as unknown as typeof fetch;

    try {
      await service.sendToUser(
        'access-token',
        {
          type: 'session_completed',
          title: 'Agle replied',
          body: 'Your task is complete',
          data: { agentId: 'aglit-agle-agent', sessionId: 'session-1' },
        } as any,
        {
          title: 'Agle',
          body: 'Done. Proof is attached.',
          agentId: 'aglit-agle-agent',
          sessionId: 'session-1',
        },
        { recipientEmails: ['teammate@example.com'] }
      );
    } finally {
      (globalThis as unknown as { fetch: typeof fetch }).fetch = originalFetch;
      if (originalPushRelayUrl === undefined) {
        delete process.env.AGLIT_PUSH_RELAY_URL;
      } else {
        process.env.AGLIT_PUSH_RELAY_URL = originalPushRelayUrl;
      }
    }

    expect(requests[0]?.url).toContain('recipientEmail=teammate%40example.com');
    expect(requests[1]?.body).toMatchObject({
      recipientEmails: ['teammate@example.com'],
      perDevicePayloads: [
        {
          deviceId: 'web-device-1',
          payload: expect.objectContaining({
            title: 'Agle',
            body: 'Done. Proof is attached.',
          }),
        },
      ],
    });
  });
});

describe('PushNotificationService todo completed notifications', () => {
  it('uses scoped chat deep links for task-created notifications when session scope is available', async () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-task-created-'));
    const storageManager = createMockStorageManager(userDataRoot);
    const service = new PushNotificationService(storageManager as any);
    const sendToUser = jest.fn<SendToUserMock>(async () => []);
    (service as any).sendToUser = sendToUser;

    await service.sendTaskCreatedNotification('access-token', 'aglit-agle-agent', 'task-1', {
      agentName: 'Agle',
      taskName: 'Finish notification proof',
      ticketId: 'AGLE-754',
      deviceId: 'remote-device-1',
      workspaceId: 'workspace-1',
      sessionId: 'session-1',
    });

    expect(sendToUser).toHaveBeenCalledTimes(1);
    const [, payload, sensitivePayload] = sendToUser.mock.calls[0] as [
      string,
      any,
      Record<string, unknown>,
    ];
    const expectedDeepLink =
      'aglit-ai://devices/remote-device-1/workspaces/workspace-1/chats/session-1?agentId=aglit-agle-agent&taskId=task-1&ticketId=AGLE-754';
    expect(payload.data).toMatchObject({
      taskId: 'task-1',
      deviceId: 'remote-device-1',
      workspaceId: 'workspace-1',
      sessionId: 'session-1',
      deepLink: expectedDeepLink,
    });
    expect(sensitivePayload).toMatchObject({
      type: 'task_created',
      taskId: 'task-1',
      deviceId: 'remote-device-1',
      workspaceId: 'workspace-1',
      sessionId: 'session-1',
      deepLink: expectedDeepLink,
    });
  });

  it('sends agent name, todo proof text, and proof image metadata', async () => {
    await withNotificationDeviceEnv(
      { remoteAccessDeviceId: null, managedDeviceId: null },
      async () => {
        const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-todo-'));
        const storageManager = createMockStorageManager(userDataRoot);
        const service = new PushNotificationService(storageManager as any);
        const sendToUser = jest.fn<SendToUserMock>(async () => []);
        (service as any).sendToUser = sendToUser;

        await service.sendTodoCompletedNotification(
          'access-token',
          'aglit-agle-agent',
          'session-1',
          {
            agentName: 'Agle',
            todoContent: 'Verify desktop stream reconnects',
            proofLabel: 'Tool: Browser Screenshot (tool-1)',
            imageUrl: '/session-assets/aglit-agle-agent/session-1/browser/tab-1/proof.png',
          }
        );

        expect(sendToUser).toHaveBeenCalledTimes(1);
        const [, payload, sensitivePayload] = sendToUser.mock.calls[0] as [
          string,
          any,
          Record<string, unknown>,
        ];

        expect(payload).toMatchObject({
          type: 'todo_completed',
          title: 'Agle finished todo',
          body: 'Verify desktop stream reconnects\nProof: Tool: Browser Screenshot (tool-1)',
          imageUrl: '/session-assets/aglit-agle-agent/session-1/browser/tab-1/proof.png',
          proofImageUrl: '/session-assets/aglit-agle-agent/session-1/browser/tab-1/proof.png',
          data: {
            agentId: 'aglit-agle-agent',
            sessionId: 'session-1',
            deepLink: 'aglit-ai://session/aglit-agle-agent/session-1',
            proofImageUrl: '/session-assets/aglit-agle-agent/session-1/browser/tab-1/proof.png',
          },
        });
        expect(sensitivePayload).toMatchObject({
          type: 'todo_completed',
          title: 'Agle finished todo',
          subtitle: 'Todo completed',
          body: 'Verify desktop stream reconnects\nProof: Tool: Browser Screenshot (tool-1)',
          agentId: 'aglit-agle-agent',
          sessionId: 'session-1',
          deepLink: 'aglit-ai://session/aglit-agle-agent/session-1',
          imageUrl: '/session-assets/aglit-agle-agent/session-1/browser/tab-1/proof.png',
          proofImageUrl: '/session-assets/aglit-agle-agent/session-1/browser/tab-1/proof.png',
        });
      }
    );
  });

  it('uses the configured managed device id for unscoped todo proof links', async () => {
    const originalRemoteAccessDeviceId = process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
    const originalManagedDeviceId = process.env.AGLIT_MANAGED_DEVICE_ID;
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = 'remote-device-1';
    delete process.env.AGLIT_MANAGED_DEVICE_ID;
    try {
      const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-todo-'));
      const storageManager = createMockStorageManager(userDataRoot);
      const service = new PushNotificationService(storageManager as any);
      const sendToUser = jest.fn<SendToUserMock>(async () => []);
      (service as any).sendToUser = sendToUser;

      await service.sendTodoCompletedNotification('access-token', 'aglit-agle-agent', 'session-1', {
        agentName: 'Agle',
        todoContent: 'Capture physical iPhone proof',
        proofLabel: 'Tool: iPhone Screenshot (tool-1)',
        imageUrl: '/session-assets/aglit-agle-agent/session-1/iphone/proof.png',
      });

      const [, payload, sensitivePayload] = sendToUser.mock.calls[0] as [
        string,
        any,
        Record<string, unknown>,
      ];
      expect(payload.data).toMatchObject({
        deviceId: 'remote-device-1',
        deepLink: 'aglit-ai://session/aglit-agle-agent/session-1?deviceId=remote-device-1',
        proofImageUrl: '/session-assets/aglit-agle-agent/session-1/iphone/proof.png',
      });
      expect(sensitivePayload).toMatchObject({
        deviceId: 'remote-device-1',
        deepLink: 'aglit-ai://session/aglit-agle-agent/session-1?deviceId=remote-device-1',
        proofImageUrl: '/session-assets/aglit-agle-agent/session-1/iphone/proof.png',
      });
    } finally {
      if (originalRemoteAccessDeviceId === undefined) {
        delete process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
      } else {
        process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = originalRemoteAccessDeviceId;
      }
      if (originalManagedDeviceId === undefined) {
        delete process.env.AGLIT_MANAGED_DEVICE_ID;
      } else {
        process.env.AGLIT_MANAGED_DEVICE_ID = originalManagedDeviceId;
      }
    }
  });

  it('keeps proof metadata on scoped progress notifications', async () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-todo-scoped-'));
    const storageManager = createMockStorageManager(userDataRoot);
    const service = new PushNotificationService(storageManager as any);
    const sendToUser = jest.fn<SendToUserMock>(async () => []);
    (service as any).sendToUser = sendToUser;

    await service.sendTodoCompletedNotification('access-token', 'aglit-agle-agent', 'session-1', {
      agentName: 'Agle',
      todoContent: 'Capture physical iPhone proof',
      proofLabel: 'Tool: iPhone Screenshot (tool-1)',
      deviceId: 'remote-device-1',
      workspaceId: 'workspace-1',
      imageUrl: '/session-assets/aglit-agle-agent/session-1/iphone/proof.png',
    });

    expect(sendToUser).toHaveBeenCalledTimes(1);
    const [, payload, sensitivePayload] = sendToUser.mock.calls[0] as [
      string,
      any,
      Record<string, unknown>,
    ];
    const expectedDeepLink =
      'aglit-ai://devices/remote-device-1/workspaces/workspace-1/chats/session-1?agentId=aglit-agle-agent';
    expect(payload).toMatchObject({
      type: 'todo_completed',
      imageUrl: '/session-assets/aglit-agle-agent/session-1/iphone/proof.png',
      proofImageUrl: '/session-assets/aglit-agle-agent/session-1/iphone/proof.png',
      data: {
        agentId: 'aglit-agle-agent',
        sessionId: 'session-1',
        deviceId: 'remote-device-1',
        workspaceId: 'workspace-1',
        deepLink: expectedDeepLink,
        proofImageUrl: '/session-assets/aglit-agle-agent/session-1/iphone/proof.png',
      },
    });
    expect(sensitivePayload).toMatchObject({
      type: 'todo_completed',
      deviceId: 'remote-device-1',
      workspaceId: 'workspace-1',
      deepLink: expectedDeepLink,
      imageUrl: '/session-assets/aglit-agle-agent/session-1/iphone/proof.png',
      proofImageUrl: '/session-assets/aglit-agle-agent/session-1/iphone/proof.png',
    });
  });

  it('sends agent name, todo text, and cancellation reason metadata', async () => {
    await withNotificationDeviceEnv(
      { remoteAccessDeviceId: null, managedDeviceId: null },
      async () => {
        const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-todo-cancel-'));
        const storageManager = createMockStorageManager(userDataRoot);
        const service = new PushNotificationService(storageManager as any);
        const sendToUser = jest.fn<SendToUserMock>(async () => []);
        (service as any).sendToUser = sendToUser;

        await service.sendTodoCancelledNotification(
          'access-token',
          'aglit-agle-agent',
          'session-1',
          {
            agentName: 'Agle',
            todoContent: 'Verify desktop stream reconnects',
            cancelledReason: 'No longer needed after the upstream fix',
            cancelledType: 'no_longer_needed',
          }
        );

        expect(sendToUser).toHaveBeenCalledTimes(1);
        const [, payload, sensitivePayload] = sendToUser.mock.calls[0] as [
          string,
          any,
          Record<string, unknown>,
        ];

        expect(payload).toMatchObject({
          type: 'todo_cancelled',
          title: 'Agle cancelled todo',
          body: 'Verify desktop stream reconnects\nReason: No longer needed after the upstream fix',
          data: {
            agentId: 'aglit-agle-agent',
            sessionId: 'session-1',
            cancelledType: 'no_longer_needed',
            cancelledReason: 'No longer needed after the upstream fix',
            deepLink: 'aglit-ai://session/aglit-agle-agent/session-1',
          },
        });
        expect(sensitivePayload).toMatchObject({
          type: 'todo_cancelled',
          title: 'Agle cancelled todo',
          subtitle: 'Todo cancelled',
          body: 'Verify desktop stream reconnects\nReason: No longer needed after the upstream fix',
          agentId: 'aglit-agle-agent',
          sessionId: 'session-1',
          cancelledType: 'no_longer_needed',
          cancelledReason: 'No longer needed after the upstream fix',
          deepLink: 'aglit-ai://session/aglit-agle-agent/session-1',
        });
      }
    );
  });

  it('does not surface placeholder cancellation reasons in todo cancelled notifications', async () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-todo-cancel-'));
    const storageManager = createMockStorageManager(userDataRoot);
    const service = new PushNotificationService(storageManager as any);
    const sendToUser = jest.fn<SendToUserMock>(async () => []);
    (service as any).sendToUser = sendToUser;

    await service.sendTodoCancelledNotification('access-token', 'aglit-agle-agent', 'session-1', {
      agentName: 'Agle',
      todoContent: 'Verify desktop stream reconnects',
      cancelledReason: 'reason placeholder',
      cancelledType: 'other',
    });

    const [, payload, sensitivePayload] = sendToUser.mock.calls[0] as [
      string,
      any,
      Record<string, unknown>,
    ];

    expect(payload.body).toBe(
      'Verify desktop stream reconnects\nReason: Cancelled without a concrete reason'
    );
    expect(payload.data.cancelledReason).toBe('Cancelled without a concrete reason');
    expect(sensitivePayload.body).toBe(
      'Verify desktop stream reconnects\nReason: Cancelled without a concrete reason'
    );
    expect(sensitivePayload.cancelledReason).toBe('Cancelled without a concrete reason');
  });
});
