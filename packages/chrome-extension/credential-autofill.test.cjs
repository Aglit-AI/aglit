const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const source = fs.readFileSync(require('node:path').join(__dirname, 'credential-autofill.js'), 'utf8');
const normal = '<form method="post"><input name="username" autocomplete="username"><input name="password" type="password" autocomplete="current-password"><button type="submit">Sign in</button></form>';
function fixture(html = normal, url = 'https://login.example.test/') {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' });
  const win = dom.window;
  win.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 120, height: 24 });
  win.eval(source);
  let submitted = 0;
  win.HTMLFormElement.prototype.requestSubmit = function(button) { assert.equal(button.form, this); submitted++; };
  return { win, close: () => win.close(), count: () => submitted,
    fill: (submit = false) => win.AGLIT_FILL_MANAGED_LOGIN({ origin: 'https://login.example.test', username: 'alice@example.test', password: 'synthetic-local-secret', submit }) };
}
function check(html, action, url) { const f = fixture(html, url); try { action(f); } finally { f.close(); } }
test('fills locally and keeps the password out of the result', () => check(normal, f => {
  const r = f.fill(); assert.equal(r.ok, true); assert.equal(r.submitted, false);
  assert.equal(f.win.document.querySelector('[type=password]').value, 'synthetic-local-secret');
  assert.equal(JSON.stringify(r).includes('synthetic-local-secret'), false); assert.equal(f.count(), 0);
}));
test('login separately submits exactly one form step', () => check(normal, f => { assert.equal(f.fill(true).submitted, true); assert.equal(f.count(), 1); }));
test('username-only and password-only steps work without guessing another tab', () => {
  for (const html of ['<form method=post><input name=email type=email><button>Next</button></form>', '<form method=post><input type=password><button>Sign in</button></form>'])
    check(html, f => { assert.equal(f.fill(true).ok, true); assert.equal(f.count(), 1); });
});
test('denies phishing origins, subdomains, ports, IDN lookalikes and insecure pages', () => {
  for (const url of ['https://login.example.test.evil.test', 'https://child.login.example.test', 'https://login.example.test:444', 'https://lоgin.example.test', 'http://login.example.test'])
    check(normal, f => { assert.equal(f.fill(true).ok, false); assert.equal(f.win.document.querySelector('input').value, ''); assert.equal(f.count(), 0); }, url);
});
test('denies cross-origin form action and submitter overrides before filling', () => {
  for (const html of [normal.replace('<form method="post">', '<form method="post" action="https://evil.test">'), normal.replace('type="submit"', 'type="submit" formaction="https://evil.test"'), normal.replace('<form method="post">', '<form method="post" target="_blank">'), normal.replace('method="post"', 'method="get"')])
    check(html, f => { assert.equal(f.fill(true).ok, false); assert.equal(f.win.document.querySelector('[type=password]').value, ''); });
});
test('hidden or inert forms receive no credentials', () => {
  for (const attribute of ['hidden', 'inert', 'style="opacity:0"', 'style="display:none"', 'aria-hidden="true"'])
    check(normal.replace('<form method="post">', `<form method="post" ${attribute}>`), f => { assert.equal(f.fill().ok, false); assert.equal(f.win.document.querySelector('[type=password]').value, ''); });
});
test('denies competing forms, new-password forms and account switching', () => {
  for (const html of [normal + normal, normal.replace('current-password', 'new-password'), normal.replace('autocomplete="username"', 'autocomplete="username" value="bob@example.test"'), normal.replace('<input name="username" autocomplete="username">', '<input type="hidden" name="username" value="bob@example.test">')])
    check(html, f => { assert.equal(f.fill(true).ok, false); assert.equal(f.count(), 0); });
});
test('rechecks form destination after username input handlers, before password release', () => check(normal, f => {
  f.win.document.querySelector('input').addEventListener('input', () => { f.win.document.querySelector('form').action = 'https://evil.test'; });
  assert.equal(f.fill(true).ok, false); assert.equal(f.win.document.querySelector('[type=password]').value, ''); assert.equal(f.count(), 0);
}));
test('frame 0 gate rejects an embedded document', () => {
  const f = fixture(normal);
  try {
    const context = { URL, location: f.win.location, top: {}, self: {}, document: f.win.document };
    vm.createContext(context); vm.runInContext(source, context);
    assert.equal(context.AGLIT_FILL_MANAGED_LOGIN({ origin: 'https://login.example.test' }).ok, false);
  } finally { f.close(); }
});
test('submission requires an unambiguous visible submitter', () => check(normal.replace('</form>', '<button>Other submit</button></form>'), f => {
  assert.equal(f.fill(true).ok, false); assert.equal(f.count(), 0);
}));
test('native entry injects only an isolated main-frame function and sanitizes results', async () => {
  const background = fs.readFileSync(require('node:path').join(__dirname, 'background.js'), 'utf8');
  const start = background.indexOf('async function handleCredentialAutofill(');
  const handler = background.slice(start, background.indexOf('\nconnectToNativeHost();', start));
  const calls = [];
  const ctx = { URL, state: { actionRecording: null, recordingIndicatorTabIds: new Set() }, AGLIT_FILL_MANAGED_LOGIN: () => {},
    chrome: { tabs: { get: async () => ({ url: 'https://login.example.test/' }) }, scripting: { executeScript: async request => {
      calls.push(request); return [{ frameId: 0, result: { ok: true, filledPassword: true, password: 'must-not-return' } }];
    } } } };
  vm.createContext(ctx); vm.runInContext(handler, ctx);
  const message = { tabId: 42, origin: 'https://login.example.test', username: 'alice', password: 'fixture', submit: false };
  const r = await ctx.handleCredentialAutofill(message);
  assert.equal(r.ok, true); assert.equal(r.password, undefined); assert.equal(calls[0].world, 'ISOLATED');
  assert.deepEqual(Array.from(calls[0].target.frameIds), [0]);
  ctx.state.actionRecording = {}; assert.equal((await ctx.handleCredentialAutofill(message)).ok, false); assert.equal(calls.length, 1);
});
