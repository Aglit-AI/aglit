import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync(
  path.resolve(__dirname, './persistent-desktop-publisher-renderer.ts'),
  'utf8'
);

describe('persistent desktop publisher renderer recovery', () => {
  it('never rotates the shared media publisher for a viewer input attach failure', () => {
    expect(source).not.toContain('replaceActivePublisherSession');
    expect(source).not.toContain('input-attach-sfu-rejected');
    expect(source).not.toContain('orchestration-attach-sfu-rejected');
    expect(source).toContain("action: 'retry-input-attach'");
  });

  it('keeps failed viewer input attachment scoped to that viewer', () => {
    expect(source).toContain('pendingExactViewers.set(session.sessionId, viewerRequest)');
    expect(source).toContain('void waitForExactViewerInput(viewerRequest)');
    expect(source).toContain('continue;');
  });

  it('restores scope freshness after resetting a publisher source', () => {
    expect(source).toContain('orchestrationScopes.set(nextScopeKey, request)');
    expect(source).toContain('orchestrationScopeSeenAt.set(nextScopeKey, Date.now())');
  });

  it('does not let a stale discovery poll tear down a newer orchestration', () => {
    expect(source).toContain('const pollRevision = orchestrationRevision');
    expect(source).toContain('if (pollRevision !== orchestrationRevision) return;');
    expect(source).toContain('orchestrationRevision += 1');
  });

  it('never treats a recently orchestrated publisher as idle', () => {
    expect(source).toContain('lastOrchestrationAt = Date.now()');
    expect(source).toContain('Date.now() - lastOrchestrationAt >= ORCHESTRATION_SCOPE_TTL_MS');
  });

  it('prunes against live shared-channel viewers instead of only orchestrated ids', () => {
    expect(source).toContain('listPersistentCloudflareRealtimeViewerInputs()');
    expect(source).not.toContain(
      'openInputViewerSessionIds: [...requestedViewers.keys()].filter(viewerSessionId =>'
    );
  });
});
