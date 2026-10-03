const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

// Execute the production hook with controlled browser boundaries. Effects are
// omitted: these cases exercise the public start/connect/cancel/stop methods.
function harness({ encryption, media, worklet } = {}) {
  const states = [];
  const sockets = [];
  const messages = [];
  const tracks = [];
  let micRequests = 0;
  let pipelines = 0;
  const timers = new Map();
  let timerId = 0;
  class Socket {
    static CONNECTING = 0;
    static OPEN = 1;
    constructor() {
      this.readyState = 0;
      sockets.push(this);
    }
    open() {
      this.readyState = 1;
      this.onopen?.();
    }
    send(value) {
      messages.push(JSON.parse(value));
    }
    close() {
      this.readyState = 3;
    }
  }
  const stream = () => {
    const track = {
      stopped: false,
      stop() {
        this.stopped = true;
      },
      getSettings: () => ({}),
      label: 'Test mic',
    };
    tracks.push(track);
    return { getTracks: () => [track], getAudioTracks: () => [track] };
  };
  const react = {
    useCallback: fn => fn,
    useEffect: () => {},
    useRef: current => ({ current }),
    useState: value => {
      const state = { value };
      states.push(state);
      return [
        value,
        next => {
          state.value = next;
        },
      ];
    },
  };
  const runtimeAPI = {
    isRemote: () => true,
    isUserRemoteContext: () => false,
    getStreamUrl: () => 'https://example.test/voice/ws',
    signSecurityUrl: async url => url,
    ensureRemoteSessionEncryptionReady: async () =>
      encryption ? encryption() : { ready: true, e2eEnabled: false },
  };
  const context = {
    exports: {},
    console: { log() {}, warn() {}, error() {} },
    URL,
    Blob,
    WebSocket: Socket,
    setTimeout: (fn, ms) => {
      const id = ++timerId;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout: id => timers.delete(id),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    navigator: {
      mediaDevices: {
        enumerateDevices: async () => [],
        getUserMedia: async () => {
          micRequests++;
          return media ? media(stream) : stream();
        },
      },
    },
    AudioContext: class {
      constructor() {
        this.audioWorklet = { addModule: async () => worklet?.() };
      }
      close() {
        return Promise.resolve();
      }
      createAnalyser() {
        return { fftSize: 256, getByteTimeDomainData: data => data.fill(128) };
      }
      createMediaStreamSource() {
        return { connect() {} };
      }
      createScriptProcessor() {
        pipelines++;
        return { connect() {} };
      }
    },
    AudioWorkletNode: class {
      constructor() {
        pipelines++;
        this.port = {};
      }
      disconnect() {}
    },
    require: name => {
      if (name === 'react') return react;
      if (name === '../api/runtime-api') return { runtimeAPI };
      if (name === '../config/api')
        return {
          getRemoteSessionClientId: () => null,
          getRemoteSessionToken: () => null,
          getAccessTokenFromCookie: () => null,
        };
      if (name === '../stores/providerSettingsStore')
        return { useProviderSettingsStore: selector => selector({}) };
      throw new Error(`Unexpected import: ${name}`);
    },
  };
  const source = fs.readFileSync(path.join(__dirname, 'useAudioRecorder.ts'), 'utf8');
  vm.runInNewContext(
    ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText,
    context
  );
  const hook = context.exports.useAudioRecorder({
    agentId: 'test-agent',
    sessionId: '',
    transcriptionOnly: true,
  });
  const flush = async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  };
  const tickShortTimers = async () => {
    for (const [id, timer] of [...timers])
      if (timer.ms < 5000) {
        timers.delete(id);
        timer.fn();
      }
    await flush();
  };
  return {
    hook,
    sockets,
    messages,
    tracks,
    stream,
    flush,
    tickShortTimers,
    state: () => states[0].value,
    error: () => states[3].value,
    micRequests: () => micRequests,
    pipelines: () => pipelines,
  };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

test('Speak waits for an already pending socket connection', async () => {
  const h = harness();
  const connection = h.hook.connectWebSocket();
  await h.flush();
  const start = h.hook.startRecording();
  await h.flush();
  await h.tickShortTimers();
  assert.equal(h.error(), null);
  assert.equal(h.micRequests(), 0);
  assert.equal(h.sockets.length, 1);
  h.sockets[0].open();
  await h.flush();
  await h.tickShortTimers();
  await Promise.all([connection, start]);
  assert.equal(h.state(), 'recording');
  assert.equal(h.micRequests(), 1);
  assert.equal(h.messages[0].type, 'config');
  assert.equal(h.messages[0].sessionId, '');
  assert.equal(h.messages[0].transcriptionOnly, true);
});

test('encryption failure is preserved and the next Speak can retry', async () => {
  let ready = false;
  const h = harness({
    encryption: () => ({ ready, e2eEnabled: true, reason: 'client_key_mismatch' }),
  });
  const first = h.hook.startRecording();
  await h.flush();
  await h.tickShortTimers();
  await first;
  assert.match(h.error(), /keys need to be re-verified/);
  assert.equal(h.micRequests(), 0);
  ready = true;
  const retry = h.hook.startRecording();
  await h.flush();
  h.sockets[0].open();
  await h.flush();
  await h.tickShortTimers();
  await retry;
  assert.equal(h.state(), 'recording');
});

test('failed socket attempts release the connection lock for retry', async () => {
  const h = harness();
  const first = h.hook.connectWebSocket();
  await h.flush();
  for (let i = 0; i < 4; i++) {
    h.sockets[i].onerror();
    await h.flush();
    await h.tickShortTimers();
  }
  await first;
  const retry = h.hook.connectWebSocket();
  await h.flush();
  assert.equal(h.sockets.length, 5);
  h.sockets[4].open();
  await retry;
});

test('Cancel during socket startup prevents a later microphone request', async () => {
  const h = harness();
  const start = h.hook.startRecording();
  await h.flush();
  h.hook.cancelRecording();
  h.sockets[0].open();
  await h.flush();
  await h.tickShortTimers();
  await start;
  assert.equal(h.micRequests(), 0);
  assert.equal(h.state(), 'idle');
});

test('Cancel during microphone permission stops late tracks without starting audio', async () => {
  const pending = deferred();
  const h = harness({ media: () => pending.promise });
  const start = h.hook.startRecording();
  await h.flush();
  h.sockets[0].open();
  await h.flush();
  await h.tickShortTimers();
  assert.equal(h.micRequests(), 1);
  h.hook.cancelRecording();
  pending.resolve(h.stream());
  await start;
  assert.equal(h.tracks[0].stopped, true);
  assert.equal(h.pipelines(), 0);
  assert.equal(h.state(), 'idle');
});

test('Stop during worklet startup cannot revive audio or overwrite idle on rejection', async () => {
  const pending = deferred();
  const h = harness({ worklet: () => pending.promise });
  const start = h.hook.startRecording();
  await h.flush();
  h.sockets[0].open();
  await h.flush();
  await h.tickShortTimers();
  const stop = h.hook.stopRecording();
  await h.tickShortTimers();
  await stop;
  pending.reject(new Error('Worklet no longer available'));
  await start;
  assert.equal(h.tracks[0].stopped, true);
  assert.equal(h.pipelines(), 0);
  assert.equal(h.state(), 'idle');
  assert.equal(h.error(), null);
});

test('a cancelled microphone rejection leaves idle and its cleared error intact', async () => {
  const pending = deferred();
  const h = harness({ media: () => pending.promise });
  const start = h.hook.startRecording();
  await h.flush();
  h.sockets[0].open();
  await h.flush();
  h.hook.cancelRecording();
  pending.reject(new Error('Permission request dismissed'));
  await start;
  assert.equal(h.state(), 'idle');
  assert.equal(h.error(), null);
});

test('an earlier Stop completion cannot clean up a newer Speak', async () => {
  const h = harness();
  const first = h.hook.startRecording();
  await h.flush();
  h.sockets[0].open();
  await first;
  const stop = h.hook.stopRecording();
  h.hook.cancelRecording();
  await h.hook.startRecording();
  await h.tickShortTimers();
  await stop;
  assert.equal(h.state(), 'recording');
  assert.equal(h.tracks[0].stopped, true);
  assert.equal(h.tracks[1].stopped, false);
});