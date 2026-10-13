import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
const source = await readFile(new URL('./private-push-payload.ts', import.meta.url), 'utf8');
const { preparePrivatePushPayload, createPrivatePushDeliveries } = await import(
  'data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(source)).toString('base64')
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
        agentId: 'root-agent',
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
  assert.equal(outer.data.deepLink, 'aglit-ai://employees/device-1/chats/session-1');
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
      deepLink: 'aglit-ai://employees/x?token=secret',
      unexpected: 'secret',
    },
  });
  assert.equal(sensitive.title, 'Private result');
  assert.equal(sensitive.body, 'Private detail');
  assert.deepEqual(outer.data, {});
  assert.equal(outer.title, 'Aglit AI');
  assert.equal(JSON.stringify(outer).includes('Private'), false);
});

test('native and web destinations receive no details or approval credentials even with substituted registry keys', () => {
  const payload = {
    type: 'tool_approval_required',
    title: 'private-canary',
    body: 'private-canary',
    category: 'tool_approval',
    actionable: true,
    imageUrl: 'https://private.invalid/private-canary',
    data: {
      deviceId: 'device-1',
      sessionId: 'session-1',
      approvalCredential: 'private-canary',
      encryptedPayload: { toAttacker: 'private-canary' },
    },
  };
  const deliveries = createPrivatePushDeliveries(payload, [
    { deviceId: 'ios', status: 'active', platform: 'ios', encryptionPublicKey: 'attacker-key' },
    { deviceId: 'android', status: 'active', platform: 'android' },
    { deviceId: 'web', status: 'active', platform: 'web' },
    { deviceId: 'disabled', status: 'inactive' },
  ]);
  assert.equal(deliveries.length, 3);
  assert.equal(JSON.stringify(deliveries).includes('private-canary'), false);
  for (const delivery of deliveries) {
    assert.equal(delivery.payload.actionable, false);
    assert.equal(delivery.payload.category, undefined);
    assert.equal(delivery.payload.data.approvalCredential, undefined);
  }
});
