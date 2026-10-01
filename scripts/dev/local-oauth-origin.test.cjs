const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const originModule = pathToFileURL(
  path.resolve(__dirname, '../../packages/types/src/local-dev-origins.ts')
).href;

function origins(extraEnv = {}) {
  const env = { ...process.env };
  for (const key of ['AGLIT_LOCAL_DESKTOP_RUNTIME_PORT', 'SERVER_PORT', 'VITE_API_PORT', 'PORT'])
    delete env[key];
  const result = execFileSync(
    process.execPath,
    [
      '--experimental-strip-types',
      '--input-type=module',
      '-e',
      `import {getAllowedLocalDesktopOrigins} from ${JSON.stringify(originModule)};
     console.log(JSON.stringify(getAllowedLocalDesktopOrigins()));`,
    ],
    { env: { ...env, ...extraEnv }, encoding: 'utf8' }
  );
  return JSON.parse(result);
}

test('default OAuth origins match isolated desktop dev and exclude the managed generation port', () => {
  const allowed = origins();
  assert.ok(allowed.includes('http://localhost:55217'));
  assert.ok(allowed.includes('http://127.0.0.1:55217'));
  assert.equal(allowed.includes('http://localhost:49217'), false);
  assert.equal(allowed.includes('http://localhost.evil.test:55217'), false);
});

test('explicit local dev runtime port overrides the default without accepting arbitrary origins', () => {
  const allowed = origins({ AGLIT_LOCAL_DESKTOP_RUNTIME_PORT: '55317' });
  assert.ok(allowed.includes('http://localhost:55317'));
  assert.equal(allowed.includes('http://localhost:55217'), false);
  assert.equal(allowed.includes('http://example.com:55317'), false);
});
