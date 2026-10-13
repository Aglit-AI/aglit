import assert from 'node:assert/strict';
import test from 'node:test';
import { Hono } from 'hono';
import type { User } from '@aglit-ai/types';
import { AuthorizationService } from '../services/authorization-service';
import { requireAuth } from './user-management-worker';

const actor = { id: 'actor-test', email: 'actor@example.test', firstName: 'Actor', lastName: '' };
const subject = { id: 'subject-test', email: 'subject@example.test', firstName: 'Subject', lastName: '' };

async function fixture(options: {
  binding?: 'raw' | 'signed' | 'missing' | 'different';
  session?: 'expired' | 'wrong-user' | 'wrong-email' | 'unavailable';
} = {}) {
  const values = new Map<string, string>();
  const kv = {
    async get(key: string) { return values.get(key) ?? null; },
    async put(key: string, value: string) { values.set(key, value); },
    async delete(key: string) { values.delete(key); },
  };
  const auth = new AuthorizationService(kv as any, {
    sessionSigningKey: 'synthetic-actor-session-signing-key-only'.repeat(2),
  });
  const sessionUser = {
    ...actor,
    ...(options.session === 'wrong-user' ? { id: 'different-actor' } : {}),
    ...(options.session === 'wrong-email' ? { email: 'different@example.test' } : {}),
  };
  const session = await auth.createSession(sessionUser as User);
  if (options.session === 'expired') session.expiresAt = '2000-01-01T00:00:00.000Z';
  const signedSession = auth.toSessionCookieValue(session);
  const { token } = await auth.createSpoofToken({
    actorUserId: actor.id,
    actorEmail: actor.email,
    actorSessionId: options.binding === 'missing' ? null :
      options.binding === 'different' ? 'another-session' :
      options.binding === 'signed' ? signedSession : session.sessionId,
    subjectUserId: subject.id,
    subjectEmail: subject.email,
  });
  const calls = { handlers: 0, oauth: 0, sessions: 0 };
  const validateSession = auth.validateSession.bind(auth);
  auth.validateSession = async (...args) => {
    calls.sessions++;
    assert.equal(args[1]?.throwOnUnavailable, true);
    if (options.session === 'unavailable') throw new Error('synthetic unavailable store');
    return validateSession(...args);
  };
  auth.verifyGoogleApiAccessToken = async () => { calls.oauth++; throw new Error('Unexpected OAuth fallback'); };
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('authService', auth);
    c.set('userService', { getUserByEmail: async (email: string) =>
      [actor, subject].find(user => user.email === email) ?? null });
    await next();
  });
  app.all('/protected', requireAuth as any, c => {
    calls.handlers++;
    const context = c.get('authContext');
    return c.json({ actor: context.actor.id, subject: context.subject.id,
      source: context.source, sessionId: c.get('sessionId'), csrf: c.get('sessionCsrfToken') });
  });
  const cookie = `aglit_spoof_token=${encodeURIComponent(token)}; aglit_session_id=${encodeURIComponent(signedSession)}`;
  const request = (method = 'POST', headers: Record<string, string> = {}) =>
    app.request('https://console.aglit.ai/protected', { method, headers: { cookie, ...headers } });
  return { auth, session, signedSession, token, calls, request };
}

test('actual requireAuth denies impersonation cookie mutations without actor CSRF', async () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const f = await fixture();
    for (const csrf of ['', 'incorrect-csrf']) {
      const response = await f.request(method, { 'x-aglit-csrf': csrf });
      assert.equal(response.status, 403);
      assert.equal((await response.json() as any).code, 'csrf_invalid');
    }
    assert.equal(f.calls.handlers, 0);
    assert.equal(f.calls.oauth, 0);
  }
});

test('actor session must be present, current, bound and belong to the spoof actor', async () => {
  const cases = [
    { binding: 'missing' }, { binding: 'different' }, { session: 'expired' },
    { session: 'wrong-user' }, { session: 'wrong-email' },
  ] as const;
  for (const options of cases) {
    const f = await fixture(options);
    const response = await f.request('POST', { 'x-aglit-csrf': f.session.csrfToken });
    assert.equal(response.status, 403, JSON.stringify(options));
    assert.equal(f.calls.handlers, 0);
    assert.equal(f.calls.oauth, 0);
  }
  const f = await fixture();
  const response = await f.request('POST', {
    cookie: `aglit_spoof_token=${encodeURIComponent(f.token)}`,
    'x-aglit-csrf': f.session.csrfToken,
  });
  assert.equal(response.status, 403);
  assert.equal(f.calls.handlers, 0);
});

test('bound actor session CSRF allows mutation and preserves actor, subject and verified session', async () => {
  for (const binding of ['raw', 'signed'] as const) {
    const f = await fixture({ binding });
    const response = await f.request('POST', { 'x-aglit-csrf': f.session.csrfToken });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      actor: actor.id, subject: subject.id, source: 'spoof-token',
      sessionId: f.signedSession, csrf: f.session.csrfToken,
    });
    assert.equal(f.calls.sessions, 1);
    assert.equal(f.calls.handlers, 1);
  }
});

test('actor session header works with spoof cookie and its bound CSRF', async () => {
  const f = await fixture();
  const response = await f.request('POST', {
    cookie: `aglit_spoof_token=${encodeURIComponent(f.token)}`,
    'x-aglit-public-chat-session': f.signedSession,
    'x-aglit-csrf': f.session.csrfToken,
  });
  assert.equal(response.status, 200);
  assert.equal(f.calls.handlers, 1);
});

test('actor verification outage is terminal before handler or OAuth fallback', async () => {
  const f = await fixture({ session: 'unavailable' });
  const response = await f.request('POST', { 'x-aglit-csrf': f.session.csrfToken });
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('retry-after'), '1');
  assert.equal((await response.json() as any).code, 'auth_service_unavailable');
  assert.equal(f.calls.handlers, 0);
  assert.equal(f.calls.oauth, 0);
});

test('explicit spoof bearer and safe cookie reads retain existing behavior', async () => {
  const f = await fixture({ binding: 'missing' });
  for (const method of ['GET', 'HEAD']) assert.equal((await f.request(method)).status, 200);
  const bearer = await f.request('POST', { cookie: '', authorization: `Bearer ${f.token}` });
  assert.equal(bearer.status, 200);
  assert.equal((await bearer.json() as any).subject, subject.id);
  assert.equal(f.calls.sessions, 0);
  assert.equal(f.calls.handlers, 3);
});
