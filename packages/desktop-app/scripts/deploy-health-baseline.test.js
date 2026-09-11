const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const test = require('node:test');

const { startManagedDeviceHealthSampler } = require('./deploy');

test('packaging cannot proceed until the initial health response is recorded', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-health-baseline-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const outputPath = path.join(dir, 'health.ndjson');
  let deliverResponse;
  t.mock.method(https, 'get', (_url, _options, callback) => {
    const request = new EventEmitter();
    deliverResponse = () => {
      const response = new PassThrough();
      response.statusCode = 200;
      callback(response);
      response.end(JSON.stringify({ status: 'ok' }));
    };
    return request;
  });
  let ready = false;
  const pending = startManagedDeviceHealthSampler({
    hosts: [{ platform: 'mac', devices: [{ deviceId: 'baseline-device' }] }],
    outputPath,
  }).then(sampler => {
    ready = true;
    return sampler;
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ready, false);
  deliverResponse();
  const sampler = await pending;
  try {
    const record = JSON.parse(fs.readFileSync(outputPath, 'utf8').trim());
    assert.equal(record.deviceId, 'baseline-device');
    assert.equal(record.ok, true);
  } finally {
    await sampler.stop();
  }
});
