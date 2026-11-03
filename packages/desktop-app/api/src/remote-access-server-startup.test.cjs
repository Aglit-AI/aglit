const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const { once, EventEmitter } = require('node:events');
const ts = require('typescript');

function originalStartup(WebSocketServer) {
  const file = path.join(__dirname, 'remote-access-server.ts');
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const fn = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'startRemoteAccessServer');
  const code = ts.transpileModule(fn.getText().replace('export async function', 'async function') + '\nmodule.exports = startRemoteAccessServer;', {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const marks = [], servers = [];
  const service = { markRemoteGatewayReady: value => marks.push(value) };
  const context = { module: { exports: {} }, process, console, URL, WebSocketServer,
    container: { resolve: () => service }, ChatHistoryService: class {}, setChatHistoryServiceInstance() {},
    configureRemoteAccessServerTimeouts() {}, voiceWebSocketService: { initialize() {} },
    createRemoteAccessServer: () => ({ listen(_port, host, ready) {
      // Use a real isolated OS-assigned loopback socket, never the product port.
      const server = http.createServer(); servers.push(server);
      return server.listen(0, host, ready);
    } }),
  };
  vm.runInNewContext(code, context);
  return { start: context.module.exports, marks, servers };
}

test('remote startup rejects listener initialization failure and releases its socket', async () => {
  const owner = originalStartup(class { constructor() { throw Error('Injected WebSocket initialization failure'); } });
  await assert.rejects(Promise.race([owner.start({ port: 1 }), new Promise((_, reject) => {
    const timer = setTimeout(() => reject(Error('Startup remained pending')), 1000); timer.unref();
  })]), /Injected WebSocket initialization failure/);
  if (owner.servers[0].listening) await once(owner.servers[0], 'close');
  assert.equal(owner.servers[0].listening, false);
  assert.deepEqual(owner.marks, ['initializing']);
});

test('remote startup resolves only after its WebSocket owner is initialized', async () => {
  let created = false;
  const owner = originalStartup(class extends EventEmitter { constructor() { super(); created = true; } });
  const server = await owner.start({ port: 1 });
  try {
    assert.equal(created, true);
    assert.equal(server.listening, true);
    assert.deepEqual(owner.marks, ['initializing', 'ready']);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
