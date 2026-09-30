process.env.NODE_ENV = 'test';

const fs = require('fs'),
  vm = require('vm'),
  ts = require('typescript'),
  path = require('path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
function loadMedia(firstStatus, browserWindow, conversation) {
  const file = path.join(__dirname, '../src/components/shared/SecureMedia.tsx');
  let src = fs.readFileSync(file, 'utf8').replace(/import\.meta\.env/g, '({})');
  src += '\nexport const probeFetch = fetchWithSignedHeaders;';
  const mod = { exports: {} };
  let calls = 0;
  const scope = {
    enabled: true,
    authReady: true,
    deviceId: conversation ? 'agle' : 'mike',
    workspaceId: 'team',
  };
  const targetedDevices = [];
  const routingModule = { exports: {} };
  vm.runInNewContext(
    ts.transpileModule(
      fs.readFileSync(
        path.join(__dirname, '../src/components/shared/secureMediaRouting.ts'),
        'utf8'
      ),
      { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }
    ).outputText,
    { module: routingModule, exports: routingModule.exports, URL }
  );
  const config = new Proxy(
    {
      API_CONFIG: {},
      REMOTE_API_PREFIX: '/remote-access/user/api',
      getApiUrl: x => 'https://console.aglit.ai' + x,
      getRemoteUserAuthHeaders: () => ({}),
      isRemoteUserChat: () => true,
      ensureRemoteAgentContext: x => x,
    },
    { get: (o, k) => o[k] ?? (() => null) }
  );
  const mockFetch = async () => {
    calls++;
    const status = Array.isArray(firstStatus)
      ? (firstStatus[calls - 1] ?? 200)
      : calls === 1
        ? firstStatus
        : 200;
    return status !== 200
      ? new Response('{}', { status })
      : new Response(new Uint8Array([137, 80, 78, 71]), {
          headers: { 'content-type': 'image/png' },
        });
  };
  const mockRequire = id => {
    if (id === 'react' || id === 'react/jsx-runtime') return require(id);
    if (id.includes('useDocumentVisibility')) return { useDocumentVisibility: () => true };
    if (id.includes('scoped-remote-request'))
      return {
        requestScopedRemoteRaw: async (target, url) => {
          targetedDevices.push({ deviceId: target.deviceId, url });
          return mockFetch();
        },
      };
    if (id.includes('runtime-api'))
      return { runtimeAPI: { fetchRaw: mockFetch, isSecurityEncryptedEnvelope: () => false } };
    if (id.endsWith('config/api')) return config;
    if (id.endsWith('remote-runtime'))
      return {
        getRemoteRuntime: () => ({
          enabled: true,
          authReady: true,
          apiBasePath: '/remote-access/user/api',
          pageBasePath: '/remote-access/user',
        }),
      };
    if (id.includes('sessionRequestScope'))
      return {
        readSessionRequestBinding: () =>
          conversation ? { ...conversation.sessionContext, agentId: conversation.agentId } : null,
      };
    if (id.includes('sessionConversationStore'))
      return {
        useSessionConversationStore: {
          getState: () => ({ getConversation: () => conversation ?? null }),
        },
      };
    if (id.includes('remoteScopeStore'))
      return { useRemoteScopeStore: Object.assign(fn => fn(scope), { getState: () => scope }) };
    if (id.includes('secureMediaRetryPolicy'))
      return { shouldRetrySecureMediaStatus: s => s === 408 || s === 425 || s === 429 || s >= 500 };
    if (id.includes('deviceLatestFrame'))
      return { isDeviceLatestFrameRequest: () => false };
    if (id.includes('secureMediaRouting')) return routingModule.exports;
    if (id.includes('sessionAssetPath'))
      return { extractSessionIdFromSessionAssetPath: () => null };
    return {};
  };
  class Reader {
    readAsDataURL(b) {
      b.arrayBuffer().then(v => {
        this.result = 'data:image/png;base64,' + Buffer.from(v).toString('base64');
        this.onload();
      });
    }
  }
  const context = {
    module: mod,
    exports: mod.exports,
    require: mockRequire,
    console: { ...console, error() {} },
    URL,
    Response,
    Blob,
    FileReader: Reader,
    window: browserWindow ?? {
      location: { origin: 'https://console.aglit.ai', pathname: '/employees/mike/chats/session' },
    },
    setTimeout,
    clearTimeout,
    Uint8Array,
    ArrayBuffer,
    Map,
    Set,
    Date,
    atob,
    btoa,
  };
  vm.runInNewContext(
    ts.transpileModule(src, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText,
    context
  );
  return {
    fetch: mod.exports.probeFetch,
    Image: mod.exports.SecureImage,
    targetedDevices,
    requests: () => calls,
  };
}
for (const status of [401, 403, 404])
  test(`a ${status} failure does not poison a later authenticated image read`, async () => {
    const media = loadMedia(status);
    const url = '/session-assets/mike/session/proof.png';
    await assert.rejects(media.fetch(url), new RegExp(String(status)));
    assert.equal(media.requests(), 1, 'permanent failures must not be retried automatically');
    assert.match(await media.fetch(url), /^data:image\/png;base64,/);
    assert.equal(media.requests(), 2, 'a new viewer read must actually reach the recovered server');
  });
test('successful simultaneous and subsequent reads reuse one response', async () => {
  const media = loadMedia(200);
  const url = '/session-assets/mike/session/proof.png';
  const [first, second] = await Promise.all([media.fetch(url), media.fetch(url)]);
  assert.equal(first, second);
  assert.equal(await media.fetch(url), first);
  assert.equal(media.requests(), 1);
});

test('a failed proof displays an error and recovers through the viewer retry button', async () => {
  const { JSDOM } = require('jsdom');
  const React = require('react');
  const { createRoot } = require('react-dom/client');
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'https://console.aglit.ai/employees/mike/chats/session',
  });
  const previousWindow = global.window;
  const previousDocument = global.document;
  const previousAct = global.IS_REACT_ACT_ENVIRONMENT;
  global.window = dom.window;
  global.document = dom.window.document;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const media = loadMedia(401, dom.window);
  const node = dom.window.document.getElementById('root');
  const root = createRoot(node);
  try {
    await React.act(async () => {
      root.render(
        React.createElement(media.Image, {
          src: '/session-assets/mike/session/proof.png',
          alt: 'Actual proof',
          showRetry: true,
        })
      );
    });
    assert.match(node.textContent, /Image could not load/);
    assert.equal(node.querySelector('img'), null);
    assert.equal(media.requests(), 1);
    await React.act(async () => {
      node
        .querySelector('button')
        .dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(node.querySelector('[role="alert"]'), null);
    assert.match(node.querySelector('img').src, /^data:image\/png;base64,/);
    assert.equal(media.requests(), 2);
  } finally {
    await React.act(async () => root.unmount());
    dom.window.close();
    global.window = previousWindow;
    global.document = previousDocument;
    global.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('changing proof source cannot retain another file as its fallback', async () => {
  const { JSDOM } = require('jsdom');
  const React = require('react');
  const { createRoot } = require('react-dom/client');
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'https://console.aglit.ai/employees/mike/chats/session',
  });
  const previousWindow = global.window;
  const previousDocument = global.document;
  const previousAct = global.IS_REACT_ACT_ENVIRONMENT;
  global.window = dom.window;
  global.document = dom.window.document;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const media = loadMedia([200, 404], dom.window);
  const node = dom.window.document.getElementById('root');
  const root = createRoot(node);
  try {
    await React.act(async () => {
      root.render(
        React.createElement(media.Image, {
          src: '/session-assets/mike/session/first.png',
          alt: 'First proof',
        })
      );
    });
    assert.ok(node.querySelector('img'));
    await React.act(async () => {
      root.render(
        React.createElement(media.Image, {
          src: '/session-assets/mike/session/second.png',
          alt: 'Second proof',
        })
      );
    });
    assert.equal(node.querySelector('img'), null);
    assert.match(node.textContent, /Image could not load/);
  } finally {
    await React.act(async () => root.unmount());
    dom.window.close();
    global.window = previousWindow;
    global.document = previousDocument;
    global.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('the real media loader fetches on the conversation device when another desktop is selected', async () => {
  const media = loadMedia(200, undefined, {
    agentId: 'aglit-mike-agent',
    sessionContext: { deviceId: 'mike', workspaceId: 'team' },
  });
  const result = await media.fetch('/session-assets/aglit-mike-agent/manager/transfers/iphone.png');
  assert.match(result, /^data:image\/png;base64,/);
  assert.equal(media.targetedDevices.length, 1);
  assert.equal(media.targetedDevices[0].deviceId, 'mike');
  assert.match(media.targetedDevices[0].url, /deviceId=mike/);
  assert.doesNotMatch(media.targetedDevices[0].url, /deviceId=agle/);
});
