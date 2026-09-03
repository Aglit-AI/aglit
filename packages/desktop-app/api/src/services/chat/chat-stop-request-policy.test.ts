import { runExplicitChatStop } from './chat-stop-request-policy';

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
