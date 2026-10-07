/** @jest-environment node */
jest.mock('../../utils/subprocess', () => ({ withWindowsHideSpawn: (options: unknown) => options }), { virtual: true });
jest.mock('../../utils/path-manager', () => ({ PathManager: class {} }), { virtual: true });
import { CodexNativeConversation } from './codex-native-invocation';

it('persists the safe retry reason and forwards terminal failure through the existing error path', async () => {
  const events: any[] = [];
  const finish = jest.fn();
  const conversation = new CodexNativeConversation({
    sessionId: 'fixture', input: { prompt: 'fixture' },
    mailbox: { peekNativeUserEntries: () => [], acknowledgeNativeUserEntry: () => {} },
    emit: event => events.push(event), finish,
    write: request => {
      if (!request.id) return;
      const result = request.method === 'thread/start'
        ? { thread: { id: 'thread' } }
        : request.method === 'turn/start' ? { turn: { id: 'turn' } } : {};
      queueMicrotask(() => conversation.receive({ id: request.id, result }));
    },
  });
  try {
    await conversation.start();
    conversation.receive({ method: 'error', params: {
      willRetry: true, error: { message: 'stream disconnected before completion: Internal server error private-request-secret' },
    } });
    const notice = events.find(event => event.item?.id === 'native-retry-1');
    expect(notice.item.text).toBe('Internal server error. Retrying your request; your task is still open.');
    expect(notice.item.phase).toBeUndefined();
    expect(JSON.stringify(events)).not.toContain('private-request-secret');
    expect(finish).not.toHaveBeenCalled();
    conversation.receive({ method: 'error', params: {
      willRetry: false, error: { message: 'Internal server error' },
    } });
    expect(events.find(event => event.type === 'turn.failed').error.message).toBe('Internal server error');
    expect(finish).toHaveBeenCalledWith(true);
    expect(events.some(event => event.type === 'turn.completed')).toBe(false);
  } finally { conversation.stop(); }
});