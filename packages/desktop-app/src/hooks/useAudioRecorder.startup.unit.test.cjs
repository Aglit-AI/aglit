const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

// Execute the production hook with controlled browser/media boundaries. Mount
// effects run once; state changes and unmount cleanup are observed without UI.
// A hidden document models socket callbacks during backgrounding; it does not
// emulate iOS suspension or native audio-session interruptions.
function harness({
  encryption,
  media,
  worklet,
  hidden = false,
  nativePermission,
  userRemote = false,
  signing,
} = {}) {
  const nativeRequests = [];
  const nativeListeners = new Map();
  const effects = [];
  const audioContexts = [];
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
    useEffect: fn => effects.push(fn),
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
    isUserRemoteContext: () => userRemote,
    getStreamUrl: () => 'https://example.test/voice/ws',
    signSecurityUrl: async url => (signing ? signing(url) : url),
    ensureRemoteSessionEncryptionReady: async () =>
      encryption ? encryption() : { ready: true, e2eEnabled: false },
  };
  const context = {
    document: { hidden },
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
        this.closed = false;
        audioContexts.push(this);
        this.audioWorklet = { addModule: async () => worklet?.() };
      }
      close() {
        this.closed = true;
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
      if (name === '../utils/mobileMicrophonePermission') {
        const helper = { ...context, exports: {} };
        const source = fs.readFileSync(
          path.join(__dirname, '../utils/mobileMicrophonePermission.ts'),
          'utf8'
        );
        vm.runInNewContext(
          ts.transpileModule(source, {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
          }).outputText,
          helper
        );
        return helper.exports;
      }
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
  if (nativePermission !== undefined) {
    context.CustomEvent = class {
      constructor(type, options) {
        this.type = type;
        this.detail = options.detail;
      }
    };
    context.window = {
      location: { origin: 'https://example.test' },
      __AGLIT_MOBILE_CLIENT__: true,
      setTimeout: context.setTimeout,
      clearTimeout: context.clearTimeout,
      addEventListener: (type, fn) => nativeListeners.set(type, fn),
      dispatchEvent: event => nativeListeners.get(event.type)?.(event),
      ReactNativeWebView: {
        postMessage: value => {
          nativeRequests.push(JSON.parse(value));
          if (typeof nativePermission === 'boolean')
            nativeListeners.get('aglit-native-microphone-permission')?.({
              detail: { granted: nativePermission },
            });
        },
      },
    };
  }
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
  const effectCleanups = effects.map(fn => fn()).filter(fn => typeof fn === 'function');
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
    nativeRequests,
    nativePermissionResponse: granted =>
      nativeListeners.get('aglit-native-microphone-permission')?.({ detail: { granted } }),
    messages,
    tracks,
    audioContexts,
    unmount: () => effectCleanups.forEach(fn => fn()),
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
  assert.equal(h.micRequests(), 0);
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

async function beginCapture(h) {
  const start = h.hook.startRecording();
  await h.flush();
  h.sockets.at(-1).open();
  await start;
  assert.equal(h.state(), 'recording');
  assert.equal(h.tracks.at(-1).stopped, false);
}

for (const code of [4402, 4000, 1006]) {
  test(`socket close ${code} immediately releases capture even while backgrounded`, async () => {
    const h = harness({ hidden: true });
    await beginCapture(h);
    h.sockets[0].readyState = 3;
    h.sockets[0].onclose({ code });
    assert.equal(h.tracks[0].stopped, true);
    assert.equal(h.audioContexts[0].closed, true);
    assert.equal(h.state(), 'idle');
    if (code === 4402) assert.match(h.error(), /Voice encryption failed/);
    h.unmount();
  });
}

test('established socket error releases capture without waiting for close or composer cancellation', async () => {
  const h = harness();
  await beginCapture(h);
  h.sockets[0].onerror();
  assert.equal(h.tracks[0].stopped, true);
  assert.equal(h.audioContexts[0].closed, true);
  assert.equal(h.state(), 'idle');
  assert.equal(h.error(), 'WebSocket connection error');
  h.unmount();
});

test('socket close during pending microphone permission stops late tracks', async () => {
  const pending = deferred();
  const h = harness({ media: () => pending.promise });
  const start = h.hook.startRecording();
  await h.flush();
  h.sockets[0].open();
  await h.flush();
  assert.equal(h.micRequests(), 1);
  h.sockets[0].readyState = 3;
  h.sockets[0].onclose({ code: 4402 });
  pending.resolve(h.stream());
  await start;
  assert.equal(h.tracks[0].stopped, true);
  assert.equal(h.pipelines(), 0);
  assert.equal(h.state(), 'idle');
  assert.match(h.error(), /Voice encryption failed/);
});

test('socket error during worklet startup cannot revive capture', async () => {
  const pending = deferred();
  const h = harness({ worklet: () => pending.promise });
  const start = h.hook.startRecording();
  await h.flush();
  h.sockets[0].open();
  await h.flush();
  h.sockets[0].onerror();
  pending.resolve();
  await start;
  assert.equal(h.tracks[0].stopped, true);
  assert.equal(h.audioContexts[0].closed, true);
  assert.equal(h.pipelines(), 0);
  assert.equal(h.state(), 'idle');
  h.unmount();
});

test('stale socket callbacks cannot stop a newer Speak after reconnect', async () => {
  const h = harness();
  await beginCapture(h);
  const old = h.sockets[0];
  old.readyState = 3;
  old.onclose({ code: 4000 });
  await beginCapture(h);
  old.onerror();
  old.onclose({ code: 4402 });
  assert.equal(h.tracks[1].stopped, false);
  assert.equal(h.state(), 'recording');
  h.unmount();
  assert.equal(h.tracks[1].stopped, true);
});

test('assistant interruption keeps listening until capture is cancelled', async () => {
  const h = harness();
  await beginCapture(h);
  h.sockets[0].onmessage({ data: JSON.stringify({ type: 'interrupt' }) });
  assert.equal(h.tracks[0].stopped, false);
  assert.equal(h.state(), 'recording');
  h.hook.cancelRecording();
  assert.equal(h.tracks[0].stopped, true);
  assert.equal(h.audioContexts[0].closed, true);
  assert.equal(h.state(), 'idle');
  h.unmount();
});

test('unmount during pending microphone startup stops late tracks', async () => {
  const pending = deferred();
  const h = harness({ media: () => pending.promise });
  const start = h.hook.startRecording();
  await h.flush();
  h.sockets[0].open();
  await h.flush();
  h.unmount();
  pending.resolve(h.stream());
  await start;
  assert.equal(h.tracks[0].stopped, true);
  assert.equal(h.pipelines(), 0);
});

test('microphone rejection after socket open requests permission once and creates no pipeline', async () => {
  const denial = Object.assign(new Error('Denied'), { name: 'NotAllowedError' });
  const h = harness({ media: () => Promise.reject(denial) });
  const start = h.hook.startRecording();
  const rejected = assert.rejects(start, /Denied/);
  await h.flush();
  assert.equal(h.micRequests(), 0);
  h.sockets[0].open();
  await rejected;
  assert.equal(h.micRequests(), 1);
  assert.equal(h.pipelines(), 0);
  assert.equal(h.error(), 'Microphone permission denied');
  h.unmount();
});

test('mobile Speak does not request native or WebView microphone permission until socket open', async () => {
  const h = harness({ nativePermission: true });
  const start = h.hook.startRecording();
  await h.flush();
  assert.equal(h.nativeRequests.length, 0);
  assert.equal(h.micRequests(), 0);
  h.sockets[0].open();
  await start;
  assert.equal(h.nativeRequests[0].type, 'requestMicrophonePermission');
  assert.equal(h.micRequests(), 1);
  assert.equal(h.state(), 'recording');
  h.unmount();
});

test('native bridge denial stops mobile startup before getUserMedia', async () => {
  const h = harness({ nativePermission: false });
  const start = h.hook.startRecording();
  await h.flush();
  h.sockets[0].open();
  await start;
  assert.equal(h.nativeRequests.length, 1);
  assert.equal(h.micRequests(), 0);
  assert.equal(h.error(), 'Microphone permission denied');
  h.unmount();
});

test('native bridge response is awaited and cancellation prevents late capture', async () => {
  const h = harness({ nativePermission: 'pending' });
  const start = h.hook.startRecording();
  await h.flush();
  h.sockets[0].open();
  await h.flush();
  assert.equal(h.nativeRequests.length, 1);
  assert.equal(h.micRequests(), 0);
  h.hook.cancelRecording();
  h.nativePermissionResponse(true);
  await start;
  assert.equal(h.micRequests(), 0);
  assert.equal(h.state(), 'idle');
  h.unmount();
});

test('mobile encryption bootstrap failure reaches neither socket nor native microphone bridge', async () => {
  const h = harness({
    nativePermission: true,
    encryption: () => ({ ready: false, e2eEnabled: true }),
  });
  await h.hook.startRecording();
  assert.equal(h.sockets.length, 0);
  assert.equal(h.nativeRequests.length, 0);
  assert.equal(h.micRequests(), 0);
  assert.match(h.error(), /Voice encryption not ready/);
  h.unmount();
});

test('signed socket URL failure reaches neither socket nor native microphone bridge', async () => {
  const h = harness({
    nativePermission: true,
    userRemote: true,
    signing: () => {
      throw new Error('Signing unavailable');
    },
  });
  await h.hook.startRecording();
  assert.equal(h.sockets.length, 0);
  assert.equal(h.nativeRequests.length, 0);
  assert.equal(h.micRequests(), 0);
  assert.equal(h.error(), 'Signing unavailable');
  h.unmount();
});

test('all mobile socket attempts failing prevents native permission and WebView capture', async () => {
  const h = harness({ nativePermission: true });
  const start = h.hook.startRecording();
  await h.flush();
  for (let i = 0; i < 4; i++) {
    h.sockets[i].onerror();
    await h.flush();
    await h.tickShortTimers();
  }
  await start;
  assert.equal(h.nativeRequests.length, 0);
  assert.equal(h.micRequests(), 0);
  assert.match(h.error(), /WebSocket connection failed/);
  h.unmount();
});

test('composer cancel and disconnect immediately abort pending socket startup without retries', async () => {
  const h = harness({ nativePermission: true });
  const start = h.hook.startRecording();
  await h.flush();
  h.hook.cancelRecording();
  h.hook.disconnectWebSocket();
  await h.flush();
  await h.tickShortTimers();
  assert.equal(h.sockets[0].readyState, 3);
  await start;
  assert.equal(h.sockets.length, 1);
  assert.equal(h.nativeRequests.length, 0);
  assert.equal(h.micRequests(), 0);
  assert.equal(h.state(), 'idle');
  assert.equal(h.error(), null);
});

test('cancel during socket retry delay prevents another connection attempt', async () => {
  const h = harness();
  const start = h.hook.startRecording();
  await h.flush();
  h.sockets[0].onerror();
  await h.flush();
  h.hook.cancelRecording();
  h.hook.disconnectWebSocket();
  await h.tickShortTimers();
  assert.equal(h.sockets.length, 1);
  await start;
  assert.equal(h.micRequests(), 0);
  assert.equal(h.error(), null);
});

test('terminal server 4401 during native startup stops reconnect and reports encryption failure', async () => {
  const h = harness({ nativePermission: 'pending' });
  const start = h.hook.startRecording();
  await h.flush();
  h.sockets[0].open();
  await h.flush();
  h.sockets[0].readyState = 3;
  h.sockets[0].onclose({ code: 4401 });
  await h.tickShortTimers();
  await start;
  assert.equal(h.micRequests(), 0);
  assert.equal(h.sockets.length, 1);
  assert.equal(h.state(), 'idle');
  assert.match(h.error(), /Voice encryption not ready/);
});

test('late cancelled encryption bootstrap cannot replace or unlock a newer pending connection', async () => {
  const pending = deferred();
  let calls = 0;
  const h = harness({
    encryption: () => (++calls === 1 ? pending.promise : { ready: true, e2eEnabled: false }),
  });
  const old = h.hook.connectWebSocket();
  await h.flush();
  h.hook.disconnectWebSocket();
  const current = h.hook.connectWebSocket();
  await h.flush();
  assert.equal(h.sockets.length, 1);
  pending.resolve({ ready: true, e2eEnabled: false });
  await old;
  const shared = h.hook.connectWebSocket();
  await h.flush();
  assert.equal(h.sockets.length, 1);
  h.sockets[0].open();
  await Promise.all([current, shared]);
  await h.hook.startRecording();
  assert.equal(h.micRequests(), 1);
  assert.equal(h.state(), 'recording');
  h.unmount();
});

test('cancel immediately after socket open closes it before connection publication', async () => {
  const h = harness();
  const start = h.hook.startRecording();
  await h.flush();
  h.sockets[0].open();
  h.hook.cancelRecording();
  h.hook.disconnectWebSocket();
  await start;
  assert.equal(h.sockets[0].readyState, 3);
  assert.equal(h.micRequests(), 0);
  assert.equal(h.state(), 'idle');
  assert.equal(h.error(), null);
});

test('unmount immediately aborts pending socket without requesting the microphone', async () => {
  const h = harness();
  const start = h.hook.startRecording();
  await h.flush();
  h.unmount();
  assert.equal(h.sockets[0].readyState, 3);
  await start;
  assert.equal(h.micRequests(), 0);
  assert.equal(h.error(), null);
});

test('explicit Speak retries successfully after terminal server 4401', async () => {
  const h = harness();
  await beginCapture(h);
  h.sockets[0].readyState = 3;
  h.sockets[0].onclose({ code: 4401 });
  assert.equal(h.tracks[0].stopped, true);
  assert.match(h.error(), /Voice encryption not ready/);
  await beginCapture(h);
  assert.equal(h.sockets.length, 2);
  assert.equal(h.tracks[1].stopped, false);
  assert.equal(h.error(), null);
  h.unmount();
});

for (const type of ['config_ack', 'interrupt']) {
  test(`${type} cannot confirm capture while native permission is pending`, async () => {
    const h = harness({ nativePermission: 'pending' });
    const start = h.hook.startRecording();
    await h.flush();
    h.sockets[0].open();
    await h.flush();
    h.sockets[0].onmessage({ data: JSON.stringify({ type }) });
    const phase = h.state();
    h.hook.cancelRecording();
    h.nativePermissionResponse(true);
    await start;
    assert.equal(phase, 'connecting');
    assert.equal(h.micRequests(), 0);
    h.unmount();
  });
}
