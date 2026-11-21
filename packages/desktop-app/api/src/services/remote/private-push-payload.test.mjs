import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

const { outputFiles: [compiled] } = buildSync({
  entryPoints: [fileURLToPath(new URL('./private-push-payload.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
  alias: {
    '@aglit-ai/types': fileURLToPath(new URL('../../../../../types/src/chat-routes.ts', import.meta.url)),
  },
});
const { preparePrivatePushPayload } = await import(
  'data:text/javascript;base64,' + Buffer.from(compiled.contents).toString('base64')
);

test('push relay receives only generic presentation and routing', () => {
  const secret = 'private-task-canary';
  const { outer, sensitive } = preparePrivatePushPayload(
    {
      type: 'tool_approval_required',
      title: secret,
      body: secret,
      imageUrl: `https://private.invalid/${secret}`,
      actionable: true,
      category: 'tool_approval',
      data: {
        deviceId: 'device-1',
        sessionId: 'session-1',
        employeeId: 'root-agent',
        eventId: 'event-1',
        deepLink: `https://evil.invalid/?token=${secret}`,
        taskName: secret,
        agentName: secret,
        approvalCredential: secret,
        extra: { secret },
        preferenceCategory: 'approvals',
        allowedNotificationRecipientEmails: ['recipient@example.invalid'],
      },
    },
    { toolArgs: secret, proofImageUrl: `/assets/${secret}`, body: 'encrypted body' }
  );
  assert.equal(JSON.stringify(outer).includes(secret), false);
  assert.equal(outer.actionable, false);
  assert.equal(outer.imageUrl, undefined);
  assert.equal(outer.category, undefined);
  assert.equal(outer.data.deepLink, 'aglit-ai://chats?employeeId=root-agent&sessionId=session-1&deviceId=device-1');
  assert.deepEqual(outer.data.allowedNotificationRecipientEmails, ['recipient@example.invalid']);
  assert.equal(sensitive.title, secret);
  assert.equal(sensitive.toolArgs, secret);
  assert.equal(sensitive.body, 'encrypted body');
  assert.equal(sensitive.actionable, true);
  assert.equal(sensitive.category, 'tool_approval');
});

test('callers without a separate sensitive payload cannot accidentally send presentation in plaintext', () => {
  const { outer, sensitive } = preparePrivatePushPayload({
    type: 'session_completed',
    title: 'Private result',
    body: 'Private detail',
    data: {
      sessionId: '../private path',
      deepLink: 'aglit-ai://devices/x?token=secret',
      unexpected: 'secret',
    },
  });
  assert.equal(sensitive.title, 'Private result');
  assert.equal(sensitive.body, 'Private detail');
  assert.deepEqual(outer.data, {});
  assert.equal(outer.title, 'Aglit AI');
  assert.equal(JSON.stringify(outer).includes('Private'), false);
});

test('construction envelope discards caller ciphertext and action credentials', () => {
  const { outer, sensitive } = preparePrivatePushPayload({
    type: 'tool_approval_required', title: 'private-canary', body: 'private-canary',
    category: 'tool_approval', actionable: true,
    imageUrl: 'https://private.invalid/private-canary',
    data: { deviceId: 'device-1', sessionId: 'session-1',
      approvalCredential: 'private-canary', encryptedPayload: { toAttacker: 'private-canary' } },
  });
  assert.equal(JSON.stringify(outer).includes('private-canary'), false);
  assert.equal(outer.actionable, false);
  assert.equal(outer.category, undefined);
  assert.equal(outer.data.approvalCredential, undefined);
  assert.equal(outer.data.encryptedPayload, undefined);
  assert.equal(sensitive.title, 'private-canary');
});
