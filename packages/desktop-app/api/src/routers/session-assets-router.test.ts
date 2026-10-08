import 'reflect-metadata';

const { ReadableStream, WritableStream, TransformStream } = require('node:stream/web');
const { MessageChannel, MessagePort } = require('node:worker_threads');

if (!(global as any).ReadableStream) {
  (global as any).ReadableStream = ReadableStream;
}
if (!(global as any).WritableStream) {
  (global as any).WritableStream = WritableStream;
}
if (!(global as any).TransformStream) {
  (global as any).TransformStream = TransformStream;
}
if (!(global as any).MessagePort) {
  (global as any).MessagePort = MessagePort;
}
if (!(global as any).MessageChannel) {
  (global as any).MessageChannel = MessageChannel;
}

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import express from 'express';

jest.mock('mime', () => ({
  define: () => undefined,
  getType: (type: string) => {
    if (!type) {
      return 'application/octet-stream';
    }
    if (type.includes('/')) {
      return type;
    }
    if (type === 'json') {
      return 'application/json';
    }
    if (type === 'form' || type === 'urlencoded' || type === 'form-data') {
      return 'application/x-www-form-urlencoded';
    }
    return 'application/octet-stream';
  },
  getExtension: () => null,
}));

const request = require('supertest') as any;

const readAsset = (app: express.Express, reference: string, options: Record<string, string | number> = {}) => {
  const query = new URLSearchParams(Object.entries(options).map(([key, value]) => [key, String(value)])).toString();
  return request(app).post('/session-assets/read').send({ reference: reference + (query ? `?${query}` : '') });
};

const { createSessionAssetsRouter } = require('./session-assets-router') as {
  createSessionAssetsRouter: typeof import('./session-assets-router').createSessionAssetsRouter;
};

