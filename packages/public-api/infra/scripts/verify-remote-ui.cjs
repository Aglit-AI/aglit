const console = require('node:console');
const { setTimeout } = require('node:timers');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// Snapshot before upload: concurrent local rebuilds must not change our expectation.
function snapshotRemoteUi(root) {
  const assets = new Map();
  for (const entry of ['index.html', 'chat.html']) {
    const html = readFileSync(path.join(root, entry), 'utf8');
    const matches = [
      ...html.matchAll(
        /(?:src|href)=["'](?:\.\/|\/)?(?:remote-access\/)?(assets\/[A-Za-z0-9_.-]+\.(?:js|css))["']/g
      ),
    ];
    if (!matches.length) throw new Error('No UI entry assets found in ' + entry);
    for (const [, asset] of matches) {
      assets.set(asset, digest(readFileSync(path.join(root, asset))));
    }
  }
  if (assets.size > 16) throw new Error('Unexpected number of UI entry assets');
  return [...assets].map(([asset, sha256]) => ({ asset, sha256 }));
}

async function download(url) {
  const { stdout } = await run(
    'curl',
    [
      '--fail',
      '--silent',
      '--show-error',
      '--max-time',
      '20',
      '--proto',
      '=https',
      '--write-out',
      '%{http_code}',
      url,
    ],
    { encoding: 'buffer', maxBuffer: 32 * 1024 * 1024 }
  );
  const status = stdout.subarray(-3).toString();
  if (status !== '200') throw new Error('HTTP ' + status + ' is not ready');
  return stdout.subarray(0, -3);
}

async function verifyRemoteUi(
  snapshot,
  {
    read = download,
    attempts = 3,
    pause = () => new Promise(resolve => setTimeout(resolve, 2000)),
  } = {}
) {
  if (!snapshot.length) throw new Error('Cannot verify an empty UI asset snapshot');
  for (const { asset, sha256 } of snapshot) {
    let failure;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const bytes = await read('https://console.aglit.ai/remote-access/' + asset);
        if (digest(bytes) !== sha256) throw new Error('deployed content differs from build');
        failure = null;
        break;
      } catch (error) {
        failure = error;
        if (attempt + 1 < attempts) await pause();
      }
    }
    if (failure)
      throw new Error('Production UI verification failed for ' + asset + ': ' + failure.message);
  }
  console.log('[remote-ui] PASS: production matches ' + snapshot.length + ' built entry assets');
}
module.exports = { snapshotRemoteUi, verifyRemoteUi };
