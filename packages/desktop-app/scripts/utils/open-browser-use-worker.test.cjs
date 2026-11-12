const test = require('node:test');
const assert = require('node:assert/strict');
const { Worker } = require('node:worker_threads');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const esbuild = require('esbuild');

const source = readFileSync(path.resolve(__dirname, '../../api/src/services/core/open-browser-use-worker.ts'), 'utf8');
const moduleFixture = { exports: {} };
vm.runInNewContext(esbuild.transformSync(source, { loader: 'ts', format: 'cjs' }).code,
  { module: moduleFixture, exports: moduleFixture.exports });

function fixture(t) {
  const worker = new Worker(moduleFixture.exports.OPEN_BROWSER_WORKER_SOURCE, { eval: true });
  t.after(() => worker.terminate());
  const calls = [];
  let current;
  worker.on('error', error => current?.reject(error));
  worker.on('message', message => {
    if (message.type === 'native') {
      calls.push({ method: message.method, params: message.params });
      const result = message.method === 'getUserTabs' ? [{ id: 7, title: 'Inbox' }] :
        message.method === 'createTab' ? { id: 8 } : {};
      worker.postMessage({ type: 'response', id: message.id, result });
    } else if (message.type === 'result') current.resolve(message.result);
  });
  let id = 0;
  return { calls, run: code => new Promise((resolve, reject) => {
    current = { resolve, reject };
    worker.postMessage({ type: 'run', invocationId: String(++id), code });
  }) };
}

test('first discovery returns usable documentation, once, even without console output', { timeout: 5000 }, async t => {
  const f = fixture(t);
  const first = await f.run('await cua.getState();');
  assert.equal(first.isError, false);
  assert.match(first.content[0].text, /createBrowserTab\("chrome",/);
  assert.match(first.content[0].text, /browser.nameSession/);
  assert.match(first.content[1].text, /Inbox/);
  const second = await f.run('await cua.getBrowser();');
  assert.equal(second.content.some(item => /JavaScript API/.test(item.text)), false);
  const repeat = await f.run('await cua.rewriteDocumentation();');
  assert.match(repeat.content[0].text, /JavaScript API/);
});

test('session naming precedes creation and navigation through the admitted RPC', { timeout: 5000 }, async t => {
  const f = fixture(t);
  const result = await f.run('var b = await cua.getBrowser(); await b.nameSession("AGLE-42 · Attachments"); var tab = await cua.createBrowserTab("chrome", "https://mail.google.com/", {sessionName:"AGLE-42 · Attachments"});');
  assert.equal(result.isError, false, JSON.stringify(result));
  assert.deepEqual(f.calls.map(call => call.method), ['nameSession', 'nameSession', 'createTab', 'attach', 'executeCdp']);
  assert.equal(f.calls[0].params.name, 'AGLE-42 · Attachments');
  assert.equal(f.calls.at(-1).params.method, 'Page.navigate');
  assert.equal(f.calls.at(-1).params.commandParams.url, 'https://mail.google.com/');
});

test('invalid browser creation fails before any native mutation and explains the signature', { timeout: 5000 }, async t => {
  const f = fixture(t);
  const result = await f.run('await cua.createBrowserTab("https://mail.google.com/");');
  assert.equal(result.isError, true);
  assert.match(result.content.at(-1).text, /createBrowserTab\("chrome", url/);
  assert.equal(f.calls.length, 0);
});
