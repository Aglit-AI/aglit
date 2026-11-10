const { test } = require('node:test');
const assert = require('node:assert/strict');
const { scopedCodexHistoryRequest } = require('./codex-scoped-history.cjs');

test('shared-index pagination exposes only original rollouts, including across foreign pages', async () => {
  const pages = {
    first: { data: [{ id: 'other', path: '/personal/sessions/other.jsonl' }], nextCursor: 'second' },
    second: { data: [{ id: 'own', path: '/chat/sessions/own.jsonl' }], nextCursor: 'third' },
    third: { data: [{ id: 'sibling', path: '/chat-other/sessions/other.jsonl' }], nextCursor: null },
  };
  const read = scopedCodexHistoryRequest(async (_method, params) => pages[params.cursor ?? 'first'], '/chat');
  const result = await read('thread/list', { limit: 2 });
  assert.deepEqual(result.data.map(thread => thread.id), ['own']);
  assert.equal(result.nextCursor, null);
});

test('foreign and traversed rollout paths cannot authorize a read or timeline', async () => {
  for (const method of ['thread/read', 'thread/turns/list', 'thread/items/list', 'thread/timeline/list']) {
    for (const file of ['/personal/sessions/private.jsonl', '/chat/../personal/private.jsonl']) {
      const calls = [];
      const read = scopedCodexHistoryRequest(async (method, params) => {
        calls.push({ method, params });
        return { thread: { id: 'foreign', path: file } };
      }, '/chat');
      await assert.rejects(read(method, { threadId: 'foreign', includeTurns: true }), /another home/);
      assert.deepEqual(calls, [{ method: 'thread/read', params: { threadId: 'foreign', includeTurns: false } }]);
    }
  }
});

test('the same native thread remains readable and a changed owner is rejected', async () => {
  let changed = false;
  const read = scopedCodexHistoryRequest(async (_method, params) => ({ thread: {
    id: 'own', path: changed && params.includeTurns ? '/foreign/session.jsonl' : '/chat/sessions/own.jsonl',
    ...(params.includeTurns ? { turns: [{ id: 'turn' }] } : {}),
  } }), '/chat');
  assert.equal((await read('thread/read', { threadId: 'own', includeTurns: true })).thread.turns[0].id, 'turn');
  changed = true;
  await assert.rejects(read('thread/read', { threadId: 'own', includeTurns: true }), /owner changed/);
  await assert.rejects(read('thread/resume', { threadId: 'own' }), /readonly/);
});

test('a nonprogressing native cursor is bounded', async () => {
  const read = scopedCodexHistoryRequest(async () => ({ data: [], nextCursor: 'again' }), '/chat');
  await assert.rejects(read('thread/list', {}), /cursor/);
});

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { spawn } = require('node:child_process');
const http = require('node:http');

// Run the actual preparation function with a temporary OS home, without loading
// the application's enrollment/services graph or accessing original chat data.
function preparation(userHome, version = 'codex-cli 0.166.0') {
  const file = path.join(__dirname, '../src/node/conversations/native-session-history.ts');
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  let declaration;
  const visit = node => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'prepareNativeHistoryExecutionHome') declaration = node;
    else ts.forEachChild(node, visit);
  };
  visit(source);
  const code = ts.transpileModule(declaration.getText(source), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return vm.runInNewContext(code + '\nprepareNativeHistoryExecutionHome', {
    fs, path, os: { homedir: () => userHome }, process,
    deviceNativeResumeSupported: true, execFileSync: () => version,
    nativeHistoryExecutable: () => 'reviewed-native-codex', scopeDenied: message => Error(message),
    canonicalDirectory: directory => {
      if (fs.realpathSync(directory) !== directory || !fs.lstatSync(directory).isDirectory()) throw Error('Original directory required');
      return directory;
    },
  });
}
function temporaryScope(root) {
  const sessionPath = path.join(root, 'aglit-session');
  const home = path.join(sessionPath, '.codex-home', '.codex');
  fs.mkdirSync(home, { recursive: true });
  return { sessionPath, originalCodexHome: home, assertCurrent: async () => {} };
}

