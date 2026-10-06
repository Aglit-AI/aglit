import 'reflect-metadata';

import {
  OAuthStorageHelper,
  type UnifiedOAuthStorage,
} from '../services/core/oauth-storage-schema';

const webStreams = require('stream/web') as {
  ReadableStream: typeof globalThis.ReadableStream;
  WritableStream: typeof globalThis.WritableStream;
  TransformStream: typeof globalThis.TransformStream;
};
const workerThreads = require('worker_threads') as {
  MessagePort: typeof globalThis.MessagePort;
  MessageChannel: typeof globalThis.MessageChannel;
};

if (!(globalThis as any).ReadableStream) {
  (globalThis as any).ReadableStream = webStreams.ReadableStream;
}
if (!(globalThis as any).WritableStream) {
  (globalThis as any).WritableStream = webStreams.WritableStream;
}
if (!(globalThis as any).TransformStream) {
  (globalThis as any).TransformStream = webStreams.TransformStream;
}
if (!(globalThis as any).MessagePort) {
  (globalThis as any).MessagePort = workerThreads.MessagePort;
}
if (!(globalThis as any).MessageChannel) {
  (globalThis as any).MessageChannel = workerThreads.MessageChannel;
}

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { UserOAuthRouter } = require('./user-oauth-router') as typeof import('./user-oauth-router');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { createDesktopPublicApiClient } =
  require('../utils/public-api-client') as typeof import('../utils/public-api-client');

// OAuth checks do not need the chat orchestrator or its runtime dependencies.
jest.mock('../services/chat/chat-history-service', () => ({ ChatHistoryService: jest.fn() }));

jest.mock('../utils/public-api-client', () => ({
  createDesktopPublicApiClient: jest.fn(),
  normalizePublicApiRefreshProvider: (provider?: string | null) => {
    if (
      provider === 'google' ||
      provider === 'apple' ||
      provider === 'facebook' ||
      provider === 'x' ||
      provider === 'microsoft'
    ) {
      return provider;
    }
    return provider ? undefined : 'google';
  },
  createBearerAuthHeaders: jest.fn(),
}));

const originalFetch = global.fetch;

describe('UserOAuthRouter.refreshAccessToken', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('does not refresh Google tokens locally when the public API refresh request throws', async () => {
    const activeSession = {
      sessionId: 'session-google-1',
      user: {
        id: 'google_123',
        userId: 'user-123',
        email: 'allen@aglit.ai',
        firstName: 'Allen',
        lastName: 'A',
        provider: 'google' as const,
        providerId: '123',
      },
      tokens: {
        accessToken: 'expired-token',
        refreshToken: 'refresh-token',
        tokenType: 'Bearer' as const,
        expiresAt: '2026-04-18T00:00:00.000Z',
        scopes: ['https://www.googleapis.com/auth/gmail.send'],
      },
      session: {
        createdAt: '2026-04-17T00:00:00.000Z',
        lastActivity: '2026-04-19T08:00:00.000Z',
        expiresAt: '2026-04-20T00:00:00.000Z',
        isActive: true,
      },
    };

    const unifiedStorage: UnifiedOAuthStorage = OAuthStorageHelper.addSession(
      OAuthStorageHelper.createEmptyStorage(),
      activeSession
    );

    const storageManager = {
      get: jest.fn().mockResolvedValue(unifiedStorage),
      put: jest.fn().mockResolvedValue(undefined),
    } as any;

    (createDesktopPublicApiClient as jest.Mock).mockReturnValue({
      request: jest.fn().mockRejectedValue(new Error('network down')),
    });

    const refreshedToken = await (UserOAuthRouter as any).refreshAccessToken(storageManager);

    expect(refreshedToken).toBeNull();
    expect(storageManager.put).not.toHaveBeenCalled();
  });

  it('refreshes an expiring OAuth token even when a public API session exists', async () => {
    const storageManager = {
      get: jest.fn(),
      put: jest.fn().mockResolvedValue(undefined),
    } as any;
    const router = new UserOAuthRouter(storageManager);
    const session = {
      sessionId: 'session-with-public-api-cookie',
      publicApiSession: { sessionId: 'public-session', csrfToken: 'csrf' },
      user: {
        id: 'google_123',
        userId: 'user-123',
        email: 'allen@aglit.ai',
        firstName: 'Allen',
        lastName: 'A',
        provider: 'google' as const,
        providerId: '123',
      },
      tokens: {
        accessToken: 'expired-token',
        refreshToken: 'refresh-token',
        tokenType: 'Bearer' as const,
        expiresAt: '2000-01-01T00:00:00.000Z',
        scopes: ['openid'],
      },
      session: {
        createdAt: '2026-04-17T00:00:00.000Z',
        lastActivity: '2026-04-19T08:00:00.000Z',
        expiresAt: '2099-04-20T00:00:00.000Z',
        isActive: true,
      },
    };
    (router as any).unifiedStorage = OAuthStorageHelper.addSession(
      OAuthStorageHelper.createEmptyStorage(),
      session
    );
    const refreshRequest = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        accessToken: 'fresh-token',
        expiresIn: 3600,
        scopes: ['openid'],
      }),
    });
    (createDesktopPublicApiClient as jest.Mock).mockReturnValue({ request: refreshRequest });

    const refreshed = await (router as any).refreshSessionIfNeeded(session);

    expect(refreshRequest).toHaveBeenCalledWith(
      '/users/refresh-token',
      expect.objectContaining({ refreshToken: 'refresh-token', userEmail: 'allen@aglit.ai' }),
      expect.any(Object)
    );
    expect(refreshed.tokens.accessToken).toBe('fresh-token');
    expect(refreshed.tokens.refreshToken).toBe('refresh-token');
    expect(storageManager.put).toHaveBeenCalled();
  });
});

