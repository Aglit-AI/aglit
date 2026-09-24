import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import express from 'express';

import { isAuthenticatedLocalSdkRequest } from '../services/sdk/local-sdk-authorization';
import { runtimeApiAuthorization } from './local-sdk-http-authorization';

describe('requireLocalSdkHttpAuthorization', () => {
  let ipcDir: string;
  const previous = {
    apiConfig: process.env.AGLIT_API_SDK_IPC_CONFIG_PATH,
    config: process.env.AGLIT_SDK_IPC_CONFIG_PATH,
    directory: process.env.AGLIT_SDK_IPC_DIR,
  };

  beforeEach(() => {
    ipcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sdk-auth-'));
    delete process.env.AGLIT_API_SDK_IPC_CONFIG_PATH;
    delete process.env.AGLIT_SDK_IPC_CONFIG_PATH;
    process.env.AGLIT_SDK_IPC_DIR = ipcDir;
    fs.writeFileSync(path.join(ipcDir, 'sdk-ipc.json'), JSON.stringify({ token: 'fixture-token' }));
  });

  afterEach(() => {
    fs.rmSync(ipcDir, { recursive: true, force: true });
    for (const [key, value] of [
      ['AGLIT_API_SDK_IPC_CONFIG_PATH', previous.apiConfig],
      ['AGLIT_SDK_IPC_CONFIG_PATH', previous.config],
      ['AGLIT_SDK_IPC_DIR', previous.directory],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const createApp = (onAuthorized = jest.fn()) => {
    const app = express();
    app.use(runtimeApiAuthorization);
    const handler = (_req: express.Request, res: express.Response) => {
      onAuthorized(isAuthenticatedLocalSdkRequest(_req));
      res.json({ success: true });
    };
    app.get('/system/deploy/drain-status', handler);
    app.get('/remote-access/api/system/deploy/drain-status', handler);
    return app;
  };

  it('returns metadata-free 401 and never reaches the service without a credential', async () => {
    const onAuthorized = jest.fn();
    const response = await request(createApp(onAuthorized))
      .get('/system/deploy/drain-status')
      .set('host', '127.0.0.1')
      .set('x-forwarded-for', '127.0.0.1');

    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: 'local_sdk_unauthorized' });
    expect(onAuthorized).not.toHaveBeenCalled();
  });

  it.each(['/system/deploy/drain-status', '/remote-access/api/system/deploy/drain-status'])(
    'does not accept forged routing headers on %s',
    async route => {
      const onAuthorized = jest.fn();
      const response = await request(createApp(onAuthorized))
        .get(route)
        .set('host', 'localhost')
        .set('forwarded', 'for=127.0.0.1;host=127.0.0.1')
        .set('x-forwarded-for', '::1')
        .set('x-real-ip', '127.0.0.1')
        .set('x-aglit-sdk-authorization', 'wrong-fixture-token');

      expect(response.status).toBe(401);
      expect(response.body).toEqual({ error: 'local_sdk_unauthorized' });
      expect(onAuthorized).not.toHaveBeenCalled();
    }
  );

  it('allows the matching SDK credential', async () => {
    const onAuthorized = jest.fn();
    const response = await request(createApp(onAuthorized))
      .get('/system/deploy/drain-status')
      .set('x-aglit-sdk-authorization', 'fixture-token');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true });
    expect(onAuthorized).toHaveBeenCalledTimes(1);
    expect(onAuthorized).toHaveBeenCalledWith(true);
    expect(isAuthenticatedLocalSdkRequest({ localSdkOperator: true })).toBe(false);
  });

  it('fails closed when the credential file is unreadable or invalid', async () => {
    fs.writeFileSync(path.join(ipcDir, 'sdk-ipc.json'), '{');
    const onAuthorized = jest.fn();
    const response = await request(createApp(onAuthorized))
      .get('/system/deploy/drain-status')
      .set('x-aglit-sdk-authorization', 'fixture-token');

    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: 'local_sdk_unauthorized' });
    expect(onAuthorized).not.toHaveBeenCalled();
  });
});
