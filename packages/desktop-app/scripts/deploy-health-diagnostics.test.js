const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const test = require('node:test');
const { startManagedDeviceHealthSampler } = require('./deploy');

test('records generation failure details while still rejecting a degraded HTTP 200', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-health-diagnostics-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const outputPath = path.join(dir, 'health.ndjson');
  let requests = 0;
  let degradedRecorded;
  const degradedResponse = new Promise(resolve => {
    degradedRecorded = resolve;
  });
  const generationHealth = {
    ok: false,
    mainOk: false,
    remoteOk: true,
    error: 'main health timeout',
  };
  t.mock.method(https, 'get', (_url, _options, callback) => {
    const request = new EventEmitter();
    const degraded = ++requests > 1;
    setImmediate(() => {
      const response = new PassThrough();
      response.statusCode = 200;
      callback(response);
      response.end(
        JSON.stringify(
          degraded
            ? { status: 'degraded', generationHealth }
            : { status: 'ok', generationHealth: { ok: true, mainOk: true, remoteOk: true } }
        )
      );
      if (degraded) setImmediate(degradedRecorded);
    });
    return request;
  });
  const sampler = await startManagedDeviceHealthSampler({
    hosts: [{ platform: 'mac', devices: [{ deviceId: 'diagnostic-device' }] }],
    outputPath,
    intervalMs: 1000,
    runInWorker: false,
  });
  t.after(() => sampler.stop({ failOnOutage: false }));
  let deadline;
  try {
    await Promise.race([
      degradedResponse,
      new Promise((_, reject) => {
        deadline = setTimeout(() => reject(new Error('Expected degraded sample')), 5000);
      }),
    ]);
  } finally {
    clearTimeout(deadline);
  }
  await assert.rejects(sampler.stop(), /outage sample/);
  const samples = fs.readFileSync(outputPath, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(samples[0].ok, true);
  assert.equal(samples[1].ok, false);
  assert.equal(samples[1].statusCode, 200);
  assert.equal(samples[1].healthStatus, 'degraded');
  assert.deepEqual(samples[1].generationHealth, generationHealth);
});