describe('session-assets-router host-file text serving', () => {
  it('serves only the authorized employee preview when a migrated session has two recorded owners', async () => {
    const { parseSessionAssetReference } = require('@aglit-ai/types');
    const { decryptRemoteSessionPayload } = require('@aglit-ai/crypto/remote-session-crypto');
    const key = Buffer.alloc(32, 17);
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'migrated-preview-'));
    try {
      for (const agentId of ['root-agent', 'aglit-mike-agent']) {
        const session = path.join(tempRoot, 'agents', agentId, 'sessions', 'standup');
        fs.mkdirSync(path.join(session, 'proofs'), { recursive: true });
        fs.writeFileSync(path.join(session, 'session-config.json'), JSON.stringify({ agentId }));
        fs.writeFileSync(path.join(session, 'proofs', 'frame.png'), `${agentId}-preview`);
      }
      const reference = '/session-assets/aglit-mike-agent/standup/proofs/frame.png';
      const app = express();
      app.use(express.json());
      app.use((req: any, _res, next) => {
        req.encryptionKey = key;
        req.authorizedAssetRead = parseSessionAssetReference(reference);
        next();
      });
      app.use('/assets', createSessionAssetsRouter({ storageManager: {
        userDataPath: tempRoot, getFullFilePath: (parts: string[]) => path.join(tempRoot, ...parts),
      } as any }, { prefix: 'assets', mode: 'rest', vmProxyDefault: false, requireEncryptedRead: true }));
      const response = await request(app).post('/assets/read').send({ reference });
      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toContain('application/json');
      const plain = decryptRemoteSessionPayload(key, response.body);
      expect(Buffer.from(plain.data, 'base64').toString()).toBe('aglit-mike-agent-preview');
      const mismatch = await request(app).post('/assets/read').send({ reference, agentId: 'root-agent' });
      expect(mismatch.status).toBe(400);
    } finally { fs.rmSync(tempRoot, { recursive: true, force: true }); }
  });
  it('retires filename-bearing GET and signed URLs without reading the file', async () => {
    const app = express();
    const storageManager = { userDataPath: '/unavailable', getFullFilePath: jest.fn() } as any;
    app.use('/session-assets', createSessionAssetsRouter({ storageManager }, { prefix: 'session-assets', mode: 'rest', vmProxyDefault: false }));
    for (const suffix of ['', '?signature=old&nonce=old&timestamp=old']) {
      const response = await request(app).get('/session-assets/agent/chat/secret.txt' + suffix);
      expect(response.status).toBe(410);
      expect(response.body.error).toBe('asset_url_retired');
      const head = await request(app).head('/session-assets/agent/chat/secret.txt' + suffix);
      expect(head.status).toBe(410);
    }
    expect(storageManager.getFullFilePath).not.toHaveBeenCalled();
  });

  it('rejects unencrypted or unauthorized remote reads before file access', async () => {
    const app = express();
    app.use(express.json());
    const storageManager = { userDataPath: '/unavailable', getFullFilePath: jest.fn() } as any;
    app.use('/assets', createSessionAssetsRouter({ storageManager }, { prefix: 'assets', mode: 'rest', vmProxyDefault: false, requireEncryptedRead: true }));
    const response = await request(app).post('/assets/read').send({ reference: '/session-assets/agent/chat/secret.txt' });
    expect(response.status).toBe(401);
    expect(storageManager.getFullFilePath).not.toHaveBeenCalled();
  });

  it('encrypts bytes and filename together and serves only JSON on the wire', async () => {
    const { parseSessionAssetReference } = require('@aglit-ai/types');
    const { decryptRemoteSessionPayload } = require('@aglit-ai/crypto/remote-session-crypto');
    const key = Buffer.alloc(32, 17);
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'encrypted-asset-'));
    try {
      const file = path.join(tempRoot, 'agents', 'agent', 'sessions', 'chat', 'secret.txt');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'private contents');
      const app = express();
      app.use(express.json());
      // The production consolidated middleware supplies this verified scope and derived key.
      app.use((req: any, _res, next) => {
        req.encryptionKey = key;
        req.authorizedAssetRead = parseSessionAssetReference('/session-assets/agent/chat/secret.txt');
        next();
      });
      app.use('/assets', createSessionAssetsRouter({ storageManager: {
        userDataPath: tempRoot, getFullFilePath: (parts: string[]) => path.join(tempRoot, ...parts),
      } as any }, { prefix: 'assets', mode: 'rest', vmProxyDefault: false, requireEncryptedRead: true }));
      const response = await request(app).post('/assets/read').send({ reference: '/session-assets/agent/chat/secret.txt' });
      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toContain('application/json');
      expect(response.headers['content-disposition']).toBeUndefined();
      expect(response.text).not.toContain('secret.txt');
      expect(response.text).not.toContain('private contents');
      const plain = decryptRemoteSessionPayload(key, response.body);
      expect(plain.filename).toBe('secret.txt');
      expect(Buffer.from(plain.data, 'base64').toString()).toBe('private contents');
      expect(() => decryptRemoteSessionPayload(Buffer.alloc(32, 18), response.body)).toThrow();
    } finally { fs.rmSync(tempRoot, { recursive: true, force: true }); }
  });

  it('rejects unknown asset inputs rather than reading a host file', async () => {
    const app = express();
    app.use(express.json());
    const storageManager = { userDataPath: '/unavailable', getFullFilePath: jest.fn() } as any;
    app.use('/assets', createSessionAssetsRouter({ storageManager }, { prefix: 'assets', mode: 'rest', vmProxyDefault: false }));
    const response = await request(app).post('/assets/read').send({ reference: '/session-assets/agent/chat/secret.txt', unexpected: true });
    expect(response.status).toBe(400);
    expect(storageManager.getFullFilePath).not.toHaveBeenCalled();
  });
  it.each([true, false])(
    'never captures cached desktop previews (persisted=%s)',
    async persisted => {
      const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cached-desktop-preview-'));
      try {
        const storageManager = {
          userDataPath: tempRoot,
          getFullFilePath: (segments: string[]) => path.join(tempRoot, ...segments),
        } as any;
        const framePath = path.join(
          tempRoot,
          'agents',
          'root-agent',
          'sessions',
          'device-latest-frame',
          'desktop',
          'latest.png'
        );
        if (persisted) {
          fs.mkdirSync(path.dirname(framePath), { recursive: true });
          fs.writeFileSync(framePath, 'persisted-preview');
        }
        const captureLatestDeviceFrame = jest.fn(async () => Buffer.from('unexpected-capture'));
        const app = express();
    app.use(express.json());
        app.use(
          '/session-assets',
          createSessionAssetsRouter(
            { storageManager, captureLatestDeviceFrame },
            { prefix: 'session-assets', mode: 'rest', vmProxyDefault: false }
          )
        );
        const response = await readAsset(app, '/session-assets/root-agent/device-latest-frame/desktop/latest.png', { captureMode: 'cached' })
          .set('x-aglit-vm-proxy', '1');
        expect(response.status).toBe(persisted ? 200 : 404);
        expect(captureLatestDeviceFrame).not.toHaveBeenCalled();
        if (persisted) {
          expect(response.headers['x-aglit-device-latest-frame']).toBe('persisted');
          expect(fs.readFileSync(framePath, 'utf8')).toBe('persisted-preview');
        } else {
          expect(fs.existsSync(framePath)).toBe(false);
        }
        const invalid = await readAsset(app, '/session-assets/root-agent/device-latest-frame/desktop/latest.png', { captureMode: 'cachedd' })
          .set('x-aglit-vm-proxy', '1');
        expect(invalid.status).toBe(400);
        expect(captureLatestDeviceFrame).not.toHaveBeenCalled();
      } finally {
        fs.rmSync(tempRoot, { recursive: true, force: true });
      }
    }
  );

  it('serves TypeScript host files as text/plain for iframe previews', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'session-assets-router-'));
    const sourceFilePath = path.join(tempRoot, 'impl.ts');
    fs.writeFileSync(sourceFilePath, 'export const hello = "world";\n', 'utf8');

    const storageManager = {
      userDataPath: tempRoot,
      getFullFilePath: (segments: string[]) => path.join(tempRoot, ...segments),
    } as any;

    const app = express();
    app.use(express.json());
    app.use(
      '/session-assets',
      createSessionAssetsRouter(
        { storageManager },
        {
          prefix: 'session-assets',
          mode: 'rest',
          vmProxyDefault: false,
        }
      )
    );

    const response = await readAsset(app, '/session-assets/sessions/test-session/host-file', { path: sourceFilePath })
      .set('x-aglit-vm-proxy', '1');

    expect(response.status).toBe(200);
    expect(String(response.headers['content-type'] || '')).toContain('text/plain');
    expect(response.text).toContain('export const hello');
  });

  it('serves latest device frame from the session asset path used by device previews', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'session-assets-router-'));
    const storageManager = {
      userDataPath: tempRoot,
      getFullFilePath: (segments: string[]) => path.join(tempRoot, ...segments),
    } as any;
    const captureLatestDeviceFrame = jest.fn(async () => Buffer.from('png-bytes'));

    const app = express();
    app.use(express.json());
    app.use(
      '/session-assets',
      createSessionAssetsRouter(
        { storageManager, captureLatestDeviceFrame },
        {
          prefix: 'session-assets',
          mode: 'rest',
          vmProxyDefault: false,
        }
      )
    );

    const currentResponse = await readAsset(app, '/session-assets/sessions/device-latest-frame/desktop/latest.png', { agentId: 'root-agent' })
      .set('x-aglit-vm-proxy', '1');
    expect(currentResponse.status).toBe(200);
    expect(String(currentResponse.headers['content-type'] || '')).toContain('image/png');
    expect(String(currentResponse.headers['x-aglit-device-latest-frame'] || '')).toBe(
      'live-capture'
    );
    expect(captureLatestDeviceFrame).toHaveBeenCalledTimes(1);

    const persistedPath = path.join(
      tempRoot,
      'agents',
      'root-agent',
      'sessions',
      'device-latest-frame',
      'desktop',
      'latest.png'
    );
    for (let attempt = 0; attempt < 20 && !fs.existsSync(persistedPath); attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    expect(fs.readFileSync(persistedPath).toString()).toBe('png-bytes');
  });

  it('migrates an owned legacy proof and returns 404 for genuinely missing media', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'session-assets-migrate-'));
    const agentId = 'aglit-agle-agent';
    const sessionId = 'legacy-proof';
    const owned = path.join(tempRoot, 'agents', agentId, 'sessions', sessionId);
    const legacy = path.join(tempRoot, 'sessions', sessionId);
    fs.mkdirSync(owned, { recursive: true });
    fs.mkdirSync(path.join(legacy, 'proofs'), { recursive: true });
    fs.writeFileSync(path.join(owned, 'session-config.json'), JSON.stringify({ agentId }));
    fs.writeFileSync(path.join(legacy, 'proofs', 'final.png'), 'actual-proof');
    const app = express();
    app.use(express.json());
    app.use(
      '/session-assets',
      createSessionAssetsRouter(
        {
          storageManager: {
            userDataPath: tempRoot,
            getFullFilePath: (segments: string[]) => path.join(tempRoot, ...segments),
          } as any,
        },
        { prefix: 'session-assets', mode: 'rest', vmProxyDefault: false }
      )
    );
    const base = `/session-assets/${agentId}/${sessionId}/proofs/`;
    const response = await readAsset(app, base + 'final.png')
      .set('x-aglit-vm-proxy', '1');
    expect(response.status).toBe(200);
    expect(response.body.toString()).toBe('actual-proof');
    expect(fs.readFileSync(path.join(owned, 'proofs', 'final.png')).toString()).toBe(
      'actual-proof'
    );
    for (let i = 0; i < 2; i++) {
      const missing = await readAsset(app, base + 'missing.png')
        .set('x-aglit-vm-proxy', '1');
      expect(missing.status).toBe(404);
      expect(missing.headers['retry-after']).toBeUndefined();
    }
  });

  it('serves an agent/session-scoped proof from the owned session tree', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'session-assets-router-'));
    const agentId = 'aglit-agle-agent';
    const sessionId = 'proof-session';
    const proofPath = path.join(
      tempRoot,
      'agents',
      agentId,
      'sessions',
      sessionId,
      'proofs',
      'final.png'
    );
    fs.mkdirSync(path.dirname(proofPath), { recursive: true });
    fs.writeFileSync(
      path.join(tempRoot, 'agents', agentId, 'sessions', sessionId, 'session-config.json'),
      JSON.stringify({ agentId })
    );
    fs.writeFileSync(proofPath, 'scoped-proof');
    const storageManager = {
      userDataPath: tempRoot,
      getFullFilePath: (segments: string[]) => path.join(tempRoot, ...segments),
    } as any;
    const app = express();
    app.use(express.json());
    app.use(
      '/session-assets',
      createSessionAssetsRouter(
        { storageManager },
        { prefix: 'session-assets', mode: 'rest', vmProxyDefault: false }
      )
    );

    const response = await readAsset(app, `/session-assets/${agentId}/${sessionId}/proofs/final.png`, { maxRetries: 1 })
      .set('x-aglit-vm-proxy', '1');

    expect(response.status).toBe(200);
    expect(response.body.toString()).toBe('scoped-proof');
  });

  it('resolves a canonical session pointer to its unique owned session without query scope', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'session-assets-router-'));
    const agentId = 'aglit-agle-agent';
    const sessionId = 'canonical-pointer-session';
    const ownedSessionPath = path.join(tempRoot, 'agents', agentId, 'sessions', sessionId);
    const proofPath = path.join(ownedSessionPath, 'proofs', 'final.png');
    fs.mkdirSync(path.dirname(proofPath), { recursive: true });
    fs.writeFileSync(
      path.join(ownedSessionPath, 'session-config.json'),
      JSON.stringify({ agentId })
    );
    fs.writeFileSync(proofPath, 'owned-proof');
    const storageManager = {
      userDataPath: tempRoot,
      getFullFilePath: (segments: string[]) => path.join(tempRoot, ...segments),
    } as any;
    const app = express();
    app.use(express.json());
    app.use(
      '/session-assets',
      createSessionAssetsRouter(
        { storageManager },
        { prefix: 'session-assets', mode: 'rest', vmProxyDefault: false }
      )
    );

    const response = await readAsset(app, `/session-assets/sessions/${sessionId}/proofs/final.png`, { maxRetries: 1 })
      .set('x-aglit-vm-proxy', '1');

    expect(response.status).toBe(200);
    expect(response.body.toString()).toBe('owned-proof');

    const obsoleteScopedResponse = await readAsset(app, `/session-assets/root-agent/${sessionId}/proofs/final.png`, { maxRetries: 1 })
      .set('x-aglit-vm-proxy', '1');

    expect(obsoleteScopedResponse.status).toBe(200);
    expect(obsoleteScopedResponse.body.toString()).toBe('owned-proof');
  });

  it('serves production sibling proof media during local dev validation', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'session-assets-router-'));
    const devRoot = path.join(tempRoot, 'Aglit AI (Dev)');
    const productionRoot = path.join(tempRoot, 'Aglit AI');
    const agentId = 'aglit-agle-agent';
    const sessionId = 'production-proof-session';
    const devOwnedSessionPath = path.join(devRoot, 'agents', agentId, 'sessions', sessionId);
    const productionLegacySessionPath = path.join(productionRoot, 'sessions', sessionId);
    const productionProofPath = path.join(productionLegacySessionPath, 'desktop', 'recording.mov');
    fs.mkdirSync(devOwnedSessionPath, { recursive: true });
    fs.mkdirSync(path.dirname(productionProofPath), { recursive: true });
    fs.writeFileSync(
      path.join(productionLegacySessionPath, 'session-config.json'),
      JSON.stringify({ agentId })
    );
    fs.writeFileSync(productionProofPath, 'production-recording');
    const storageManager = {
      userDataPath: devRoot,
      getFullFilePath: (segments: string[]) => path.join(devRoot, ...segments),
    } as any;
    const app = express();
    app.use(express.json());
    app.use(
      '/session-assets',
      createSessionAssetsRouter(
        { storageManager },
        { prefix: 'session-assets', mode: 'rest', vmProxyDefault: false }
      )
    );

    const response = await readAsset(app, `/session-assets/sessions/${sessionId}/desktop/recording.mov`, { maxRetries: 1 })
      .set('x-aglit-vm-proxy', '1');

    expect(response.status).toBe(200);
    expect(response.body.toString()).toBe('production-recording');
  });

  it('serves an exact legacy session pointer regardless of an obsolete agent prefix', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'session-assets-router-'));
    const sessionId = 'proof-session';
    const legacySessionPath = path.join(tempRoot, 'sessions', sessionId);
    fs.mkdirSync(path.join(legacySessionPath, 'proofs'), { recursive: true });
    fs.writeFileSync(
      path.join(legacySessionPath, 'session-config.json'),
      JSON.stringify({ agentId: 'other-agent' })
    );
    fs.writeFileSync(path.join(legacySessionPath, 'proofs', 'final.png'), 'other-agent-proof');
    const storageManager = {
      userDataPath: tempRoot,
      getFullFilePath: (segments: string[]) => path.join(tempRoot, ...segments),
    } as any;
    const app = express();
    app.use(express.json());
    app.use(
      '/session-assets',
      createSessionAssetsRouter(
        { storageManager },
        { prefix: 'session-assets', mode: 'rest', vmProxyDefault: false }
      )
    );

    const response = await readAsset(app, `/session-assets/requesting-agent/${sessionId}/proofs/final.png`, { maxRetries: 1 })
      .set('x-aglit-vm-proxy', '1');

    expect(response.status).toBe(200);
    expect(response.body.toString()).toBe('other-agent-proof');
  });

  it('does not hold missing live-stream latest.png for the default 10s retry window', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'session-assets-router-'));
    const agentId = 'aglit-agle-agent';
    const sessionId = 'missing-latest-frame';
    const storageManager = {
      userDataPath: tempRoot,
      getFullFilePath: (segments: string[]) => path.join(tempRoot, ...segments),
    } as any;
    const app = express();
    app.use(express.json());
    app.use(
      '/session-assets',
      createSessionAssetsRouter(
        { storageManager },
        { prefix: 'session-assets', mode: 'rest', vmProxyDefault: false }
      )
    );

    const startedAt = Date.now();
    const response = await readAsset(app, `/session-assets/${agentId}/${sessionId}/live-streams/desktop/latest.png`)
      .set('x-aglit-vm-proxy', '1');
    const elapsedMs = Date.now() - startedAt;

    expect(response.status).toBe(404);
    expect(response.headers['retry-after']).toBeUndefined();
    expect(elapsedMs).toBeLessThan(1000);
  });

  it('does not hold missing proof images for the default 10s retry window', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'session-assets-router-'));
    const agentId = 'aglit-agle-agent';
    const sessionId = 'missing-proof';
    const storageManager = {
      userDataPath: tempRoot,
      getFullFilePath: (segments: string[]) => path.join(tempRoot, ...segments),
    } as any;
    const app = express();
    app.use(express.json());
    app.use(
      '/session-assets',
      createSessionAssetsRouter(
        { storageManager },
        { prefix: 'session-assets', mode: 'rest', vmProxyDefault: false }
      )
    );

    const startedAt = Date.now();
    const response = await readAsset(app, `/session-assets/${agentId}/${sessionId}/proofs/final.png`)
      .set('x-aglit-vm-proxy', '1');
    const elapsedMs = Date.now() - startedAt;

    expect(response.status).toBe(404);
    expect(response.headers['retry-after']).toBeUndefined();
    expect(elapsedMs).toBeLessThan(1000);
  });

  it('returns only a bounded live-stream state tail for large persisted sessions', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'session-assets-router-'));
    const agentId = 'root-agent';
    const sessionId = 'large-stream-session';
    const sessionPath = path.join(tempRoot, 'agents', agentId, 'sessions', sessionId);
    const statePath = path.join(sessionPath, 'live-streams', 'state.json');
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(path.join(sessionPath, 'session-config.json'), JSON.stringify({ agentId }));
    fs.writeFileSync(
      statePath,
      JSON.stringify({
        'display-1': {
          streamId: 'display-1',
          sessionId,
          agentId: 'root-agent',
          appId: 'desktop',
          appName: 'Desktop',
          windowId: 'display:1',
          windowName: 'Desktop',
          status: 'running',
          updatedAt: Date.now(),
          frames: Array.from({ length: 100 }, (_, index) => ({
            type: 'visual',
            path: `/session-assets/sessions/${sessionId}/frames/frame-${index}.png`,
            timestamp: index,
          })),
          annotations: Array.from({ length: 100 }, (_, index) => ({
            timestamp: index,
            action: `action-${index}`,
          })),
        },
      }),
      'utf8'
    );
    fs.mkdirSync(path.join(sessionPath, 'frames'), { recursive: true });
    for (let index = 96; index < 100; index += 1) {
      fs.writeFileSync(path.join(sessionPath, 'frames', `frame-${index}.png`), 'frame');
    }

    const storageManager = {
      userDataPath: tempRoot,
      getFullFilePath: (segments: string[]) => path.join(tempRoot, ...segments),
    } as any;
    const app = express();
    app.use(express.json());
    app.use(
      '/session-assets',
      createSessionAssetsRouter(
        { storageManager },
        { prefix: 'session-assets', mode: 'rest', vmProxyDefault: false }
      )
    );

    const response = await readAsset(app, `/session-assets/sessions/${sessionId}/live-streams/state.json`)
      .set('x-aglit-vm-proxy', '1');

    expect(response.status).toBe(200);
    expect(response.body['display-1']).toMatchObject({
      status: 'running',
      appId: 'desktop',
      appName: 'Desktop',
    });
    expect(response.body['display-1'].frames).toHaveLength(4);
    expect(response.body['display-1'].frames[3].timestamp).toBe(99);
    expect(response.body['display-1'].frames[3].path).toBe(
      `/session-assets/${agentId}/${sessionId}/frames/frame-99.png`
    );
    expect(response.body['display-1'].annotations).toHaveLength(20);
  });

  it('treats stale persisted running streams as snapshots without stale app identity', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'session-assets-router-'));
    const agentId = 'aglit-agle-agent';
    const sessionId = 'stale-browser-stream';
    const sessionPath = path.join(tempRoot, 'agents', agentId, 'sessions', sessionId);
    const statePath = path.join(sessionPath, 'live-streams', 'state.json');
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(path.join(sessionPath, 'session-config.json'), JSON.stringify({ agentId }));
    fs.writeFileSync(
      statePath,
      JSON.stringify({
        browser: {
          streamId: 'browser',
          sessionId,
          agentId,
          appId: 'com.google.Chrome',
          appName: 'Google',
          windowId: '123',
          windowName: 'Google',
          appIcon: 'https://google.example/icon.png',
          status: 'running',
          updatedAt: Date.now() - 2 * 24 * 60 * 60 * 1_000,
          frames: [],
        },
      })
    );
    const storageManager = {
      userDataPath: tempRoot,
      getFullFilePath: (segments: string[]) => path.join(tempRoot, ...segments),
    } as any;
    const app = express();
    app.use(express.json());
    app.use(
      '/session-assets',
      createSessionAssetsRouter(
        { storageManager },
        { prefix: 'session-assets', mode: 'rest', vmProxyDefault: false }
      )
    );

    const response = await readAsset(app, `/session-assets/sessions/${sessionId}/live-streams/state.json`)
      .set('x-aglit-vm-proxy', '1');

    expect(response.status).toBe(200);
    expect(response.body.browser).toMatchObject({ status: 'ended', appIcon: null });
  });

  it('omits a stream whose visual pointers do not resolve to files', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'session-assets-router-'));
    const agentId = 'aglit-agle-agent';
    const sessionId = 'dangling-browser-stream';
    const sessionPath = path.join(tempRoot, 'agents', agentId, 'sessions', sessionId);
    const statePath = path.join(sessionPath, 'live-streams', 'state.json');
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(path.join(sessionPath, 'session-config.json'), JSON.stringify({ agentId }));
    fs.writeFileSync(
      statePath,
      JSON.stringify({
        browser: {
          streamId: 'browser',
          sessionId,
          agentId,
          appId: 'com.google.Chrome',
          status: 'ended',
          frames: [
            {
              type: 'visual',
              path: `/session-assets/root-agent/${sessionId}/browsers/123/missing.png`,
              timestamp: Date.now(),
            },
          ],
        },
      })
    );
    const storageManager = {
      userDataPath: tempRoot,
      getFullFilePath: (segments: string[]) => path.join(tempRoot, ...segments),
    } as any;
    const app = express();
    app.use(express.json());
    app.use(
      '/session-assets',
      createSessionAssetsRouter(
        { storageManager },
        { prefix: 'session-assets', mode: 'rest', vmProxyDefault: false }
      )
    );

    const response = await readAsset(app, `/session-assets/sessions/${sessionId}/live-streams/state.json`)
      .set('x-aglit-vm-proxy', '1');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({});
  });
});
