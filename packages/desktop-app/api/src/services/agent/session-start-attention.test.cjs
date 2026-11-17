const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

const output = {};
const code = ts.transpileModule(fs.readFileSync(__dirname + '/employee-notifications.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
vm.runInNewContext(code, { exports: output, require: () => ({}), console });
const input = { employeeId: 'employee', sessionId: 'phone-chat',
  eventId: 'session-start:phone-chat:user-turn', createdAt: '2026-11-17T04:00:00Z' };
function fixture(scope) {
  const service = new output.EmployeeNotifications({});
  const sent = [];
  service.pushNotificationService = { publishInAppAttention: async (...args) => sent.push(args) };
  service.resolveNotificationSessionScope = () => scope;
  service.resolveNotificationAgentName = async () => 'Assistant';
  service.resolveNotificationTaskContext = async () => ({});
  service.resolveNotificationRecipientEmails = async () => { throw Error('must not use owner fallback'); };
  return { service, sent };
}

test('announces an ordinary phone chat before any reply, only to its human participants', async () => {
  const { service, sent } = fixture({ deviceId: 'original-device',
    allowedNotificationRecipientEmails: ['requester@example.com', 'participant@example.com'] });
  await service.publishSessionStartedAttention(input);
  assert.equal(sent.length, 1);
  const [payload, recipients] = sent[0];
  assert.deepEqual(recipients, ['requester@example.com', 'participant@example.com']);
  assert.equal(payload.type, 'task_updated');
  assert.equal(payload.data.attentionKind, 'open_window');
  for (const [key, value] of Object.entries(input)) assert.equal(payload.data[key], value);
  assert.equal(payload.data.deviceId, 'original-device');
  assert.equal(payload.title, 'Assistant');
});

test('a membership announcement reaches only newly added current participants', async () => {
  const { service, sent } = fixture({ deviceId: 'original-device',
    allowedNotificationRecipientEmails: ['existing@example.com', 'new@example.com'] });
  await service.publishSessionStartedAttention({ ...input,
    eventId: 'participant-added:chat:membership',
    participantEmails: ['new@example.com', 'outsider@example.com'],
  });
  assert.deepEqual(Array.from(sent[0][1]), ['new@example.com']);
  assert.equal(sent[0][0].body, 'Chat shared with you');
  assert.equal(sent[0][0].data.participantEmails, undefined);
});

test('does not broadcast when participant or original device scope is unavailable', async () => {
  for (const scope of [{}, { deviceId: 'device', allowedNotificationRecipientEmails: [] },
    { allowedNotificationRecipientEmails: ['participant@example.com'] }]) {
    const { service, sent } = fixture(scope);
    await service.publishSessionStartedAttention(input);
    assert.equal(sent.length, 0);
  }
});

test('preserves linked task presentation without changing chat ownership', async () => {
  const { service, sent } = fixture({ deviceId: 'device',
    allowedNotificationRecipientEmails: ['participant@example.com'] });
  service.resolveNotificationTaskContext = async () => ({
    taskId: 'task', taskName: 'Work on phone', taskTicketId: 'TEST-1',
  });
  await service.publishSessionStartedAttention(input);
  assert.equal(sent[0][0].title, 'Work on phone');
  assert.equal(sent[0][0].data.taskId, 'task');
  assert.equal(sent[0][0].data.sessionId, 'phone-chat');
});