test('new Mac chats share the OS user index and writer locks, preserving private config', { skip: process.platform !== 'darwin' }, async () => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'aglit-history-index-'));
  try {
    const scope = temporaryScope(root), home = scope.originalCodexHome;
    fs.writeFileSync(path.join(home, 'config.toml'), 'private tools');
    const shared = await preparation(root)(scope, home);
    assert.equal(shared, path.join(root, '.codex'));
    assert.equal(fs.realpathSync(path.join(home, 'thread-writer-locks')), path.join(shared, 'thread-writer-locks'));
    assert.equal(fs.readFileSync(path.join(home, 'config.toml'), 'utf8'), 'private tools');
    assert.equal(await preparation(root)(scope, home), shared);
    await assert.rejects(preparation(root)(scope, root), /private native execution home/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('existing private writers and unqualified binaries retain their original index', { skip: process.platform !== 'darwin' }, async () => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'aglit-history-index-'));
  try {
    const scope = temporaryScope(root), locks = path.join(scope.originalCodexHome, 'thread-writer-locks');
    fs.mkdirSync(locks);
    fs.writeFileSync(path.join(locks, 'original-writer'), 'preserve');
    assert.equal(await preparation(root)(scope, scope.originalCodexHome), undefined);
    assert.equal(fs.readFileSync(path.join(locks, 'original-writer'), 'utf8'), 'preserve');
    assert.equal(await preparation(root, 'codex-cli 0.142.0')(scope, scope.originalCodexHome), undefined);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

function nativeServer(binary, root, home, index, url) {
  const child = spawn(binary, ['app-server', ...(url ? ['-c', 'model_provider="openai"',
    '-c', 'cli_auth_credentials_store="ephemeral"', '-c', 'openai_base_url=' + JSON.stringify(url)] : [])], {
    env: { PATH: process.env.PATH, HOME: root, CODEX_HOME: home, CODEX_SQLITE_HOME: index }, stdio: 'pipe',
  });
  child.stderr.resume();
  const closed = new Promise(resolve => child.once('close', resolve));
  const pending = new Map();
  let sequence = 0, buffer = '', turnCompleted = false;
  const fail = error => { for (const item of pending.values()) { clearTimeout(item.timer); item.reject(error); } pending.clear(); };
  child.once('error', fail);
  child.once('close', () => fail(Error('Native test server closed')));
  child.stdout.on('data', bytes => {
    buffer += bytes;
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
      let message; try { message = JSON.parse(line); } catch { continue; }
      if (message.method === 'turn/completed') turnCompleted = true;
      const item = pending.get(message.id);
      if (!item) continue;
      pending.delete(message.id); clearTimeout(item.timer);
      message.error ? item.reject(Error(JSON.stringify(message.error))) : item.resolve(message.result);
    }
  });
  return {
    get turnCompleted() { return turnCompleted; },
    request(method, params) {
      return new Promise((resolve, reject) => {
        const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(Error('Native test timeout: ' + method)); }, 10000);
        pending.set(id, { resolve, reject, timer });
        child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
      });
    },
    async close() { child.kill(); await closed; },
  };
}

