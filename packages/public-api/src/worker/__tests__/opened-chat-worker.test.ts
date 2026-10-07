import { createPublicApiClient } from '../../../../public-api-client/dist';
import { createOpenedChatWorker } from '../opened-chat-worker';
const chat = {
  sessionId: 'chat',
  agentId: 'agent',
  deviceId: 'device',
  title: 'Saved chat',
  minimized: false,
};
const records = new Map<string, unknown>();
const get = jest.fn(async (key: string) => records.get(key) ?? null);
const put = jest.fn(async (key: string, value: string) => {
  records.set(key, JSON.parse(value));
});
const env = { USER_OPENED_CHATS: { get, put } };
const app = createOpenedChatWorker(async (c, next) => {
  const id = c.req.header('test-user');
  if (!id) return c.json({ error: 'Unauthorized' }, 401);
  c.set('authenticatedUser', { id });
  await next();
});
const read = (id = 'person-a', bindings = env) =>
  app.request('/me/opened-chats', { headers: { 'test-user': id } }, bindings);
const write = (body: unknown, id = 'person-a') =>
  app.request(
    '/me/opened-chats',
    { method: 'PUT', headers: { 'test-user': id }, body: JSON.stringify(body) },
    env
  );
beforeEach(() => {
  records.clear();
  get.mockClear();
  put.mockClear();
});
it('denies unauthenticated reads/writes before KV access', async () => {
  expect((await read('')).status).toBe(401);
  expect((await write({ chats: [chat] }, '')).status).toBe(401);
  expect(get).not.toHaveBeenCalled();
  expect(put).not.toHaveBeenCalled();
});
it('isolates layouts by authenticated person and preserves explicit closure', async () => {
  expect((await read()).status).toBe(200);
  expect(await (await read()).json()).toEqual({ chats: null });
  expect((await write({ chats: [chat] })).status).toBe(200);
  expect(await (await read()).json()).toEqual({ chats: [chat] });
  expect(await (await read('person-b')).json()).toEqual({ chats: null });
  await write({ chats: [] });
  expect(await (await read()).json()).toEqual({ chats: [] });
  expect(put).toHaveBeenLastCalledWith('layout:v1:person-a', JSON.stringify({ chats: [] }));
});
it.each([
  { chats: [chat], userId: 'person-b' },
  { chats: [{ ...chat, role: 'admin' }] },
  { chats: [{ ...chat, deviceId: '' }] },
  { chats: [chat, chat] },
  { chats: Array(201).fill(chat) },
])('rejects invalid/unknown input before writes', async body => {
  expect((await write(body)).status).toBe(400);
  expect(put).not.toHaveBeenCalled();
});
it('rejects workspace fields, including null, and reads legacy layouts without emitting them', async () => {
  expect((await write({ chats: [{ ...chat, workspaceId: null }] })).status).toBe(400);
  records.set('layout:v1:person-a', { chats: [{ ...chat, workspaceId: 'team' }] });
  expect(await (await read()).json()).toEqual({ chats: [chat] });
  expect((await read()).headers.get('Cache-Control')).toBe('private, no-store');
});
it('fails explicitly on missing storage instead of acknowledging a lost layout', async () => {
  expect(
    (await app.request('/me/opened-chats', { headers: { 'test-user': 'person-a' } }, {})).status
  ).toBe(503);
});

it('round trips the generated client mutation through the strict worker contract', async () => {
  const requests: Array<{ method: string; body: unknown }> = [];
  const client = createPublicApiClient({
    baseUrl: 'https://console.aglit.ai',
    headers: { 'test-user': 'person-a' },
    fetch: async (url, init) => {
      requests.push({
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return app.request(new Request(String(url).replace('/api/users/', '/'), init), undefined, env);
    },
  });
  expect(await client.invoke('/users/me/opened-chats', {})).toEqual({ chats: null });
  expect(await client.invoke('/users/me/opened-chats', { chats: [chat] })).toEqual({ saved: true });
  expect(await client.invoke('/users/me/opened-chats', {})).toEqual({ chats: [chat] });
  expect(await client.invoke('/users/me/opened-chats', { chats: [] })).toEqual({ saved: true });
  expect(await client.invoke('/users/me/opened-chats', {})).toEqual({ chats: [] });
  expect(requests).toEqual([
    { method: 'GET', body: null },
    { method: 'PUT', body: { chats: [chat] } },
    { method: 'GET', body: null },
    { method: 'PUT', body: { chats: [] } },
    { method: 'GET', body: null },
  ]);
});
