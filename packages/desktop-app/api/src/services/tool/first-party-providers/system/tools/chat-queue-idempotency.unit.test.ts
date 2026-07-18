import { runIdempotentQueuedChatMessage } from './chat-queue-idempotency';

describe('queued chat message idempotency', () => {
  it('shares one execution for retries with the same client message id', async () => {
    const execute = jest.fn().mockResolvedValue({
      content: [{ type: 'text', text: 'queued' }],
      isError: false,
    });
    const key = `session-a:client-${Date.now()}`;

    const [first, retry] = await Promise.all([
      runIdempotentQueuedChatMessage(key, execute),
      runIdempotentQueuedChatMessage(key, execute),
    ]);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(retry).toBe(first);
  });

  it('allows retry after a failed execution', async () => {
    const execute = jest
      .fn()
      .mockResolvedValueOnce({ content: [], isError: true })
      .mockResolvedValueOnce({ content: [{ type: 'text', text: 'queued' }], isError: false });
    const key = `session-b:client-${Date.now()}`;

    await runIdempotentQueuedChatMessage(key, execute);
    await runIdempotentQueuedChatMessage(key, execute);

    expect(execute).toHaveBeenCalledTimes(2);
  });
});