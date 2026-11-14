import { createRegisteredNativeVideo } from './registeredDeviceNativeVideo';

export async function createScreenControlVideoTrack(
  invoke: (channel: string, payload: Record<string, unknown>) => Promise<unknown>,
  target: Record<string, unknown>
) {
  const channel = 'remote-desktop:webrtc-capture-video';
  const { captureId } = await invoke(channel, { ...target, operation: 'start' }) as { captureId?: string };
  if (!captureId) throw Error('Screen Control video did not provide a capture lease');
  const request = { ...target, captureId };
  let closed = false;
  const stop = () => {
    if (closed) return;
    closed = true;
    void invoke(channel, { ...request, operation: 'stop' }).catch(() => undefined);
  };
  const input = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const result = await invoke(channel, { ...request, operation: 'read' }) as {
          done: boolean;
          bytes?: Uint8Array;
        };
        if (closed) return;
        if (result.done) controller.close();
        else if (result.bytes instanceof Uint8Array) controller.enqueue(result.bytes);
        else throw Error('Invalid Screen Control video packet');
      } catch (error) {
        if (!closed) controller.error(error);
        stop();
      }
    },
    cancel: stop,
  });
  return createRegisteredNativeVideo(input, stop, 30);
}
