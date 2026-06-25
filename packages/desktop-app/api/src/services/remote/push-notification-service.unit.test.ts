/// <reference types="jest" />
import 'reflect-metadata';
import { describe, expect, it, jest } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { PushNotificationDeliveryResult } from '@aglit-ai/types';
import { PushNotificationService } from './push-notification-service';
import { PathManager } from '../../utils/path-manager';

type SendToUserMock = (
  accessToken: string,
  payload: any,
  sensitivePayload?: Record<string, unknown>
) => Promise<PushNotificationDeliveryResult[]>;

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
      baseOrigin: 'https://device.example',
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
        baseOrigin: 'https://device.example',
        fileName: 'proof.webp',
        mimeType: 'image/webp',
      });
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
      title: 'Aglit AI',
      body: 'Needs your approval',
      category: 'tool_approval',
      data: {},
    });
    expect(sensitivePayload).toMatchObject({
      type: 'tool_approval_required',
      title: 'Agle',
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

describe('PushNotificationService session completed notifications', () => {
  it('uses the final message and routing metadata in the APNs fallback payload', async () => {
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
    expect(payload.body).toBe('Done. I fixed the mobile notifications and deployed the worker.');
    expect(payload.data).toMatchObject({
      agentId: 'aglit-agle-agent',
      sessionId: 'session-1',
      deepLink: 'aglit-ai://session/aglit-agle-agent/session-1',
    });
    expect(sensitivePayload).toMatchObject({
      title: 'Agle',
      body: 'Done. I fixed the mobile notifications and deployed the worker.',
      agentId: 'aglit-agle-agent',
      sessionId: 'session-1',
      deepLink: 'aglit-ai://session/aglit-agle-agent/session-1',
    });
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
          title: 'Aglit AI',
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
});
