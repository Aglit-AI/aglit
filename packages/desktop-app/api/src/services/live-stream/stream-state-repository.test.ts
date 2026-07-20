/// <reference types="jest" />
import 'reflect-metadata';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { APP_SCHEME } from '../../config/app-scheme';
import { StreamStateRepository } from './stream-state-repository';

const createStorageManager = (root: string) => ({
  getFullFilePath: (segments: string[], options?: { ensureDirectory?: boolean }) => {
    const fullPath = path.join(root, ...segments);
    if (options?.ensureDirectory) {
      fs.mkdirSync(fullPath, { recursive: true });
    }
    return fullPath;
  },
});

const stopRepositoryFlushTimer = (repository: StreamStateRepository): void => {
  const flushTimer = (repository as any).flushTimer as NodeJS.Timeout | null;
  if (flushTimer) {
    clearInterval(flushTimer);
  }
};

describe('StreamStateRepository browser frame hydration', () => {
  it('refreshes shared persisted state after another process updates the session file', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-stream-refresh-'));
    const repository = new StreamStateRepository(createStorageManager(tempRoot) as any);
    const stateDir = path.join(tempRoot, 'sessions', 'session-refresh', 'live-streams');
    const statePath = path.join(stateDir, 'state.json');
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify({ stream: { marker: 'initial' } }));

    expect(repository.loadState('agent-refresh', 'session-refresh').stream.marker).toBe('initial');
    fs.writeFileSync(statePath, JSON.stringify({ stream: { marker: 'updated' } }));
    expect(repository.loadState('agent-refresh', 'session-refresh').stream.marker).toBe('initial');
    expect(repository.loadFreshState('agent-refresh', 'session-refresh').stream.marker).toBe(
      'updated'
    );

    stopRepositoryFlushTimer(repository);
  });

  it('hydrates disk frames once and serves subsequent reads from memory', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-stream-cache-'));
    const storageManager = createStorageManager(tempRoot);
    const repository = new StreamStateRepository(storageManager as any);
    const stateDir = path.join(tempRoot, 'sessions', 'session-cache', 'live-streams');
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(
      path.join(stateDir, 'state.json'),
      JSON.stringify({
        stream: {
          streamId: 'stream',
          appId: 'com.google.Chrome',
          appName: 'Chrome',
          windowId: '1',
          tabId: 'stream',
          windowName: 'Window',
          frames: [],
        },
      })
    );
    const framesDir = path.join(
      tempRoot,
      'sessions',
      'session-cache',
      'browsers',
      'stream',
      'live-stream',
      'browser',
      'stream'
    );
    fs.mkdirSync(framesDir, { recursive: true });
    fs.writeFileSync(path.join(framesDir, 'frame-1.png'), '');

    const first = repository.loadStateWithFrames('agent-cache', 'session-cache');
    fs.writeFileSync(path.join(framesDir, 'frame-2.png'), '');
    const second = repository.loadStateWithFrames('agent-cache', 'session-cache');

    expect(first.stream.frames).toHaveLength(1);
    expect(second.stream.frames).toHaveLength(1);
    expect(second.stream.frames[0].path).toContain('frame-1.png');
    stopRepositoryFlushTimer(repository);
  });

  it('hydrates frames for extension streams keyed by tab id', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-stream-'));
    const storageManager = createStorageManager(tempRoot);
    const repository = new StreamStateRepository(storageManager as any);

    const agentId = 'agent-1';
    const sessionId = 'session-1';
    const streamId = '644907453';
    const sanitized = '644907453';

    const framesDir = path.join(
      tempRoot,
      'sessions',
      sessionId,
      'browsers',
      sanitized,
      'live-stream',
      'browser',
      sanitized
    );
    fs.mkdirSync(framesDir, { recursive: true });
    const frameName = 'frame-123.png';
    fs.writeFileSync(path.join(framesDir, frameName), '');

    const stateDir = path.join(tempRoot, 'sessions', sessionId, 'live-streams');
    fs.mkdirSync(stateDir, { recursive: true });
    const statePath = path.join(stateDir, 'state.json');
    fs.writeFileSync(
      statePath,
      JSON.stringify({
        [streamId]: {
          streamId,
          appId: 'com.google.Chrome',
          appName: 'Google Chrome',
          windowId: '644907453',
          tabId: '644907453',
          windowName: 'Suno | AI Music',
          frames: [],
        },
      })
    );

    const hydrated = repository.loadStateWithFrames(agentId, sessionId);
    const entry = hydrated[streamId] as { frames?: Array<{ path?: string }> };
    const expectedPath = `${APP_SCHEME}://session/sessions/${encodeURIComponent(sessionId)}/browsers/${encodeURIComponent(
      sanitized
    )}/live-stream/browser/${encodeURIComponent(sanitized)}/${frameName}`;

    expect(entry.frames?.[0]?.path).toBe(expectedPath);

    stopRepositoryFlushTimer(repository);
  });

  it('hydrates frames for native app streams with bundle IDs', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-stream-'));
    const storageManager = createStorageManager(tempRoot);
    const repository = new StreamStateRepository(storageManager as any);

    const agentId = 'agent-2';
    const sessionId = 'session-2';
    const streamId = '4589';
    const appId = 'com.apple.Terminal';
    const sanitized = '4589';

    const framesDir = path.join(
      tempRoot,
      'sessions',
      sessionId,
      'app',
      streamId,
      'live-stream',
      'app',
      sanitized
    );
    fs.mkdirSync(framesDir, { recursive: true });
    const frameName = 'frame-456.png';
    fs.writeFileSync(path.join(framesDir, frameName), '');

    const stateDir = path.join(tempRoot, 'sessions', sessionId, 'live-streams');
    fs.mkdirSync(stateDir, { recursive: true });
    const statePath = path.join(stateDir, 'state.json');
    fs.writeFileSync(
      statePath,
      JSON.stringify({
        [streamId]: {
          streamId,
          appId,
          appName: 'Terminal',
          windowId: streamId,
          windowName: 'Terminal',
          frames: [],
        },
      })
    );

    const hydrated = repository.loadStateWithFrames(agentId, sessionId);
    const entry = hydrated[streamId] as { frames?: Array<{ path?: string }> };
    const expectedPath = `${APP_SCHEME}://session/sessions/${encodeURIComponent(sessionId)}/app/${encodeURIComponent(
      streamId
    )}/live-stream/app/${encodeURIComponent(sanitized)}/${frameName}`;

    expect(entry.frames?.[0]?.path).toBe(expectedPath);

    stopRepositoryFlushTimer(repository);
  });

  it('recovers ended session-scoped app streams with visual frames for reconnect', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-stream-'));
    const storageManager = createStorageManager(tempRoot);
    const repository = new StreamStateRepository(storageManager as any, {
      processStartedAt: 2_000,
    });

    const agentId = 'agent-reconnect';
    const sessionId = 'session-reconnect';
    const streamId = '335';
    const frameName = 'frame-123-app.png';
    const framesDir = path.join(
      tempRoot,
      'sessions',
      sessionId,
      'app',
      streamId,
      'live-stream',
      'app',
      streamId
    );
    fs.mkdirSync(framesDir, { recursive: true });
    const framePath = path.join(framesDir, frameName);
    fs.writeFileSync(framePath, '');

    const stateDir = path.join(tempRoot, 'sessions', sessionId, 'live-streams');
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(
      path.join(stateDir, 'state.json'),
      JSON.stringify({
        [streamId]: {
          streamId,
          appId: 'com.google.Chrome',
          appName: 'Google Chrome',
          windowId: streamId,
          windowName: 'Aglit Workspace',
          sessionId,
          agentId,
          timestamp: 2_000,
          updatedAt: 2_000,
          status: 'ended',
          frames: [
            {
              type: 'visual',
              path: framePath,
              timestamp: 1_000,
              viewportWidth: 1200,
              viewportHeight: 900,
            },
          ],
        },
      })
    );

    const hydrated = repository.loadStateWithFrames(agentId, sessionId);
    const entry = hydrated[streamId] as { status?: string; frames?: Array<{ path?: string }> };
    const expectedPath =
      APP_SCHEME +
      '://session/sessions/' +
      encodeURIComponent(sessionId) +
      '/app/' +
      encodeURIComponent(streamId) +
      '/live-stream/app/' +
      encodeURIComponent(streamId) +
      '/' +
      frameName;

    expect(entry.status).toBe('running');
    expect(entry.frames?.[0]?.path).toBe(expectedPath);

    stopRepositoryFlushTimer(repository);
  });

  it('prunes persisted frame files to a bounded rolling window', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-stream-'));
    const storageManager = createStorageManager(tempRoot);
    const repository = new StreamStateRepository(storageManager as any);

    const framesDir = path.join(tempRoot, 'live-streams', 'display-1', 'frames');
    fs.mkdirSync(framesDir, { recursive: true });
    for (let index = 0; index < 125; index += 1) {
      const fileName = `frame-${String(index).padStart(6, '0')}.png`;
      fs.writeFileSync(path.join(framesDir, fileName), '');
    }
    await (repository as any).pruneFrameDirectory(framesDir, 'png', 120);
    const files = fs
      .readdirSync(framesDir)
      .filter(name => name.startsWith('frame-') && name.endsWith('.png'))
      .sort();
    expect(files).toHaveLength(120);
    expect(files[0]).toBe('frame-000005.png');
    expect(files.at(-1)).toBe('frame-000124.png');
    stopRepositoryFlushTimer(repository);
  });

  it('marks stale running desktop streams as ended after a fresh app start', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-stream-'));
    const storageManager = createStorageManager(tempRoot);
    const repository = new StreamStateRepository(storageManager as any, {
      processStartedAt: 2_000,
    });

    const agentId = 'agent-3';
    const sessionId = 'session-3';
    const streamId = 'display-1';

    const stateDir = path.join(tempRoot, 'sessions', sessionId, 'live-streams');
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(
      path.join(stateDir, 'state.json'),
      JSON.stringify({
        [streamId]: {
          streamId,
          appId: 'desktop',
          appName: 'Desktop',
          windowId: '1',
          windowName: 'Display #1',
          timestamp: 1_000,
          updatedAt: 1_000,
          status: 'running',
          frames: [],
        },
      })
    );

    const state = repository.loadState(agentId, sessionId);
    expect(state[streamId]?.status).toBe('ended');
    expect(state[streamId]?.updatedAt).toBe(2_000);

    stopRepositoryFlushTimer(repository);
  });

  it('revives an ended desktop stream when a new visual frame arrives', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-stream-'));
    const storageManager = createStorageManager(tempRoot);
    const repository = new StreamStateRepository(storageManager as any);

    const agentId = 'agent-4';
    const sessionId = 'session-4';
    const streamId = 'display-1';

    const stateDir = path.join(tempRoot, 'sessions', sessionId, 'live-streams');
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(
      path.join(stateDir, 'state.json'),
      JSON.stringify({
        [streamId]: {
          streamId,
          appId: 'desktop',
          appName: 'Dev-Box',
          windowId: 'display:1',
          windowName: 'Display #1',
          timestamp: 1_000,
          updatedAt: 1_000,
          status: 'ended',
          frames: [
            {
              type: 'visual',
              path: `/sessions/${sessionId}/desktop/display-1/live-stream/desktop/display-1/frame-1000.png`,
              timestamp: 1_000,
            },
          ],
        },
      })
    );

    repository.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
      streamId,
      appId: 'desktop',
      appName: 'Dev-Box',
      windowId: 'display:1',
      windowName: 'Display #1',
      timestamp: 2_000,
      updatedAt: 2_000,
      status: 'running',
      type: 'desktop',
      sessionId,
      agentId,
      frames: [
        {
          type: 'visual',
          path: `/sessions/${sessionId}/desktop/display-1/live-stream/desktop/display-1/frame-2000.png`,
          timestamp: 2_000,
        },
      ],
    });

    const state = repository.loadState(agentId, sessionId);
    expect(state[streamId]?.status).toBe('running');
    expect(state[streamId]?.frames).toHaveLength(2);
    expect(state[streamId]?.frames?.at(-1)?.path).toContain('frame-2000.png');

    stopRepositoryFlushTimer(repository);
  });

  it('keeps agent-scoped session asset frames when reviving ended desktop streams', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-stream-'));
    const storageManager = createStorageManager(tempRoot);
    const repository = new StreamStateRepository(storageManager as any);

    const agentId = 'aglit-agle-agent';
    const sessionId = 'session-agent-scoped';
    const streamId = 'display-1';

    const stateDir = path.join(tempRoot, 'sessions', sessionId, 'live-streams');
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(
      path.join(stateDir, 'state.json'),
      JSON.stringify({
        [streamId]: {
          streamId,
          appId: 'desktop',
          appName: 'Agle',
          windowId: 'display:1',
          windowName: 'Display #1',
          timestamp: 1_000,
          updatedAt: 1_000,
          status: 'ended',
          sessionId,
          agentId,
          frames: [
            {
              type: 'visual',
              path: `/session-assets/${agentId}/${sessionId}/live-streams/desktop/frame-1000.png`,
              timestamp: 1_000,
            },
          ],
        },
      })
    );

    repository.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
      streamId,
      appId: 'desktop',
      appName: 'Agle',
      windowId: 'display:1',
      windowName: 'Display #1',
      timestamp: 2_000,
      updatedAt: 2_000,
      status: 'running',
      type: 'desktop',
      sessionId,
      agentId,
      frames: [
        {
          type: 'visual',
          path: `/session-assets/${agentId}/${sessionId}/live-streams/desktop/frame-2000.png`,
          timestamp: 2_000,
        },
      ],
    });

    const state = repository.loadState(agentId, sessionId);
    expect(state[streamId]?.status).toBe('running');
    expect(state[streamId]?.frames).toHaveLength(2);
    expect(state[streamId]?.frames?.[0]?.path).toBe(
      `/session-assets/${agentId}/${sessionId}/live-streams/desktop/frame-1000.png`
    );
    expect(state[streamId]?.frames?.at(-1)?.path).toContain('frame-2000.png');

    stopRepositoryFlushTimer(repository);
  });
});
