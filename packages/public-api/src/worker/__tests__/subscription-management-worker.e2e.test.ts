import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { User } from '@aglit-ai/types';
import app from '../subscription-management-worker';
import { createInMemoryKV } from './helpers/in-memory-kv';

type MockGoogleUser = {
  id: string;
  email: string;
  given_name?: string;
  family_name?: string;
};

const authState: { bearerUser: MockGoogleUser | null } = {
  bearerUser: null,
};

const subscriptionState = {
  checkoutUrl: 'https://checkout.example.com',
  receipts: [{ id: 'rcpt-1', amount: 10 }],
};
const mockStripeConstructEventAsync = jest.fn<(...args: unknown[]) => Promise<any>>();

jest.mock('../../services/authorization-service', () => {
  const service = {
    verifyGoogleApiAccessToken: jest.fn(async (token: string) =>
      token ? authState.bearerUser : null
    ),
    toSessionCookieValue: jest.fn((session: { sessionId: string }) => session.sessionId),
  };
  return {
    AuthorizationService: jest.fn().mockImplementation(() => service),
    createAuthorizationService: jest.fn(() => service),
  };
});

jest.mock('../../core/services/subscription-service', () => {
  return {
    SubscriptionService: jest.fn().mockImplementation(() => ({
      createMembershipCheckoutURL: jest.fn(async () => ({
        url: subscriptionState.checkoutUrl,
      })),
      createAnonymousMembershipCheckoutURL: jest.fn(async () => ({
        url: subscriptionState.checkoutUrl,
      })),
      upgradeMembership: jest.fn(async () => ({ success: true })),
      cancelMembershipAtEndOfPeriodForUser: jest.fn(async () => ({ success: true })),
      getReceipts: jest.fn(async () => subscriptionState.receipts),
      associateSessionIDWithSubscriptionID: jest.fn(async () => undefined),
      updateSubscriptionAssociatedWithCharge: jest.fn(async () => undefined),
      cancelMembershipImmediatelyBySubscription: jest.fn(async () => undefined),
    })),
  };
});

jest.mock('stripe', () => {
  const StripeMock = jest.fn().mockImplementation(() => ({
    webhooks: {
      constructEventAsync: mockStripeConstructEventAsync,
    },
  }));
  return {
    __esModule: true,
    default: StripeMock,
  };
});

const createEnv = () => ({
  USER_REGISTRY: createInMemoryKV(),
  EMAIL_TO_USER_ID: createInMemoryKV(),
  USER_SESSIONS: createInMemoryKV(),
  SUBSCRIPTION_REGISTRY: createInMemoryKV(),
  ENTERPRISE_SEATS: createInMemoryKV(),
  ENVIRONMENT: 'test',
  GOOGLE_CLIENT_ID: 'client',
  GOOGLE_CLIENT_SECRET: 'secret',
  STRIPE_SECRET_KEY: 'sk_test_dummy',
  STRIPE_PRO_PRICE_ID: 'price_pro',
  STRIPE_BUSINESS_PRICE_ID: 'price_business',
  STRIPE_ENTERPRISE_PRICE_ID: 'price_enterprise',
  STRIPE_WEBHOOK_SECRET: 'whsec_test',
  DOMAIN_NAME: 'example.aglit.ai',
});

const createEnvWithGa = () => ({
  ...createEnv(),
  GA4_MEASUREMENT_ID: 'G-TESTMEASURE',
  GA4_API_SECRET: 'ga-secret',
});

const seedUser = async (env: ReturnType<typeof createEnv>, user: User) => {
  await env.USER_REGISTRY.put(`user:${user.id}`, JSON.stringify(user));
  await env.USER_REGISTRY.put(`user_public:${user.userId}`, user.id);
  await env.EMAIL_TO_USER_ID.put(user.email, user.id);
};

