const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const source = fs.readFileSync(path.join(__dirname, 'credential-autofill.js'), 'utf8');
test('real Chromium isolated-world local login handles a two-step form and blocks unsafe destinations', async () => {
  const browser = await chromium.launch({ headless: true, channel: process.env.AGLIT_AUTOFILL_TEST_BROWSER_CHANNEL || 'chrome' });
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<form method="post"><input type=email name=email><button>Next</button></form>' }));
    await page.goto('https://login.example.test');
    const cdp = await page.context().newCDPSession(page);
    const tree = await cdp.send('Page.getFrameTree');
    const world = await cdp.send('Page.createIsolatedWorld', { frameId: tree.frameTree.frame.id, worldName: 'aglit-autofill-test' });
    const run = async submit => {
      await cdp.send('Runtime.evaluate', { contextId: world.executionContextId, expression: source });
      const r = await cdp.send('Runtime.evaluate', { contextId: world.executionContextId, returnByValue: true,
        expression: `AGLIT_FILL_MANAGED_LOGIN(${JSON.stringify({ origin: 'https://login.example.test', username: 'alice@example.test', password: 'synthetic-secret', submit })})` });
      return r.result.value;
    };
    await page.evaluate(() => { document.querySelector('form').addEventListener('submit', event => {
      event.preventDefault(); document.querySelector('form').innerHTML = '<input type=hidden name=email value="alice@example.test"><input type=password autocomplete=current-password><button>Sign in</button>';
    }, { once: true }); });
    assert.equal((await run(true)).submitted, true);
    await page.evaluate(() => document.querySelector('form').addEventListener('submit', event => { event.preventDefault(); document.body.dataset.signedIn = 'synthetic'; }));
    const result = await run(true); assert.equal(result.filledPassword, true); assert.equal(result.submitted, true);
    assert.equal(await page.getAttribute('body', 'data-signed-in'), 'synthetic');
    assert.equal(JSON.stringify(result).includes('synthetic-secret'), false);
    await page.evaluate(() => { document.querySelector('input[type=password]').value = ''; document.querySelector('form').action = 'https://evil.test'; });
    assert.equal((await run(true)).ok, false); assert.equal(await page.inputValue('input[type=password]'), '');
    await cdp.detach();
  } finally { await browser.close(); }
});

test('Google form-less password step works in Chromium isolated world with account revalidation', async () => {
  const browser = await chromium.launch({ headless: true, channel: process.env.AGLIT_AUTOFILL_TEST_BROWSER_CHANNEL || 'chrome' });
  try {
    const page = await browser.newPage();
    const origin = new URL('https://' + 'accounts.google.com').origin;
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body:
      '<div role="link">alice@example.test</div><input name="Passwd" type="password" autocomplete="current-password"><button type="button">Next</button><button type="button">Try another way</button>' }));
    await page.goto(origin + '/v3/signin/challenge/pwd');
    await page.evaluate(() => {
      document.querySelector('button').addEventListener('click', () => {
        document.body.dataset.submitted = document.querySelector('input').value === 'synthetic-secret' ? 'yes' : 'no';
      });
    });
    const cdp = await page.context().newCDPSession(page);
    const tree = await cdp.send('Page.getFrameTree');
    const world = await cdp.send('Page.createIsolatedWorld', { frameId: tree.frameTree.frame.id, worldName: 'aglit-google-login-test' });
    await cdp.send('Runtime.evaluate', { contextId: world.executionContextId, expression: source });
    const run = async submit => {
      const r = await cdp.send('Runtime.evaluate', { contextId: world.executionContextId, returnByValue: true,
        expression: `AGLIT_FILL_MANAGED_LOGIN(${JSON.stringify({ origin, username: 'alice@example.test', password: 'synthetic-secret', submit })})` });
      return r.result.value;
    };
    assert.equal((await run(false)).filledPassword, true);
    assert.equal(await page.getAttribute('body', 'data-submitted'), null);
    const result = await run(true);
    assert.equal(result.submitted, true);
    assert.equal(await page.getAttribute('body', 'data-submitted'), 'yes');
    assert.equal(JSON.stringify(result).includes('synthetic-secret'), false);
    await page.evaluate(() => {
      document.querySelector('input').value = '';
      document.querySelector('[role=link]').textContent = 'bob@example.test';
      delete document.body.dataset.submitted;
    });
    assert.equal((await run(true)).ok, false);
    assert.equal(await page.inputValue('input'), '');
    assert.equal(await page.getAttribute('body', 'data-submitted'), null);
    await cdp.detach();
  } finally { await browser.close(); }
});