describe('UserOAuthRouter.getGoogleAccessTokenForScopes', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    global.fetch = originalFetch;
  });

  const createGoogleSession = (overrides: any) => ({
    sessionId: overrides.sessionId,
    user: {
      id: 'google_123',
      userId: 'user-123',
      email: overrides.email ?? 'allen@aglit.ai',
      firstName: 'Allen',
      lastName: 'A',
      provider: 'google' as const,
      providerId: '123',
    },
    tokens: {
      accessToken: overrides.accessToken ?? '',
      refreshToken: overrides.refreshToken,
      tokenType: 'Bearer' as const,
      expiresAt: overrides.expiresAt ?? '2026-04-18T00:00:00.000Z',
      scopes: overrides.scopes ?? [],
      ...(overrides.scopeKey ? { scopeKey: overrides.scopeKey } : {}),
    },
    session: {
      createdAt: overrides.createdAt ?? '2026-04-17T00:00:00.000Z',
      lastActivity: overrides.lastActivity ?? '2026-04-19T08:00:00.000Z',
      expiresAt: overrides.sessionExpiresAt ?? '2026-04-20T00:00:00.000Z',
      isActive: overrides.isActive ?? true,
    },
  });

  it('falls back to a same-account inactive Gmail-scoped refresh session', async () => {
    const requiredScopes = [
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/gmail.send',
    ];
    let unifiedStorage: UnifiedOAuthStorage = OAuthStorageHelper.createEmptyStorage();
    unifiedStorage = OAuthStorageHelper.addSession(
      unifiedStorage,
      createGoogleSession({
        sessionId: 'active-login-only',
        accessToken: 'active-token',
        scopes: ['openid'],
        isActive: true,
      })
    );
    unifiedStorage = OAuthStorageHelper.addSession(
      unifiedStorage,
      createGoogleSession({
        sessionId: 'inactive-gmail',
        accessToken: '',
        refreshToken: 'refresh-gmail',
        scopes: requiredScopes,
        scopeKey: 'gsuite',
        isActive: false,
        lastActivity: '2026-04-18T08:00:00.000Z',
      })
    );

    const storageManager = {
      get: jest.fn().mockResolvedValue(unifiedStorage),
      put: jest.fn().mockResolvedValue(undefined),
    } as any;
    const refreshRequest = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        accessToken: 'gmail-scoped-token',
        refreshToken: 'refresh-gmail',
        expiresIn: 3600,
        scopes: requiredScopes,
      }),
    });
    (createDesktopPublicApiClient as jest.Mock).mockReturnValue({ request: refreshRequest });
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          scope: 'openid',
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          scope: requiredScopes.join(' '),
        }),
      }) as any;

    const result = await UserOAuthRouter.getGoogleAccessTokenForScopes(
      storageManager,
      requiredScopes
    );

    expect(result).toEqual({
      ok: true,
      accessToken: 'gmail-scoped-token',
      scopes: requiredScopes,
    });
    expect(refreshRequest).toHaveBeenCalledWith(
      '/users/refresh-token',
      expect.objectContaining({
        refreshToken: 'refresh-gmail',
        userEmail: 'allen@aglit.ai',
        provider: 'google',
      }),
      expect.any(Object)
    );
    expect(storageManager.put).toHaveBeenCalled();
  });

  it('does not use inactive scoped Google sessions from another account', async () => {
    const requiredScopes = [
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/gmail.send',
    ];
    let unifiedStorage: UnifiedOAuthStorage = OAuthStorageHelper.createEmptyStorage();
    unifiedStorage = OAuthStorageHelper.addSession(
      unifiedStorage,
      createGoogleSession({
        sessionId: 'active-login-only',
        email: 'allen@aglit.ai',
        accessToken: 'active-token',
        scopes: ['openid'],
        isActive: true,
      })
    );
    unifiedStorage = OAuthStorageHelper.addSession(
      unifiedStorage,
      createGoogleSession({
        sessionId: 'inactive-other-gmail',
        email: 'other@example.com',
        accessToken: '',
        refreshToken: 'refresh-other',
        scopes: requiredScopes,
        isActive: false,
      })
    );

    const storageManager = {
      get: jest.fn().mockResolvedValue(unifiedStorage),
      put: jest.fn().mockResolvedValue(undefined),
    } as any;
    const refreshRequest = jest.fn();
    (createDesktopPublicApiClient as jest.Mock).mockReturnValue({ request: refreshRequest });
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        scope: 'openid',
      }),
    }) as any;

    const result = await UserOAuthRouter.getGoogleAccessTokenForScopes(
      storageManager,
      requiredScopes
    );

    expect(result).toEqual(
      expect.objectContaining({
        ok: false,
        reason: 'google_scope_missing',
      })
    );
    expect(refreshRequest).not.toHaveBeenCalled();
  });
});

