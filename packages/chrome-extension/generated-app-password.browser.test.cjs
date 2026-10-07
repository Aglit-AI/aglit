const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const source = fs.readFileSync(path.join(__dirname, 'generated-app-password.js'), 'utf8');
test('Chromium isolated worlds transfer a generated value without submitting or returning it', async () => {
  const browser = await chromium.launch({
    headless: true,
    channel: process.env.AGLIT_AUTOFILL_TEST_BROWSER_CHANNEL || 'chrome',
  });
  try {
    const context = await browser.newContext();
    const generated = await context.newPage(),
      destination = await context.newPage();
    const username = 'alice@example.test',
      senderEmail = 'team@example.test';
    await generated.route('**/*', route =>
      route.fulfill({
        contentType: 'text/html',
        body:
          '<a aria-label="Google Account: Alice (alice@example.test)"></a><div role="dialog"><h2 class="XfTrZ">' +
          [...'abcdefghijklmnop'].map(letter => '<span>' + letter + '</span>').join('') +
          '</h2></div>',
      })
    );
    await destination.route('**/*', route =>
      route.fulfill({
        contentType: 'text/html',
        body:
          '<form method="post"><input type="hidden" name="cfa" value="team@example.test"><input name="cfsl" value="alice@example.test">' +
          '<input name="cfss" value="smtp.gmail.com"><select name="cfsp"><option selected>587</option></select>' +
          '<input name="sm587" type="radio" value="2" checked><input name="cfsw" type="password"><button>Add Account</button></form>',
      })
    );
    await generated.goto('https://myaccount.google.com/u/0/apppasswords');
    await destination.goto('https://mail.google.com/mail/u/0/');
    await destination.evaluate(() => {
      document.querySelector('form').addEventListener('submit', event => {
        event.preventDefault();
        document.body.dataset.submitted = 'yes';
      });
    });
    const isolated = async page => {
      const cdp = await context.newCDPSession(page);
      const tree = await cdp.send('Page.getFrameTree');
      const world = await cdp.send('Page.createIsolatedWorld', {
        frameId: tree.frameTree.frame.id,
        worldName: 'aglit-generated-transfer-test',
      });
      await cdp.send('Runtime.evaluate', {
        contextId: world.executionContextId,
        expression: source,
      });
      return {
        cdp,
        evaluate: async expression =>
          (
            await cdp.send('Runtime.evaluate', {
              contextId: world.executionContextId,
              expression,
              returnByValue: true,
            })
          ).result.value,
      };
    };
    const from = await isolated(generated),
      to = await isolated(destination);
    const value = await from.evaluate(
      'AGLIT_READ_GOOGLE_APP_PASSWORD(' + JSON.stringify({ username }) + ')'
    );
    assert.equal(value, 'abcdefghijklmnop');
    const result = await to.evaluate(
      'AGLIT_FILL_GOOGLE_SEND_AS(' +
        JSON.stringify({ username, senderEmail, accountIndex: '0', value }) +
        ')'
    );
    assert.equal(result.ok, true);
    assert.equal(JSON.stringify(result).includes(value), false);
    assert.equal(await destination.inputValue('[type=password]'), value);
    assert.equal(await destination.getAttribute('body', 'data-submitted'), null);
    await destination.evaluate(() => {
      document.querySelector('[type=password]').value = '';
      document.querySelector('form').action = 'https://evil.test';
    });
    assert.equal(
      (
        await to.evaluate(
          'AGLIT_FILL_GOOGLE_SEND_AS(' +
            JSON.stringify({ username, senderEmail, accountIndex: '0', value }) +
            ')'
        )
      ).ok,
      false
    );
    assert.equal(await destination.inputValue('[type=password]'), '');
    await from.cdp.detach();
    await to.cdp.detach();
  } finally {
    await browser.close();
  }
});
