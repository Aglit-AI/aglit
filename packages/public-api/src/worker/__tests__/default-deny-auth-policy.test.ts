import { describe, expect, it } from '@jest/globals';
import { Hono } from 'hono';

import {
  buildRouteMatcher,
  createDefaultDenyAuthMiddleware,
} from '../middleware/default-deny-auth-policy';

describe('default deny auth policy', () => {
  it('keeps explicit public routes public when mounted under a worker prefix', async () => {
    const authMiddleware = async (c: any, next: any) => {
      if (c.req.header('Authorization') === 'Bearer ok') {
        return next();
      }
      return c.json({ error: 'Unauthorized' }, 401);
    };

    const subApp = new Hono();
    subApp.use(
      '*',
      createDefaultDenyAuthMiddleware(
        [buildRouteMatcher('POST', /^\/create-with-oauth$/)],
        authMiddleware
      )
    );
    subApp.post('/create-with-oauth', c => c.json({ success: true }));
    subApp.get('/me', c => c.json({ success: true }));

    const app = new Hono();
    app.route('/api/users', subApp);

    const publicResponse = await app.request('/api/users/create-with-oauth', { method: 'POST' });
    expect(publicResponse.status).toBe(200);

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
});
