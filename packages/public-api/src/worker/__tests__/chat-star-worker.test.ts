import { createChatStarWorker } from '../chat-star-worker';
import { UserChatStarState } from '../chat-star-state';

describe('authenticated chat star choices', () => {
  const choice = {
    deviceId: 'device-a',
    agentId: 'agent-a',
    sessionId: 'chat-a',
    starred: true,
  };
  const records = new Map<string, Map<string, unknown>>();
  const put = jest.fn();
  const namespace = {
    idFromName: (name: string) => name,
    get: (name: string) => ({
      fetch: async (url: string, init: RequestInit) => {
        let choices = records.get(name);
        if (!choices) records.set(name, (choices = new Map()));
        const state = new UserChatStarState({
          storage: {
            put: async (key: string, value: unknown) => {
              put(key, value);
              choices!.set(key, value);
            },
            list: async ({
              prefix,
              startAfter,
              limit,
            }: {
              prefix: string;
              startAfter?: string;
              limit: number;
            }) =>
              new Map(
                [...choices!]
                  .filter(([key]) => key.startsWith(prefix) && (!startAfter || key > startAfter))
                  .sort(([a], [b]) => a.localeCompare(b))
                  .slice(0, limit)
              ),
          },
        } as unknown as ConstructorParameters<typeof UserChatStarState>[0]);
        return state.fetch(new Request(url, init));
      },
    }),
  };
  const authorizeScope = jest.fn(
    async (_c, ref) => ref.deviceId === 'device-a'
  );
  const env = {
    USER_CHAT_STARS: namespace,
    USER_REGISTRY: {
      put,
      get: async () => null,
      list: async () => ({
        keys: [],
        list_complete: true,
      }),
    },
  };
  const app = createChatStarWorker({
    requireAuth: async (c, next) => {
      const user = c.req.header('test-user');
      if (!user) return c.json({ error: 'Unauthorized' }, 401);
      c.set('authenticatedUser', { id: user });
      await next();
    },
    authorizeScope,
  });
  const save = (user: string, body: unknown) =>
    app.request(
      '/me/chat-stars',
      {
        method: 'PUT',
        headers: { 'test-user': user, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
      env
    );
  const load = (user: string) =>
    app.request('/me/chat-stars', { headers: { 'test-user': user } }, env);
  beforeEach(() => {
    records.clear();
    put.mockClear();
    authorizeScope.mockClear();
  });

  it('requires authentication before reading or writing', async () => {
    expect((await app.request('/me/chat-stars', {}, env)).status).toBe(401);
    expect((await save('', choice)).status).toBe(401);
    expect(put).not.toHaveBeenCalled();
  });
  it('rejects unknown and malformed input before authorization or writes', async () => {
    for (const body of [
      { ...choice, role: 'admin' },
      { ...choice, starred: 'true' },
      { ...choice, sessionId: '../other' },
      { ...choice, agentId: '' },
    ]) {
      expect((await save('user-a', body)).status).toBe(400);
    }
    expect(authorizeScope).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });
  it('rejects a workspace selector and denies another device without a write', async () => {
    expect((await save('user-a', { ...choice, workspaceId: 'workspace-b' })).status).toBe(400);
    expect((await save('user-a', { ...choice, deviceId: 'device-b' })).status).toBe(403);
    expect(put).not.toHaveBeenCalled();
  });
  it('reads legacy stars without workspace fields and prefers a new explicit choice', async () => {
    records.set('chat-stars:v1:user-a', new Map([
      ['choice:workspace-a:device-a:agent-a:chat-a', { ...choice, workspaceId: 'workspace-a' }],
    ]));
    expect(await (await load('user-a')).json()).toEqual({ choices: [choice] });
    await save('user-a', { ...choice, starred: false });
    expect(await (await load('user-a')).json()).toEqual({ choices: [{ ...choice, starred: false }] });
  });
  it('persists explicit unstar separately per user and preserves other choices', async () => {
    await save('user-a', choice);
    await save('user-a', { ...choice, sessionId: 'chat-b' });
    await save('user-b', choice);
    await save('user-a', { ...choice, starred: false });
    expect(await (await load('user-a')).json()).toEqual({
      choices: [
        { ...choice, starred: false },
        { ...choice, sessionId: 'chat-b' },
      ],
    });
    expect(await (await load('user-b')).json()).toEqual({ choices: [choice] });
    expect((await load('user-a')).headers.get('cache-control')).toBe('private, no-store');
  });
  it('filters a saved choice when its scope is revoked', async () => {
    await save('user-a', choice);
    authorizeScope.mockResolvedValueOnce(false);
    expect(await (await load('user-a')).json()).toEqual({ choices: [] });
  });
  it('reads acknowledged unstar through a second worker client despite stale KV', async () => {
    await save('user-a', choice);
    await save('user-a', { ...choice, starred: false });
    const otherEnv = { ...env, USER_REGISTRY: { ...env.USER_REGISTRY, get: async () => choice } };
    const response = await app.request(
      '/me/chat-stars',
      { headers: { 'test-user': 'user-a' } },
      otherEnv
    );
    expect(await response.json()).toEqual({ choices: [{ ...choice, starred: false }] });
  });
  it('fails closed when consistent storage is unavailable without using KV', async () => {
    const unavailable = { ...env, USER_CHAT_STARS: undefined };
    expect(
      (await app.request('/me/chat-stars', { headers: { 'test-user': 'user-a' } }, unavailable))
        .status
    ).toBe(503);
    expect(
      (
        await app.request(
          '/me/chat-stars',
          {
            method: 'PUT',
            headers: { 'test-user': 'user-a', 'content-type': 'application/json' },
            body: JSON.stringify(choice),
          },
          unavailable
        )
      ).status
    ).toBe(503);
    expect(put).not.toHaveBeenCalled();
  });
});
