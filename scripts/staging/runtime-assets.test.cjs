'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createRetainedAssetResponder } = require('./runtime.cjs');

test('serves verified previous renderer chunks without serving previous HTML', async t => {
  const state = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'staging-retained-assets-'));
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  const priorRelease = path.join(state, 'releases', 'b');
  const priorInstall = path.join(state, 'server-install-b');
  const file = 'assets/assets/W_qEyj33.js';
  const chunk = 'export const TasksPage = () => null;';
  const digest = value => crypto.createHash('sha256').update(value).digest('hex');
  const sourceSha = 'e'.repeat(40);
  const manifest = JSON.stringify({
    sourceSha,
    files: { [file]: digest(chunk), 'assets/index.html': digest('<html>old</html>') },
  });
  fs.mkdirSync(path.join(priorRelease, 'assets', 'assets'), { recursive: true });
  fs.mkdirSync(priorInstall, { mode: 0o700 });
  fs.writeFileSync(path.join(priorRelease, file), chunk);
  fs.writeFileSync(path.join(priorRelease, 'assets', 'index.html'), '<html>old</html>');
  fs.writeFileSync(path.join(priorRelease, 'manifest.json'), manifest);
  const receipt = path.join(priorInstall, 'installation.json');
  fs.writeFileSync(receipt, JSON.stringify({
    version: 1,
    qualificationOnly: true,
    sourceSha,
    artifactSha256: digest(manifest),
  }), { mode: 0o600 });

  const serve = createRetainedAssetResponder(state, 'a', { '.js': 'application/javascript' });
  assert.equal(typeof serve, 'function');
  const server = http.createServer(async (req, res) => {
    if (await serve(req, res, req.url)) return;
    res.writeHead(404).end();
  });
  t.after(() => server.close());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const asset = origin + '/remote-access/' + file.slice('assets/'.length);

  const response = await fetch(asset);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /immutable/);
  assert.equal(await response.text(), chunk);
  assert.equal((await fetch(asset, { method: 'HEAD' })).headers.get('content-length'), String(chunk.length));
  assert.equal((await fetch(asset, { headers: { 'if-none-match': response.headers.get('etag') } })).status, 304);
  for (const url of [asset.replace('W_qEyj33', 'unknown0'), origin + '/remote-access/index.html', origin + '/assets/W_qEyj33.js']) {
    assert.equal((await fetch(url)).status, 404);
  }
  assert.equal((await fetch(asset, { method: 'POST' })).status, 404);

  fs.writeFileSync(path.join(priorRelease, file), 'tampered script');
  assert.equal((await fetch(asset)).status, 404);
  fs.writeFileSync(path.join(priorRelease, 'manifest.json'), '{}');
  assert.equal(createRetainedAssetResponder(state, 'a', {}), null);
});
