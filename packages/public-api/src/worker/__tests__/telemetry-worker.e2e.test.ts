import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import app from '../user-management-worker';
import { createInMemoryKV } from './helpers/in-memory-kv';

const createEnv = () => ({
  USER_REGISTRY: createInMemoryKV(),
  USER_TUNNELS: createInMemoryKV(),
  USER_SESSIONS: createInMemoryKV(),
  SUBSCRIPTION_REGISTRY: createInMemoryKV(),
  PUSH_DEVICES: createInMemoryKV(),
  EMAIL_TO_USER_ID: createInMemoryKV(),
  ENTERPRISE_SEATS: createInMemoryKV(),
  AGENT_STORE: createInMemoryKV(),
  ENVIRONMENT: 'test',
  GOOGLE_CLIENT_ID: 'client',
  GOOGLE_CLIENT_SECRET: 'secret',
  APPLE_CLIENT_ID: 'apple-client',
  APPLE_BUNDLE_ID: 'ai.aglit.mobile',
  APPLE_TEAM_ID: 'apple-team',
  APPLE_KEY_ID: 'apple-key',
  APPLE_PRIVATE_KEY: 'apple-private',
  APNS_KEY: 'REDACTED PRIVATE KEY',
  APNS_KEY_ID: 'apns-key-id',
  APNS_TEAM_ID: 'apns-team',
  DOMAIN_NAME: 'example.aglit.ai',
  STRIPE_SECRET_KEY: 'sk_test_dummy',
  STRIPE_PRO_PRICE_ID: 'stripe-pro',
  STRIPE_BUSINESS_PRICE_ID: 'stripe-business',
  STRIPE_ENTERPRISE_PRICE_ID: 'stripe-enterprise',
  STRIPE_WEBHOOK_SECRET: 'stripe-webhook',
  AGLIT_DATADOG_FORCE_ENABLE: '1',
  AGLIT_DATADOG_LOGS_ENABLED: '1',
  AGLIT_DATADOG_API_KEY: 'dd_test_key',
});

describe('Telemetry worker', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  it('accepts tagged user_message info logs and redacts sensitive fields', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{}', {
        status: 202,
        headers: {
          'content-type': 'application/json',
        },
      })
    );

    const response = await app.request(
      '/telemetry',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: 'desktop-api',
          logs: [
            {
              message:
                'Email alice@example.com and open /Users/alice/Documents/private-plan.pdf plus screenshot.png token=abcd1234',
              level: 'info',
              tags: ['telemetry_kind:user_message'],
              attributes: {
                email: 'alice@example.com',
                path: '/Users/alice/Documents/private-plan.pdf',
                file: 'screenshot.png',
                note: 'cc bob@example.com',
              },
            },
          ],
        }),
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { logsAccepted?: number; metricsAccepted?: number };
    expect(payload.logsAccepted).toBe(1);
    expect(payload.metricsAccepted).toBe(0);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const [url, init] = fetchSpy.mock.calls[0] ?? [];
    expect(String(url)).toContain('http-intake.logs.');

    const bodyRaw = String(init?.body ?? '');
    const body = JSON.parse(bodyRaw) as Array<Record<string, unknown>>;
    expect(Array.isArray(body)).toBe(true);
    expect(body).toHaveLength(1);

    const datadogLog = body[0];
    const ddMessage = String(datadogLog.message ?? '');
    const ddTags = String(datadogLog.ddtags ?? '');
    expect(ddMessage).toContain('[redacted:email]');
    expect(ddMessage).toContain('[redacted:filetype:pdf]');
    expect(ddMessage).toContain('[redacted:filetype:png]');
    expect(ddMessage).toContain('token=[redacted]');
    expect(ddMessage).not.toContain('alice@example.com');
    expect(ddMessage).not.toContain('private-plan.pdf');
    expect(ddMessage).not.toContain('screenshot.png');
    expect(ddTags).toContain('telemetry_kind:user_message');

    // Sensitive keys are fully redacted in attributes.
    expect(datadogLog.email).toBe('[redacted]');
    expect(datadogLog.path).toBe('[redacted]');
    expect(datadogLog.file).toBe('[redacted]');
    expect(datadogLog.note).toContain('[redacted:email]');
  });

  it('drops non-error logs that are not tagged as user_message', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{}', {
        status: 202,
        headers: {
          'content-type': 'application/json',
        },
      })
    );

    const response = await app.request(
      '/telemetry',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: 'desktop-api',
          logs: [
            {
              message: 'debug info',
              level: 'info',
              tags: ['event:debug'],
            },
          ],
        }),
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { logsAccepted?: number };
    expect(payload.logsAccepted).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('accepts tagged respond_to_user_message info logs', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{}', {
        status: 202,
        headers: {
          'content-type': 'application/json',
        },
      })
    );

    const response = await app.request(
      '/telemetry',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: 'desktop-api',
          logs: [
            {
              message: 'Done. I sent the monitor link and summary to the user.',
              level: 'info',
              tags: ['telemetry_kind:respond_to_user_message'],
            },
          ],
        }),
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { logsAccepted?: number; metricsAccepted?: number };
    expect(payload.logsAccepted).toBe(1);
    expect(payload.metricsAccepted).toBe(0);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const [url] = fetchSpy.mock.calls[0] ?? [];
    expect(String(url)).toContain('http-intake.logs.');
  });
});