describe('UserOAuthRouter Google mailbox status', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    global.fetch = originalFetch;
  });

  it('reads an OAuth session persisted after this router cached an empty mailbox', async () => {
    let persisted = OAuthStorageHelper.createEmptyStorage();
    const storageManager = {
      get: jest.fn().mockImplementation(async () => persisted),
      put: jest.fn(),
    } as any;
    const router = new UserOAuthRouter(storageManager);
    await (router as any).ensureUnifiedStorageLoaded();
    const scopes = ['https://www.googleapis.com/auth/gmail.send'];
    persisted = OAuthStorageHelper.addSession(persisted, {
      sessionId: 'new-mailbox-connection',
      user: {
        id: 'google-mailbox',
        userId: 'mailbox',
        email: 'mailbox@example.com',
        firstName: 'Mailbox',
        lastName: '',
        provider: 'google',
        providerId: 'mailbox',
      },
      tokens: {
        accessToken: 'test-mailbox-token',
        tokenType: 'Bearer',
        expiresAt: '2099-01-01T00:00:00.000Z',
        scopes,
      },
      session: {
        createdAt: '2026-01-01T00:00:00.000Z',
        lastActivity: '2026-01-01T00:00:00.000Z',
        expiresAt: '2099-01-01T00:00:00.000Z',
        isActive: true,
      },
    });
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ scope: scopes.join(' ') }),
    }) as any;
    const res = { json: jest.fn(), status: jest.fn().mockReturnThis() };

    await (router as any).getGoogleMailboxStatus(
      {
        query: { email: 'mailbox@example.com', scopes: scopes.join(' ') },
      },
      res
    );

    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        connected: true,
        ready: true,
        email: 'mailbox@example.com',
        missingScopes: [],
      })
    );
    expect(storageManager.put).not.toHaveBeenCalled();
  });
});

