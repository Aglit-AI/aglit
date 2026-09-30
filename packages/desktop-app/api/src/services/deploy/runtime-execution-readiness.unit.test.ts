import { ReadableStream, TransformStream, WritableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
Object.assign(globalThis, {
  ReadableStream,
  TransformStream,
  WritableStream,
  MessageChannel,
  MessagePort,
});
const { RuntimeGenerationSupervisor } =
  require('./runtime-generation-supervisor') as typeof import('./runtime-generation-supervisor');

describe('execution readiness versus origin availability', () => {
  function fixture(state: 'ready' | 'unavailable') {
    const health = {
      ok: true,
      mainOk: true,
      remoteOk: true,
      checkedAt: Date.now(),
      processStartup: {
        state,
        checkedAt: Date.now(),
        durationMs: 1,
        ...(state === 'unavailable' ? { errorCode: 'EAGAIN' } : {}),
      },
    };
    const active = { id: 'test', status: 'ready', lastHealth: health };
    const supervisor = Object.create(RuntimeGenerationSupervisor.prototype) as any;
    supervisor.state = { activeGenerationId: 'test', generations: { test: active } };
    supervisor.getActiveGeneration = jest.fn().mockReturnValue(active);
    supervisor.isGenerationRoutable = jest.fn().mockReturnValue(true);
    supervisor.checkGenerationHealth = jest.fn().mockResolvedValue(health);
    supervisor.getCloudflareTunnelState = jest.fn().mockReturnValue({ processAlive: true });
    const response = { setHeader: jest.fn(), end: jest.fn() } as any;
    return { supervisor, response };
  }

  it('fails the strict deployment canary when HTTP is alive but process startup is unavailable', async () => {
    const { supervisor, response } = fixture('unavailable');
    await supervisor.handleControlRequest(
      { method: 'GET', headers: { host: 'localhost' }, url: '/__aglit/deploy/canary/test/health' },
      response
    );
    expect(response.statusCode).toBe(503);
    const result = JSON.parse(response.end.mock.calls[0][0]);
    expect(result.success).toBe(false);
    expect(result.generationHealth.processStartup.errorCode).toBe('EAGAIN');
    expect(supervisor.state.activeGenerationId).toBe('test');
  });
  it('retains origin access for recovery while advertising degraded execution readiness', async () => {
    const { supervisor, response } = fixture('unavailable');
    await supervisor.handleRequest(
      { method: 'GET', headers: { host: 'localhost' }, url: '/health' },
      response
    );
    expect(response.statusCode).toBe(200);
    const result = JSON.parse(response.end.mock.calls[0][0]);
    expect(result.status).toBe('degraded');
    expect(result.runtimeReady).toBe(false);
    expect(result.generationHealth.processStartup.errorCode).toBe('EAGAIN');
  });
  it('passes the strict canary only when both APIs and process startup work', async () => {
    const { supervisor, response } = fixture('ready');
    await supervisor.handleControlRequest(
      { method: 'GET', headers: { host: 'localhost' }, url: '/__aglit/deploy/canary/test/health' },
      response
    );
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.end.mock.calls[0][0]).success).toBe(true);
  });
});
