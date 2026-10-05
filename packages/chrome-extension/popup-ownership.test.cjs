const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, 'background.js'), 'utf8');
function harness() {
  let listener;
  const chrome = { tabs: { onCreated: {
    addListener(next) { listener = next; },
    removeListener(next) { assert.equal(listener, next); listener = undefined; },
  } } };
  const context = vm.createContext({ chrome });
  const begin = source.indexOf('async function captureCreatedClickPopups(');
  const end = source.indexOf('\nasync function handleExecuteScript(', begin);
  vm.runInContext(source.slice(begin, end), context);
  return { context, emit(tab) { listener?.(tab); }, hasListener() { return !!listener; } };
}
test('successful click records only children created by the exact opener', async () => {
  const h = harness();
  const r = await h.context.captureCreatedClickPopups(42, async () => {
    h.emit({ id: 7, windowId: 9, openerTabId: 41 });
    h.emit({ id: 8, windowId: 10, openerTabId: 42 });
    h.emit({ id: 9, openerTabId: 42 });
    return { nativeMs: 1 };
  });
  assert.equal(r.createdTabs.length, 1);
  assert.equal(r.createdTabs[0].id, 8);
  assert.equal(r.createdTabs[0].openerTabId, 42);
  assert.equal(h.hasListener(), false);
});
test('ambiguous failed click does not return a popup ownership receipt', async () => {
  const h = harness();
  await assert.rejects(h.context.captureCreatedClickPopups(42, async () => {
    h.emit({ id: 8, windowId: 10, openerTabId: 42 });
    throw new Error('mouseReleased timed out');
  }), /timed out/);
  assert.equal(h.hasListener(), false);
});
test('later unrelated popup events cannot enter an earlier click receipt', async () => {
  const h = harness();
  const r = await h.context.captureCreatedClickPopups(42, async () => ({}));
  h.emit({ id: 8, windowId: 10, openerTabId: 42 });
  assert.equal(r.createdTabs.length, 0);
});

function ownershipHarness() {
  const { stripTypeScriptTypes } = require('node:module');
  const service = fs.readFileSync(path.join(__dirname, '..', 'desktop-app', 'api', 'src',
    'services', 'core', 'browser', 'browser-automation-service.ts'), 'utf8');
  const begin = service.indexOf('  private persistCreatedPopupOwnership(');
  const end = service.indexOf('\n  private forgetExtensionOwnership(', begin);
  const context = vm.createContext({});
  vm.runInContext(stripTypeScriptTypes('class Boundary {' + service.slice(begin, end) +
    '} globalThis.Boundary = Boundary;', { mode: 'transform' }), context);
  const instance = new context.Boundary();
  const persisted = [];
  instance.extensionSessionsByTabId = new Map();
  instance.persistExtensionOwnership = record => persisted.push(record);
  const owner = { agentId: 'milly', sessionId: 'owned-session', browserType: 'chrome',
    tabId: 42, browserWindowId: 5, windowId: '5' };
  return { instance, persisted, owner };
}
test('popup receipt persists the same agent/session without changing the parent', () => {
  const h = ownershipHarness();
  h.instance.persistCreatedPopupOwnership(h.owner, 42,
    [{ id: 8, windowId: 10, openerTabId: 42 }]);
  assert.equal(h.persisted.length, 1);
  assert.equal(h.persisted[0].agentId, 'milly');
  assert.equal(h.persisted[0].sessionId, 'owned-session');
  assert.equal(h.persisted[0].tabId, 8);
  assert.equal(h.persisted[0].browserWindowId, 10);
  assert.equal(h.owner.tabId, 42);
});
test('foreign opener, malformed receipt, and another session cannot gain ownership', () => {
  const h = ownershipHarness();
  h.instance.extensionSessionsByTabId.set('8', 'another-session');
  h.instance.persistCreatedPopupOwnership(h.owner, 42, [
    { id: 8, windowId: 10, openerTabId: 42 },
    { id: 9, windowId: 10, openerTabId: 43 },
    { id: -1, windowId: 10, openerTabId: 42 },
    { id: 42, windowId: 10, openerTabId: 42 },
    null,
  ]);
  h.instance.persistCreatedPopupOwnership({ ...h.owner, tabId: 43 }, 42,
    [{ id: 10, windowId: 11, openerTabId: 42 }]);
  h.instance.persistCreatedPopupOwnership({ ...h.owner, browserType: 'safari' }, 42,
    [{ id: 10, windowId: 11, openerTabId: 42 }]);
  assert.equal(h.persisted.length, 0);
});

async function clickIntegration(success) {
  const { stripTypeScriptTypes } = require('node:module');
  const service = fs.readFileSync(path.join(__dirname, '..', 'desktop-app', 'api', 'src',
    'services', 'core', 'browser', 'browser-automation-service.ts'), 'utf8');
  const helperBegin = service.indexOf('  private persistCreatedPopupOwnership(');
  const helperEnd = service.indexOf('\n  private forgetExtensionOwnership(', helperBegin);
  const clickBegin = service.indexOf('  async clickAtCoordinates(');
  const clickEnd = service.indexOf('\n  async pressBrowserKey(', clickBegin);
  const context = vm.createContext({ console: { log() {} } });
  const compiled = stripTypeScriptTypes('class Base {} class Boundary extends Base {' +
    service.slice(helperBegin, helperEnd) + service.slice(clickBegin, clickEnd) +
    '} globalThis.Boundary = Boundary;', { mode: 'transform' });
  vm.runInContext(compiled, context);
  const instance = new context.Boundary();
  const record = { agentId: 'milly', sessionId: 'owned-session', browserType: 'chrome',
    tabId: 42, browserWindowId: 5, windowId: '5' };
  const persisted = [];
  instance.isExtensionAutomationSession = () => true;
  instance.getExtensionSession = () => record;
  instance.buildExtensionControllerMetadataForSession = async () => ({});
  instance.updateExtensionSessionTab = (_sessionId, tabId) => { assert.equal(tabId, 42); };
  instance.extensionSessionsByTabId = new Map();
  instance.persistExtensionOwnership = child => persisted.push(child);
  instance.chromeExtensionService = { dispatchMouseClick: async input => {
    assert.equal(input.tabId, 42);
    return { success, error: success ? undefined : 'unknown click outcome',
      createdTabs: [{ id: 8, windowId: 10, openerTabId: 42 }] };
  } };
  const result = await instance.clickAtCoordinates('owned-session', 10, 20);
  return { result, persisted };
}
test('successful native click carries its popup receipt into persisted ownership', async () => {
  const r = await clickIntegration(true);
  assert.equal(r.result.success, true);
  assert.equal(r.persisted.length, 1);
  assert.equal(r.persisted[0].tabId, 8);
});
test('failed native click cannot persist even a supplied popup receipt', async () => {
  const r = await clickIntegration(false);
  assert.equal(r.result.success, false);
  assert.equal(r.persisted.length, 0);
});
