import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import { createHash, randomUUID, sign, webcrypto } from 'node:crypto';
jest.mock('cloudflare:workers', () => ({ DurableObject: class {} }), { virtual: true });

// Synthetic test key replaces one registry key; never read managed device secrets.
jest.mock('../managed-device-registry.json', () => {
  const registry = jest.requireActual('../managed-device-registry.json') as any[];
  const keys = jest
    .requireActual<typeof import('node:crypto')>('node:crypto')
    .generateKeyPairSync('rsa', { modulusLength: 2048 });
  (globalThis as any).__deviceTelemetryTestKeys = keys;
  return registry.map(device =>
    device.deviceId === '6274c588cc041450'
      ? {
          ...device,
          deviceIdentity: {
            ...device.deviceIdentity,
            publicKey: keys.publicKey.export({ type: 'spki', format: 'pem' }),
          },
        }
      : device
  );
});

import app from '../public-api-worker';
import { createInMemoryKV } from './helpers/in-memory-kv';
import { deviceTelemetryKey, mergeDeviceTelemetry } from '../device-telemetry';

beforeAll(() => {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
});

const deviceId = '6274c588cc041450';
const url = 'https://console.aglit.ai/api/devices/heartbeat';
const payload = {
  platform: 'mac',
  specs: { cpuModel: 'Apple M2', cpuCores: 8, storageGb: 500, storageFreeGb: 120 },
};
const makeEnv = () =>
  ({
    SCOPED_REMOTE_DEVICES: createInMemoryKV(),
    USER_REGISTRY: createInMemoryKV(),
    EMAIL_TO_USER_ID: createInMemoryKV(),
    USER_SESSIONS: createInMemoryKV(),
    USER_TUNNELS: createInMemoryKV(),
    SUBDOMAIN_REGISTRY: createInMemoryKV(),
    SUBSCRIPTION_REGISTRY: createInMemoryKV(),
    ENVIRONMENT: 'test',
    SESSION_HMAC_SECRET: 'synthetic-test-session-key',
  }) as any;
const signedHeaders = (body: string, timestamp = new Date().toISOString()) => {
  const nonce = randomUUID();
  const bodySha256 = createHash('sha256').update(body).digest('hex');
  const canonical = [
    'method=POST',
    'path=/api/devices/heartbeat',
    `timestamp=${timestamp}`,
    `nonce=${nonce}`,
    `deviceId=${deviceId}`,
    `bodySha256=${bodySha256}`,
  ].join('\n');
  return {
    'Content-Type': 'application/json',
    'x-aglit-device-id': deviceId,
    'x-aglit-request-timestamp': timestamp,
    'x-aglit-request-nonce': nonce,
    'x-aglit-signed-path': '/api/devices/heartbeat',
    'x-aglit-body-sha256': bodySha256,
    'x-aglit-request-signature': sign(
      'RSA-SHA256',
      Buffer.from(canonical),
      (globalThis as any).__deviceTelemetryTestKeys.privateKey
    ).toString('base64url'),
  };
};

describe('managed device telemetry', () => {
  it('accepts a real signed heartbeat without a user login and exposes fresh specs', async () => {
    const env = makeEnv();
    const body = JSON.stringify(payload);
    const headers = signedHeaders(body);
    const response = await app.request(url, { method: 'POST', body, headers }, env);
    expect(await response.clone().text()).toBe('{"success":true}');
    expect(response.status).toBe(200);
    const telemetry = await env.SCOPED_REMOTE_DEVICES.get(deviceTelemetryKey(deviceId), 'json');
    expect(telemetry).toMatchObject({
      deviceId,
      ...payload,
      lastSeen: headers['x-aglit-request-timestamp'],
    });
    const merged = mergeDeviceTelemetry(
      { deviceName: 'Agle', lastSeen: '2026-09-01T00:00:00Z', specs: { cpuCores: 4 } },
      [telemetry]
    );
    expect(merged.deviceName).toBe('Agle');
    expect(merged.specs).toEqual(payload.specs);
    expect(merged.lastSeen).toBe(telemetry.lastSeen);
    expect(env.USER_TUNNELS.store.size).toBe(0);
  });

  it('denies unsigned, tampered, unknown-device and expired reports before persistence', async () => {
    const env = makeEnv();
    const body = JSON.stringify(payload);
    const good = signedHeaders(body);
    const attempts = [
      { headers: {}, body },
      { headers: good, body: JSON.stringify({ ...payload, specs: { cpuCores: 100 } }) },
      { headers: { ...good, 'x-aglit-device-id': 'unknown-device' }, body },
      { headers: signedHeaders(body, new Date(Date.now() - 600_000).toISOString()), body },
    ];
    for (const attempt of attempts) {
      const response = await app.request(url, { method: 'POST', ...attempt }, env);
      expect(response.status).toBe(401);
    }
    expect(env.SCOPED_REMOTE_DEVICES.store.size).toBe(0);
  });

  it('rejects unknown fields and malformed specs before any write', async () => {
    const env = makeEnv();
    for (const value of [
      { ...payload, deviceId: 'another-device' },
      { ...payload, enabled: true },
      { ...payload, specs: { cpuCores: 1.5 } },
      { ...payload, specs: { storageFreeGb: -1 } },
      { ...payload, specs: { arbitrary: 'field' } },
    ]) {
      const body = JSON.stringify(value);
      const response = await app.request(
        url,
        { method: 'POST', body, headers: signedHeaders(body) },
        env
      );
      expect(response.status).toBe(400);
    }
    expect(env.SCOPED_REMOTE_DEVICES.store.size).toBe(0);
  });

  it('a replay cannot refresh presence or replace a newer sample', async () => {
    const env = makeEnv();
    const body = JSON.stringify(payload);
    const olderHeaders = signedHeaders(body, new Date(Date.now() - 120_000).toISOString());
    await app.request(url, { method: 'POST', body, headers: olderHeaders }, env);
    const newerBody = JSON.stringify({ ...payload, specs: { ...payload.specs, storageFreeGb: 0 } });
    const newerHeaders = signedHeaders(newerBody);
    await app.request(url, { method: 'POST', body: newerBody, headers: newerHeaders }, env);
    await app.request(url, { method: 'POST', body, headers: olderHeaders }, env);
    const telemetry = await env.SCOPED_REMOTE_DEVICES.get(deviceTelemetryKey(deviceId), 'json');
    expect(telemetry.specs.storageFreeGb).toBe(0);
    expect(telemetry.lastSeen).toBe(newerHeaders['x-aglit-request-timestamp']);
  });

  it('keeps the newest sample regardless of registry and live-row order', () => {
    const newer = { lastSeen: '2026-10-07T00:00:00Z', specs: { cpuCores: 8, storageFreeGb: 0 } };
    const older = { lastSeen: '2026-09-01T00:00:00Z', specs: { cpuCores: 4 } };
    expect(mergeDeviceTelemetry(newer, [older]).specs).toEqual(newer.specs);
    expect(mergeDeviceTelemetry(older, [newer, older]).specs).toEqual(newer.specs);
  });
});
