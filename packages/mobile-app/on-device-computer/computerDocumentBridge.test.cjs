const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { transformSync } = require('esbuild');

function load(file, imports = {}) {
  const module = { exports: {} };
  const source = transformSync(readFileSync(resolve(__dirname, file), 'utf8'), { loader: 'ts', format: 'cjs' });
  new Function('module', 'exports', 'require', source.code)(module, module.exports, name => {
    assert.ok(Object.hasOwn(imports, name), `Unexpected import: ${name}`);
    return imports[name];
  });
  return module.exports;
}

const contract = '../../host-setup-shared/src/contracts/mobile-computers';
const { createComputerDocumentBridge } = load('./computerDocumentBridge.ts', {
  [contract]: load(`${contract}.ts`),
  '../utils/mobileWebViewSecurity': {},
});
const origin = 'https://example.invalid';
function event(document, method, payload, id = 'computer-1') {
  return { nativeEvent: { url: origin, data: JSON.stringify({
    type: 'aglit-mobile-computers', version: 1, token: 'account-capability', document,
    id: method === 'hello' ? 'bootstrap' : id, method, payload,
  }) } };
}

for (const reset of [false, true]) {
  test(`a stale document response cannot release the current document's request slot (reset=${reset})`, async () => {
    const oldDocument = 'a'.repeat(32), newDocument = 'b'.repeat(32);
    const responses = [];
    const oldList = Promise.withResolvers(), newList = Promise.withResolvers();
    const bridge = createComputerDocumentBridge({
      origin, token: 'account-capability', current: () => true, send: value => responses.push(value),
      computers: { list: () => oldList.promise, listRemote: () => newList.promise },
    });
    await bridge.handle(event(oldDocument, 'hello'));
    const previous = bridge.handle(event(oldDocument, 'list'));
    if (reset) bridge.reset();
    await bridge.handle(event(newDocument, 'hello'));
    const current = bridge.handle(event(newDocument, 'listRemote'));
    await bridge.handle(event(newDocument, 'hello'));
    oldList.resolve({ computers: [{ id: 'legacy', name: 'Stale' }] });
    await previous;
    assert.deepEqual(responses, []);
    newList.resolve({ employees: [{ id: 'desktop', name: 'Current' }] });
    await current;
    assert.equal(responses.length, 1);
    assert.match(responses[0], /"name":"Current"/);
  });
}

test('an overlapping phone and remote ID invokes the originating capability', async () => {
  const document = 'a'.repeat(32), owner = { id: '01234567-89ab-cdef-0123-456789abcdef' };
  const selections = [];
  const bridge = createComputerDocumentBridge({
    origin, token: 'account-capability', current: () => true, send() {},
    computers: {
      select: async ({ id }) => selections.push(['phone', id]),
      selectRemote: async ({ id }) => selections.push(['remote', id]),
    },
  });
  await bridge.handle(event(document, 'hello'));
  await bridge.handle(event(document, 'select', owner));
  await bridge.handle(event(document, 'selectRemote', owner, 'computer-2'));
  assert.deepEqual(selections, [['phone', owner.id], ['remote', owner.id]]);
});
