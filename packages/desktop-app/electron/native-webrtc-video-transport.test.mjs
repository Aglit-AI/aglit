import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { registerHooks, stripTypeScriptTypes, syncBuiltinESMExports } from 'node:module';
import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';

test('stopping the only native WebRTC viewer shuts down its encoder', async (context) => {
  const encoders = new Set();
  const spawn = context.mock.method(childProcess, 'spawn', (executable, args) => {
    assert.equal(executable, 'fake-encoder');
    assert.deepEqual(args, ['--capture-connect', 'video']);
    const encoder = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      kill(signal) {
        assert.equal(signal, 'SIGTERM');
        assert.ok(encoders.delete(encoder));
        return true;
      },
    });
    encoders.add(encoder);
    return encoder;
  });
  const transportUrl = new URL('./native-webrtc-video-transport.ts', import.meta.url).href;
  const hooks = registerHooks({
    load(url, options, nextLoad) {
      if (url !== transportUrl) return nextLoad(url, options);
      return {
        format: 'module',
        source: stripTypeScriptTypes(readFileSync(new URL(url), 'utf8')),
        shortCircuit: true,
      };
    },
  });
  syncBuiltinESMExports();
  try {
    const { createNativeWebRtcVideoTransport } = await import(transportUrl);
    const transport = createNativeWebRtcVideoTransport(() => 'fake-encoder');
    const target = { sessionId: 'viewer', chatSessionId: 'chat', streamId: 'desktop' };
    const event = { sender: new EventEmitter(), senderFrame: {} };
    const authorize = () => 123;
    const { captureId } = await transport({ ...target, operation: 'start' }, event, authorize);
    const before = encoders.size;
    assert.equal(before, 1);

    const started = performance.now();
    await transport({ ...target, operation: 'stop', captureId }, event, authorize);
    const elapsed = performance.now() - started;
    const after = encoders.size;
    context.diagnostic(`Fake encoders: ${before} before stop, ${after} after stop returned (${elapsed.toFixed(3)} ms)`);
    assert.equal(after, 0);
    assert.equal(event.sender.listenerCount('destroyed'), 0);
  } finally {
    hooks.deregister();
    spawn.mock.restore();
    syncBuiltinESMExports();
  }
});
