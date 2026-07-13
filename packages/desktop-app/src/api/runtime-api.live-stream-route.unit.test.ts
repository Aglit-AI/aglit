import fs from 'node:fs';
import path from 'node:path';

const runtimeApiSource = fs.readFileSync(path.resolve(__dirname, './runtime-api.ts'), 'utf8');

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
    expect(methodSource).not.toContain("appendQueryParamIfMissing(path, 'agentId'");
  });
});
