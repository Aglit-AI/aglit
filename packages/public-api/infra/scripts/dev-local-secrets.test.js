'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

test('passes the session signing key to local workers through a private env file', () => {
  const source = fs.readFileSync(path.join(__dirname, 'dev-local.js'), 'utf8');
  const secretVars = source.slice(
    source.indexOf('const SECRET_VARS = ['),
    source.indexOf('const ENV_OVERRIDES = [')
  );
  const workerLaunch = source.slice(source.indexOf('function startWorker(worker)'));

  assert.match(secretVars, /'SESSION_HMAC_SECRET'/);
  assert.match(
    workerLaunch,
    /secretEnv\.push\(`\$\{secretName\}=\$\{JSON\.stringify\(value\)\}`\)/
  );
  assert.match(workerLaunch, /fs\.writeFileSync\(secretEnvPath,.*mode: 0o600/);
  assert.match(workerLaunch, /wranglerArgs\.push\('--env-file', secretEnvPath\)/);
});
