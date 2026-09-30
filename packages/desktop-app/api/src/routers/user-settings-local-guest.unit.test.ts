/// <reference types="jest" />
/** @jest-environment node */

jest.mock('../middleware/rate-limit-middleware', () => ({
  standardRateLimit: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import 'reflect-metadata';
import http from 'node:http';
import express from 'express';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import type { UserInformationService } from '../services/user/user-information-service';
import { createUserSettingsRouter } from './user-settings-router';

const requestApp = (
  app: express.Express,
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: unknown
): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Could not bind test server'));
        return;
      }
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: address.port,
          path,
          method,
          headers: {
            ...headers,
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          },
        },
        res => {
          res.resume();
          res.on('end', () => {
            server.close(() => resolve(res.statusCode || 0));
          });
        }
      );
      req.on('error', error => {
        server.close(() => reject(error));
      });
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  });

describe('local guest setup HTTP ownership boundary', () => {
  const storedSetup = {
    ownerUserId: 'owner-id',
    setup: {
      executionTarget: 'vm',
      vmId: 'customer-mac',
      employeeName: 'Owner',
      ownerEmail: 'owner@example.com',
    },
  };
  const get = jest.fn(async (database: string, storageKey?: string) => {
    if (database === 'oauth' && (storageKey === undefined || storageKey === 'sessions')) {
      return {
        userSessions: {
          owner: {
            tokens: { accessToken: 'owner-token', expiresAt: '2099-01-01T00:00:00.000Z' },
            session: { isActive: true },
            user: { id: 'other-id', email: 'other@example.com' },
          },
        },
      };
    }
    if (
      database === 'local-guest-setup' &&
      (storageKey === undefined || storageKey === 'configuration')
    ) {
      return storedSetup;
    }
    return null;
  });
  const put = jest.fn();
  const userService = {
    getUser: jest.fn(),
    updateAnywhereAccessSetting: jest.fn(),
    canAccessPublicAPIs: jest.fn(),
  };
  const storageManager = { get, put } as unknown as FileStorageManager;
  const app = express();

  beforeAll(() => {
    app.use(express.json());
    app.use(
      '/user/settings',
      createUserSettingsRouter({
        storageManager,
        userService: userService as unknown as UserInformationService,
      })
    );
  });

  beforeEach(() => {
    get.mockClear();
    put.mockClear();
    Object.values(userService).forEach(method => method.mockClear());
  });

  it('returns 401 before storage or guest lifecycle for unauthenticated requests', async () => {
    expect(await requestApp(app, 'GET', '/user/settings/local-guest')).toBe(401);
    expect(await requestApp(app, 'PUT', '/user/settings/local-guest')).toBe(401);
    expect(get).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it('returns 403 for a different authenticated owner without writing', async () => {
    expect(
      await requestApp(app, 'GET', '/user/settings/local-guest', {
        Authorization: 'Bearer owner-token',
      })
    ).toBe(403);
    expect(get).toHaveBeenCalledWith('oauth', 'sessions');
    expect(put).not.toHaveBeenCalled();
  });

  it('rejects invalid bearer tokens before setup storage', async () => {
    expect(
      await requestApp(app, 'GET', '/user/settings/local-guest', {
        Authorization: 'Bearer invalid-test-token',
      })
    ).toBe(401);
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith('oauth', 'sessions');
    expect(put).not.toHaveBeenCalled();
  });

  it('rejects forged owner email before setup storage', async () => {
    expect(
      await requestApp(
        app,
        'PUT',
        '/user/settings/local-guest',
        {
          Authorization: 'Bearer owner-token',
        },
        {
          executionTarget: 'vm',
          vmId: 'customer-mac',
          employeeName: 'Other',
          ownerEmail: 'owner@example.com',
          provider: 'codex',
          model: 'test-model',
          systemPrompt: 'Help with local tasks',
        }
      )
    ).toBe(403);
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith('oauth', 'sessions');
    expect(put).not.toHaveBeenCalled();
  });

  it.each([
    ['GET', '/user/settings'],
    ['GET', '/user/settings/can-access-public-apis'],
    ['PUT', '/user/settings/vm'],
    ['PUT', '/user/settings/llm-provider'],
    ['PUT', '/user/settings/anywhere-access'],
  ])('denies unauthenticated legacy %s %s before side effects', async (method, path) => {
    expect(await requestApp(app, method, path)).toBe(401);
    expect(get).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
    Object.values(userService).forEach(service => expect(service).not.toHaveBeenCalled());
  });

  it.each([
    ['GET', '/user/settings'],
    ['GET', '/user/settings/can-access-public-apis'],
    ['PUT', '/user/settings/vm'],
    ['PUT', '/user/settings/llm-provider'],
    ['PUT', '/user/settings/anywhere-access'],
  ])('denies invalid bearer on legacy %s %s before side effects', async (method, path) => {
    expect(await requestApp(app, method, path, { Authorization: 'Bearer invalid-fixture' })).toBe(
      401
    );
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith('oauth', 'sessions');
    expect(put).not.toHaveBeenCalled();
    Object.values(userService).forEach(service => expect(service).not.toHaveBeenCalled());
  });

  it.each([
    ['/user/settings/vm', { runInVirtualMachine: 'true' }],
    ['/user/settings/anywhere-access', { enableAnywhereAccess: 'true' }],
    ['/user/settings/llm-provider', { providerSettings: { chatProvider: 'invalid-provider' } }],
  ])('retains payload denial for authenticated legacy PUT %s', async (path, body) => {
    get.mockImplementationOnce(async () => ({
      userSessions: {
        owner: {
          tokens: {
            accessToken: 'settings-regression-fixture',
            expiresAt: '2099-01-01T00:00:00.000Z',
          },
          session: { isActive: true },
          user: { id: 'regression-id', email: 'regression@example.com' },
        },
      },
    }));
    expect(
      await requestApp(
        app,
        'PUT',
        path,
        { Authorization: 'Bearer settings-regression-fixture' },
        body
      )
    ).toBe(400);
    expect(get).toHaveBeenCalledTimes(1);
    expect(put).not.toHaveBeenCalled();
    Object.values(userService).forEach(service => expect(service).not.toHaveBeenCalled());
  });

  it('finalizes the router with 404 only after registered routes', async () => {
    expect(await requestApp(app, 'PUT', '/user/settings/not-a-setting')).toBe(404);
    expect(get).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
    Object.values(userService).forEach(service => expect(service).not.toHaveBeenCalled());
  });
});