describe('Subscription management worker', () => {
  beforeEach(() => {
    authState.bearerUser = null;
    mockStripeConstructEventAsync.mockReset();
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('rejects checkout requests when plan is missing', async () => {
    const response = await app.request(
      '/checkout',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
      createEnv()
    );

    expect(response.status).toBe(400);
  });

  it('creates checkout URLs without requiring email or OAuth token', async () => {
    const response = await app.request(
      '/checkout',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plan: 'Pro' }),
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { url?: string };
    expect(payload.url).toBe(subscriptionState.checkoutUrl);
  });

  it('creates checkout URLs for known users', async () => {
    const env = createEnv();
    const user: User = {
      id: 'google_123',
      userId: 'public-user-123',
      email: 'user@example.com',
      firstName: 'Test',
      lastName: 'User',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      provider: 'google',
      plan: 'Free',
      isAutomaticRenewalDisabled: false,
    };
    await seedUser(env, user);
    authState.bearerUser = { id: '123', email: 'user@example.com' };

    const response = await app.request(
      '/checkout',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          googleAccessToken: 'token',
          plan: 'Pro',
          seatQuantity: 3,
          seatAction: 'addSeats',
        }),
      },
      env
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { url?: string };
    expect(payload.url).toBe(subscriptionState.checkoutUrl);
  });

  it('creates checkout URLs from email without requiring OAuth login', async () => {
    const env = createEnv();

    const response = await app.request(
      '/checkout',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'lead@example.com',
          plan: 'Pro',
        }),
      },
      env
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { url?: string };
    expect(payload.url).toBe(subscriptionState.checkoutUrl);
    const createdUserId = await env.EMAIL_TO_USER_ID.get('lead@example.com');
    expect(createdUserId).toBeTruthy();
  });

  it('returns 404 when checkout user is missing', async () => {
    const env = createEnv();
    authState.bearerUser = { id: '123', email: 'missing@example.com' };

    const response = await app.request(
      '/checkout',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          googleAccessToken: 'token',
          plan: 'Pro',
        }),
      },
      env
    );

    expect(response.status).toBe(404);
  });

  it('requires bearer auth for subscription status', async () => {
    const response = await app.request('/status', { method: 'GET' }, createEnv());
    expect(response.status).toBe(401);
  });

  it('returns subscription status for authenticated users', async () => {
    const env = createEnv();
    const user: User = {
      id: 'google_123',
      userId: 'public-user-123',
      email: 'user@example.com',
      firstName: 'Test',
      lastName: 'User',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      provider: 'google',
      plan: 'Pro',
      subscriptionID: 'sub-123',
      planExpirationDate: Date.now() + 60_000,
      isAutomaticRenewalDisabled: false,
    };
    await seedUser(env, user);
    authState.bearerUser = { id: '123', email: 'user@example.com' };

    const response = await app.request(
      '/status',
      {
        method: 'GET',
        headers: { Authorization: 'Bearer token' },
      },
      env
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { subscription?: { plan?: string } };
    expect(payload.subscription?.plan).toBe('Pro');
  });

  it('returns receipts for authenticated users', async () => {
    const env = createEnv();
    authState.bearerUser = { id: '123', email: 'user@example.com' };

    const response = await app.request(
      '/receipts',
      {
        method: 'GET',
        headers: { Authorization: 'Bearer token' },
      },
      env
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { receipts?: Array<{ id: string }> };
    expect(payload.receipts?.[0]?.id).toBe('rcpt-1');
  });

  it('rejects upgrade requests without access token', async () => {
    const response = await app.request(
      '/upgrade',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
      createEnv()
    );

    expect(response.status).toBe(400);
  });

  it('rejects cancel requests with invalid access token', async () => {
    const response = await app.request(
      '/cancel',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ googleAccessToken: 'token' }),
      },
      createEnv()
    );

    expect(response.status).toBe(401);
  });

  it('emits GA checkout events when GA Measurement Protocol is configured', async () => {
    const env = createEnvWithGa();
    const user: User = {
      id: 'google_123',
      userId: 'public-user-123',
      email: 'user@example.com',
      firstName: 'Test',
      lastName: 'User',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      provider: 'google',
      plan: 'Free',
      isAutomaticRenewalDisabled: false,
    };
    await seedUser(env, user);
    authState.bearerUser = { id: '123', email: 'user@example.com' };

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );

    const response = await app.request(
      '/checkout',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          googleAccessToken: 'token',
          plan: 'Pro',
        }),
      },
      env
    );

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    for (const [url] of fetchSpy.mock.calls) {
      expect(String(url)).toContain('google-analytics.com/mp/collect');
    }
  });

  it('emits GA purchase events for webhook charge.succeeded when configured', async () => {
    const env = createEnvWithGa();
    mockStripeConstructEventAsync.mockResolvedValue({
      type: 'charge.succeeded',
      data: {
        object: {
          id: 'ch_123',
          amount: 500,
          currency: 'usd',
          customer: 'cus_123',
          invoice: 'in_123',
        },
      },
    });

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );

    const response = await app.request(
      '/webhook',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'stripe-signature': 'test_signature',
        },
        body: JSON.stringify({ id: 'evt_test' }),
      },
      env
    );

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetchSpy.mock.calls) {
      expect(String(url)).toContain('google-analytics.com/mp/collect');
      const payload = JSON.parse(String(init?.body ?? '{}')) as {
        events?: Array<{ name?: string; params?: Record<string, unknown> }>;
      };
      expect(payload.events?.[0]?.name).toBeDefined();
      expect(payload.events?.[0]?.params?.transaction_id).toBe('ch_123');
    }
  });
});
