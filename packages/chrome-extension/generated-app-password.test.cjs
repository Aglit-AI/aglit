const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const source = fs.readFileSync(path.join(__dirname, 'generated-app-password.js'), 'utf8');
const username = 'alice@example.test',
  senderEmail = 'team@example.test',
  secret = 'abcdefghijklmnop';
const sourceHtml =
  '<a aria-label="Google Account: Alice (alice@example.test)"></a><div role="dialog"><h2 class="XfTrZ">' +
  [...secret].map(letter => '<span>' + letter + '</span>').join('') +
  '</h2></div>';
const formHtml =
  '<form method="post"><input type="hidden" name="cfa" value="team@example.test">' +
  '<input name="cfsl" value="alice@example.test"><input name="cfss" value="smtp.gmail.com">' +
  '<select name="cfsp"><option selected>587</option></select><input type="radio" name="sm587" value="2" checked>' +
  '<input name="cfsw" type="password"><button type="submit">Add Account</button></form>';
function fixture(html, url) {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' });
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 120, height: 24 });
  dom.window.eval(source);
  return dom;
}
test('source requires the exact Google account, main-frame route and one generated dialog', () => {
  for (const [html, url, expected] of [
    [sourceHtml, 'https://myaccount.google.com/u/0/apppasswords', secret],
    [sourceHtml, 'https://myaccount.google.com.evil.test/u/0/apppasswords', null],
    [sourceHtml, 'http://myaccount.google.com/u/0/apppasswords', null],
    [sourceHtml, 'https://myaccount.google.com/u/0/security', null],
    [
      sourceHtml.replace('alice@example.test', 'bob@example.test'),
      'https://myaccount.google.com/u/0/apppasswords',
      null,
    ],
    [sourceHtml + sourceHtml, 'https://myaccount.google.com/u/0/apppasswords', null],
    [sourceHtml.replace('XfTrZ', 'unknown'), 'https://myaccount.google.com/u/0/apppasswords', null],
  ]) {
    const dom = fixture(html, url);
    try {
      assert.equal(dom.window.AGLIT_READ_GOOGLE_APP_PASSWORD({ username }), expected);
    } finally {
      dom.window.close();
    }
  }
});
test('hidden generated dialogs and embedded frames are denied', () => {
  for (const attribute of ['hidden', 'inert', 'aria-hidden="true"', 'style="opacity:0"', 'style="display:none"']) {
    const dom = fixture(sourceHtml.replace('<div role="dialog">', '<div role="dialog" ' + attribute + '>'),
      'https://myaccount.google.com/u/0/apppasswords');
    try { assert.equal(dom.window.AGLIT_READ_GOOGLE_APP_PASSWORD({ username }), null); }
    finally { dom.window.close(); }
  }
  const ctx = { top: {}, self: {}, location: { origin: 'https://myaccount.google.com' } };
  vm.createContext(ctx); vm.runInContext(source, ctx);
  assert.equal(ctx.AGLIT_READ_GOOGLE_APP_PASSWORD({ username }), null);
  assert.equal(ctx.AGLIT_FILL_GOOGLE_SEND_AS({ username, senderEmail }).ok, false);
});

