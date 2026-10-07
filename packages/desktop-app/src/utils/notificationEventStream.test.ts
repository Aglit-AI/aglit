import { ReadableStream } from 'node:stream/web';

import { readNotificationEvents } from './notificationEventStream';

const record = { id: 'audit-1', createdAt: new Date().toISOString(), title: 'Task' };
const response = (chunks: string[], contentType = 'text/event-stream') =>
  ({
    ok: true,
    status: 200,
    headers: { get: () => contentType },
    body: new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    }),
  }) as unknown as Response;

test('decodes split frames, CRLF delimiters, and ignores keepalive comments', async () => {
  const receive = jest.fn();
  const frame = `id: audit-1\r\nevent: notification\r\ndata: ${JSON.stringify(record)}\r\n\r\n`;
  await readNotificationEvents(
    response([': keepalive\n\n', frame.slice(0, 10), frame.slice(10, -1), frame.slice(-1)]),
    receive
  );
  expect(receive).toHaveBeenCalledTimes(1);
  expect(receive).toHaveBeenCalledWith(record);
});

test('rejects non-stream responses and oversized unframed data', async () => {
  await expect(readNotificationEvents(response([], 'application/json'), jest.fn())).rejects.toThrow(
    'unavailable'
  );
  await expect(
    readNotificationEvents(response(['x'.repeat(2 * 1024 * 1024 + 1)]), jest.fn())
  ).rejects.toThrow('too large');
});
