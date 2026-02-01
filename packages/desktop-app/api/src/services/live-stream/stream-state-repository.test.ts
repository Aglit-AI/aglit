/// <reference types="jest" />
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

describe('StreamStateRepository browser frame hydration', () => {
  it('hydrates frames for extension streams with namespaced stream IDs', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-stream-'));
    const storageManager = createStorageManager(tempRoot);
    const repository = new StreamStateRepository(storageManager as any);

    const agentId = 'agent-1';
    const sessionId = 'session-1';
    const streamId = 'browser-tab:644907453';
    const sanitized = 'browser-tab_644907453';

    const framesDir = path.join(
      tempRoot,
      'agents',
      agentId,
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

    const stateDir = path.join(tempRoot, 'agents', agentId, 'sessions', sessionId, 'live-streams');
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
          windowName: 'Suno | AI Music',
          frames: [],
        },
      })
    );

    const hydrated = repository.loadStateWithFrames(agentId, sessionId);
    const entry = hydrated[streamId] as { frames?: Array<{ path?: string }> };
    const expectedPath = `${APP_SCHEME}://session/agents/${encodeURIComponent(
      agentId
    )}/sessions/${encodeURIComponent(sessionId)}/browsers/${encodeURIComponent(
      sanitized
    )}/live-stream/browser/${encodeURIComponent(sanitized)}/${frameName}`;

    expect(entry.frames?.[0]?.path).toBe(expectedPath);

    const flushTimer = (repository as any).flushTimer as NodeJS.Timeout | null;
    if (flushTimer) {
      clearInterval(flushTimer);
    }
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
      'agents',
      agentId,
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

    const stateDir = path.join(tempRoot, 'agents', agentId, 'sessions', sessionId, 'live-streams');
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
    const expectedPath = `${APP_SCHEME}://session/agents/${encodeURIComponent(
      agentId
    )}/sessions/${encodeURIComponent(sessionId)}/app/${encodeURIComponent(
      streamId
    )}/live-stream/app/${encodeURIComponent(sanitized)}/${frameName}`;

    expect(entry.frames?.[0]?.path).toBe(expectedPath);

    const flushTimer = (repository as any).flushTimer as NodeJS.Timeout | null;
    if (flushTimer) {
      clearInterval(flushTimer);
    }
  });
});
