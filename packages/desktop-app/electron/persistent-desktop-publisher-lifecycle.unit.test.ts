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
    updateRelease: next => {
      events.push(`update:${pid}:${next.appPath}`);
    },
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
  it('reuses one canonical primary display across direct supervisor alias requests and promotion', async () => {
    const events: string[] = [];
    const process = makeProcess(100, events);
    process.orchestrate = jest.fn(async () => undefined);
    const lifecycle = new PersistentDesktopPublisherLifecycle(() => process);
    const request = {
      agentId: 'agent-1',
      deviceId: 'device-1',
      streamId: 'desktop',
      streamType: 'desktop' as const,
      sessionId: 'chat-1',
      workspaceId: 'workspace-1',
    };
    await lifecycle.reconcile(release('v1'));
    await lifecycle.orchestrate(request);
    await lifecycle.orchestrate({ ...request, streamId: 'display-1', sessionId: 'chat-2' });
    expect(process.orchestrate).toHaveBeenNthCalledWith(1, {
      ...request,
      streamId: 'display-1',
      displayId: 1,
    });
    expect(process.orchestrate).toHaveBeenNthCalledWith(2, {
      ...request,
      streamId: 'display-1',
      sessionId: 'chat-2',
    });
    await lifecycle.reconcile(release('v1', '/apps/promoted'));
    expect(events).not.toContain('stop:100');
    expect(lifecycle.getStatus()).toMatchObject({ pid: 100, alive: true });
  });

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
    const lifecycle = new PersistentDesktopPublisherLifecycle(() => makeProcess(nextPid++, events));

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
      process.orchestrate = async request => {
        events.push(`orchestrate:${process.pid}:${request.sessionId}`);
      };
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
      'ready:500',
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

  it('bounds publisher readiness so a hung bootstrap cannot block later orchestration forever', async () => {
    const events: string[] = [];
    const current = makeProcess(350, events);
    const hung = makeProcess(351, events);
    hung.waitUntilReady = () => new Promise<void>(() => undefined);
    let attempt = 0;
    const lifecycle = new PersistentDesktopPublisherLifecycle(
      () => (attempt++ === 0 ? current : hung),
      5
    );

    await lifecycle.reconcile(release('publisher-v1'));
    await expect(lifecycle.reconcile(release('publisher-v2'))).rejects.toThrow(
      'Persistent desktop publisher readiness timed out after 5ms'
    );

    expect(events).toEqual(['ready:350', 'stop:351']);
    expect(lifecycle.getStatus()).toEqual({ fingerprint: 'publisher-v1', pid: 350, alive: true });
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

  it('force-restarts a publisher even when its renderer is wedged before ready', async () => {
    const events: string[] = [];
    const wedged = makeProcess(450, events);
    wedged.isReady = () => false;
    wedged.orchestrate = async request => {
      events.push(`orchestrate:450:${request.sessionId}`);
    };
    const replacement = makeProcess(451, events);
    replacement.orchestrate = async request => {
      events.push(`orchestrate:451:${request.sessionId}`);
    };
    let attempt = 0;
    const lifecycle = new PersistentDesktopPublisherLifecycle(() =>
      attempt++ === 0 ? wedged : replacement
    );

    await lifecycle.reconcile(release('publisher-v1'));
    await lifecycle.orchestrate({
      agentId: 'agent-1',
      deviceId: 'device-1',
      streamId: 'display-1',
      streamType: 'desktop',
      sessionId: 'chat-1',
      workspaceId: 'workspace-1',
      forceRestart: true,
    });

    expect(events).toEqual(['ready:450', 'orchestrate:451:chat-1', 'ready:451', 'stop:450']);
    expect(lifecycle.getStatus()).toEqual({ fingerprint: 'publisher-v1', pid: 451, alive: true });
  });

  it('replaces a publisher that fails while answering an orchestration request', async () => {
    const events: string[] = [];
    const failed = makeProcess(600, events);
    failed.orchestrate = async request => {
      events.push(`orchestrate:600:${request.streamId}`);
    };
    failed.waitUntilReady = async () => {
      if (events.includes('orchestrate:600:display-1')) throw new Error('capture denied');
      events.push('ready:600');
    };
    const replacement = makeProcess(601, events);
    replacement.orchestrate = async request => {
      events.push(`orchestrate:601:${request.streamId}`);
    };
    let attempt = 0;
    const lifecycle = new PersistentDesktopPublisherLifecycle(() =>
      attempt++ === 0 ? failed : replacement
    );

    await lifecycle.reconcile(release('publisher-v1'));
    await lifecycle.orchestrate({
      agentId: 'agent-1',
      deviceId: 'device-1',
      streamId: 'display-1',
      streamType: 'desktop',
      sessionId: 'chat-1',
      workspaceId: 'workspace-1',
    });

    expect(events).toEqual([
      'ready:600',
      'orchestrate:600:display-1',
      'orchestrate:601:display-1',
      'ready:601',
      'stop:600',
    ]);
    expect(lifecycle.getStatus()).toEqual({ fingerprint: 'publisher-v1', pid: 601, alive: true });
  });

  it('replaces a publisher renderer that exhausts its PeerConnection capacity', async () => {
    const events: string[] = [];
    const exhausted = makeProcess(625, events);
    exhausted.orchestrate = async request => {
      events.push(`orchestrate:625:${request.viewerSessionId ?? 'publisher'}`);
    };
    exhausted.waitUntilReady = async request => {
      if (request?.viewerSessionId) {
        throw new Error(
          "Failed to construct 'RTCPeerConnection': Cannot create so many PeerConnections"
        );
      }
      events.push('ready:625');
    };
    const replacement = makeProcess(626, events);
    replacement.orchestrate = async request => {
      events.push(`orchestrate:626:${request.viewerSessionId ?? 'publisher'}`);
    };
    let attempt = 0;
    const lifecycle = new PersistentDesktopPublisherLifecycle(() =>
      attempt++ === 0 ? exhausted : replacement
    );
    const request = {
      agentId: 'agent-1',
      deviceId: 'device-1',
      streamId: 'display-1',
      streamType: 'desktop' as const,
      sessionId: 'chat-1',
      workspaceId: 'workspace-1',
      viewerSessionId: 'viewer-1',
    };

    await lifecycle.reconcile(release('publisher-v1'));
    await lifecycle.orchestrate(request);

    expect(events).toEqual([
      'ready:625',
      'orchestrate:625:viewer-1',
      'orchestrate:626:viewer-1',
      'ready:626',
      'stop:625',
    ]);
    expect(lifecycle.getStatus()).toEqual({ fingerprint: 'publisher-v1', pid: 626, alive: true });
  });

  it('replaces a renderer when a superseded viewer left process-wide capacity exhausted', async () => {
    const events: string[] = [];
    const exhausted = makeProcess(630, events);
    exhausted.isPeerConnectionCapacityExhausted = () => true;
    exhausted.orchestrate = async request => {
      events.push(`orchestrate:630:${request.viewerSessionId}`);
    };
    const replacement = makeProcess(631, events);
    replacement.orchestrate = async request => {
      events.push(`orchestrate:631:${request.viewerSessionId}`);
    };
    let attempt = 0;
    const lifecycle = new PersistentDesktopPublisherLifecycle(() =>
      attempt++ === 0 ? exhausted : replacement
    );

    await lifecycle.reconcile(release('publisher-v1'));
    await lifecycle.orchestrate({
      agentId: 'agent-1',
      deviceId: 'device-1',
      streamId: 'display-1',
      streamType: 'desktop',
      sessionId: 'chat-1',
      workspaceId: 'workspace-1',
      viewerSessionId: 'viewer-current',
    });

    expect(events).toEqual([
      'ready:630',
      'orchestrate:631:viewer-current',
      'ready:631',
      'stop:630',
    ]);
    expect(lifecycle.getStatus()).toEqual({ fingerprint: 'publisher-v1', pid: 631, alive: true });
  });

  it('supersedes a hung viewer orchestration with the newest control session', async () => {
    const events: string[] = [];
    const process = makeProcess(650, events);
    let viewerSessionId: string | undefined;
    process.orchestrate = async request => {
      viewerSessionId = request.viewerSessionId;
      events.push(`orchestrate:650:${viewerSessionId}`);
    };
    process.waitUntilReady = () =>
      viewerSessionId === 'viewer-1' ? new Promise<void>(() => undefined) : Promise.resolve();
    const lifecycle = new PersistentDesktopPublisherLifecycle(() => process, 1_000);
    const request = {
      agentId: 'agent-1',
      deviceId: 'device-1',
      streamId: 'display-1',
      streamType: 'desktop' as const,
      sessionId: 'chat-1',
      workspaceId: 'workspace-1',
    };

    await lifecycle.reconcile(release('publisher-v1'));
    const stale = lifecycle.orchestrate({ ...request, viewerSessionId: 'viewer-1' });
    while (!events.includes('orchestrate:650:viewer-1')) await Promise.resolve();
    const current = lifecycle.orchestrate({ ...request, viewerSessionId: 'viewer-2' });

    await Promise.all([stale, current]);
    expect(events).toEqual(['orchestrate:650:viewer-1', 'orchestrate:650:viewer-2']);
  });

  it('awaits exact viewers from different chat scopes concurrently', async () => {
    const events: string[] = [];
    const process = makeProcess(675, events);
    const ready = new Map<string, () => void>();
    process.orchestrate = async request => {
      events.push(`orchestrate:675:${request.sessionId}:${request.viewerSessionId}`);
    };
    process.waitUntilReady = request => {
      if (!request) return Promise.resolve();
      return new Promise<void>(resolve => {
        ready.set(request.viewerSessionId!, resolve);
      });
    };
    const lifecycle = new PersistentDesktopPublisherLifecycle(() => process, 1_000);
    await lifecycle.reconcile(release('publisher-v1'));
    const request = {
      agentId: 'agent-1',
      deviceId: 'device-1',
      streamId: 'display-1',
      streamType: 'desktop' as const,
      workspaceId: 'workspace-1',
    };

    const first = lifecycle.orchestrate({
      ...request,
      sessionId: 'chat-1',
      viewerSessionId: 'viewer-1',
    });
    const second = lifecycle.orchestrate({
      ...request,
      sessionId: 'chat-2',
      viewerSessionId: 'viewer-2',
    });
    while (ready.size < 2) await Promise.resolve();

    ready.get('viewer-2')!();
    await second;
    expect(events).toEqual(['orchestrate:675:chat-1:viewer-1', 'orchestrate:675:chat-2:viewer-2']);
    ready.get('viewer-1')!();
    await first;
  });

  it('suspends capture and restores the same release after a failed promotion', async () => {
    const events: string[] = [];
    let nextPid = 700;
    const lifecycle = new PersistentDesktopPublisherLifecycle(() => makeProcess(nextPid++, events));

    await lifecycle.reconcile(release('publisher-v1', '/apps/generation-a'));
    await lifecycle.suspend();

    expect(lifecycle.getStatus()).toBeNull();

    await lifecycle.resume();

    expect(events).toEqual(['ready:700', 'stop:700', 'ready:701']);
    expect(lifecycle.getStatus()).toEqual({ fingerprint: 'publisher-v1', pid: 701, alive: true });
  });

  it('starts only the promoted release when reconcile follows suspension', async () => {
    const events: string[] = [];
    let nextPid = 800;
    const lifecycle = new PersistentDesktopPublisherLifecycle(() => makeProcess(nextPid++, events));

    await lifecycle.reconcile(release('publisher-v1', '/apps/generation-a'));
    await lifecycle.suspend();
    await lifecycle.reconcile(release('publisher-v2', '/apps/generation-b'));
    await lifecycle.resume();

    expect(events).toEqual(['ready:800', 'stop:800', 'ready:801']);
    expect(lifecycle.getStatus()).toEqual({ fingerprint: 'publisher-v2', pid: 801, alive: true });
  });
});
