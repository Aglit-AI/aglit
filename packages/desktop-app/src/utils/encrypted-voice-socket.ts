import { createRemoteVoiceChannel } from '@aglit-ai/crypto/remote-voice-channel';

/** One captured authenticated channel owns both control/audio send order and receive proof. */
export function encryptVoiceSocketMessages(
  socket: Pick<WebSocket, 'send' | 'readyState' | 'close'>,
  options: Parameters<typeof createRemoteVoiceChannel>[0],
  onError: (error: unknown) => void
) {
  const channel = createRemoteVoiceChannel(options);
  const send = socket.send.bind(socket),
    close = socket.close.bind(socket);
  let pending = Promise.resolve();
  let closing = false;
  let failed = false;
  const reject = (error: unknown) => {
    if (failed) return;
    failed = true;
    close(4402, 'Voice channel authentication failed');
    onError(error);
  };
  socket.send = (data: string | ArrayBufferLike | Blob | ArrayBufferView) => {
    if (closing || failed) return;
    pending = pending
      .then(async () => {
        if (failed) return;
        let output: string | Uint8Array;
        if (typeof data === 'string') output = await channel.sealJson(JSON.parse(data));
        else {
          const bytes =
            data instanceof Blob
              ? new Uint8Array(await data.arrayBuffer())
              : ArrayBuffer.isView(data)
                ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
                : new Uint8Array(data);
          output = await channel.sealAudio(bytes);
        }
        if (socket.readyState === 1) send(output);
      })
      .catch(reject);
  };
  socket.close = (code?: number, reason?: string) => {
    if (closing) return;
    closing = true;
    if (failed || socket.readyState !== 1 || (code != null && code >= 4400)) {
      close(code, reason);
      return;
    }
    pending = pending
      .then(async () => {
        const terminal = await channel.closeSend();
        if (socket.readyState === 1) send(terminal);
        close(code, reason);
      })
      .catch(reject);
  };
  return {
    async open(data: string | ArrayBuffer | Blob) {
      try {
        return await channel.open(
          typeof data === 'string'
            ? data
            : new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data)
        );
      } catch (error) {
        reject(error);
        throw error;
      }
    },
    assertReceiveComplete: () => channel.assertReceiveComplete(),
  };
}
