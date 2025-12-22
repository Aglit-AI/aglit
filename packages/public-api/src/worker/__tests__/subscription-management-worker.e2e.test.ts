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

jest.mock('../../services/authorization-service', () => {
  return {
    AuthorizationService: jest.fn().mockImplementation(() => ({
      verifyGoogleToken: jest.fn(async (token: string) =>
        token ? authState.bearerUser : null
      ),
    })),
  };
});

jest.mock('../../core/services/subscription-service', () => {
  return {
    SubscriptionService: jest.fn().mockImplementation(() => ({
      createMembershipCheckoutURL: jest.fn(async () => ({
        url: subscriptionState.checkoutUrl,
      })),
      upgradeMembership: jest.fn(async () => ({ success: true })),
      cancelMembershipAtEndOfPeriodForUser: jest.fn(async () => ({ success: true })),
      getReceipts: jest.fn(async () => subscriptionState.receipts),
    })),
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

const seedUser = async (env: ReturnType<typeof createEnv>, user: User) => {
  await env.USER_REGISTRY.put(`user:${user.id}`, JSON.stringify(user));
  await env.USER_REGISTRY.put(`user_public:${user.userId}`, user.id);
  await env.EMAIL_TO_USER_ID.put(user.email, user.id);
};

describe('Subscription management worker', () => {
  beforeEach(() => {
    authState.bearerUser = null;
    jest.clearAllMocks();
  });

  it('rejects checkout requests missing fields', async () => {
    const response = await app.request(
      '/checkout',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plan: 'Pro' }),
      },
      createEnv()
    );

    expect(response.status).toBe(400);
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
});
