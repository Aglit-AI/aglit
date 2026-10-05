import 'reflect-metadata';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DurablePendingUserMessageStore } from '../chat/pending-user-message-service';
import { takeProviderFollowUps } from './provider-follow-up-delivery';

describe('provider startup follow-up delivery', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-follow-up-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const setup = () => {
    const store = new DurablePendingUserMessageStore(dir);
    return {
      store,
      mailbox: {
        consumeAllEntries: (sid: string) => store.consumeAll(sid),
        restoreEntries: (sid: string, entries: Parameters<typeof store.restoreEntries>[1]) =>
          store.restoreEntries(sid, entries),
      },
    };
  };
  it('delivers a manager release in a no-tool model turn, once and only to its session', () => {
    const { store, mailbox } = setup();
    const message = 'Authenticated manager Mike: maintenance hold released';
    store.queue('miki', {
      message,
      source: 'agent_coordination',
      idempotencyKey: 'release',
      queuedAt: 1,
    });
    store.queue('other', { message: 'Unrelated task', queuedAt: 2 });
    const delivery = takeProviderFollowUps(mailbox, 'miki');
    expect(delivery.appendTo('Resume existing task')).toContain(message);
    expect(delivery.appendTo('Resume existing task')).not.toContain('Unrelated task');
    delivery.accept();
    delivery.restoreIfUnaccepted();
    expect(store.hasPending('miki')).toBe(false);
    expect(store.hasPending('other')).toBe(true);
    expect(store.queue('miki', { message, idempotencyKey: 'release' })).toBe(false);
  });
  it('restores failed startup input with identity, attribution and FIFO ahead of newer messages', () => {
    const { store, mailbox } = setup();
    const original = {
      message: 'Mike: resume',
      source: 'agent_coordination',
      idempotencyKey: 'resume',
      queuedAt: 1,
    };
    store.queue('miki', original);
    const delivery = takeProviderFollowUps(mailbox, 'miki');
    // The failed-resume bug used ordinary queue(), which rejects a consumed ID.
    expect(store.queue('miki', original)).toBe(false);
    store.queue('miki', { message: 'Later clarification', queuedAt: 2 });
    expect(delivery.appendTo('First attempt')).toContain(original.message);
    expect(delivery.appendTo('Retry attempt')).toContain(original.message);
    delivery.restoreIfUnaccepted();
    delivery.restoreIfUnaccepted();
    expect(store.consumeAll('miki')).toEqual([
      original,
      { message: 'Later clarification', queuedAt: 2 },
    ]);
  });
  it('leaves an empty mailbox prompt unchanged', () => {
    const { mailbox } = setup();
    const delivery = takeProviderFollowUps(mailbox, 'empty');
    expect(delivery.appendTo('Continue')).toBe('Continue');
    delivery.restoreIfUnaccepted();
  });
});
