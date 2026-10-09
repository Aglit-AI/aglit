/// <reference types="jest" />
import 'reflect-metadata';
/**
 * pending-user-message-service.test.ts
 *
 * Unit tests for waiter lifecycle behavior.
 */

import {
  DurablePendingUserMessageStore,
  PendingUserMessageService,
  unwrapInternalFollowUpEnvelope,
} from './pending-user-message-service';
import fs from 'fs';
import os from 'os';
import path from 'path';

describe('PendingUserMessageService', () => {
  afterEach(() => {
    new PendingUserMessageService().clearAll();
  });

  it('wakes native tool waits without delivering user text through their results', async () => {
    const service = new PendingUserMessageService();
    service.setNativeUserInput('native-wait', true);
    const onEntry = jest.fn();
    const waiting = service.waitForMessage('native-wait', 1_000, { onEntry });
    const original = '  Full human message\\nFINAL WORDS  ';
    service.queue('native-wait', original, { idempotencyKey: 'native-1' });
    await expect(waiting).resolves.toBe('A user message is awaiting native conversation delivery.');
    expect(onEntry.mock.calls[0][0].source).toBe('native_user_input_pending');
    expect(service.consumeAllEntries('native-wait')).toEqual([]);
    expect(service.peekNativeUserEntries('native-wait')[0].message).toBe(original);
    service.cancelWaiters('native-wait');
    expect(service.peekNativeUserEntries('native-wait')[0].message).toBe(original);
    service.acknowledgeNativeUserEntry('native-wait', 'native-1', original);
    expect(service.hasPending('native-wait')).toBe(false);
  });

  it('assigns a stable identity to messages queued before native input is enabled', () => {
    const service = new PendingUserMessageService();
    const message = '  Follow up before provider startup  ';
    service.queue('native-transition', message);
    service.setNativeUserInput('native-transition', true);
    const [entry] = service.peekNativeUserEntries('native-transition');
    expect(entry.idempotencyKey).toEqual(expect.any(String));
    expect(new PendingUserMessageService().peekNativeUserEntries('native-transition')[0]).toEqual(
      entry
    );
    expect(() =>
      service.acknowledgeNativeUserEntry('native-transition', entry.idempotencyKey!, 'modified')
    ).toThrow();
    expect(service.peekNativeUserEntries('native-transition')).toEqual([entry]);
    service.acknowledgeNativeUserEntry('native-transition', entry.idempotencyKey!, message);
    expect(service.hasPending('native-transition')).toBe(false);
  });

  it('recovers stable native identities for legacy durable entries across readers', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-legacy-native-'));
    try {
      const writer = new DurablePendingUserMessageStore(dir);
      writer.queue('legacy', {
        message: 'Same text',
        source: 'first',
        queuedAt: 1,
      });
      writer.queue('legacy', {
        message: 'Same text',
        source: 'second',
        queuedAt: 2,
      });
      writer.queue('legacy', {
        message: 'Explicit identity',
        idempotencyKey: 'client-id',
        queuedAt: 3,
      });
      writer.setNativeUserInput('legacy', true);
      const entries = writer.peekNativeUserEntries('legacy');
      expect(entries.map(entry => entry.idempotencyKey)).toEqual([
        expect.any(String),
        expect.any(String),
        'client-id',
      ]);
      expect(new Set(entries.map(entry => entry.idempotencyKey)).size).toBe(3);
      const reader = new DurablePendingUserMessageStore(dir);
      expect(reader.peekNativeUserEntries('legacy')).toEqual(entries);
      expect(() =>
        reader.acknowledgeNativeUserEntry('legacy', entries[0].idempotencyKey!, 'modified')
      ).toThrow();
      expect(reader.peekNativeUserEntries('legacy')).toEqual(entries);
      reader.acknowledgeNativeUserEntry('legacy', entries[0].idempotencyKey!, entries[0].message);
      expect(writer.peekNativeUserEntries('legacy')).toEqual(entries.slice(1));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ensureWaiter registers and clears after timeout', async () => {
    const service = new PendingUserMessageService();
    const sessionId = 'pending-waiter-test';

    service.ensureWaiter(sessionId, 20);
    expect(service.hasWaiter(sessionId)).toBe(true);

    await new Promise(resolve => setTimeout(resolve, 40));
    expect(service.hasWaiter(sessionId)).toBe(false);
  });

  it('dedupes repeated pending messages before injecting them into a tool result', () => {
    const service = new PendingUserMessageService();
    const sessionId = 'pending-duplicate-test';

    service.queue(sessionId, 'Repeat me');
    service.queue(sessionId, '  Repeat   me  ');
    service.queue(sessionId, 'Next message');

    expect(service.consumeAll(sessionId)).toEqual(['Repeat me', 'Next message']);
    expect(service.consumeAll(sessionId)).toEqual([]);
  });

  it('does not redeliver a completed client message retry', () => {
    const service = new PendingUserMessageService();
    const sessionId = 'pending-delivered-retry-test';

    service.queue(sessionId, 'Handle this once', { idempotencyKey: 'client-message-1' });
    expect(service.consumeAll(sessionId)).toEqual(['Handle this once']);

    service.queue(sessionId, 'Handle this once', { idempotencyKey: 'client-message-1' });
    expect(service.consumeAll(sessionId)).toEqual([]);
  });

  it('allows intentionally repeated text with a new client message id', () => {
    const service = new PendingUserMessageService();
    const sessionId = 'pending-intentional-repeat-test';

    service.queue(sessionId, 'Yes', { idempotencyKey: 'client-message-1' });
    expect(service.consumeAll(sessionId)).toEqual(['Yes']);

    service.queue(sessionId, 'Yes', { idempotencyKey: 'client-message-2' });
    expect(service.consumeAll(sessionId)).toEqual(['Yes']);
  });

  it('treats a retry of a message delivered to a waiter as already handled', async () => {
    const service = new PendingUserMessageService();
    const sessionId = 'pending-waiter-retry-test';
    const waiting = service.waitForMessage(sessionId, 100);

    expect(
      service.tryDeliverToWaiter(sessionId, 'Only once', {
        idempotencyKey: 'client-message-1',
      })
    ).toBe(true);
    await expect(waiting).resolves.toBe('Only once');

    expect(
      service.tryDeliverToWaiter(sessionId, 'Only once', {
        idempotencyKey: 'client-message-1',
      })
    ).toBe(true);
    expect(service.consumeAll(sessionId)).toEqual([]);
  });

  it('keeps identical pending text with distinct client identities', () => {
    const service = new PendingUserMessageService();
    service.queue('repeat-before-delivery', 'Continue', { idempotencyKey: 'first' });
    service.queue('repeat-before-delivery', 'Continue', { idempotencyKey: 'second' });
    service.queue('repeat-before-delivery', 'Continue', { idempotencyKey: 'first' });
    expect(service.consumeAll('repeat-before-delivery')).toEqual(['Continue', 'Continue']);
  });

  it('preserves distinct client identities across the durable mailbox', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-message-identity-'));
    try {
      const writer = new DurablePendingUserMessageStore(dir);
      const reader = new DurablePendingUserMessageStore(dir);
      expect(
        writer.queue('repeat', { message: 'Continue', idempotencyKey: 'first', queuedAt: 1 })
      ).toBe(true);
      expect(
        writer.queue('repeat', { message: 'Continue', idempotencyKey: 'second', queuedAt: 2 })
      ).toBe(true);
      expect(
        writer.queue('repeat', { message: 'Continue', idempotencyKey: 'first', queuedAt: 3 })
      ).toBe(false);
      expect(reader.consumeAll('repeat').map(entry => entry.idempotencyKey)).toEqual([
        'first',
        'second',
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('delivers legacy keyless native input with stable cross-generation identity and exact acknowledgement', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-native-legacy-'));
    try {
      const writer = new DurablePendingUserMessageStore(dir);
      writer.queue('scheduled-standup', { message: 'Standup original message', queuedAt: 1 });
      const reader = new DurablePendingUserMessageStore(dir);
      const first = reader.peekNativeUserEntries('scheduled-standup')[0];
      expect(first.idempotencyKey).toMatch(/^durable-native:/);
      const afterRestart = new DurablePendingUserMessageStore(dir);
      expect(afterRestart.peekNativeUserEntries('scheduled-standup')[0]).toEqual(first);
      expect(() => afterRestart.acknowledgeNativeUserEntry('scheduled-standup', first.idempotencyKey!, 'shortened')).toThrow();
      expect(reader.peekNativeUserEntries('scheduled-standup')).toHaveLength(1);
      afterRestart.acknowledgeNativeUserEntry('scheduled-standup', first.idempotencyKey!, first.message);
      expect(reader.peekNativeUserEntries('scheduled-standup')).toEqual([]);
      writer.queue('scheduled-standup', { message: first.message, queuedAt: 2 });
      expect(reader.peekNativeUserEntries('scheduled-standup')[0].idempotencyKey).not.toBe(first.idempotencyKey);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('tracks native submission recovery for a newly queued keyless scheduled input', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-native-scheduled-'));
    try {
      const store = new DurablePendingUserMessageStore(dir);
      store.registerNativeUserDelivery('scheduled');
      store.queue('scheduled', { message: 'Run standup', queuedAt: 1 });
      const entry = store.peekNativeUserEntries('scheduled')[0];
      expect(entry.nativeDelivery?.state).toBe('unsubmitted');
      const boundary = { threadId: 'original-thread', rolloutPath: '/tmp/original-rollout.jsonl', cursor: '12', fileIdentity: { dev: 1, ino: 2 } };
      expect(store.recordNativeUserSubmission('scheduled', entry.idempotencyKey!, entry.message, boundary)).toBe(true);
      const restarted = new DurablePendingUserMessageStore(dir);
      expect(restarted.peekNativeUserEntries('scheduled')[0]).toMatchObject({ idempotencyKey: entry.idempotencyKey, nativeDelivery: { state: 'submitted', boundary } });
      restarted.acknowledgeNativeUserEntry('scheduled', entry.idempotencyKey!, entry.message);
      expect(store.peekNativeUserEntries('scheduled')).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(['invalid-json', 'shortened-text'])(
    'does not silently discard %s in the durable native outbox',
    failure => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-message-integrity-'));
      try {
        const store = new DurablePendingUserMessageStore(dir);
        store.setNativeUserInput('mike', true);
        store.queue('mike', { message: 'Full original user message', idempotencyKey: 'allen-1' });
        const sessionDir = path.join(dir, fs.readdirSync(dir)[0]);
        const queueDir = path.join(sessionDir, 'queue');
        const file = path.join(queueDir, fs.readdirSync(queueDir)[0]);
        const entry = JSON.parse(fs.readFileSync(file, 'utf8'));
        fs.writeFileSync(
          file,
          failure === 'invalid-json'
            ? '{'
            : JSON.stringify({
                ...entry,
                message: 'Full original',
              })
        );
        expect(() => store.peekNativeUserEntries('mike')).toThrow();
        expect(fs.existsSync(file)).toBe(true);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  );

  it('delivers a follow-up written by another process mailbox', async () => {
    const previousDir = process.env.AGLIT_PENDING_USER_MESSAGE_DIR;
    const durableDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-pending-message-'));
    process.env.AGLIT_PENDING_USER_MESSAGE_DIR = durableDir;
    try {
      const service = new PendingUserMessageService();
      const externalStore = new DurablePendingUserMessageStore(durableDir);
      const waiting = service.waitForMessage('cross-generation-session', 2_000);

      externalStore.queue('cross-generation-session', {
        message: 'Please respond now',
        queuedAt: Date.now(),
        idempotencyKey: 'cross-generation-message',
      });

      await expect(waiting).resolves.toBe('Please respond now');
      expect(externalStore.hasPending('cross-generation-session')).toBe(false);
    } finally {
      if (previousDir === undefined) delete process.env.AGLIT_PENDING_USER_MESSAGE_DIR;
      else process.env.AGLIT_PENDING_USER_MESSAGE_DIR = previousDir;
      fs.rmSync(durableDir, { recursive: true, force: true });
    }
  });

  it('unwraps only the outer internal follow-up envelope', () => {
    const userMessage =
      'I saw "[INSTRUCTIONS] quoted text\n\n[USER MESSAGE] keep this quoted marker" in chat.';
    const wrapped = [
      "[INSTRUCTIONS] A pending tool request was declined. Continue with the user's latest direction and do not retry the declined tool unless they ask.",
      '',
      `[USER MESSAGE] ${userMessage}`,
    ].join('\n');

    expect(unwrapInternalFollowUpEnvelope(wrapped)).toBe(userMessage);
    expect(unwrapInternalFollowUpEnvelope(userMessage)).toBe(userMessage);
  });
});