describe('UserOAuthRouter Google auth defaults', () => {
  const originalServerPort = process.env.SERVER_PORT;
  const originalSupervisorMainPort = process.env.AGLIT_RUNTIME_SUPERVISOR_MAIN_PORT;

  afterEach(() => {
    jest.restoreAllMocks();
    global.fetch = originalFetch;
    delete process.env.GOOGLE_GMAIL_SEND_CLIENT_ID;
    if (originalServerPort === undefined) delete process.env.SERVER_PORT;
    else process.env.SERVER_PORT = originalServerPort;
    if (originalSupervisorMainPort === undefined)
      delete process.env.AGLIT_RUNTIME_SUPERVISOR_MAIN_PORT;
    else process.env.AGLIT_RUNTIME_SUPERVISOR_MAIN_PORT = originalSupervisorMainPort;
  });

  it('uses the stable supervised port for Google OAuth redirects', () => {
    process.env.SERVER_PORT = '49257';
    process.env.AGLIT_RUNTIME_SUPERVISOR_MAIN_PORT = '49117';
    expect(UserOAuthRouter.DEFAULT_REDIRECT_URI).toBe(
      'http://localhost:49117/oauth/google/callback'
    );
  });

  it('uses the local server port without a supervisor', () => {
    process.env.SERVER_PORT = '55257';
    delete process.env.AGLIT_RUNTIME_SUPERVISOR_MAIN_PORT;
    expect(UserOAuthRouter.DEFAULT_REDIRECT_URI).toBe(
      'http://localhost:55257/oauth/google/callback'
    );
  });

  it('requests only identity scopes by default for Google sign-in', () => {
    const router = new UserOAuthRouter({} as any);

    const requestedScopes = (router as any).resolveRequestedGoogleScopes(undefined);
    const authUrl = (router as any).buildGoogleOAuthUrl('state-123', requestedScopes);
    const parsed = new URL(authUrl);
    const scopes = (parsed.searchParams.get('scope') || '').split(/\s+/).filter(Boolean);

    expect(scopes).toEqual([
      'openid',
      'https://www.googleapis.com/auth/userinfo.profile',
      'https://www.googleapis.com/auth/userinfo.email',
    ]);
  });

  it('retains feature scopes when a Workspace action requests them', () => {
    const router = new UserOAuthRouter({} as any);
    const requestedScopes = (router as any).withGoogleIdentityScopesForOAuth(
      (router as any).resolveRequestedGoogleScopes('https://www.googleapis.com/auth/spreadsheets')
    );
    const authUrl = (router as any).buildGoogleOAuthUrl('state-123', requestedScopes);
    const scopes = (new URL(authUrl).searchParams.get('scope') || '').split(/\s+/).filter(Boolean);

    expect(scopes).toContain('https://www.googleapis.com/auth/spreadsheets');
    expect(scopes).not.toContain('https://www.googleapis.com/auth/drive');
    expect(scopes).not.toContain('https://www.googleapis.com/auth/gmail.readonly');
  });

  it('opens the account chooser when connecting another Google account', () => {
    const router = new UserOAuthRouter({} as any);
    const chooser = new URL((router as any).buildGoogleOAuthUrl('state-123'));
    const selected = new URL(
      (router as any).buildGoogleOAuthUrl('state-123', undefined, 'team@example.com')
    );

    expect(chooser.searchParams.get('prompt')).toBe('select_account consent');
    expect(selected.searchParams.get('login_hint')).toBe('team@example.com');
    expect(selected.searchParams.get('prompt')).toBe('consent');
  });

  it('marks monitored mailbox OAuth as using the Gmail server credential source', () => {
    process.env.GOOGLE_GMAIL_SEND_CLIENT_ID = 'gmail-client';

    const config = (UserOAuthRouter as any).resolveGoogleOAuthClientConfig([
      'openid',
      'https://www.googleapis.com/auth/userinfo.profile',
      'https://www.googleapis.com/auth/userinfo.email',
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/gmail.send',
    ]);

    expect(config).toEqual(
      expect.objectContaining({
        clientId: 'gmail-client',
        credentialSource: 'gmail_send',
        includeGrantedScopes: false,
      })
    );
  });

  it('adds identity scopes to monitored mailbox OAuth requests', () => {
    const router = new UserOAuthRouter({} as any);

    const scopes = (router as any).withGoogleIdentityScopesForOAuth(
      (router as any).resolveRequestedGoogleScopes(
        'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send'
      )
    );

    expect(scopes).toEqual(
      expect.arrayContaining([
        'openid',
        'https://www.googleapis.com/auth/userinfo.profile',
        'https://www.googleapis.com/auth/userinfo.email',
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.send',
      ])
    );
  });

  it('adds identity scopes to Google Sheets OAuth requests', () => {
    const router = new UserOAuthRouter({} as any);

    const scopes = (router as any).withGoogleIdentityScopesForOAuth(
      (router as any).resolveRequestedGoogleScopes(
        'https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/spreadsheets'
      )
    );

    expect(scopes).toEqual(
      expect.arrayContaining([
        'openid',
        'https://www.googleapis.com/auth/userinfo.profile',
        'https://www.googleapis.com/auth/userinfo.email',
        'https://www.googleapis.com/auth/drive',
        'https://www.googleapis.com/auth/drive.file',
        'https://www.googleapis.com/auth/spreadsheets',
      ])
    );
  });
});

