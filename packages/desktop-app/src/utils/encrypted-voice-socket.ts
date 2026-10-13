/** Preserve control/audio ordering while encrypting every remote JSON WebSocket frame. */
export function encryptVoiceSocketMessages(
  socket: Pick<WebSocket, 'send' | 'readyState' | 'close'>,
  encrypt: (payload: unknown) => Promise<unknown>,
  onError: (error: unknown) => void
): void {
  const send = socket.send.bind(socket);
  let pending = Promise.resolve();
  socket.send = (data: string | ArrayBufferLike | Blob | ArrayBufferView) => {
    pending = pending.then(async () => {
      const output = typeof data === 'string' ? JSON.stringify(await encrypt(JSON.parse(data))) : data;
      if (socket.readyState === 1) send(output);
    }).catch(error => {
      socket.close(4402, 'Voice message encryption failed');
      onError(error);
    });
  };
}
