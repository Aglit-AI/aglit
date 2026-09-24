import { buildFcmData } from '../fcm-notification-data';

describe('FCM notification wire data', () => {
  it('sends the encrypted envelope once within the provider budget', () => {
    const encryptedPayload = {
      senderPublicKey: 'public-key',
      envelope: {
        _aglitEncrypted: true as const,
        algorithm: 'AES-256-GCM' as const,
        ciphertext: 'a'.repeat(2300),
        nonce: 'nonce',
      },
    };
    const data = buildFcmData({
      type: 'todo_completed',
      title: 'Aglit AI',
      body: 'New update',
      category: 'todo_actions',
      actionable: true,
      data: {
        encryptedPayload,
        deviceId: 'employee-device',
        workspaceId: 'workspace',
        deepLink: 'aglit-ai://employees/employee-device/chats/session',
      },
    });
    expect(JSON.parse(data.encryptedPayload)).toEqual(encryptedPayload);
    expect(data.body).toBeUndefined();
    expect(data.categoryId).toBe('todo_actions');
    expect(data.deviceId).toBe('employee-device');
    expect(data.deepLink).toContain('/chats/session');
    expect(Buffer.byteLength(JSON.stringify(data), 'utf8')).toBeLessThan(4096);
    expect(
      Buffer.byteLength(
        JSON.stringify({ ...data, body: JSON.stringify({ ...data, encryptedPayload }) }),
        'utf8'
      )
    ).toBeGreaterThan(4096);
  });

  it('keeps the Expo body for unencrypted legacy delivery', () => {
    const data = buildFcmData({
      type: 'task_updated',
      title: 'Task update',
      body: 'Waiting for input',
      data: { sessionId: 'session' },
    });
    expect(JSON.parse(data.body)).toMatchObject({
      sessionId: 'session',
      title: 'Task update',
      message: 'Waiting for input',
    });
  });
});
