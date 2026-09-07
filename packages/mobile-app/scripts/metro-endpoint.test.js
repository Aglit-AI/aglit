const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { isProjectMetroRunning } = require('./metro-endpoint');

test('only reuse a healthy Metro belonging to the requested workspace', async t => {
  const server = http.createServer((req, res) => {
    if (req.url === '/status') return res.end('packager-status:running');
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({ extra: { expoClient: { _internal: { projectRoot: '/project/mobile' } } } })
    );
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const url = `http://127.0.0.1:${server.address().port}`;
  assert.equal(await isProjectMetroRunning(url, '/project/mobile'), true);
  assert.equal(await isProjectMetroRunning(url, '/other/mobile'), false);
});
