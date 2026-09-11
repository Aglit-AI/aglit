import { ParticipantViewedUpdates, ViewedUpdateConflict } from './participant-viewed-updates';

const scope = {
  deviceId: 'device-a',
  workspaceId: 'workspace-a',
  agentId: 'agent-a',
  sessionId: 'session-a',
};
const update = { id: 'reply-1', occurredAt: '2026-09-10T12:00:00.000Z' };
const makeStorage = (rows = new Map<string, unknown>()) => ({
  rows,
  get: async <T>(database: string, key: string) =>
    (rows.get(database + '/' + key) ?? null) as T | null,
  put: jest.fn(async <T>(database: string, key: string, value: T) => {
    rows.set(database + '/' + key, value);
  }),
  list: async (database: string, prefix = '') =>
    [...rows.keys()]
      .filter(key => key.startsWith(database + '/' + prefix))
      .map(key => key.slice(database.length + 1)),
});

describe('participant viewed updates', () => {
  it('never acknowledges reads, bootstrap, or replay', async () => {
    const storage = makeStorage();
    const service = new ParticipantViewedUpdates(storage);
    await service.recordUpdate(scope, update);
    storage.put.mockClear();
    expect(await service.read(scope, 'a@example.com')).toMatchObject({
      viewed: false,
      canClose: false,
    });
    expect(await service.read(scope, 'a@example.com')).toMatchObject({ viewed: false });
    expect(storage.put).not.toHaveBeenCalled();
    await service.recordUpdate(scope, update);
    expect(await service.read(scope, 'a@example.com')).toMatchObject({ viewed: false });
  });

  it('requires explicit viewing before close and isolates participants', async () => {
    const service = new ParticipantViewedUpdates(makeStorage());
    const revision = await service.recordUpdate(scope, update);
    await expect(
      service.interact(scope, 'a@example.com', 'close', revision)
    ).rejects.toBeInstanceOf(ViewedUpdateConflict);
    await service.interact(scope, 'a@example.com', 'view', revision);
    expect(await service.interact(scope, 'a@example.com', 'close', revision)).toMatchObject({
      viewed: true,
      closed: true,
    });
    expect(await service.read(scope, 'b@example.com')).toMatchObject({
      viewed: false,
      closed: false,
    });
    await expect(
      service.interact(scope, 'b@example.com', 'close', revision)
    ).rejects.toBeInstanceOf(ViewedUpdateConflict);
  });

  it('reopens a closed revision only on explicit view', async () => {
    const service = new ParticipantViewedUpdates(makeStorage());
    const revision = await service.recordUpdate(scope, update);
    await service.interact(scope, 'a@example.com', 'view', revision);
    await service.interact(scope, 'a@example.com', 'close', revision);
    expect(await service.read(scope, 'a@example.com')).toMatchObject({ closed: true });
    expect(await service.interact(scope, 'a@example.com', 'view', revision)).toMatchObject({
      viewed: true,
      closed: false,
    });
  });

  it('retains receipts through storage reloading without sharing them', async () => {
    const storage = makeStorage();
    const first = new ParticipantViewedUpdates(storage);
    const revision = await first.recordUpdate(scope, update);
    await first.interact(scope, 'a@example.com', 'view', revision);
    await first.interact(scope, 'a@example.com', 'close', revision);
    const restored = new ParticipantViewedUpdates(
      makeStorage(new Map(JSON.parse(JSON.stringify([...storage.rows]))))
    );
    expect(await restored.read(scope, 'A@EXAMPLE.COM')).toMatchObject({
      viewed: true,
      closed: true,
    });
    expect(await restored.read(scope, 'b@example.com')).toMatchObject({
      viewed: false,
      closed: false,
    });
  });

  it('makes a later completion unread and rejects stale close or view', async () => {
    const service = new ParticipantViewedUpdates(makeStorage());
    const old = await service.recordUpdate(scope, update);
    await service.interact(scope, 'a@example.com', 'view', old);
    await service.interact(scope, 'a@example.com', 'close', old);
    await service.recordUpdate(scope, { id: 'completion', occurredAt: '2026-09-10T12:01:00.000Z' });
    expect(await service.read(scope, 'a@example.com')).toMatchObject({
      viewed: false,
      closed: false,
    });
    for (const action of ['view', 'close'] as const) {
      await expect(service.interact(scope, 'a@example.com', action, old)).rejects.toBeInstanceOf(
        ViewedUpdateConflict
      );
    }
  });

  it.each(['deviceId', 'workspaceId', 'agentId', 'sessionId'] as const)(
    'isolates %s receipts',
    async key => {
      const service = new ParticipantViewedUpdates(makeStorage());
      const revision = await service.recordUpdate(scope, update);
      await service.interact(scope, 'a@example.com', 'view', revision);
      const other = { ...scope, [key]: 'another' };
      await service.recordUpdate(other, update);
      expect(await service.read(other, 'a@example.com')).toMatchObject({ viewed: false });
    }
  );

  it('rejects absent participant and incomplete scope', async () => {
    const service = new ParticipantViewedUpdates(makeStorage());
    await expect(service.read(scope, '')).rejects.toThrow('Authenticated participant');
    await expect(service.read({ ...scope, workspaceId: '' }, 'a@example.com')).rejects.toThrow(
      'Explicit chat scope'
    );
  });

  it('does not acknowledge a new revision arriving during receipt persistence', async () => {
    const storage = makeStorage();
    const service = new ParticipantViewedUpdates(storage);
    const revision = await service.recordUpdate(scope, update);
    const put = storage.put.getMockImplementation()!;
    storage.put.mockImplementationOnce(async (database, key, value) => {
      await put(database, key, value);
      await service.recordUpdate(scope, {
        id: 'new-reply',
        occurredAt: '2026-09-10T12:02:00.000Z',
      });
    });
    expect(await service.interact(scope, 'a@example.com', 'view', revision)).toMatchObject({
      viewed: false,
      canClose: false,
    });
  });
});
