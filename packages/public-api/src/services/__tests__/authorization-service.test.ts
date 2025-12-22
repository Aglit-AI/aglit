import { beforeEach, describe, expect, it } from '@jest/globals';
import { webcrypto } from 'crypto';
import type { User } from '@aglit-ai/types';
import { AuthorizationService } from '../authorization-service';
import { createInMemoryKV } from '../../worker/__tests__/helpers/in-memory-kv';

const globalWithCrypto = globalThis as typeof globalThis & { crypto?: Crypto };
if (!globalWithCrypto.crypto) {
  globalWithCrypto.crypto = webcrypto as unknown as Crypto;
}

describe('AuthorizationService', () => {
  let kv: ReturnType<typeof createInMemoryKV>;
  let service: AuthorizationService;

  beforeEach(() => {
    kv = createInMemoryKV();
    service = new AuthorizationService(kv as any);
  });

  it('creates and validates sessions stored in KV', async () => {
    const user = { id: 'user-1', email: 'user@example.com' } as User;
    const session = await service.createSession(user);

    const stored = await kv.get(`session:${session.sessionId}`, 'text');
    expect(stored).not.toBeNull();

    const validated = await service.validateSession(session.sessionId);
    expect(validated?.userId).toBe('user-1');
    expect(validated?.csrfToken).toBeDefined();
  });

  it('refreshes missing CSRF tokens when validating', async () => {
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const record = {
      sessionId: 'session-123',
      userId: 'user-1',
      email: 'user@example.com',
      createdAt: new Date().toISOString(),
      expiresAt,
      isValid: true,
      csrfToken: '',
    };
    await kv.put('session:session-123', JSON.stringify(record));

    const validated = await service.validateSession('session-123');
    expect(validated?.csrfToken).toBeTruthy();

    const stored = await kv.get('session:session-123', 'text');
    const parsed = JSON.parse(stored as string) as typeof record;
    expect(parsed.csrfToken).toBeTruthy();
  });

  it('removes expired sessions', async () => {
    const record = {
      sessionId: 'expired',
      userId: 'user-1',
      email: 'user@example.com',
      createdAt: new Date(Date.now() - 120_000).toISOString(),
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };
    await kv.put('session:expired', JSON.stringify(record));

    const validated = await service.validateSession('expired');
    expect(validated).toBeNull();
    const stored = await kv.get('session:expired', 'text');
    expect(stored).toBeNull();
  });

  it('extracts session and csrf cookies', () => {
    const sessionId = service.extractSessionFromCookie(
      'foo=bar; aglit_session_id=session-789; other=1'
    );
    const csrf = service.extractCsrfFromCookie('aglit_csrf_token=token%3D; other=1');

    expect(sessionId).toBe('session-789');
    expect(csrf).toBe('token=');
  });

  it('builds secure cookie options without defaults', () => {
    const options = service.getSecureCookieOptions({
      secure: false,
      sameSite: 'Strict',
      maxAgeSeconds: 60,
      domain: 'example.com',
      httpOnly: false,
    });

    expect(options).toContain('SameSite=Strict');
    expect(options).toContain('Max-Age=60');
    expect(options).toContain('Domain=example.com');
    expect(options).toContain('Path=/');
    expect(options).not.toContain('Secure');
    expect(options).not.toContain('HttpOnly');
  });

  it('defaults cookie options to secure HttpOnly with Lax same-site', () => {
    const options = service.getSecureCookieOptions();

    expect(options).toContain('HttpOnly');
    expect(options).toContain('Secure');
    expect(options).toContain('SameSite=Lax');
    expect(options).toContain('Path=/');
  });

  it('validates CSRF tokens strictly', () => {
    expect(service.validateCsrfToken('token', 'token')).toBe(true);
    expect(service.validateCsrfToken('token', 'other')).toBe(false);
    expect(service.validateCsrfToken('', 'token')).toBe(false);
    expect(service.validateCsrfToken('token', '')).toBe(false);
  });

  it('stores and loads session token records', async () => {
    await service.storeSessionTokens('session-abc', {
      accessToken: 'access',
      refreshToken: 'refresh',
      expiresInSeconds: 60,
    });

    const record = await service.getSessionTokens('session-abc');
    expect(record?.accessToken).toBe('access');
    expect(record?.refreshToken).toBe('refresh');
    expect(record?.expiresAt).toBeDefined();
  });

  it('removes invalid session token records', async () => {
    await kv.put('session-token:bad', 'not-json');

    const record = await service.getSessionTokens('bad');
    expect(record).toBeNull();
    const stored = await kv.get('session-token:bad', 'text');
    expect(stored).toBeNull();
  });
});
