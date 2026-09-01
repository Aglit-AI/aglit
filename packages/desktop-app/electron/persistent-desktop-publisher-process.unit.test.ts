import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  canReusePersistentDesktopPublisher,
  isSamePersistentDesktopPublisherOrchestration,
  isPersistentDesktopPublisherPeerCapacityFailure,
  isPersistentDesktopPublisherReadyStatus,
  resolvePersistentDesktopPublisherArtifact,
} from './persistent-desktop-publisher-process';

describe('persistent desktop publisher process readiness', () => {
  it('recognizes process-wide PeerConnection capacity exhaustion', () => {
    expect(
      isPersistentDesktopPublisherPeerCapacityFailure({
        state: 'failed',
        message: "Failed to construct 'RTCPeerConnection': Cannot create so many PeerConnections",
      })
    ).toBe(true);
    expect(
      isPersistentDesktopPublisherPeerCapacityFailure({ state: 'failed', message: 'viewer gone' })
    ).toBe(false);
  });

  it('does not treat an intermediate connected/ready state without a publisher session as published', () => {
    expect(isPersistentDesktopPublisherReadyStatus({ state: 'publishing' })).toBe(false);
    expect(isPersistentDesktopPublisherReadyStatus({ state: 'reconnecting' })).toBe(false);
    expect(isPersistentDesktopPublisherReadyStatus({ state: 'ready' })).toBe(false);
    expect(
      isPersistentDesktopPublisherReadyStatus({ state: 'ready', publisherSessionId: '   ' })
    ).toBe(false);
  });

  it('accepts only the final track-published status', () => {
    expect(
      isPersistentDesktopPublisherReadyStatus({
        state: 'ready',
        publisherSessionId: 'publisher-session-1',
      })
    ).toBe(true);
  });

  it('keeps readiness when only viewer orchestration scope changes', () => {
    const current = {
      agentId: 'agent-1',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      sessionId: 'chat-1',
      streamId: 'display-1',
      streamType: 'desktop' as const,
      displayId: 1,
    };

    expect(
      canReusePersistentDesktopPublisher(current, {
        ...current,
        sessionId: 'chat-2',
        agentId: 'agent-2',
        workspaceId: 'workspace-2',
      })
    ).toBe(true);
    expect(
      canReusePersistentDesktopPublisher(current, {
        ...current,
        displayId: 2,
      })
    ).toBe(false);
    expect(
      canReusePersistentDesktopPublisher(
        { ...current, publicApiBaseUrl: 'http://127.0.0.1:8787' },
        current
      )
    ).toBe(false);
  });

  it('deduplicates only identical orchestration requests', () => {
    const request = {
      agentId: 'agent-1',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      sessionId: 'chat-1',
      streamId: 'display-1',
      streamType: 'desktop' as const,
      displayId: 1,
      viewerSessionId: 'viewer-1',
    };

    expect(isSamePersistentDesktopPublisherOrchestration(request, { ...request })).toBe(true);
    expect(
      isSamePersistentDesktopPublisherOrchestration(request, {
        ...request,
        viewerSessionId: 'viewer-2',
      })
    ).toBe(false);
  });

  it('prefers the runtime delta publisher over the stale app archive', () => {
    const appPath = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-publisher-')),
      'Aglit AI.app'
    );
    const relativeArtifact = path.join(
      'dist-electron',
      'desktop-app',
      'electron',
      'persistent-desktop-publisher.html'
    );
    const archivedArtifact = path.join(
      appPath,
      'Contents',
      'Resources',
      'app.asar',
      relativeArtifact
    );
    const runtimeDeltaArtifact = path.join(
      appPath,
      'Contents',
      'Resources',
      'app.asar.unpacked',
      relativeArtifact
    );
    fs.mkdirSync(path.dirname(archivedArtifact), { recursive: true });
    fs.mkdirSync(path.dirname(runtimeDeltaArtifact), { recursive: true });
    fs.writeFileSync(archivedArtifact, 'stale archive');
    fs.writeFileSync(runtimeDeltaArtifact, 'current runtime delta');

    try {
      expect(
        resolvePersistentDesktopPublisherArtifact(
          { appPath, fingerprint: 'fingerprint-1' },
          'persistent-desktop-publisher.html'
        )
      ).toBe(runtimeDeltaArtifact);
    } finally {
      fs.rmSync(path.dirname(appPath), { recursive: true, force: true });
    }
  });

  it('resolves Windows packaged publisher assets from app.asar.unpacked', () => {
    const resourcesRoot = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-publisher-win-')),
      'resources'
    );
    const relativeArtifact = path.join(
      'dist-electron',
      'desktop-app',
      'electron',
      'persistent-desktop-publisher.html'
    );
    const archivedArtifact = path.join(resourcesRoot, 'app.asar', relativeArtifact);
    const runtimeDeltaArtifact = path.join(resourcesRoot, 'app.asar.unpacked', relativeArtifact);
    const packagedMainPath = path.join(
      resourcesRoot,
      'app.asar',
      'dist-electron',
      'desktop-app',
      'electron',
      'main.js'
    );
    fs.mkdirSync(path.dirname(archivedArtifact), { recursive: true });
    fs.mkdirSync(path.dirname(runtimeDeltaArtifact), { recursive: true });
    fs.writeFileSync(archivedArtifact, 'stale archive');
    fs.writeFileSync(runtimeDeltaArtifact, 'current runtime delta');
    fs.writeFileSync(packagedMainPath, 'main');

    try {
      expect(
        resolvePersistentDesktopPublisherArtifact(
          { appPath: packagedMainPath, fingerprint: 'fingerprint-win' },
          'persistent-desktop-publisher.html'
        )
      ).toBe(runtimeDeltaArtifact);
    } finally {
      fs.rmSync(path.dirname(resourcesRoot), { recursive: true, force: true });
    }
  });

  it('keeps the preload in the signed app archive', () => {
    const appPath = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-publisher-')),
      'Aglit AI.app'
    );
    const relativeArtifact = path.join(
      'dist-electron',
      'desktop-app',
      'electron',
      'persistent-desktop-publisher-preload.js'
    );
    const archivedArtifact = path.join(
      appPath,
      'Contents',
      'Resources',
      'app.asar',
      relativeArtifact
    );
    const runtimeDeltaArtifact = path.join(
      appPath,
      'Contents',
      'Resources',
      'app.asar.unpacked',
      relativeArtifact
    );
    fs.mkdirSync(path.dirname(archivedArtifact), { recursive: true });
    fs.mkdirSync(path.dirname(runtimeDeltaArtifact), { recursive: true });
    fs.writeFileSync(archivedArtifact, 'signed preload');
    fs.writeFileSync(runtimeDeltaArtifact, 'runtime delta preload');

    try {
      expect(
        resolvePersistentDesktopPublisherArtifact(
          { appPath, fingerprint: 'fingerprint-1' },
          'persistent-desktop-publisher-preload.js'
        )
      ).toBe(archivedArtifact);
    } finally {
      fs.rmSync(path.dirname(appPath), { recursive: true, force: true });
    }
  });
});