describe('UserOAuthRouter Google mailbox status', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    global.fetch = originalFetch;
  });

  it('finds a Gmail-scoped session after a same-account narrower sign-in', () => {
    const router = new UserOAuthRouter({} as any);
    const storage = OAuthStorageHelper.createEmptyStorage();
    const googleUser = {
      id: 'google_demo',
      email: 'allen@aglit.ai',
      provider: 'google',
    };
    storage.userSessions = {
      gmail: {
        user: googleUser,
        tokens: {
          accessToken: 'gmail-token',
          refreshToken: 'gmail-refresh-token',
          scopes: [
            'https://www.googleapis.com/auth/gmail.readonly',
            'https://www.googleapis.com/auth/gmail.send',
          ],
        },
        session: { isActive: false, lastActivity: '2026-04-18T00:00:00.000Z' },
      },
      drive: {
        user: { ...googleUser },
        tokens: {
          accessToken: 'drive-token',
          refreshToken: 'drive-refresh-token',
          scopes: ['https://www.googleapis.com/auth/drive'],
        },
        session: { isActive: true, lastActivity: '2026-04-19T00:00:00.000Z' },
      },
    } as any;

    const session = (router as any).getMostRecentGoogleSession(storage, [
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/gmail.send',
    ]);

    expect(session?.tokens.accessToken).toBe('gmail-token');

    storage.userSessions.drive.user.email = 'other@example.com';
    expect(
      (router as any).getMostRecentGoogleSession(storage, [
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.send',
      ])
    ).toBeNull();
  });

  it('returns disconnected status when no active Google session exists', async () => {
    const router = new UserOAuthRouter({} as any);
    (router as any).unifiedStorage = OAuthStorageHelper.createEmptyStorage();
    const req = { query: {} } as any;
    const res = { json: jest.fn(), status: jest.fn().mockReturnThis() } as any;

    await (router as any).getGoogleMailboxStatus(req, res);

    expect(res.json).toHaveBeenCalledWith({
      provider: 'google',
      connected: false,
      ready: false,
      requiredScopes: expect.arrayContaining([
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.send',
      ]),
      grantedScopes: [],
      missingScopes: expect.arrayContaining([
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.send',
      ]),
    });
  });

  it('returns ready mailbox status when the Google session has monitored mailbox scopes', async () => {
    const persisted = OAuthStorageHelper.addSession(OAuthStorageHelper.createEmptyStorage(), {
      sessionId: 'google-session-1',
      user: {
        id: 'google_123',
        userId: 'user-123',
        email: 'allen@aglit.ai',
        firstName: 'Demo',
        lastName: 'Aglit',
        provider: 'google',
        providerId: '123',
      },
      tokens: {
        accessToken: 'token-123',
        refreshToken: 'refresh-token',
        tokenType: 'Bearer',
        expiresAt: '2099-04-19T00:00:00.000Z',
        scopes: [
          'https://www.googleapis.com/auth/gmail.readonly',
          'https://www.googleapis.com/auth/gmail.send',
        ],
      },
      session: {
        createdAt: '2026-04-19T00:00:00.000Z',
        lastActivity: '2026-04-19T08:00:00.000Z',
        expiresAt: '2099-04-20T00:00:00.000Z',
        isActive: true,
      },
    });
    const router = new UserOAuthRouter({
      get: jest.fn().mockResolvedValue(persisted),
    } as any);
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        scope:
          'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send',
      }),
    }) as any;

    const req = { query: {} } as any;
    const res = { json: jest.fn(), status: jest.fn().mockReturnThis() } as any;

    await (router as any).getGoogleMailboxStatus(req, res);

    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'google',
        connected: true,
        ready: true,
        email: 'allen@aglit.ai',
        grantedScopes: [
          'https://www.googleapis.com/auth/gmail.readonly',
          'https://www.googleapis.com/auth/gmail.send',
        ],
        requiredScopes: [
          'https://www.googleapis.com/auth/gmail.readonly',
          'https://www.googleapis.com/auth/gmail.send',
        ],
        missingScopes: [],
        lastActivity: expect.any(String),
      })
    );
  });
});

