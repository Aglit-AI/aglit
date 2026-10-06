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

// Observed Google reauthentication has no forms: Passwd and Next are unassociated.
const googleOrigin = new URL('https://' + 'accounts.google.com').origin;
const googleStep = '<div role="link">alice@example.test</div><input name="Passwd" type="password" autocomplete="current-password"><button type="button">Next</button><button type="button">Try another way</button>';
function googleFixture(html = googleStep, url = googleOrigin + '/v3/signin/challenge/pwd') {
  const f = fixture(html, url);
  let clicks = 0;
  for (const button of f.win.document.querySelectorAll('button')) {
    button.addEventListener('click', () => { clicks++; });
  }
  f.clicks = () => clicks;
  f.fill = (submit = false) => f.win.AGLIT_FILL_MANAGED_LOGIN({
    origin: googleOrigin, username: 'alice@example.test', password: 'synthetic-local-secret', submit,
  });
  return f;
}
test('Google form-less password step fills and clicks Next only for login', () => {
  for (const submit of [false, true]) {
    const f = googleFixture();
    try {
      const r = f.fill(submit);
      assert.deepEqual(JSON.parse(JSON.stringify(r)), { ok: true, filledUsername: false, filledPassword: true, submitted: submit });
      assert.equal(f.win.document.querySelector('input').value, 'synthetic-local-secret');
      assert.equal(f.clicks(), submit ? 1 : 0);
      assert.equal(f.count(), 0);
      assert.equal(JSON.stringify(r).includes('synthetic-local-secret'), false);
    } finally { f.close(); }
  }
});
test('Google adapter rejects other origins and routes before password release', () => {
  for (const url of [
    'https://accounts.google.com.evil.test/v3/signin/challenge/pwd',
    'https://child.accounts.google.com/v3/signin/challenge/pwd',
    'https://accounts.google.com:444/v3/signin/challenge/pwd',
    'http://accounts.google.com/v3/signin/challenge/pwd',
    googleOrigin + '/v3/signin/challenge/totp',
    googleOrigin + '/v3/signin/challenge/pwd/extra',
  ]) {
    const f = googleFixture(googleStep, url);
    try { assert.equal(f.fill(true).ok, false); assert.equal(f.win.document.querySelector('input').value, ''); assert.equal(f.clicks(), 0); }
    finally { f.close(); }
  }
});
test('Google adapter rejects account mismatch, missing identity and ambiguous fields or controls', () => {
  for (const html of [
    googleStep.replace('alice@example.test', 'bob@example.test'),
    googleStep.replace('<div role="link">alice@example.test</div>', '<p>alice@example.test</p>'),
    googleStep + '<div role="link">alice@example.test</div>',
    googleStep + '<input type="password" name="Passwd">',
    googleStep + '<input type="email">',
    googleStep + '<button type="button">Next</button>',
    googleStep.replace('autocomplete="current-password"', 'autocomplete="new-password"'),
    googleStep.replace('name="Passwd"', 'name="other"'),
    googleStep.replace('type="password"', 'type="password" readonly'),
    googleStep.replace('type="password"', 'type="password" hidden'),
    googleStep.replace('>Next<', ' disabled>Next<'),
    googleStep.replace('>Next<', ' formtarget="_blank">Next<'),
    googleStep.replace('>Next<', ' formaction="https://evil.test/">Next<'),
    '<form method="get">' + googleStep + '</form>',
    googleStep + normal,
  ]) {
    const f = googleFixture(html);
    try { assert.equal(f.fill(true).ok, false); assert.equal(f.win.document.querySelector('input').value, ''); assert.equal(f.clicks(), 0); }
    finally { f.close(); }
  }
});
test('Google adapter revalidates account, route and controls after input handlers before submission', () => {
  for (const mutate of [
    f => { f.win.document.querySelector('[role=link]').textContent = 'bob@example.test'; },
    f => { f.win.history.replaceState(null, '', '/v3/signin/challenge/totp'); },
    f => { f.win.document.querySelector('button').disabled = true; },
    f => { f.win.document.querySelector('button').remove(); },
    f => { f.win.document.querySelector('input').autocomplete = 'new-password'; },
    f => { f.win.document.body.insertAdjacentHTML('beforeend', '<input type="password" name="Passwd">'); },
  ]) {
    const f = googleFixture();
    try {
      f.win.document.querySelector('input').addEventListener('input', () => mutate(f));
      assert.equal(f.fill(true).ok, false); assert.equal(f.clicks(), 0);
    } finally { f.close(); }
  }
});