test('native Aglit writer is discoverable/readable from default Codex and private history after restart', {
  skip: !process.env.AGLIT_CODEX_TEST_EXECUTABLE, timeout: 20000,
}, async () => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'aglit-history-native-'));
  const servers = [];
  // No account, credential, external model or paid request is used.
  let routedRequests = 0;
  const observedRequests = [];
  const mock = http.createServer((request, response) => {
    observedRequests.push({ method: request.method, path: request.url, authorized: request.headers.authorization === 'Bearer aglit-history-test' });
    if (request.method === 'GET' && request.url === '/connections/test/v1/responses' && request.headers.authorization === 'Bearer aglit-history-test') {
      response.writeHead(426); response.end(); return;
    }
    if (request.method !== 'POST' || request.url !== '/connections/test/v1/responses' || request.headers.authorization !== 'Bearer aglit-history-test') {
      response.writeHead(404); response.end(); return;
    }
    routedRequests++;
    const item = { id: 'msg_test', type: 'message', role: 'assistant',
      content: [{ type: 'output_text', text: 'Shared history reply', annotations: [] }] };
    const events = [
      { type: 'response.created', response: { id: 'resp_test' } },
      { type: 'response.output_item.added', item: { ...item, content: [] }, output_index: 0 },
      { type: 'response.output_text.delta', delta: 'Shared history reply', item_id: item.id, output_index: 0, content_index: 0 },
      { type: 'response.output_item.done', item, output_index: 0 },
      { type: 'response.completed', response: { id: 'resp_test', status: 'completed', output: [item] } },
    ];
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''));
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  try {
    const scope = temporaryScope(root), home = scope.originalCodexHome;
    const index = await preparation(root)(scope, home);
    assert.equal(typeof index, 'string');
    const start = async (home, index, writing = false) => {
      const server = nativeServer((home === index && process.env.AGLIT_CODEX_TEST_READER) || process.env.AGLIT_CODEX_TEST_EXECUTABLE,
        root, home, index, writing ? 'http://127.0.0.1:' + mock.address().port + '/connections/test/v1' : undefined);
      servers.push(server);
      await server.request('initialize', { clientInfo: { name: 'aglit_history_regression', version: '1' }, capabilities: { experimentalApi: true } });
      return server;
    };
    // Simulate the desktop having already initialized its own state database.
    const desktop = await start(index, index);
    await desktop.close(); servers.splice(servers.indexOf(desktop), 1);
    const writer = await start(home, index, true);
    await writer.request('account/login/start', { type: 'apiKey', apiKey: 'aglit-history-test' });
    const { thread } = await writer.request('thread/start', { cwd: root });
    await writer.request('turn/start', { threadId: thread.id, input: [{ type: 'text', text: 'Aglit shared history regression', text_elements: [] }] });
    const options = { modelProviders: [], sourceKinds: ['cli', 'vscode', 'exec', 'appServer', 'unknown'], limit: 50 };
    const deadline = Date.now() + 5000;
    while (true) {
      const page = await writer.request('thread/list', options);
      if (writer.turnCompleted && page.data.some(item => item.id === thread.id) &&
          fs.readFileSync(thread.path, 'utf8').includes('Aglit shared history regression')) break;
      assert.ok(Date.now() < deadline, 'Native writer persisted the original chat: ' + JSON.stringify({ observedRequests, completed: writer.turnCompleted, indexed: page.data.length }));
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    await writer.close(); servers.splice(servers.indexOf(writer), 1);
    assert.ok(routedRequests > 0, 'The selected local connection served the turn');
    for (const readerHome of [index, home]) {
      const reader = await start(readerHome, readerHome);
      const page = await reader.request('thread/list', options);
      assert.ok(page.data.some(item => item.id === thread.id), 'Original native thread remains discoverable');
      if (readerHome === index) {
        const stateOnly = await reader.request('thread/list', { limit: 50, useStateDbOnly: true });
        assert.ok(stateOnly.data.some(item => item.id === thread.id), 'Default Codex provider can find the thread in its index');
      }
      const result = await reader.request('thread/read', { threadId: thread.id, includeTurns: true });
      assert.equal(result.thread.path, thread.path);
      assert.equal(result.thread.id, thread.id);
      assert.ok(fs.readFileSync(result.thread.path, 'utf8').includes('Aglit shared history regression'));
      await reader.close(); servers.splice(servers.indexOf(reader), 1);
    }
  } finally {
    for (const server of servers) await server.close();
    await new Promise(resolve => mock.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
