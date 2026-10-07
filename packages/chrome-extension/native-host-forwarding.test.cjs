const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, 'chrome-native-host.js'), 'utf8');
const start = source.indexOf('function handleMessage(message) {');
const end = source.indexOf('\n}', start) + 2;
test('native bridge forwards credentials as arguments only to the privileged action', () => {
  const forwarded = [];
  const context = vm.createContext({ stdinDisconnected: false, log() {},
    sendMessage: value => { forwarded.push(value); return true; }, createMessageAuth: type => ({ type }),
  });
  vm.runInContext(source.slice(start, end), context);
  const message = { type: 'credentialAutofill', tabId: 42, origin: 'https://login.example.test',
    username: 'alice', password: 'synthetic-secret', submit: false, requestId: 'r', clientRequestId: 'c' };
  assert.equal(context.handleMessage(message), true);
  for (const [key, value] of Object.entries(message)) assert.equal(forwarded[0][key], value, key);
  assert.equal(forwarded[0].code, undefined);
});
test('native bridge preserves screenshot budget, target, and focus restrictions', () => {
  const forwarded = [];
  const context = vm.createContext({ stdinDisconnected: false, log() {},
    sendMessage: value => { forwarded.push(value); return true; },
    createMessageAuth: type => ({ type }),
  });
  vm.runInContext(source.slice(start, end), context);
  const message = {type: 'captureScreenshot', tabId: 42, format: 'png', timeoutMs: 10000,
    allowFocus: false, fromSurface: false, requestId: 'request', clientRequestId: 'client'};
  assert.equal(context.handleMessage(message), true);
  for (const [key, value] of Object.entries(message)) assert.equal(forwarded[0][key], value, key);
});

test('native bridge preserves native editing commands for replacement typing', () => {
  const forwarded = [];
  const context = vm.createContext({ stdinDisconnected: false, log() {},
    sendMessage: value => { forwarded.push(value); return true; },
    createMessageAuth: type => ({ type }),
  });
  vm.runInContext(source.slice(start, end), context);
  const message = {type: 'dispatchKeyEvent', tabId: 42, keyEventType: 'rawKeyDown',
    key: 'A', modifiers: 4, commands: ['selectAll'], requestId: 'replace'};
  assert.equal(context.handleMessage(message), true);
  for (const [key, value] of Object.entries(message)) assert.equal(forwarded[0][key], value, key);
});
