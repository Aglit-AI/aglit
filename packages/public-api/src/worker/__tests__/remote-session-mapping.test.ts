import { persistRemoteSessionMapping } from '../remote-access/remote-session-mapping';
import { createInMemoryKV } from './helpers/in-memory-kv';
import type { KVNamespace } from '@cloudflare/workers-types';

afterEach(() => jest.restoreAllMocks());
const ttl = 7 * 24 * 60 * 60;

test('repeated status responses share one mapping write while reading current shared state', async () => {
  const kv = createInMemoryKV();
  const put = jest.spyOn(kv, 'put');
  const get = jest.spyOn(kv, 'get');
  for (let i = 0; i < 50; i++) {
    await persistRemoteSessionMapping(kv as unknown as KVNamespace, 'key', { deviceId: 'a' }, ttl);
  }
  expect(put).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenCalledTimes(50);
});

test('token rotation and another worker changing a device are written immediately', async () => {
  const kv = createInMemoryKV();
  const ns = kv as unknown as KVNamespace;
  await persistRemoteSessionMapping(ns, 'token', { sessionToken: 'one' }, ttl);
  await persistRemoteSessionMapping(ns, 'token', { sessionToken: 'two' }, ttl);
  expect(await kv.get('token', 'json')).toMatchObject({ sessionToken: 'two' });
  await persistRemoteSessionMapping(ns, 'device', { deviceId: 'a' }, ttl);
  await kv.put('device', JSON.stringify({ deviceId: 'b', storedAt: new Date().toISOString() }));
  await persistRemoteSessionMapping(ns, 'device', { deviceId: 'a' }, ttl);
  expect(await kv.get('device', 'json')).toMatchObject({ deviceId: 'a' });
});

test('renews daily and repairs malformed or future timestamps', async () => {
  const kv = createInMemoryKV();
  const ns = kv as unknown as KVNamespace;
  const put = jest.spyOn(kv, 'put');
  const now = Date.now();
  await persistRemoteSessionMapping(ns, 'key', { deviceId: 'a' }, ttl);
  jest.spyOn(Date, 'now').mockReturnValue(now + 24 * 60 * 60_000);
  await persistRemoteSessionMapping(ns, 'key', { deviceId: 'a' }, ttl);
  expect(put).toHaveBeenCalledTimes(2);
  for (const storedAt of ['invalid', new Date(now + 48 * 60 * 60_000).toISOString()]) {
    await kv.put('key', JSON.stringify({ deviceId: 'a', storedAt }));
    put.mockClear();
    await persistRemoteSessionMapping(ns, 'key', { deviceId: 'a' }, ttl);
    expect(put).toHaveBeenCalledTimes(1);
  }
});

test('a failed optimization read still writes the current verified mapping', async () => {
  const kv = createInMemoryKV();
  jest.spyOn(kv, 'get').mockRejectedValueOnce(new Error('read unavailable'));
  await persistRemoteSessionMapping(kv as unknown as KVNamespace, 'key', { deviceId: 'a' }, ttl);
  expect(await kv.get('key', 'json')).toMatchObject({ deviceId: 'a' });
});
