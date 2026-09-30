/// <reference types="jest" />
/** @jest-environment node */

jest.mock('../middleware/oauth-auth-middleware', () => ({
  oauthAuth: () =>
    (
      req: { headers: { authorization?: string }; userId?: string; userEmail?: string },
      res: { status: (code: number) => { json: (body: unknown) => unknown } },
      next: () => void
    ) => {
      const header = req.headers.authorization;
      if (!header) {
        return res.status(401).json({ error: 'Unauthorized', message: 'Missing Authorization header' });
      }
      if (header === 'Bearer owner-token') {
        req.userId = 'other-id';
        req.userEmail = 'other@example.com';
        return next();
      }
      return res.status(401).json({ error: 'Unauthorized', message: 'Invalid or expired access token' });
    },
}));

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
  headers: Record<string, string> = {}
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
        { hostname: '127.0.0.1', port: address.port, path, method, headers },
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
      req.end();
    });
  });

describe('local guest setup HTTP ownership boundary', () => {
  const storedSetup = {
    ownerUserId: 'owner-id',
    setup: { executionTarget: 'vm', vmId: 'customer-mac', employeeName: 'Owner', ownerEmail: 'owner@example.com' },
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
    if (database === 'local-guest-setup' && (storageKey === undefined || storageKey === 'configuration')) {
      return storedSetup;
    }
    return null;
  });
  const put = jest.fn();
  const storageManager = { get, put } as unknown as FileStorageManager;
  const app = express();

  beforeAll(() => {
    app.use(express.json());
    app.use('/user/settings', createUserSettingsRouter({
      storageManager,
      userService: {} as UserInformationService,
    }));
  });

  beforeEach(() => {
    get.mockClear();
    put.mockClear();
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
    expect(put).not.toHaveBeenCalled();
  });
});
