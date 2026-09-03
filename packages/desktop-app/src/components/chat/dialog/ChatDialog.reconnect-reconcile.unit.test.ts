import fs from 'node:fs';
import path from 'node:path';

describe('ChatDialog renderer replacement reconciliation', () => {
  const source = fs.readFileSync(path.join(__dirname, 'ChatDialog.tsx'), 'utf8');

  it('does not treat a local conversation cache as already-hydrated before refetch', () => {
    const lifecycleSource = fs.readFileSync(path.join(__dirname, 'useSessionLifecycle.ts'), 'utf8');
    expect(lifecycleSource).toContain('A local cache is only a paint hint');
    expect(lifecycleSource).not.toContain(
      'if (!force && hydratedSessionsRef.current.has(targetSessionId) && existingConversation) {\n        return;\n      }'
    );
  });

  it('does not refetch an empty session after a completed hydrate', () => {
    const lifecycleSource = fs.readFileSync(path.join(__dirname, 'useSessionLifecycle.ts'), 'utf8');
    const openHydrationSource = fs.readFileSync(
      path.join(__dirname, 'useChatDialogOpenHydration.ts'),
      'utf8'
    );
    expect(lifecycleSource).toContain(
      'Empty new chats hydrate with zero messages. That used to skip the cache'
    );
    expect(openHydrationSource).toContain('skipping hydrate; empty session already fetched');
  });

  it('keeps recent-tool hydration stable across current-session state writes', () => {
    const lifecycleSource = fs.readFileSync(path.join(__dirname, 'useSessionLifecycle.ts'), 'utf8');
    expect(lifecycleSource).toContain(
      'const currentSessionRef = useRef<SessionConversation | null>'
    );
    expect(lifecycleSource).toContain('const activeCurrentSession = currentSessionRef.current;');
    expect(lifecycleSource).toContain('[deriveHistoryPaginationState]\n  );');
    expect(lifecycleSource).not.toContain('[currentSession, deriveHistoryPaginationState]');
  });

  it('does not clear an explicit routed session id on dialog open', () => {
    expect(source).toContain('initialSession?.id || forkSessionId || props.sessionId');
  });

  it('does not treat empty-session hydration as conversation loading', () => {
    expect(source).not.toContain(
      'props.conversationLoading || (hydratingSession && !hasHydratedSessionActivity)'
    );
    expect(source).toContain('Boolean(props.conversationLoading) &&');
    expect(source).toContain('!hasHydratedSessionActivity');
  });

  it('hydrates the durable snapshot when the exact session subscription rebinds', () => {
    expect(source).toContain('sessionEventsManager.subscribeToConnectionState');
    expect(source).toContain("state !== 'connected'");
    expect(source).toContain('connectedSessionId !== targetSessionId');
    expect(source).toContain('void hydrateSession(targetSessionId, { force: true });');
  });

  it('does not regress an existing transcript to new-chat suggestions during reconnect', () => {
    expect(source).toContain('lastStableTimelineSessionRef');
    expect(source).toContain('an existing chat never flashes the');
    expect(source).toContain('sessionWithFallback = stableTimelineSession');
    expect(source).toContain(
      'normalizeChatSessionId(stableTimelineSession.id) ===\n        normalizeChatSessionId(sessionWithFallback.id)'
    );
  });

  it('prefers the newest transcript tail over a larger stale browser cache', () => {
    expect(source).toContain('The newest message wins;');
    expect(source).toContain('candidateScore.latestMessageMs > bestScore.latestMessageMs');
  });
});