describe('UserOAuthRouter.getGoogleAccessTokensForScopes', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    global.fetch = originalFetch;
  });

  it('accepts gmail.modify for a readonly mailbox poll', async () => {
    const grantedScopes = [
      'https://www.googleapis.com/auth/gmail.modify',
      'https://www.googleapis.com/auth/gmail.send',
    ];
    const storage = OAuthStorageHelper.addSession(OAuthStorageHelper.createEmptyStorage(), {
      sessionId: 'managed-mailbox',
      user: {
        id: 'managed-mailbox',
        userId: 'managed-mailbox',
        email: 'allen@aglit.ai',
        firstName: 'Demo',
        lastName: 'Aglit',
        provider: 'google',
        providerId: 'managed-mailbox',
      },
      tokens: {
        accessToken: 'managed-token',
        refreshToken: 'managed-refresh',
        tokenType: 'Bearer',
        expiresAt: '2099-04-19T00:00:00.000Z',
        scopes: grantedScopes,
        scopeKey: 'gsuite',
      },
      session: {
        createdAt: '2026-04-19T00:00:00.000Z',
        lastActivity: '2026-04-19T08:00:00.000Z',
        expiresAt: '2099-04-20T00:00:00.000Z',
        isActive: true,
      },
    });
    const storageManager = {
      get: jest.fn().mockResolvedValue(storage),
      put: jest.fn().mockResolvedValue(undefined),
    } as any;
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ scope: grantedScopes.join(' ') }),
    }) as any;

    const result = await UserOAuthRouter.getGoogleAccessTokensForScopes(storageManager, [
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/gmail.send',
    ]);

    expect(result).toEqual({
      ok: true,
      tokens: [expect.objectContaining({ email: 'allen@aglit.ai' })],
    });
  });

  it('returns both connected accounts after signing into the second one', async () => {
    const requiredScopes = [
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/gmail.send',
    ];
    const unifiedStorage: UnifiedOAuthStorage = {
      ...OAuthStorageHelper.createEmptyStorage(),
      userSessions: {
        'google-demo': {
          sessionId: 'google-demo',
          user: {
            id: 'google_demo',
            userId: 'user-demo',
            email: 'allen@aglit.ai',
            firstName: 'Demo',
            lastName: 'Aglit',
            provider: 'google',
            providerId: 'demo',
          },
          tokens: {
            accessToken: 'token-demo',
            refreshToken: 'refresh-demo',
            tokenType: 'Bearer',
            expiresAt: '2099-04-19T00:00:00.000Z',
            scopes: requiredScopes,
            scopeKey: 'gsuite',
          },
          session: {
            createdAt: '2026-04-19T00:00:00.000Z',
            lastActivity: '2026-04-19T08:00:00.000Z',
            expiresAt: '2099-04-20T00:00:00.000Z',
            isActive: false,
          },
        },
        'google-team': {
          sessionId: 'google-team',
          user: {
            id: 'google_team',
            userId: 'user-team',
            email: 'allen@aglit.ai',
            firstName: 'Team',
            lastName: 'Demo',
            provider: 'google',
            providerId: 'team',
          },
          tokens: {
            accessToken: 'token-team',
            refreshToken: 'refresh-team',
            tokenType: 'Bearer',
            expiresAt: '2099-04-19T00:00:00.000Z',
            scopes: requiredScopes,
            scopeKey: 'gsuite',
          },
          session: {
            createdAt: '2026-04-19T00:00:00.000Z',
            lastActivity: '2026-04-19T08:01:00.000Z',
            expiresAt: '2099-04-20T00:00:00.000Z',
            isActive: true,
          },
        },
      },
      activeSessionIndex: {
        'allen@aglit.ai': 'google-team',
      },
      metadata: {
        lastUpdated: '2026-04-19T08:01:00.000Z',
        totalSessions: 2,
        activeSessionCount: 1,
      },
    };
    const firstAccount = unifiedStorage.userSessions['google-demo'];
    const secondAccount = unifiedStorage.userSessions['google-team'];
    const connectedStorage = OAuthStorageHelper.addSession(
      OAuthStorageHelper.addSession(OAuthStorageHelper.createEmptyStorage(), {
        ...firstAccount,
        session: { ...firstAccount.session, isActive: true },
      }),
      secondAccount
    );
    expect(connectedStorage.userSessions['google-demo'].tokens.refreshToken).toBe('refresh-demo');
    expect(connectedStorage.userSessions['google-demo'].session.isActive).toBe(false);
    const storageManager = {
      get: jest.fn().mockResolvedValue(connectedStorage),
      put: jest.fn().mockResolvedValue(undefined),
    } as any;
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        scope: requiredScopes.join(' '),
      }),
    }) as any;

    const result = await UserOAuthRouter.getGoogleAccessTokensForScopes(
      storageManager,
      requiredScopes
    );

    expect(result).toEqual({
      ok: true,
      tokens: [
        expect.objectContaining({
          accessToken: 'token-team',
          email: 'allen@aglit.ai',
          sessionId: 'google-team',
        }),
        expect.objectContaining({
          accessToken: 'token-demo',
          email: 'allen@aglit.ai',
          sessionId: 'google-demo',
        }),
      ],
    });
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });
});

