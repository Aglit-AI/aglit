const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const ts = require('typescript');
const filename = require.resolve('./chatRouteTarget.ts');
const loaded = new Module(filename, module);
loaded.filename = filename; loaded.paths = module.paths;
loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, filename);
const { resolveChatRouteTarget } = loaded.exports;
const source = { deviceId: 'original-device', employeeId: 'original-employee' };
const destination = { deviceId: 'destination-device', employeeId: 'destination-employee', sessionId: 'fork-chat' };
test('old chat links reauthorize the destination instead of reopening the original chat', async () => {
  const reads = [];
  const result = await resolveChatRouteTarget('original-chat', source, {
    readSession: async (id, scope) => { reads.push([id, scope.deviceId]); return id === 'original-chat' ? destination : true; },
    findTasks: async () => { throw Error('A direct chat must not search tasks'); },
  });
  assert.deepEqual(result, destination);
  assert.deepEqual(reads, [['original-chat', source.deviceId], ['fork-chat', destination.deviceId]]);
});
test('a forwarded destination denied by authentication never mounts', async () => {
  const result = await resolveChatRouteTarget('original-chat', source, {
    readSession: async id => id === 'original-chat' ? destination : false, findTasks: async () => [],
  });
  assert.equal(result, null);
});
test('task tickets follow the current chat target and its later reassignment', async () => {
  const final = { ...destination, sessionId: 'second-fork', deviceId: 'third-device' };
  const result = await resolveChatRouteTarget('AGLE-1', source, {
    readSession: async id => id === 'AGLE-1' ? false : id === 'fork-chat' ? final : true,
    findTasks: async () => [{ id: 'task-id', ticketId: 'AGLE-1', chatTarget: destination }],
  });
  assert.deepEqual(result, final);
});
test('cycles and excessive forwarding are bounded', async () => {
  let count = 0;
  const result = await resolveChatRouteTarget('original-chat', source, {
    readSession: async () => { count++; return destination; }, findTasks: async () => [],
  });
  assert.equal(result, null); assert.equal(count, 2);
});
