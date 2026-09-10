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

const { createSessionAssetsRouter } = require('./session-assets-router') as {
  createSessionAssetsRouter: typeof import('./session-assets-router').createSessionAssetsRouter;
};

describe('session-assets-router host-file text serving', () => {
  it.each([true, false])('never captures cached desktop previews (persisted=%s)', async persisted => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cached-desktop-preview-'));
    try {
      const storageManager = {
        userDataPath: tempRoot,
        getFullFilePath: (segments: string[]) => path.join(tempRoot, ...segments),
      } as any;
      const framePath = path.join(tempRoot, 'agents', 'root-agent', 'sessions',
        'device-latest-frame', 'desktop', 'latest.png');
      if (persisted) {
        fs.mkdirSync(path.dirname(framePath), { recursive: true });
        fs.writeFileSync(framePath, 'persisted-preview');
      }
      const captureLatestDeviceFrame = jest.fn(async () => Buffer.from('unexpected-capture'));
      const app = express();
      app.use('/session-assets', createSessionAssetsRouter(
        { storageManager, captureLatestDeviceFrame },
        { prefix: 'session-assets', mode: 'rest', vmProxyDefault: false }
      ));
      const response = await request(app)
        .get('/session-assets/root-agent/device-latest-frame/desktop/latest.png')
        .set('x-aglit-vm-proxy', '1')
        .query({ captureMode: 'cached' });
      expect(response.status).toBe(persisted ? 200 : 404);
      expect(captureLatestDeviceFrame).not.toHaveBeenCalled();
      if (persisted) {
        expect(response.headers['x-aglit-device-latest-frame']).toBe('persisted');
        expect(fs.readFileSync(framePath, 'utf8')).toBe('persisted-preview');
      } else {
        expect(fs.existsSync(framePath)).toBe(false);
      }
      const invalid = await request(app)
        .get('/session-assets/root-agent/device-latest-frame/desktop/latest.png')
        .set('x-aglit-vm-proxy', '1')
        .query({ captureMode: 'cachedd' });
      expect(invalid.status).toBe(400);
      expect(captureLatestDeviceFrame).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('serves TypeScript host files as text/plain for iframe previews', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'session-assets-router-'));
    const sourceFilePath = path.join(tempRoot, 'impl.ts');
    fs.writeFileSync(sourceFilePath, 'export const hello = "world";\n', 'utf8');

    const storageManager = {
      userDataPath: tempRoot,
      getFullFilePath: (segments: string[]) => path.join(tempRoot, ...segments),
    } as any;

    const app = express();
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

    const response = await request(app)
      .get('/session-assets/sessions/test-session/host-file')
      .set('x-aglit-vm-proxy', '1')
      .query({ path: sourceFilePath });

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

    const currentResponse = await request(app)
      .get('/session-assets/sessions/device-latest-frame/desktop/latest.png')
      .set('x-aglit-vm-proxy', '1')
      .query({ agentId: 'root-agent' });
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
    fs.writeFileSync(proofPath, 'scoped-proof');
    const storageManager = {
      userDataPath: tempRoot,
      getFullFilePath: (segments: string[]) => path.join(tempRoot, ...segments),
    } as any;
    const app = express();
    app.use(
      '/session-assets',
      createSessionAssetsRouter(
        { storageManager },
        { prefix: 'session-assets', mode: 'rest', vmProxyDefault: false }
      )
    );

    const response = await request(app)
      .get(`/session-assets/${agentId}/${sessionId}/proofs/final.png`)
      .set('x-aglit-vm-proxy', '1')
      .query({ maxRetries: 1 });

    expect(response.status).toBe(200);
    expect(response.body.toString()).toBe('scoped-proof');
  });

  it('serves an ownership-compatible legacy asset after the session directory is migrated', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'session-assets-router-'));
    const agentId = 'aglit-agle-agent';
    const sessionId = 'migrated-proof-session';
    const ownedSessionPath = path.join(tempRoot, 'agents', agentId, 'sessions', sessionId);
    const legacySessionPath = path.join(tempRoot, 'sessions', sessionId);
    const legacyProofPath = path.join(legacySessionPath, 'proofs', 'recording.mov');
    fs.mkdirSync(ownedSessionPath, { recursive: true });
    fs.mkdirSync(path.dirname(legacyProofPath), { recursive: true });
    fs.writeFileSync(
      path.join(legacySessionPath, 'session-config.json'),
      JSON.stringify({ agentId })
    );
    fs.writeFileSync(legacyProofPath, 'legacy-recording');
    const storageManager = {
      userDataPath: tempRoot,
      getFullFilePath: (segments: string[]) => path.join(tempRoot, ...segments),
    } as any;
    const app = express();
    app.use(
      '/session-assets',
      createSessionAssetsRouter(
        { storageManager },
        { prefix: 'session-assets', mode: 'rest', vmProxyDefault: false }
      )
    );

    const response = await request(app)
      .get(`/session-assets/sessions/${sessionId}/proofs/recording.mov`)
      .set('x-aglit-vm-proxy', '1')
      .query({ maxRetries: 1 });

    expect(response.status).toBe(200);
    expect(response.body.toString()).toBe('legacy-recording');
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
    app.use(
      '/session-assets',
      createSessionAssetsRouter(
        { storageManager },
        { prefix: 'session-assets', mode: 'rest', vmProxyDefault: false }
      )
    );

    const response = await request(app)
      .get(`/session-assets/sessions/${sessionId}/desktop/recording.mov`)
      .set('x-aglit-vm-proxy', '1')
      .query({ maxRetries: 1 });

    expect(response.status).toBe(200);
    expect(response.body.toString()).toBe('production-recording');
  });

  it('does not serve a legacy global proof owned by a different agent', async () => {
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
    app.use(
      '/session-assets',
      createSessionAssetsRouter(
        { storageManager },
        { prefix: 'session-assets', mode: 'rest', vmProxyDefault: false }
      )
    );

    const response = await request(app)
      .get(`/session-assets/requesting-agent/${sessionId}/proofs/final.png`)
      .set('x-aglit-vm-proxy', '1')
      .query({ maxRetries: 1 });

    expect(response.status).toBe(202);
    expect(response.body).toMatchObject({ status: 'processing' });
    expect(response.body.toString()).not.toContain('other-agent-proof');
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
    app.use(
      '/session-assets',
      createSessionAssetsRouter(
        { storageManager },
        { prefix: 'session-assets', mode: 'rest', vmProxyDefault: false }
      )
    );

    const startedAt = Date.now();
    const response = await request(app)
      .get(`/session-assets/${agentId}/${sessionId}/live-streams/desktop/latest.png`)
      .set('x-aglit-vm-proxy', '1');
    const elapsedMs = Date.now() - startedAt;

    expect(response.status).toBe(202);
    expect(response.body).toMatchObject({ status: 'processing' });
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
    app.use(
      '/session-assets',
      createSessionAssetsRouter(
        { storageManager },
        { prefix: 'session-assets', mode: 'rest', vmProxyDefault: false }
      )
    );

    const startedAt = Date.now();
    const response = await request(app)
      .get(`/session-assets/${agentId}/${sessionId}/proofs/final.png`)
      .set('x-aglit-vm-proxy', '1');
    const elapsedMs = Date.now() - startedAt;

    expect(response.status).toBe(202);
    expect(response.body).toMatchObject({ status: 'processing' });
    expect(elapsedMs).toBeLessThan(1000);
  });

  it('returns only a bounded live-stream state tail for large persisted sessions', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'session-assets-router-'));
    const sessionId = 'large-stream-session';
    const statePath = path.join(tempRoot, 'sessions', sessionId, 'live-streams', 'state.json');
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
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

    const storageManager = {
      userDataPath: tempRoot,
      getFullFilePath: (segments: string[]) => path.join(tempRoot, ...segments),
    } as any;
    const app = express();
    app.use(
      '/session-assets',
      createSessionAssetsRouter(
        { storageManager },
        { prefix: 'session-assets', mode: 'rest', vmProxyDefault: false }
      )
    );

    const response = await request(app)
      .get(`/session-assets/sessions/${sessionId}/live-streams/state.json`)
      .set('x-aglit-vm-proxy', '1')
      .query({ agentId: 'root-agent' });

    expect(response.status).toBe(200);
    expect(response.body['display-1']).toMatchObject({
      status: 'running',
      appId: 'desktop',
      appName: 'Desktop',
    });
    expect(response.body['display-1'].frames).toHaveLength(4);
    expect(response.body['display-1'].frames[3].timestamp).toBe(99);
    expect(response.body['display-1'].annotations).toHaveLength(20);
  });
});
