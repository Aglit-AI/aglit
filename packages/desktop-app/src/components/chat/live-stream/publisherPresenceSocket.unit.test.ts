/** @jest-environment jsdom */
import { waitForSharedPublisherPresence } from './publisherPresenceSocket';

const scope = { deviceId: 'agle', streamId: 'display-1',  };
const record = {
  ...scope,
  realtimeSessionId: 'publisher',
  videoTrackName: 'video',
  leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
};
const frame = (publishers: unknown[]) =>
  `event: snapshot\ndata: ${JSON.stringify({ publishers })}\n\n`;
function streamingResponse(chunks: string[]) {
  const reader = {
    read: jest.fn(async () =>
      chunks.length
        ? { done: false, value: new TextEncoder().encode(chunks.shift()!) }
        : { done: true }
    ),
    cancel: jest.fn(async () => undefined),
    releaseLock: jest.fn(),
  };
  return {
    response: {
      ok: true,
      headers: new Map([['content-type', 'text/event-stream']]),
      body: { getReader: () => reader },
    } as unknown as Response,
    reader,
  };
}

beforeEach(() => jest.clearAllMocks());

it('sends public authentication and explicit scope, accepts only live device/stream leases, and closes discovery', async () => {
  const data =
    frame([
      { ...record, deviceId: 'other' },
      { ...record, streamId: 'other' },
      { ...record, leaseExpiresAt: '2000-01-01T00:00:00Z' },
    ]) + frame([record]);
  const { response, reader } = streamingResponse([data.slice(0, 19), data.slice(19)]);
  jest.mocked(fetch).mockResolvedValue(response);
  await expect(
    waitForSharedPublisherPresence('https://console.aglit.ai', scope, 12_000, {
      'X-Aglit-Public-Chat-Session': 'verified-session',
    })
  ).resolves.toEqual({
    publisherSessionId: 'publisher',
    videoTrackName: 'video',
  });
  const [url, options] = jest.mocked(fetch).mock.calls[0];
  expect(Object.fromEntries(new URL(String(url)).searchParams)).toEqual({
    deviceId: scope.deviceId, streamId: scope.streamId,
  });
  expect(options?.headers).toMatchObject({
    Accept: 'text/event-stream',
    'X-Aglit-Public-Chat-Session': 'verified-session',
  });
  expect(reader.cancel).toHaveBeenCalledTimes(1);
  expect(options?.signal?.aborted).toBe(true);
});

it('shares pending discovery while an empty publisher becomes ready, without polling', async () => {
  const { response } = streamingResponse([frame([]), frame([record])]);
  jest.mocked(fetch).mockResolvedValue(response);
  const first = waitForSharedPublisherPresence('https://shared.aglit.ai', scope);
  const second = waitForSharedPublisherPresence('https://shared.aglit.ai', scope);
  expect(first).toBe(second);
  await expect(first).resolves.toMatchObject({ publisherSessionId: 'publisher' });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('does not share discovery across authenticated accounts', async () => {
  jest.mocked(fetch).mockImplementation(async () => streamingResponse([frame([record])]).response);
  await Promise.all([
    waitForSharedPublisherPresence('https://accounts.aglit.ai', scope, 12_000, {
      Authorization: 'Bearer first',
    }),
    waitForSharedPublisherPresence('https://accounts.aglit.ai', scope, 12_000, {
      Authorization: 'Bearer second',
    }),
  ]);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('propagates access denial instead of treating it as a warming publisher', async () => {
  jest.mocked(fetch).mockResolvedValue({ ok: false, status: 401 } as Response);
  await expect(
    waitForSharedPublisherPresence('https://denied.aglit.ai', scope)
  ).rejects.toMatchObject({ status: 401, code: 'publisher_auth_required' });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('accepts an authorized JSON snapshot from an older host without polling', async () => {
  jest
    .mocked(fetch)
    .mockResolvedValue({
      ok: true,
      headers: new Map([['content-type', 'application/json']]),
      json: async () => ({ publishers: [record] }),
    } as unknown as Response);
  await expect(
    waitForSharedPublisherPresence('https://older.aglit.ai', scope)
  ).resolves.toMatchObject({ publisherSessionId: 'publisher' });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('aborts stalled discovery and permits a fresh authorized request after timeout', async () => {
  jest.useFakeTimers();
  try {
    jest.mocked(fetch).mockImplementationOnce((_url, options) => new Promise((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    const waiting = waitForSharedPublisherPresence('https://timeout.aglit.ai', scope, 100);
    await jest.advanceTimersByTimeAsync(100);
    await expect(waiting).resolves.toBeNull();
    jest.mocked(fetch).mockResolvedValue(streamingResponse([frame([record])]).response);
    await expect(waitForSharedPublisherPresence('https://timeout.aglit.ai', scope))
      .resolves.toMatchObject({ publisherSessionId: 'publisher' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(jest.getTimerCount()).toBe(0);
  } finally { jest.useRealTimers(); }
});