test('destination fills once without submission or secret in the result', () => {
  const dom = fixture(formHtml, 'https://mail.google.com/mail/u/0/');
  try {
    let submissions = 0;
    dom.window.document.querySelector('form').addEventListener('submit', () => submissions++);
    const run = validateOnly =>
      dom.window.AGLIT_FILL_GOOGLE_SEND_AS({
        username,
        senderEmail,
        accountIndex: '0',
        value: secret,
        validateOnly,
      });
    assert.equal(run(true).ok, true);
    assert.equal(dom.window.document.querySelector('[type=password]').value, '');
    const result = run(false);
    assert.equal(result.ok, true);
    assert.equal(JSON.stringify(result).includes(secret), false);
    assert.equal(dom.window.document.querySelector('[type=password]').value, secret);
    assert.equal(submissions, 0);
    assert.equal(run(false).ok, false);
  } finally {
    dom.window.close();
  }
});
test('unsafe alias, SMTP settings, account slot and destination never receive a secret', () => {
  const variants = [
    formHtml.replace('team@example.test', 'other@example.test'),
    formHtml.replace('alice@example.test', 'bob@example.test'),
    formHtml.replace('smtp.gmail.com', 'smtp.evil.test'),
    formHtml.replace('587</option>', '25</option>'),
    formHtml.replace('value="2" checked', 'value="0" checked'),
    formHtml.replace('method="post"', 'method="get"'),
    formHtml.replace('method="post"', 'method="post" action="https://evil.test"'),
    formHtml.replace('method="post"', 'method="post" target="_blank"'),
    formHtml.replace('type="submit"', 'type="submit" formaction="https://evil.test"'),
    formHtml.replace('type="password"', 'type="password" disabled'),
    formHtml.replace('method="post"', 'method="post" hidden'),
    formHtml + formHtml,
  ];
  for (const [html, url] of [
    ...variants.map(html => [html, 'https://mail.google.com/mail/u/0/']),
    [formHtml, 'https://mail.google.com/mail/u/1/'],
    [formHtml, 'https://mail.google.com.evil.test/mail/u/0/'],
  ]) {
    const dom = fixture(html, url);
    try {
      assert.equal(
        dom.window.AGLIT_FILL_GOOGLE_SEND_AS({
          username,
          senderEmail,
          accountIndex: '0',
          value: secret,
        }).ok,
        false
      );
      assert.equal(dom.window.document.querySelector('[type=password]').value, '');
    } finally {
      dom.window.close();
    }
  }
});
test('destination is revalidated after page input handlers', () => {
  const dom = fixture(formHtml, 'https://mail.google.com/mail/u/0/');
  try {
    const field = dom.window.document.querySelector('[type=password]');
    field.addEventListener('input', () => {
      dom.window.document.querySelector('form').action = 'https://evil.test';
    });
    assert.equal(
      dom.window.AGLIT_FILL_GOOGLE_SEND_AS({
        username,
        senderEmail,
        accountIndex: '0',
        value: secret,
      }).ok,
      false
    );
    assert.equal(field.value, '');
  } finally {
    dom.window.close();
  }
});
test('native transfer preflights before reading and returns only metadata; recording is denied', async () => {
  const background = fs.readFileSync(path.join(__dirname, 'background.js'), 'utf8');
  const handler = background.slice(
    background.indexOf('async function handleGoogleAppPasswordTransfer('),
    background.indexOf('// Auto-connect on startup')
  );
  const calls = [],
    message = { sourceTabId: 10, tabId: 20, username, senderEmail };
  let safeDestination = true;
  const ctx = {
    URL,
    state: { actionRecording: null, recordingIndicatorTabIds: new Set() },
    AGLIT_FILL_GOOGLE_SEND_AS: () => {},
    AGLIT_READ_GOOGLE_APP_PASSWORD: () => {},
    chrome: {
      tabs: {
        get: async id => ({
          url:
            id === 10
              ? 'https://myaccount.google.com/u/0/apppasswords'
              : 'https://mail.google.com/mail/u/0/',
        }),
      },
      scripting: {
        executeScript: async request => {
          calls.push(request);
          assert.equal(request.world, 'ISOLATED');
          assert.deepEqual(Array.from(request.target.frameIds), [0]);
          return [
            {
              frameId: 0,
              result: request.target.tabId === 10 ? secret : { ok: safeDestination, value: secret },
            },
          ];
        },
      },
    },
  };
  vm.createContext(ctx);
  vm.runInContext(handler, ctx);
  safeDestination = false;
  assert.equal((await ctx.handleGoogleAppPasswordTransfer(message)).ok, false);
  assert.equal(calls.length, 1);
  safeDestination = true;
  calls.length = 0;
  const result = await ctx.handleGoogleAppPasswordTransfer(message);
  assert.equal(result.ok, true);
  assert.equal(result.submitted, false);
  assert.equal(calls.length, 3);
  assert.equal(JSON.stringify(result).includes(secret), false);
  ctx.state.recordingIndicatorTabIds.add(10);
  calls.length = 0;
  assert.equal((await ctx.handleGoogleAppPasswordTransfer(message)).ok, false);
  assert.equal(calls.length, 0);
  assert.equal(
    (await ctx.handleGoogleAppPasswordTransfer({ ...message, sourceTabId: 20 })).ok,
    false
  );
});
