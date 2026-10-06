/// <reference types="jest" />
import 'reflect-metadata';
import { afterAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { PushNotificationDeliveryResult, PushNotificationPayload } from '@aglit-ai/types';
import {
  PushNotificationService,
  shouldUseSimulatorPushDelivery,
  stripInternalTaskInstructions,
  stripNotificationMarkdown,
} from './push-notification-service';
import { PathManager } from '../../utils/path-manager';
import * as chatAttentionEvents from './chat-attention-events';
import { buildFcmData } from '../../../../../public-api/src/worker/fcm-notification-data';

type SendToUserMock = (
  accessToken: string,
  payload: PushNotificationPayload,
  sensitivePayload?: Record<string, unknown>,
  options?: { recipientEmails?: string[] }
) => Promise<PushNotificationDeliveryResult[]>;

const originalRemoteAccessDeviceId = process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
const originalManagedDeviceId = process.env.AGLIT_MANAGED_DEVICE_ID;

describe('stripNotificationMarkdown', () => {
  it('renders markdown-heavy chat text as readable native notification text', () => {
    expect(
      stripNotificationMarkdown(
        '## **Finished**\n- Open [the report](https://example.com/report)\n- Run `pnpm test`\n> _Ready for review_'
      )
    ).toBe('Finished Open the report — https://example.com/report Run pnpm test Ready for review');
  });

  it('preserves ordinary URL and identifier punctuation', () => {
    expect(stripNotificationMarkdown('See https://console.aglit.ai/a_b and task_id_1.')).toBe(
      'See https://console.aglit.ai/a_b and task_id_1.'
    );
  });
});

describe('stripInternalTaskInstructions', () => {
  it('removes all scheduler policy lines while retaining the actual task message', () => {
    expect(
      stripInternalTaskInstructions(
        [
          'BACKGROUND TASK EXECUTION: internal runtime context',
          'PROOF RECOVERY: internal proof policy',
          'CLARIFICATION POLICY: internal clarification policy',
          '',
          'Deploy the mobile app.',
        ].join('\n')
      )
    ).toBe('Deploy the mobile app.');
  });

  it('strips leaked policy lines even when another visible line precedes them', () => {
    expect(
      stripInternalTaskInstructions(
        'Task update\nBACKGROUND TASK EXECUTION: internal runtime context\nStill working.'
      )
    ).toBe('Task update\nStill working.');
  });
});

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
  const values = new Map<string, unknown>();
  return {
    async get<T>(namespace: string, key: string): Promise<T | null> {
      return (values.get(`${namespace}:${key}`) as T | undefined) ?? null;
    },
    async put(namespace: string, key: string, value: unknown): Promise<void> {
      values.set(`${namespace}:${key}`, value);
    },
    async delete(namespace: string, key: string): Promise<void> {
      values.delete(`${namespace}:${key}`);
    },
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
  env: {
    remoteAccessDeviceId?: string | null;
    managedDeviceId?: string | null;
  },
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

describe('push notification delivery routing', () => {
  it('uses the relay by default in macOS development', () => {
    expect(
      shouldUseSimulatorPushDelivery({ NODE_ENV: 'development', AGLIT_DEV_MODE: '1' }, 'darwin')
    ).toBe(false);
  });

  it.each(['simulator', 'simctl'])('uses simctl for explicit %s delivery', deliveryMode => {
    expect(
      shouldUseSimulatorPushDelivery({ AGLIT_PUSH_DELIVERY_MODE: deliveryMode }, 'darwin')
    ).toBe(true);
  });

  it('preserves the explicit legacy simctl flag', () => {
    expect(shouldUseSimulatorPushDelivery({ AGLIT_USE_SIMCTL_PUSH: '1' }, 'darwin')).toBe(true);
  });

  it('never selects simctl on non-macOS platforms', () => {
    expect(shouldUseSimulatorPushDelivery({ AGLIT_PUSH_DELIVERY_MODE: 'simulator' }, 'linux')).toBe(
      false
    );
  });
});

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

  it('resolves relative agent session assets through the stable device alias route', () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-relative-assets-'));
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
      'session-relative',
      'proof.png'
    );
    fs.mkdirSync(path.dirname(proofPath), { recursive: true });
    fs.writeFileSync(proofPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    try {
      const resolved = (service as any).resolveLocalImageSource(
        '/session-assets/aglit-agle-agent/session-relative/proof.png',
        { deviceId: 'desktop-1', workspaceId: 'workspace-1' }
      );

      expect(resolved).toMatchObject({
        localPath: proofPath,
        notificationAssetBaseUrl: 'https://console.aglit.ai/remote-access/api',
        notificationAssetRoutingQuery: 'deviceId=desktop-1&workspaceId=workspace-1',
        mimeType: 'image/png',
      });
    } finally {
      userDataPathSpy.mockRestore();
    }
  });

  it('serves an encrypted image from a successor process without leaking it to a wrong token', () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-handoff-'));
    const userDataPathSpy = jest
      .spyOn(PathManager, 'getUserDataPath')
      .mockReturnValue(userDataRoot);
    const storageManager = createMockStorageManager(userDataRoot);
    const proofPath = path.join(
      userDataRoot,
      'agents',
      'agent-1',
      'sessions',
      'session-1',
      'proof.png'
    );
    fs.mkdirSync(path.dirname(proofPath), { recursive: true });
    fs.writeFileSync(proofPath, Buffer.from('image-data'));
    const { publicKey } = crypto.generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
    });
    const device = {
      deviceId: 'ios-device',
      encryptionPublicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    } as any;
    try {
      const sender = new PushNotificationService(storageManager as any);
      const source = (sender as any).resolveLocalImageSource(
        '/session-assets/agent-1/session-1/proof.png',
        { deviceId: 'desktop-1' }
      );
      const url = new URL((sender as any).createEncryptedNotificationImageUrl(device, source));
      const assetId = url.pathname.split('/').pop()!;
      const token = url.searchParams.get('token')!;
      const successor = new PushNotificationService(storageManager as any);
      expect(successor.getEncryptedNotificationAsset(assetId, 'wrong-token')).toBeNull();
      expect(successor.getEncryptedNotificationAsset(assetId, token)).toMatchObject({
        _aglitEncryptedBlob: true,
        mimeType: 'image/png',
      });
      expect(successor.getEncryptedNotificationAsset('../bad', token)).toBeNull();
    } finally {
      userDataPathSpy.mockRestore();
      fs.rmSync(userDataRoot, { recursive: true, force: true });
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

    const { publicKey } = crypto.generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
    });
    const device = {
      deviceId: 'ios-device-prefix',
      encryptionPublicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    } as any;
    try {
      const source = (service as any).resolveLocalImageSource(
        `https://console.aglit.ai/remote-access/api/session-assets/${agentId}/${sessionId}/${relativePath}?deviceId=desktop-1&workspaceId=workspace-1`
      );
      expect(source).toMatchObject({
        localPath,
        notificationAssetBaseUrl: 'https://console.aglit.ai/remote-access/api',
        notificationAssetRoutingQuery: 'deviceId=desktop-1&workspaceId=workspace-1',
      });
      const encryptedUrl = (service as any).createEncryptedNotificationImageUrl(device, source);

      expect(encryptedUrl).toMatch(
        /^https:\/\/console\.aglit\.ai\/remote-access\/api\/notification-assets\/[^?]+\?deviceId=desktop-1&workspaceId=workspace-1&token=/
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
    const sendToUser = jest.fn<SendToUserMock>(async () => [
      {
        deviceId: 'device-1',
        success: true,
        timestamp: new Date().toISOString(),
      },
    ]);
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
        approvalRequest: 'Can I create the PRD draft in Google Docs?',
        actionLabel: 'Create document',
        appIcon: 'https://docs.example/icon.png',
        taskTicketId: 'AGLE-900',
        taskName: 'Ship reliable approval notifications',
        approvalImage: '/session-assets/aglit-agle-agent/session-1/proofs/mobile.png',
        toolArgs: 'Action: type — Command: pnpm deploy:testflight',
        deviceId: 'device-1',
        workspaceId: 'workspace-1',
      }
    );

    expect(sendToUser).toHaveBeenCalledTimes(1);
    const [, payload, sensitivePayload] = sendToUser.mock.calls[0] as [
      string,
      PushNotificationPayload,
      Record<string, unknown>,
    ];

    expect(payload).toMatchObject({
      type: 'tool_approval_required',
      title: '⚠️ Agle needs approval (AGLE-900)',
      body: 'Needs your approval',
      actionable: true,
      category: 'tool_approval',
      autoDismiss: false,
      data: {
        deviceId: 'device-1',
        workspaceId: 'workspace-1',
        deepLink: 'aglit-ai://employees/device-1/chats/session-1',
      },
    });
    expect(sensitivePayload).toMatchObject({
      type: 'tool_approval_required',
      title: '⚠️ Agle needs approval (AGLE-900)',
      body: 'Can I create the PRD draft in Google Docs? Action: type — Command: pnpm deploy:testflight',
      agentId: 'aglit-agle-agent',
      sessionId: 'session-1',
      id: 'tool-execution-1',
      displayName: 'Google Docs',
      toolName: 'Google Docs',
      toolReason: 'Creating the PRD draft',
      approvalRequest: 'Can I create the PRD draft in Google Docs?',
      actionLabel: 'Create document',
      appIcon: 'https://docs.example/icon.png',
      taskTicketId: 'AGLE-900',
      taskName: 'Ship reliable approval notifications',
      approvalImage: '/session-assets/aglit-agle-agent/session-1/proofs/mobile.png',
      imageUrl: '/session-assets/aglit-agle-agent/session-1/proofs/mobile.png',
      proofImageUrl: '/session-assets/aglit-agle-agent/session-1/proofs/mobile.png',
      toolArgs: 'Action: type — Command: pnpm deploy:testflight',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      deepLink: 'aglit-ai://employees/device-1/chats/session-1',
    });
  });

  it('sends an actionable approval notification when the optional image is omitted', async () => {
    const storageManager = createMockStorageManager(
      fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-approval-no-image-'))
    );
    const service = new PushNotificationService(storageManager as any);
    const sendToUser = jest.fn<SendToUserMock>(async () => [
      {
        deviceId: 'device-1',
        success: true,
        timestamp: new Date().toISOString(),
      },
    ]);
    (service as any).sendToUser = sendToUser;

    await service.sendToolApprovalNotification(
      'access-token',
      'aglit-agle-agent',
      'session-1',
      'tool-execution-no-image',
      {
        agentName: 'Agle',
        toolName: 'Terminal',
        approvalRequest: 'Can I deploy the build?',
        deviceId: 'device-1',
        workspaceId: 'workspace-1',
      }
    );

    expect(sendToUser).toHaveBeenCalledTimes(1);
    const [, payload, sensitivePayload] = sendToUser.mock.calls[0] as [
      string,
      PushNotificationPayload,
      Record<string, unknown>,
    ];
    expect(payload).toMatchObject({
      type: 'tool_approval_required',
      actionable: true,
      category: 'tool_approval',
    });
    expect(sensitivePayload).toMatchObject({
      type: 'tool_approval_required',
      approvalRequest: 'Can I deploy the build?',
      id: 'tool-execution-no-image',
    });
    expect(payload).not.toHaveProperty('imageUrl');
    expect(payload).not.toHaveProperty('proofImageUrl');
    expect(sensitivePayload).not.toHaveProperty('approvalImage');
    expect(sensitivePayload).not.toHaveProperty('imageUrl');
    expect(sensitivePayload).not.toHaveProperty('proofImageUrl');
  });

  it('sends each pending tool approval only once while it remains unresolved', async () => {
    const storageManager = createMockStorageManager(
      fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-approval-dedupe-'))
    );
    const service = new PushNotificationService(storageManager as any);
    const sendToUser = jest.fn<SendToUserMock>(async () => [
      {
        deviceId: 'device-1',
        success: true,
        timestamp: new Date().toISOString(),
      },
    ]);
    (service as any).sendToUser = sendToUser;

    const args = [
      'access-token',
      'aglit-agle-agent',
      'session-1',
      'tool-execution-1',
      { toolName: 'Terminal' },
    ] as const;

    const first = await service.sendToolApprovalNotification(...args);
    const duplicate = await service.sendToolApprovalNotification(...args);

    expect(first).toHaveLength(1);
    expect(duplicate).toEqual([]);
    expect(sendToUser).toHaveBeenCalledTimes(1);
  });

  it('keeps approval dedupe durable across service restarts', async () => {
    const storageManager = createMockStorageManager(
      fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-approval-restart-dedupe-'))
    );
    const firstService = new PushNotificationService(storageManager as any);
    const firstSend = jest.fn<SendToUserMock>(async () => [
      {
        deviceId: 'device-1',
        success: true,
        timestamp: new Date().toISOString(),
      },
    ]);
    (firstService as any).sendToUser = firstSend;
    await firstService.sendToolApprovalNotification(
      'access-token',
      'aglit-agle-agent',
      'session-1',
      'tool-execution-restart'
    );

    const restartedService = new PushNotificationService(storageManager as any);
    const restartedSend = jest.fn<SendToUserMock>(async () => []);
    (restartedService as any).sendToUser = restartedSend;
    const duplicate = await restartedService.sendToolApprovalNotification(
      'access-token',
      'aglit-agle-agent',
      'session-1',
      'tool-execution-restart'
    );

    expect(duplicate).toEqual([]);
    expect(restartedSend).not.toHaveBeenCalled();
  });

  it('allows retry when the prior approval notification did not reach a device', async () => {
    const storageManager = createMockStorageManager(
      fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-approval-retry-'))
    );
    const service = new PushNotificationService(storageManager as any);
    const sendToUser = jest
      .fn<SendToUserMock>()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          deviceId: 'device-1',
          success: true,
          timestamp: new Date().toISOString(),
        },
      ]);
    (service as any).sendToUser = sendToUser;

    const args = [
      'access-token',
      'aglit-agle-agent',
      'session-1',
      'tool-execution-retry',
      { toolName: 'Terminal' },
    ] as const;

    await service.sendToolApprovalNotification(...args);
    await service.sendToolApprovalNotification(...args);

    expect(sendToUser).toHaveBeenCalledTimes(2);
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
        taskName: 'Deploy the mobile app',
        taskTicketId: 'AGLE-816',
        deviceId: 'device-1',
        workspaceId: 'workspace-1',
        imageUrl: '/session-assets/aglit-agle-agent/session-login/proofs/latest.png',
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
      category: 'session_reply',
      autoDismiss: false,
      title: '⚠️ Agle needs your input (AGLE-816: Deploy the mobile app)',
      body: 'Sign in to Google Cloud to continue',
      imageUrl: '/session-assets/aglit-agle-agent/session-login/proofs/latest.png',
      data: {
        urgent: true,
        sessionId: 'session-login',
        taskId: 'task-deploy',
        taskName: 'Deploy the mobile app',
        ticketId: 'AGLE-816',
        deviceId: 'device-1',
        workspaceId: 'workspace-1',
      },
    });
    expect(sensitivePayload).toMatchObject({
      type: 'task_clarification_required',
      urgent: true,
      notificationActionAllowed: ['reply'],
      taskId: 'task-deploy',
      taskName: 'Deploy the mobile app',
      taskTicketId: 'AGLE-816',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      proofImageUrl: '/session-assets/aglit-agle-agent/session-login/proofs/latest.png',
      deepLink:
        'aglit-ai://employees/device-1/chats/session-login?taskId=task-deploy&ticketId=AGLE-816',
    });
  });

  it('keeps a human-readable fallback title and reply action without task context', async () => {
    const storageManager = createMockStorageManager(
      fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-clarification-fallback-'))
    );
    const service = new PushNotificationService(storageManager as any);
    const sendToUser = jest.fn<SendToUserMock>(async () => []);
    (service as any).sendToUser = sendToUser;

    await service.sendTaskClarificationRequiredNotification(
      'access-token',
      'aglit-agle-agent',
      'session-login',
      'Which account should I use?',
      { agentName: 'Agle' }
    );

    const [, payload] = sendToUser.mock.calls[0] as [string, any];
    expect(payload.title).toBe('⚠️ Agle needs your input');
    expect(payload.category).toBe('session_reply');
  });

  it('deduplicates identical clarification notifications during the cooldown', async () => {
    const storageManager = createMockStorageManager(
      fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-clarification-dedupe-'))
    );
    const service = new PushNotificationService(storageManager as any);
    const sendToUser = jest.fn<SendToUserMock>(async () => [
      {
        deviceId: 'device-1',
        success: true,
        timestamp: new Date().toISOString(),
      },
    ]);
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

  it('atomically deduplicates rewritten clarification requests across app generations', async () => {
    const userDataRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'aglit-push-clarification-cross-generation-')
    );
    const storageManager = createMockStorageManager(userDataRoot);
    const firstGeneration = new PushNotificationService(storageManager as any);
    const secondGeneration = new PushNotificationService(storageManager as any);
    const sendToUser = jest.fn<SendToUserMock>(async () => [
      {
        deviceId: 'device-1',
        success: true,
        timestamp: new Date().toISOString(),
      },
    ]);
    (firstGeneration as any).sendToUser = sendToUser;
    (secondGeneration as any).sendToUser = sendToUser;

    await Promise.all([
      firstGeneration.sendTaskClarificationRequiredNotification(
        'access-token',
        'aglit-agle-agent',
        'session-login',
        'Which email address should I use?',
        { taskId: 'task-deploy' }
      ),
      secondGeneration.sendTaskClarificationRequiredNotification(
        'access-token',
        'aglit-agle-agent',
        'session-login',
        'Please tell me which account to use.',
        { taskId: 'task-deploy' }
      ),
    ]);

    expect(sendToUser).toHaveBeenCalledTimes(1);
  });

  it('deduplicates one task clarification across conflicting agent attribution', async () => {
    const userDataRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'aglit-push-clarification-agent-dedupe-')
    );
    const storageManager = createMockStorageManager(userDataRoot);
    const service = new PushNotificationService(storageManager as any);
    const sendToUser = jest.fn<SendToUserMock>(async () => [
      {
        deviceId: 'device-1',
        success: true,
        timestamp: new Date().toISOString(),
      },
    ]);
    (service as any).sendToUser = sendToUser;

    await service.sendTaskClarificationRequiredNotification(
      'access-token',
      'root-agent',
      'parent-session',
      'Which account should I use?',
      { taskId: 'task-deploy' }
    );
    await service.sendTaskClarificationRequiredNotification(
      'access-token',
      'iris-accountant',
      'delegated-session',
      'Please choose an account.',
      { taskId: 'task-deploy' }
    );

    expect(sendToUser).toHaveBeenCalledTimes(1);
  });
});