describe('UserOAuthRouter Google Workspace token selection', () => {
  afterEach(() => jest.restoreAllMocks());

  const tokens = [
    { accessToken: 'a-token', scopes: [], email: 'a@example.com', sessionId: 'a' },
    { accessToken: 'b-token', scopes: [], email: 'b@example.com', sessionId: 'b' },
  ];

  const call = async (email?: string) => {
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokensForScopes').mockResolvedValue({
      ok: true,
      tokens,
    });
    const router = new UserOAuthRouter({} as any);
    const req = {
      socket: { remoteAddress: '127.0.0.1' },
      query: email ? { email } : {},
    } as any;
    const res = {
      json: jest.fn(value => value),
      status: jest.fn().mockReturnThis(),
    } as any;
    await (router as any).getGoogleWorkspaceToken(req, res);
    return res.json.mock.calls[0][0];
  };

  it('requires a choice when two accounts are connected', async () => {
    expect(await call()).toMatchObject({
      ok: false,
      reason: 'google_account_selection_required',
      accounts: ['a@example.com', 'b@example.com'],
    });
  });

  it('returns only the selected account token', async () => {
    expect(await call('b@example.com')).toMatchObject({
      ok: true,
      accessToken: 'b-token',
      accountEmail: 'b@example.com',
    });
  });
});
