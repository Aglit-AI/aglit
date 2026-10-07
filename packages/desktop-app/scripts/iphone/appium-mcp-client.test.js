const assert = require('node:assert/strict');
const test = require('node:test');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { AppiumMcpClient } = require('./appium-mcp-client');

function fakeChild(onMessage) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.stdin.on('data', bytes => onMessage(JSON.parse(bytes.toString()), child));
  child.kill = () => {
    child.killed = true;
    child.stdout.end();
    child.stderr.end();
    setImmediate(() => child.emit('exit', 0, 'SIGTERM'));
  };
  return child;
}

function reply(child, message, result = {}) {
  child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n');
}

test('concurrent requests wait for the same completed initialization', async () => {
  let initialize;
  let child;
  let spawns = 0;
  const messages = [];
  const client = new AppiumMcpClient({ spawn: () => {
    spawns++;
    child = fakeChild(message => {
      messages.push(message.method);
      if (message.method === 'initialize') initialize = message;
      else if (message.id) reply(child, message, { tools: [] });
    });
    return child;
  } });
  try {
    const start = client.start();
    const list = client.listTools();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(messages, ['initialize']);
    reply(child, initialize);
    await Promise.all([start, list]);
    assert.equal(spawns, 1);
    assert.deepEqual(messages, ['initialize', 'notifications/initialized', 'tools/list']);
  } finally {
    await client.close();
  }
});

test('a failed handshake closes its process and a later request initializes a fresh process', async () => {
  const children = [];
  const client = new AppiumMcpClient({ requestTimeoutMs: 20, spawn: () => {
    const index = children.length;
    const child = fakeChild((message, current) => {
      if (index && message.id) reply(current, message, { tools: [] });
    });
    children.push(child);
    return child;
  } });
  try {
    await assert.rejects(client.start(), /initialize timed out/);
    assert.equal(children[0].killed, true);
    assert.equal(client.child, null);
    assert.equal(client.pending.size, 0);
    assert.deepEqual(await client.listTools(), { tools: [] });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(children.length, 2);
    assert.equal(client.child, children[1]);
    assert.equal(client.initialized, true);
  } finally {
    await client.close();
  }
});