describe('PushNotificationService session completed notifications', () => {
  it('preserves expanded notification bodies beyond the old 220-character preview limit', async () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-long-body-'));
    const storageManager = createMockStorageManager(userDataRoot);
    const service = new PushNotificationService(storageManager as any);
    const sendToUser = jest.fn<SendToUserMock>(async () => []);
    (service as any).sendToUser = sendToUser;
    const finalMessage = `Completed notification repair. ${'Full delivery details remain visible. '.repeat(12)}`;

    await service.sendSessionCompletedNotification(
      'access-token',
      'aglit-agle-agent',
      'session-long-body',
      { agentName: 'Agle', finalMessage }
    );

    const [, payload, sensitivePayload] = sendToUser.mock.calls[0] as [
      string,
      any,
      Record<string, unknown>,
    ];
    expect(finalMessage.length).toBeGreaterThan(220);
    expect(payload.body).toBe(finalMessage.trim());
    expect(sensitivePayload.body).toBe(finalMessage.trim());
  });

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

  it('keeps chat reply notifications distinct from task completion events', async () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-task-reply-'));
    const storageManager = createMockStorageManager(userDataRoot);
    const service = new PushNotificationService(storageManager as any);
    const sendToUser = jest.fn<SendToUserMock>(async () => []);
    (service as any).sendToUser = sendToUser;

    await service.sendSessionCompletedNotification(
      'access-token',
      'aglit-agle-agent',
      'session-task-reply',
      {
        agentName: 'Agle',
        finalMessage: 'The stream input fix is ready.',
        taskName: 'Reduce desktop stream input lag',
        taskTicketId: 'AGLE-912',
        imageUrl: '/session-assets/aglit-agle-agent/session-task-reply/proofs/final.png',
      }
    );

    const [, payload, sensitivePayload] = sendToUser.mock.calls[0] as [
      string,
      any,
      Record<string, unknown>,
    ];
    expect(payload.title).toBe('Agle replied');
    expect(sensitivePayload.title).toBe('Agle replied');
    expect(payload.body).toBe('The stream input fix is ready.');
    expect(payload).toMatchObject({
      actionable: true,
      category: 'session_reply',
      autoDismiss: false,
    });
    expect(sensitivePayload).toMatchObject({
      notificationActionAllowed: ['reply'],
      notificationActionEndpoint: expect.any(String),
      notificationActionToken: expect.any(String),
      notificationActionIdempotencyKey: expect.any(String),
    });
    expect(payload.imageUrl).toBe(
      '/session-assets/aglit-agle-agent/session-task-reply/proofs/final.png'
    );
  });

  it('does not expose dynamic follow-up suggestions as numbered native actions', async () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-followups-'));
    const service = new PushNotificationService(createMockStorageManager(userDataRoot) as any);
    const sendToUser = jest.fn<SendToUserMock>(async () => []);
    (service as any).sendToUser = sendToUser;

    await service.sendSessionCompletedNotification(
      'access-token',
      'aglit-agle-agent',
      'session-followups',
      {
        agentName: 'Agle',
        finalMessage: 'The notification fix is ready.',
        followUpSuggestions: ['Show **proof**', 'Deploy [iOS](https://example.com/ios)'],
      }
    );

    const [, payload, sensitivePayload] = sendToUser.mock.calls[0] as [
      string,
      any,
      Record<string, unknown>,
    ];
    expect(payload.actionable).toBe(true);
    expect(payload.category).toBe('session_reply');
    expect(payload.autoDismiss).toBe(false);
    expect(sensitivePayload.notificationActionAllowed).toEqual(['reply']);
    expect(sensitivePayload).toMatchObject({
      followUp1: 'Show proof',
      followUp2: 'Deploy iOS — https://example.com/ios',
    });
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

  it.each(['session_completed', 'tool_approval_required'])(
    'keeps encrypted proof images and bounded approval reasons for %s',
    async type => {
      const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-native-rich-'));
      const attentionSpy = jest
        .spyOn(chatAttentionEvents, 'publishChatAttention')
        .mockResolvedValue(null);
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
      (globalThis as unknown as { fetch: typeof fetch }).fetch =
        fetchMock as unknown as typeof fetch;

      try {
        if (type === 'tool_approval_required') {
          await service.sendToolApprovalNotification(
            'access-token',
            'aglit-agle-agent',
            'session-1',
            'execution-1',
            {
              agentName: 'Agle',
              toolName: 'Terminal',
              approvalRequest: 'Approve this check? ' + '🔍'.repeat(1000),
              toolReason: 'Run a focused check',
              toolArgs: 'very long command '.repeat(1000),
              approvalImage:
                'https://device.example/session-assets/aglit-agle-agent/session-1/browser/tab-1/proof.png',
              deviceId: '6274c588cc041450',
              workspaceId: 'workspace-1',
            }
          );
        } else {
          await service.sendToUser(
            'access-token',
            {
              type,
              title: 'Agle replied',
              body: 'Your task is complete',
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
        }
      } finally {
        (globalThis as unknown as { fetch: typeof fetch }).fetch = originalFetch;
        userDataPathSpy.mockRestore();
        attentionSpy.mockRestore();
        if (originalPushRelayUrl === undefined) {
          delete process.env.AGLIT_PUSH_RELAY_URL;
        } else {
          process.env.AGLIT_PUSH_RELAY_URL = originalPushRelayUrl;
        }
      }

      expect(sendRequestBody?.perDevicePayloads).toHaveLength(1);
      expect(sendRequestBody?.encryptedAssets).toHaveLength(1);
      expect(sendRequestBody.encryptedAssets[0].blob).toMatchObject({
        _aglitEncryptedBlob: true,
        mimeType: 'image/png',
      });
      const nativePayload = sendRequestBody.perDevicePayloads[0].payload;
      const stagedAsset = sendRequestBody.encryptedAssets[0];
      expect(nativePayload.imageUrl).toContain(stagedAsset.assetId);
      expect(nativePayload.imageUrl).toContain(stagedAsset.token);
      expect(nativePayload.imageUrl).toMatch(
        /^https:\/\/console\.aglit\.ai\/remote-access\/api\/notification-assets\/[^?]+\?token=/
      );
      expect(nativePayload.imageUrl).not.toContain('/session-assets/');
      expect(nativePayload.data.encryptedPayload).toBeDefined();
      const decryptedPayload = decryptNotificationPayloadForTest(
        privateKey,
        nativePayload.data.encryptedPayload
      );
      expect(decryptedPayload.imageUrl).toMatch(
        /^https:\/\/console\.aglit\.ai\/remote-access\/api\/notification-assets\/[^?]+\?token=/
      );
      expect(decryptedPayload.proofImageUrl).toBe(
        'https://device.example/session-assets/aglit-agle-agent/session-1/browser/tab-1/proof.png'
      );
      if (type === 'tool_approval_required') {
        expect(decryptedPayload.body).toMatch(/^Approve this check\?/);
        expect(Buffer.byteLength(decryptedPayload.body as string)).toBeLessThanOrEqual(768);
        expect(decryptedPayload.body).toMatch(/…$/);
        expect(decryptedPayload.toolArgs).toBeUndefined();
        expect(decryptedPayload.approvalImage).toBeUndefined();
        expect(decryptedPayload.notificationActionToken).toEqual(expect.any(String));
        expect(decryptedPayload.notificationActionEndpoint).toEqual(expect.any(String));
        expect(decryptedPayload.notificationActionIdempotencyKey).toEqual(expect.any(String));
        expect(decryptedPayload.notificationActionExpiresAt).toEqual(expect.any(String));
        expect(decryptedPayload.notificationActionAllowed).toEqual(['approve', 'reject']);
        const apnsEnvelope = {
          aps: {
            alert: { title: nativePayload.title, body: nativePayload.body },
            sound: 'default',
            'mutable-content': 1,
            category: 'tool_approval',
          },
          ...nativePayload.data,
          type,
          actionable: true,
          imageUrl: nativePayload.imageUrl,
        };
        expect(Buffer.byteLength(JSON.stringify(apnsEnvelope))).toBeLessThanOrEqual(4096);
        expect(Buffer.byteLength(JSON.stringify(buildFcmData(nativePayload)))).toBeLessThanOrEqual(
          4096
        );
        expect({ ...nativePayload.data, ...decryptedPayload }).toMatchObject({
          agentId: 'aglit-agle-agent',
          sessionId: 'session-1',
          id: 'execution-1',
        });
      }
    }
  );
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
  it('durably suppresses duplicate todo completion deliveries', async () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-todo-dedupe-'));
    const storageManager = createMockStorageManager(userDataRoot);
    const firstService = new PushNotificationService(storageManager as any);
    const firstSend = jest.fn<SendToUserMock>(async () => [
      {
        deviceId: 'device-1',
        success: true,
        timestamp: new Date().toISOString(),
      },
    ]);
    (firstService as any).sendToUser = firstSend;

    const args = [
      'access-token',
      'aglit-agle-agent',
      'session-1',
      {
        agentName: 'Agle',
        todoId: 'todo-1',
        todoContent: 'Verify notification formatting',
        completionSummary: 'Verified notification formatting on the physical iPhone.',
        taskTicketId: 'AGLE-900',
        taskName: 'Verify todo notifications',
      },
    ] as const;

    await Promise.all([
      firstService.sendTodoCompletedNotification(...args),
      firstService.sendTodoCompletedNotification(...args),
    ]);
    expect(firstSend).toHaveBeenCalledTimes(1);

    const restartedService = new PushNotificationService(storageManager as any);
    const restartedSend = jest.fn<SendToUserMock>(async () => []);
    (restartedService as any).sendToUser = restartedSend;
    const duplicate = await restartedService.sendTodoCompletedNotification(...args);

    expect(duplicate).toEqual([]);
    expect(restartedSend).not.toHaveBeenCalled();
  });

  it('allows a todo completion retry after delivery fails', async () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-todo-retry-'));
    const storageManager = createMockStorageManager(userDataRoot);
    const service = new PushNotificationService(storageManager as any);
    const sendToUser = jest
      .fn<SendToUserMock>()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          deviceId: 'device-1',
          success: true,
          timestamp: new Date().toISOString(),
        },
      ]);
    (service as any).sendToUser = sendToUser;

    const args = [
      'access-token',
      'aglit-agle-agent',
      'session-1',
      {
        todoId: 'todo-1',
        todoContent: 'Verify notification retry',
        completionSummary: 'Verified notification delivery after retry.',
        taskTicketId: 'AGLE-901',
        taskName: 'Verify notification retry',
      },
    ] as const;

    expect(await service.sendTodoCompletedNotification(...args)).toEqual([]);
    expect(await service.sendTodoCompletedNotification(...args)).toHaveLength(1);
    expect(sendToUser).toHaveBeenCalledTimes(2);
  });

  it('labels agent coordination as sender to recipient and opens the recipient chat', async () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-agent-message-'));
    const service = new PushNotificationService(createMockStorageManager(userDataRoot) as any);
    const sendToUser = jest.fn<SendToUserMock>(async () => []);
    (service as any).sendToUser = sendToUser;

    await service.sendAgentMessageNotification('access-token', 'brian-agent', 'brian-chat', {
      senderName: 'Milly',
      recipientName: 'Brian',
      message: 'Please check the preview.',
      deviceId: 'brian-device',
      workspaceId: 'demo-workspace',
      ticketId: 'DEMO-20',
      allowedNotificationRecipientEmails: ['owner@aglit.ai'],
    });

    expect(sendToUser).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        type: 'agent_message',
        title: 'Milly says to Brian (DEMO-20)',
        body: 'Please check the preview.',
        actionable: false,
        data: expect.objectContaining({
          agentId: 'brian-agent',
          sessionId: 'brian-chat',
          preferenceCategory: 'chatReplies',
          deepLink: 'aglit-ai://employees/brian-device/chats/brian-chat?ticketId=DEMO-20',
        }),
      }),
      expect.objectContaining({ type: 'agent_message' }),
      { recipientEmails: ['owner@aglit.ai'] }
    );
  });

  it('names both agents when a delegated task is assigned', async () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-assignment-'));
    const service = new PushNotificationService(createMockStorageManager(userDataRoot) as any);
    const sendToUser = jest.fn<SendToUserMock>(async () => []);
    (service as any).sendToUser = sendToUser;

    await service.sendTaskCreatedNotification('access-token', 'brian-agent', 'task-1', {
      agentName: 'Brian',
      taskName: 'Check the mobile preview',
      ticketId: 'DEMO-20',
      assignedByName: 'Milly',
      allowedNotificationRecipientEmails: ['owner@aglit.ai'],
    });

    expect(sendToUser).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        type: 'task_created',
        title: 'Milly assigned DEMO-20 to Brian',
        body: 'Check the mobile preview',
      }),
      expect.objectContaining({ title: 'Milly assigned DEMO-20 to Brian' }),
      { recipientEmails: ['owner@aglit.ai'] }
    );
  });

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
      toolReason: 'Track the notification proof work requested by the user.',
      allowedNotificationRecipientEmails: ['owner@aglit.ai'] as string[],
    });

    expect(sendToUser).toHaveBeenCalledTimes(1);
    const [, payload, sensitivePayload] = sendToUser.mock.calls[0]!;
    const expectedDeepLink =
      'aglit-ai://employees/remote-device-1/chats/session-1?taskId=task-1&ticketId=AGLE-754';
    expect(payload).toMatchObject({
      title: 'Agle created task AGLE-754: Finish notification proof',
      body: 'Track the notification proof work requested by the user.',
      data: {
        taskId: 'task-1',
        deviceId: 'remote-device-1',
        workspaceId: 'workspace-1',
        sessionId: 'session-1',
        deepLink: expectedDeepLink,
      },
    });
    expect(sensitivePayload).toMatchObject({
      type: 'task_created',
      title: 'Agle created task AGLE-754: Finish notification proof',
      body: 'Track the notification proof work requested by the user.',
      toolReason: 'Track the notification proof work requested by the user.',
      taskId: 'task-1',
      deviceId: 'remote-device-1',
      workspaceId: 'workspace-1',
      sessionId: 'session-1',
      deepLink: expectedDeepLink,
    });
    expect(sendToUser.mock.calls[0]?.[3]).toEqual({
      recipientEmails: ['owner@aglit.ai'],
    });
  });

  it('deduplicates task-created retries across service restarts', async () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-task-created-dedupe-'));
    const storageManager = createMockStorageManager(userDataRoot);
    const firstService = new PushNotificationService(storageManager as any);
    const firstSend = jest.fn<SendToUserMock>(async () => [
      {
        deviceId: 'device-1',
        success: true,
        timestamp: new Date().toISOString(),
      },
    ]);
    (firstService as any).sendToUser = firstSend;
    const args = [
      'access-token',
      'aglit-agle-agent',
      'task-deduped',
      {
        agentName: 'Agle',
        taskName: 'Notify task owner once',
        ticketId: 'AGLE-1277',
        allowedNotificationRecipientEmails: ['owner@aglit.ai'] as string[],
      },
    ] as const;

    await Promise.all([
      firstService.sendTaskCreatedNotification(...args),
      firstService.sendTaskCreatedNotification(...args),
    ]);
    expect(firstSend).toHaveBeenCalledTimes(1);

    const restartedService = new PushNotificationService(storageManager as any);
    const restartedSend = jest.fn<SendToUserMock>(async () => []);
    (restartedService as any).sendToUser = restartedSend;

    expect(await restartedService.sendTaskCreatedNotification(...args)).toEqual([]);
    expect(restartedSend).not.toHaveBeenCalled();
  });

  it('notifies again when a task-created record gains its chat session', async () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-task-chat-ready-'));
    const service = new PushNotificationService(createMockStorageManager(userDataRoot) as any);
    const sendToUser = jest.fn<SendToUserMock>(async () => [
      {
        deviceId: 'device-1',
        success: true,
        timestamp: new Date().toISOString(),
      },
    ]);
    (service as any).sendToUser = sendToUser;
    const common = {
      taskName: 'Verify portal',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      allowedNotificationRecipientEmails: ['owner@aglit.ai'],
    };

    await service.sendTaskCreatedNotification('access-token', 'employee-agent', 'task-1', common);
    await service.sendTaskCreatedNotification('access-token', 'employee-agent', 'task-1', {
      ...common,
      sessionId: 'session-1',
    });

    expect(sendToUser).toHaveBeenCalledTimes(2);
    expect(sendToUser.mock.calls[1]?.[1]).toMatchObject({
      data: { sessionId: 'session-1' },
    });
  });

  it('allows a task-created retry after delivery fails', async () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-task-created-retry-'));
    const service = new PushNotificationService(createMockStorageManager(userDataRoot) as any);
    const sendToUser = jest
      .fn<SendToUserMock>()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          deviceId: 'device-1',
          success: true,
          timestamp: new Date().toISOString(),
        },
      ]);
    (service as any).sendToUser = sendToUser;
    const args = [
      'access-token',
      'aglit-agle-agent',
      'task-retry',
      {
        agentName: 'Agle',
        taskName: 'Retry owner notification',
      },
    ] as const;

    expect(await service.sendTaskCreatedNotification(...args)).toEqual([]);
    expect(await service.sendTaskCreatedNotification(...args)).toHaveLength(1);
    expect(sendToUser).toHaveBeenCalledTimes(2);
  });

  it('falls back to the task name when a creation reason is absent', async () => {
    const userDataRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'aglit-push-task-created-fallback-')
    );
    const service = new PushNotificationService(createMockStorageManager(userDataRoot) as any);
    const sendToUser = jest.fn<SendToUserMock>(async () => []);
    (service as any).sendToUser = sendToUser;

    await service.sendTaskCreatedNotification('access-token', 'aglit-agle-agent', 'task-2', {
      agentName: 'Agle',
      taskName: 'Validate task creation',
      ticketId: 'AGLE-755',
    });

    const [, payload] = sendToUser.mock.calls[0]!;
    expect(payload).toMatchObject({
      title: 'Agle created task AGLE-755: Validate task creation',
      body: 'Validate task creation',
      data: {
        taskId: 'task-2',
        ticketId: 'AGLE-755',
        deepLink: 'aglit-ai://dashboard?taskId=task-2&ticketId=AGLE-755',
      },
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
            todoId: 'todo-1',
            todoContent: 'Verify desktop stream reconnects',
            completionSummary: 'Verified the desktop stream reconnects in the browser.',
            taskTicketId: 'AGLE-902',
            taskName: 'Fix stream reconnects',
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
          title: '✅ Agle finished todo (AGLE-902)',
          body: 'Verify desktop stream reconnects: Verified the desktop stream reconnects in the browser.',
          imageUrl: '/session-assets/aglit-agle-agent/session-1/browser/tab-1/proof.png',
          proofImageUrl: '/session-assets/aglit-agle-agent/session-1/browser/tab-1/proof.png',
          data: {
            agentId: 'aglit-agle-agent',
            sessionId: 'session-1',
            deepLink: 'aglit-ai://session/aglit-agle-agent/session-1?ticketId=AGLE-902',
            proofImageUrl: '/session-assets/aglit-agle-agent/session-1/browser/tab-1/proof.png',
          },
        });
        expect(sensitivePayload).toMatchObject({
          type: 'todo_completed',
          title: '✅ Agle finished todo (AGLE-902)',
          body: 'Verify desktop stream reconnects: Verified the desktop stream reconnects in the browser.',
          agentId: 'aglit-agle-agent',
          sessionId: 'session-1',
          deepLink: 'aglit-ai://session/aglit-agle-agent/session-1?ticketId=AGLE-902',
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
        todoId: 'todo-1',
        todoContent: 'Capture physical iPhone proof',
        completionSummary: 'Captured proof from the physical iPhone.',
        taskTicketId: 'AGLE-903',
        taskName: 'Verify iPhone proof',
        imageUrl: '/session-assets/aglit-agle-agent/session-1/iphone/proof.png',
      });

      const [, payload, sensitivePayload] = sendToUser.mock.calls[0] as [
        string,
        any,
        Record<string, unknown>,
      ];
      expect(payload.data).toMatchObject({
        deviceId: 'remote-device-1',
        deepLink:
          'aglit-ai://session/aglit-agle-agent/session-1?deviceId=remote-device-1&ticketId=AGLE-903',
        proofImageUrl: '/session-assets/aglit-agle-agent/session-1/iphone/proof.png',
      });
      expect(sensitivePayload).toMatchObject({
        deviceId: 'remote-device-1',
        deepLink:
          'aglit-ai://session/aglit-agle-agent/session-1?deviceId=remote-device-1&ticketId=AGLE-903',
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
      todoId: 'todo-1',
      toolExecutionId: 'iphone-execution-1',
      toolName: 'p1_iphone',
      todoContent: 'Capture physical iPhone proof',
      completionSummary: 'Captured proof from the physical iPhone.',
      taskTicketId: 'AGLE-904',
      taskName: 'Verify scoped proof',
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
      'aglit-ai://employees/remote-device-1/chats/session-1?ticketId=AGLE-904';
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
        toolExecutionId: 'iphone-execution-1',
        toolName: 'p1_iphone',
        proofImageUrl: '/session-assets/aglit-agle-agent/session-1/iphone/proof.png',
      },
    });
    expect(sensitivePayload).toMatchObject({
      type: 'todo_completed',
      toolExecutionId: 'iphone-execution-1',
      toolName: 'p1_iphone',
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
            todoId: 'todo-1',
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
      todoId: 'todo-1',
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

  it('formats task progress notifications with one public ticket id and durable interval data', async () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-task-progress-'));
    const storageManager = createMockStorageManager(userDataRoot);
    const service = new PushNotificationService(storageManager as any);
    const sendToUser = jest.fn<SendToUserMock>(async () => []);
    (service as any).sendToUser = sendToUser;

    await service.sendTaskUpdatedNotification('access-token', 'aglit-agle-agent', 'task-1', {
      agentName: 'Agle',
      taskName: 'Send Periodic Task Status Notifications',
      ticketId: 'AGLE-1534',
      status: 'progress',
      progressMessage:
        'The notification contract is deployed and physical-device validation is running.',
      taskRunId: 'run-1',
      taskUpdateInterval: 2,
    });

    const [, payload, sensitivePayload] = sendToUser.mock.calls[0] as [
      string,
      any,
      Record<string, unknown>,
    ];
    expect(payload.title).toBe(
      'Agle task update (AGLE-1534): Send Periodic Task Status Notifications'
    );
    expect(payload.title.match(/AGLE-1534/g)).toHaveLength(1);
    expect(payload.body).toBe(
      'The notification contract is deployed and physical-device validation is running.'
    );
    expect(payload.data).toMatchObject({
      taskRunId: 'run-1',
      taskUpdateInterval: 2,
    });
    expect(sensitivePayload).toMatchObject({
      taskRunId: 'run-1',
      taskUpdateInterval: 2,
    });
  });

  it('records recipient, device, and content audit details for each delivery', async () => {
    const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-audit-'));
    const logDirectory = path.join(userDataRoot, 'logs');
    const storageManager = createMockStorageManager(userDataRoot);
    const service = new PushNotificationService(storageManager as any);
    const helperLogSpy = jest
      .spyOn(PathManager, 'getHelperLogDirectory')
      .mockReturnValue(logDirectory);

    try {
      (service as any).enqueueNotificationAudit({
        payload: {
          type: 'task_created',
          title: 'Agle created task AGLE-1277: Notify task owner once',
          body: 'Owner notification queued.',
          category: 'task_actions',
          data: {
            taskId: 'task-1277',
            ticketId: 'AGLE-1277',
            sessionId: 'session-1277',
            workspaceId: 'workspace-1',
            deviceId: 'desktop-1',
          },
        },
        recipientEmails: ['owner@aglit.ai'],
        targets: [
          {
            deviceId: 'iphone-1',
            platform: 'ios',
            service: 'apns',
            name: "Allen's iPhone",
          },
        ],
        results: [
          {
            deviceId: 'iphone-1',
            success: true,
            timestamp: new Date().toISOString(),
          },
        ],
        mode: 'relay',
      });
      await (service as any).notificationAuditWrite;

      const record = JSON.parse(
        fs.readFileSync(path.join(logDirectory, 'notification-delivery.jsonl'), 'utf8').trim()
      );
      expect(record).toMatchObject({
        mode: 'relay',
        recipients: ['owner@aglit.ai'],
        content: {
          title: 'Agle created task AGLE-1277: Notify task owner once',
          body: 'Owner notification queued.',
          category: 'task_actions',
          taskId: 'task-1277',
          ticketId: 'AGLE-1277',
          sessionId: 'session-1277',
          workspaceId: 'workspace-1',
          remoteDeviceId: 'desktop-1',
        },
        targets: [
          {
            deviceId: 'iphone-1',
            platform: 'ios',
            service: 'apns',
            name: "Allen's iPhone",
          },
        ],
        results: [{ deviceId: 'iphone-1', success: true }],
      });
    } finally {
      helperLogSpy.mockRestore();
    }
  });
});

describe('task start speech notifications', () => {
  it.each(['AGLI-1234', undefined])('uses a start title and task identifier %s', async ticketId => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-task-start-'));
    const service = new PushNotificationService(createMockStorageManager(root) as any);
    const send = jest.fn<SendToUserMock>(async () => []);
    (service as any).sendToUser = send;
    try {
      await service.sendTaskUpdatedNotification(null, 'aglit-agle-agent', 'task-1', {
        agentName: 'Agle',
        taskName: 'Validate standup',
        ticketId,
        sessionId: 'session-1',
        status: 'progress',
        attentionKind: 'speak',
        taskRunId: 'run-1',
        taskUpdateInterval: 0,
        progressMessage: 'I am starting the standup validation.',
      });
      const [, payload, sensitive] = send.mock.calls[0];
      expect(payload.title).toBe(`Agle has started task (${ticketId || 'task-1'})`);
      expect(sensitive.title).toBe(payload.title);
      expect(payload.data).toMatchObject({
        taskId: 'task-1',
        sessionId: 'session-1',
        taskRunId: 'run-1',
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
