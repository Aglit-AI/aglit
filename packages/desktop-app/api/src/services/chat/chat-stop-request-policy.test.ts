import { ensureExplicitChatStopCompleted, runExplicitChatStop } from './chat-stop-request-policy';

describe('chat stop request policy', () => {
  it.each([
    'renderer_unmount',
    'vite_reload',
    'sse_disconnect',
    'webrtc_disconnect',
    'proxy_timeout',
    undefined,
    null,
  ])('does not invoke chat stop or provider termination for %p', async source => {
    const stopChat = jest.fn(async () => {
      throw new Error('provider termination must not run');
    });

    await expect(runExplicitChatStop(source, stopChat)).resolves.toEqual({ accepted: false });
    expect(stopChat).not.toHaveBeenCalled();
  });

  it.each(['stop_button', 'voice_stop'] as const)(
    'keeps correctly scoped %s behavior working',
    async source => {
      const stopChat = jest.fn(async acceptedSource => ({
        acceptedSource,
        providerTerminated: true,
      }));

      await expect(runExplicitChatStop(source, stopChat)).resolves.toEqual({
        accepted: true,
        result: {
          acceptedSource: source,
          providerTerminated: true,
        },
      });
      expect(stopChat).toHaveBeenCalledTimes(1);
      expect(stopChat).toHaveBeenCalledWith(source);
    }
  );
});

describe('explicit chat stop completion', () => {
  it('does not force a provider that exits during the graceful window', async () => {
    const waitForCompletion = jest.fn(async () => true);
    const forceStop = jest.fn();

    await expect(
      ensureExplicitChatStopCompleted({ waitForCompletion, forceStop })
    ).resolves.toEqual({ forced: false, finished: true });
    expect(waitForCompletion).toHaveBeenCalledWith(10_000);
    expect(forceStop).not.toHaveBeenCalled();
  });

  it('forces a provider that ignores graceful termination', async () => {
    const waitForCompletion = jest
      .fn<Promise<boolean>, [number]>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const forceStop = jest.fn(async () => undefined);

    await expect(
      ensureExplicitChatStopCompleted({ waitForCompletion, forceStop })
    ).resolves.toEqual({ forced: true, finished: true });
    expect(forceStop).toHaveBeenCalledTimes(1);
    expect(waitForCompletion).toHaveBeenNthCalledWith(1, 10_000);
    expect(waitForCompletion).toHaveBeenNthCalledWith(2, 2_000);
  });
});

it('does not force-stop a replacement invocation after the stop response was acknowledged', async () => {
  let current = true;
  const forceStop = jest.fn();
  const waitForCompletion = jest.fn(async () => {
    // The user sends a new message while the old stop completion is still waiting.
    current = false;
    return false;
  });
  await expect(
    ensureExplicitChatStopCompleted({
      waitForCompletion,
      forceStop,
      isStillCurrent: () => current,
    })
  ).resolves.toEqual({ forced: false, finished: true });
  expect(forceStop).not.toHaveBeenCalled();
  expect(waitForCompletion).toHaveBeenCalledTimes(1);
});
