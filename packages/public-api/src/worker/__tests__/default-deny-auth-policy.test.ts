import { describe, expect, it } from '@jest/globals';
import { Hono } from 'hono';

import {
  buildRouteMatcher,
  createDefaultDenyAuthMiddleware,
  mountRouteMatchers,
} from '../middleware/default-deny-auth-policy';

describe('default deny auth policy', () => {
  it('keeps explicit public routes public when mounted under a worker prefix', async () => {
    const authMiddleware = async (c: any, next: any) => {
      if (c.req.header('Authorization') === 'Bearer ok') {
        return next();
      }
      return c.json({ error: 'Unauthorized' }, 401);
    };

    const subApp = new Hono({ strict: false });
    subApp.use(
      '*',
      createDefaultDenyAuthMiddleware(
        [
          buildRouteMatcher('POST', /^\/create-with-oauth\/?$/),
          ...mountRouteMatchers('/api/users', [
            buildRouteMatcher('POST', /^\/create-with-oauth\/?$/),
          ]),
        ],
        authMiddleware
      )
    );
    subApp.post('/create-with-oauth', c => c.json({ success: true }));
    subApp.get('/me', c => c.json({ success: true }));

    const app = new Hono({ strict: false });
    app.route('/api/users', subApp);

    const publicResponse = await app.request('/api/users/create-with-oauth', { method: 'POST' });
    expect(publicResponse.status).toBe(200);
    const trailingSlashPublicResponse = await app.request('/api/users/create-with-oauth/', {
      method: 'POST',
    });
    expect(trailingSlashPublicResponse.status).toBe(200);

    const protectedDenied = await app.request('/api/users/me', { method: 'GET' });
    expect(protectedDenied.status).toBe(401);

    const protectedAllowed = await app.request('/api/users/me', {
      method: 'GET',
      headers: {
        Authorization: 'Bearer ok',
      },
    });
    expect(protectedAllowed.status).toBe(200);
  });

  it('does not make unrelated suffix routes public', async () => {
    const authMiddleware = async (c: any, next: any) => {
      if (c.req.header('Authorization') === 'Bearer [REDACTED]') {
        return next();
      }
      return c.json({ error: 'Unauthorized' }, 401);
    };
    const app = new Hono();
    app.use(
      '*',
      createDefaultDenyAuthMiddleware(
        mountRouteMatchers('/api/users', [buildRouteMatcher('POST', /^\/create-with-oauth\/?$/)]),
        authMiddleware
      )
    );
    app.post('*', c => c.json({ success: true }));

    expect((await app.request('/api/users/create-with-oauth', { method: 'POST' })).status).toBe(
      200
    );
    expect((await app.request('/api/admin/create-with-oauth', { method: 'POST' })).status).toBe(
      401
    );
    expect((await app.request('/api/admin/create-with-oauth/', { method: 'POST' })).status).toBe(
      401
    );
  });
});
