import {
  PersistentDesktopPublisherLifecycle,
  type PersistentDesktopPublisherProcess,
  type PersistentDesktopPublisherRelease,
} from './persistent-desktop-publisher-lifecycle';

const release = (fingerprint: string, appPath = `/apps/${fingerprint}`) => ({
  appPath,
  fingerprint,
});

const makeProcess = (pid: number, events: string[]): PersistentDesktopPublisherProcess => {
  let alive = true;
  return {
    pid,
    isAlive: () => alive,
    updateRelease: next => events.push(`update:${pid}:${next.appPath}`),
    waitUntilReady: async () => {
      events.push(`ready:${pid}`);
    },
    stop: async () => {
      events.push(`stop:${pid}`);
      alive = false;
    },
  };
};

describe('PersistentDesktopPublisherLifecycle', () => {
  it('keeps the publisher process across ordinary UI/API generation promotion', async () => {
    const events: string[] = [];
    const created: PersistentDesktopPublisherRelease[] = [];
    const lifecycle = new PersistentDesktopPublisherLifecycle(next => {
      created.push(next);
      return makeProcess(101, events);
    });

    const original = await lifecycle.reconcile(release('publisher-v1', '/apps/generation-a'));
    const promoted = await lifecycle.reconcile(release('publisher-v1', '/apps/generation-b'));

    expect(promoted).toBe(original);
    expect(created).toHaveLength(1);
    expect(events).toEqual(['ready:101', 'update:101:/apps/generation-b']);
    expect(lifecycle.getStatus()).toEqual({ fingerprint: 'publisher-v1', pid: 101, alive: true });
  });

  it('replaces only when the publisher fingerprint changes and starts replacement first', async () => {
    const events: string[] = [];
    let nextPid = 200;
    const lifecycle = new PersistentDesktopPublisherLifecycle(() =>
      makeProcess(nextPid++, events)
    );

    await lifecycle.reconcile(release('publisher-v1'));
    await lifecycle.reconcile(release('publisher-v2'));

    expect(events).toEqual(['ready:200', 'ready:201', 'stop:200']);
    expect(lifecycle.getStatus()).toEqual({ fingerprint: 'publisher-v2', pid: 201, alive: true });
  });

  it('publishes the replacement with current orchestration before stopping the old process', async () => {
    const events: string[] = [];
    let nextPid = 500;
    const lifecycle = new PersistentDesktopPublisherLifecycle(() => {
      const process = makeProcess(nextPid++, events);
      process.orchestrate = async request => events.push(`orchestrate:${process.pid}:${request.sessionId}`);
      return process;
    });
    const request = {
      agentId: 'agent-1',
      deviceId: 'device-1',
      streamId: 'display-1',
      streamType: 'desktop' as const,
      sessionId: 'chat-1',
      workspaceId: 'workspace-1',
    };

    await lifecycle.reconcile(release('publisher-v1'));
    await lifecycle.orchestrate(request);
    await lifecycle.reconcile(release('publisher-v2'));

    expect(events).toEqual([
      'ready:500',
      'orchestrate:500:chat-1',
      'orchestrate:501:chat-1',
      'ready:501',
      'stop:500',
    ]);
  });

  it('preserves the current publisher when a replacement fails readiness', async () => {
    const events: string[] = [];
    const current = makeProcess(300, events);
    const failed = makeProcess(301, events);
    failed.waitUntilReady = async () => {
      events.push('ready-failed:301');
      throw new Error('publisher startup failed');
    };
    let attempt = 0;
    const lifecycle = new PersistentDesktopPublisherLifecycle(() =>
      attempt++ === 0 ? current : failed
    );

    await lifecycle.reconcile(release('publisher-v1'));
    await expect(lifecycle.reconcile(release('publisher-v2'))).rejects.toThrow(
      'publisher startup failed'
    );

    expect(events).toEqual(['ready:300', 'ready-failed:301', 'stop:301']);
    expect(lifecycle.getStatus()).toEqual({ fingerprint: 'publisher-v1', pid: 300, alive: true });
  });

  it('restarts a dead publisher even when the release fingerprint is unchanged', async () => {
    const events: string[] = [];
    const first = makeProcess(400, events);
    const replacement = makeProcess(401, events);
    let attempt = 0;
    const lifecycle = new PersistentDesktopPublisherLifecycle(() =>
      attempt++ === 0 ? first : replacement
    );

    await lifecycle.reconcile(release('publisher-v1'));
    await first.stop();
    await lifecycle.reconcile(release('publisher-v1', '/apps/generation-b'));

    expect(events).toEqual(['ready:400', 'stop:400', 'ready:401', 'stop:400']);
    expect(lifecycle.getStatus()).toEqual({ fingerprint: 'publisher-v1', pid: 401, alive: true });
  });
});
