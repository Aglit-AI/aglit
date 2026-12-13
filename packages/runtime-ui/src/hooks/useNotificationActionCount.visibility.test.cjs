const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const React = require('react');
const { JSDOM } = require('jsdom');
const ts = require('typescript');

test('switching apps stops notification work and resumes each device once', async t => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://test.invalid' });
  Object.assign(global, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const root = require('react-dom/client').createRoot(document.getElementById('root'));
  t.after(() => {
    React.act(() => root.unmount());
    dom.window.close();
  });
  const streams = [];
  let writer;
  const snapshot = { incomplete: true, snapshotUnavailable: false, items: [], todoChats: [], reviewChats: [], waitingChats: [], pending: [] };
  let queries, output, refreshes = 0;
  const failed = new Set();
  const retried = [];
  const deps = {
    react: React,
    '../components/approvalOversightModel': { oversightKey: row => row.id },
    '../utils/deviceReachability': { deviceCooldownRemaining: () => 0 },
    '../api/local-device-transport': { localDeviceId: () => 'phone' },
    '@tanstack/react-query': {
      useQueryClient: () => ({}),
      useQueries: options => {
        queries = options.queries;
        return queries.map(q => ({ data: q.queryKey[2] === 'phone' ? snapshot : undefined, isError: failed.has(q.queryKey[2]),
          refetch: async () => { refreshes++; retried.push(q.queryKey[2]); } }));
      },
    },
    '@aglit-ai/public-api-client/browser-native-bootstrap': { hasNativeNotificationAttention: () => true },
    '../api/runtime-api': { runtimeAPI: { getActiveSessionsStreamUrl: () => '/stream' } },
    '../api/scoped-remote-request': {
      requestScopedRemoteRaw: (_, path, { signal }) => {
        streams.push(signal);
        return new Response(new ReadableStream({ start(controller) { writer = controller; } }),
          { headers: { 'content-type': 'text/event-stream' } });
      },
    },
    '../components/approvals/approvalDecisions': { useApprovalDecisionsVersion: () => {} },
    '../stores/sessionStreamingStore': { useSessionStreamingStore: select => select({ activeSessions: {} }) },
    '../stores/webChatDockStore': { useWebChatDockStore: select => select({ accountScopeKey: 'account' }) },
  };
  const source = readFileSync(join(__dirname, 'useNotificationActionCount.ts'), 'utf8');
  const exports = {};
  new Function('require', 'exports', ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText)(key => deps[key] || {}, exports);
  function View({ visible }) {
    output = exports.useNotificationActionCount([{ deviceId: 'other' }], { live: true, paused: !visible });
    return null;
  }
  const render = visible => React.act(() => root.render(React.createElement(View, { visible })));
  await render(true);
  assert.equal(streams.length, 1);
  assert.equal(queries.filter(q => q.enabled).length, 1);
  await render(false);
  assert.equal(streams[0].aborted, true);
  assert.ok(queries.every(q => !q.enabled && !q.refetchInterval));
  await output.refresh();
  assert.equal(refreshes, 0);
  await render(true);
  assert.equal(streams.length, 2);
  assert.equal(queries.filter(q => q.enabled).length, 1);
  await output.refresh();
  assert.equal(refreshes, 2);
  async function frame(incomplete) {
    const event = { type: 'sessions', sessions: [], follow: true, todoAttentionIncomplete: incomplete };
    await React.act(async () => writer.enqueue(Buffer.from('data: ' + JSON.stringify(event) + '\n\n')));
  }
  await frame(true);
  await frame(false);
  await new Promise(resolve => setTimeout(resolve, 600));
  assert.equal(refreshes, 3, 'a complete frame after a partial one reconciles unchanged requests');
  snapshot.snapshotUnavailable = true;
  await frame(false);
  await new Promise(resolve => setTimeout(resolve, 600));
  assert.equal(refreshes, 3, 'identical frames must not restart a slow read');

  failed.add('other');
  await render(true);
  retried.length = 0;
  const update = detail => window.dispatchEvent(new window.CustomEvent('aglitMobileBridgeRuntimeUpdated', { detail }));
  update({ ready: false, deviceId: 'other' });
  update({ source: 'webViewRuntimeFailureObserved' });
  update({ deviceId: 'unknown' });
  update({ source: 'remoteSessionRepairDeferred' });
  assert.deepEqual(retried, [], 'failures and unrelated events must not fan out');
  update({ source: 'native-session-material', deviceId: 'other' });
  update({ source: 'native-session-material', deviceId: 'other' });
  assert.deepEqual(retried, ['other']);
  window.dispatchEvent(new window.Event('aglitMobileBridgeReady'));
  assert.deepEqual(retried, ['other', 'phone'], 'one computer must not block another');
  await render(false);
  window.dispatchEvent(new window.Event('aglitMobileBridgeReady'));
  assert.equal(retried.length, 2);
});
