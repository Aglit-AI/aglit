import fs from 'node:fs';
import path from 'node:path';

const runtimeApiSource = fs.readFileSync(path.resolve(__dirname, './runtime-api.ts'), 'utf8');
const chatDialogSource = fs.readFileSync(
  path.resolve(__dirname, '../components/chat/dialog/ChatDialog.tsx'),
  'utf8'
);
const useLiveStreamsSource = fs.readFileSync(
  path.resolve(__dirname, '../components/chat/dialog/useLiveStreams.ts'),
  'utf8'
);

describe('runtime live-stream state route contract', () => {
  it('builds the state path with explicit agent and session scope', () => {
    const methodStart = runtimeApiSource.indexOf('async getLiveStreamState(');
    expect(methodStart).toBeGreaterThanOrEqual(0);
    const methodSource = runtimeApiSource.slice(methodStart, methodStart + 2_500);

    expect(methodSource).toContain(
      `this.getRoutePath(RuntimeApiEndpoint.GET_LIVE_STREAM_STATE, {
      agentId: targetAgentId,
      sessionId,
    })`
    );
    expect(methodSource).toContain("appendQueryParamIfMissing(path, 'agentId', targetAgentId)");
  });

  it('single-flights scoped state hydration and reuses it for snapshot callers', () => {
    expect(runtimeApiSource).toContain('const LIVE_STREAM_STATE_REQUEST_CACHE_MS = 3_000;');
    expect(runtimeApiSource).toContain('liveStreamStateRequestCache.get(cacheKey)');
    expect(runtimeApiSource).toContain('getRemoteDeviceId() ??');
    expect(runtimeApiSource).toContain(
      `const state = await this.getLiveStreamState(
        sessionId,
        targetAgentId,
        targetWorkspaceId,
        deviceId
      );`
    );
    expect(runtimeApiSource).toContain('appendDeviceIdIfProvided(scopedStatePath, deviceId)');
  });

  it('forwards the selected employee device through chat stream hydration', () => {
    expect(chatDialogSource).toContain('deviceId: effectiveRemoteDeviceId');
    expect(useLiveStreamsSource).toContain(
      `workspaceId ?? undefined,
              deviceId ?? undefined`
    );
  });
});
