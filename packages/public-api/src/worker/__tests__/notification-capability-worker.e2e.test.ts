import notificationApp from '../notification-capability-worker';

const base64EncodeBytes = (bytes: Uint8Array): string => {
  let binary = '';
  bytes.forEach(byte => (binary += String.fromCharCode(byte)));
  return btoa(binary);
};

const createEnv = async () => {
  const keyPair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', keyPair.privateKey);
  return {
    ENVIRONMENT: 'production',
    DOMAIN_NAME: 'aglit.ai',
    AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: base64EncodeBytes(new Uint8Array(pkcs8)),
  };
};

describe('notification capability worker', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('proxies one encrypted asset without resolving user or workspace metadata', async () => {
    const forwarded: Request[] = [];
    jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      forwarded.push(input instanceof Request ? input : new Request(input));
      return new Response(JSON.stringify({ _aglitEncryptedBlob: true, envelope: {} }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'X-Aglit-Encrypted-Blob': '1',
        },
      });
    });

    const response = await notificationApp.request(
      '/remote-access/api/notification-assets/asset_capability_1?token=opaque-token-at-least-twenty-four&deviceId=6274c588cc041450&workspaceId=workspace-1',
      {},
      await createEnv()
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('x-aglit-encrypted-blob')).toBe('1');
    expect(forwarded).toHaveLength(1);
    const forwardedUrl = new URL(forwarded[0].url);
    expect(forwardedUrl.origin).toBe('https://6274c588cc041450-api.aglit.ai');
    expect(forwardedUrl.pathname).toBe(
      '/remote-access/api/notification-assets/asset_capability_1'
    );
    expect(forwarded[0].headers.get('x-aglit-user-email')).toBe(
      'notification-assets@aglit.ai'
    );
    expect(forwarded[0].headers.get('x-aglit-worker-identity-signature')).toBeTruthy();
  });

  it('rejects an incomplete asset capability before contacting a device', async () => {
    const upstream = jest.spyOn(globalThis, 'fetch');
    const response = await notificationApp.request(
      '/remote-access/api/notification-assets/asset_capability_1?deviceId=6274c588cc041450',
      {},
      await createEnv()
    );

    expect(response.status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('forwards an idempotent approve or reject capability without public app auth', async () => {
    let forwarded: Request | undefined;
    jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      forwarded = input instanceof Request ? input : new Request(input);
      return Response.json({ success: true });
    });
    const body = JSON.stringify({
      deviceId: '6274c588cc041450',
      action: 'approve',
      taskId: 'task-1',
    });

    const response = await notificationApp.request(
      '/remote-access/api/notification-actions',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer opaque-token-at-least-twenty-four',
          'Content-Type': 'application/json',
          'Idempotency-Key': 'idempotency-key-at-least-twenty-four',
        },
        body,
      },
      await createEnv()
    );

    expect(response.status).toBe(200);
    expect(forwarded).toBeDefined();
    expect(new URL(forwarded!.url).pathname).toBe('/remote-access/api/notification-actions');
    expect(forwarded!.headers.get('authorization')).toBe(
      'Bearer opaque-token-at-least-twenty-four'
    );
    expect(forwarded!.headers.get('idempotency-key')).toBe(
      'idempotency-key-at-least-twenty-four'
    );
    expect(forwarded!.headers.get('x-aglit-user-email')).toBe(
      'notification-actions@aglit.ai'
    );
  });
});
