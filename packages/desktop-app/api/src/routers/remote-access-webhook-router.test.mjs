import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { Duplex } from 'node:stream';
import { IncomingMessage, ServerResponse } from 'node:http';
import test from 'node:test';

const require = createRequire(import.meta.url);
const express = require('express');
const source = stripTypeScriptTypes(
  readFileSync(new URL('./remote-access-webhook-router.ts', import.meta.url), 'utf8')
)
  .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];\s*/gm, '')
  .replace(/\bexport\s+(?=function)/g, '');

let delivered = 0;
let keyChecks = 0;
const scheduler = {
  async triggerWebhookEvent() {
    delivered++;
    return { matchedTaskIds: ['task-1'] };
  },
};
const webhookService = {
  async getConfig() { return { enabled: true }; },
  async validateApiKey(key) { keyChecks++; return key === 'valid' ? { id: 'key-1' } : null; },
};
const container = { resolve(token) { return token === TaskSchedulerService ? scheduler : webhookService; } };
class TaskSchedulerService {}
class TaskWebhookService {}
const { createRemoteAccessWebhookRouter } = new Function(
  'express', 'container', 'TaskSchedulerService', 'TaskWebhookService',
  `${source}; return { createRemoteAccessWebhookRouter };`
)(express, container, TaskSchedulerService, TaskWebhookService);

function request(app, path, method = 'POST', headers = {}) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const socket = new Duplex({
      read() {},
      write(chunk, _encoding, callback) { chunks.push(Buffer.from(chunk)); callback(); },
    });
    const req = new IncomingMessage(socket);
    req.url = path;
    req.method = method;
    req.headers = { host: 'device.example.test', ...headers };
    req.body = { secret: 'plaintext' };
    const res = new ServerResponse(req);
    res.assignSocket(socket);
    res.on('finish', () => {
      resolve({ status: res.statusCode, raw: Buffer.concat(chunks).toString() });
      res.detachSocket(socket);
      socket.destroy();
    });
    res.on('error', reject);
    app.handle(req, res);
  });
}

test('retired remote-access webhook prefix never authenticates or dispatches plaintext', async () => {
  const app = express();
  app.use(createRemoteAccessWebhookRouter());
  delivered = 0;
  keyChecks = 0;
  for (const path of ['/remote-access/webhooks/event', '/remote-access/webhooks/event/extra']) {
    const result = await request(app, path, 'POST', { 'x-api-key': 'valid' });
    assert.equal(result.status, 410);
    assert.ok(!result.raw.includes('plaintext'));
  }
  assert.equal(keyChecks, 0);
  assert.equal(delivered, 0);
});

test('separate integration path requires its API key before dispatch', async () => {
  const app = express();
  app.use(createRemoteAccessWebhookRouter());
  delivered = 0;
  assert.equal((await request(app, '/integrations/webhooks/event')).status, 401);
  assert.equal(delivered, 0);
  const result = await request(app, '/integrations/webhooks/event', 'POST', { 'x-api-key': 'valid' });
  assert.equal(result.status, 200);
  assert.equal(delivered, 1);
});
