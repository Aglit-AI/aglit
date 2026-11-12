const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const esbuild = require('esbuild');
const moduleFixture = { exports: {} };
vm.runInNewContext(esbuild.transformSync(fs.readFileSync(path.join(__dirname, 'controlled-chat-follow-up.ts'), 'utf8'), {
  loader: 'ts', format: 'cjs',
}).code, { module: moduleFixture, exports: moduleFixture.exports, require() { throw Error('Follow-up acceptance must not load provider services'); } });
const { acceptControlledChatFollowUp } = moduleFixture.exports;
const input = { employeeId: 'owner', sessionId: 'original-chat', messageId: 'stable-input',
  message: 'Please continue the independent checks', requestedByEmail: 'user@example.com',
  sender: { kind: 'user', id: 'user@example.com' } };

test('controlled follow-up is saved with its sender and attachments without model preparation', async () => {
  const events = [], attachments = [{ relativePath: 'attachments/report.txt' }];
  const receipt = { taskId: 'original-task', runId: 'original-run', sessionId: input.sessionId,
    status: 'pending', message: 'Original execution must settle; approvals are preserved' };
  const actual = await acceptControlledChatFollowUp(input, {
    async persistAttachments() { events.push('attachments'); return attachments; },
    async accept(request) {
      events.push('admission');
      assert.equal(request.messageId, input.messageId);
      assert.equal(request.sender, input.sender);
      assert.equal(request.attachments, attachments);
      return receipt;
    },
    logMessage(saved) { events.push('timeline'); assert.equal(saved, attachments); },
  });
  assert.equal(actual, receipt);
  assert.deepEqual(events, ['attachments', 'admission', 'timeline']);
});

test('an attachment failure never acknowledges or drops the input', async () => {
  let accepted = false, logged = false;
  await assert.rejects(acceptControlledChatFollowUp(input, {
    async persistAttachments() { throw Error('attachment unavailable'); },
    async accept() { accepted = true; },
    logMessage() { logged = true; },
  }), /attachment unavailable/);
  assert.equal(accepted, false);
  assert.equal(logged, false);
});

test('settled ownership falls back to normal dispatch without logging another user turn', async () => {
  let logged = false;
  assert.equal(await acceptControlledChatFollowUp(input, {
    async persistAttachments() { return []; }, async accept() { return null; },
    logMessage() { logged = true; },
  }), null);
  assert.equal(logged, false);
});

test('native admission failure is surfaced without a false timeline acknowledgement', async () => {
  let logged = false;
  await assert.rejects(acceptControlledChatFollowUp(input, {
    async persistAttachments() { return []; },
    async accept() { throw Error('original controller unavailable'); },
    logMessage() { logged = true; },
  }), /original controller unavailable/);
  assert.equal(logged, false);
});
