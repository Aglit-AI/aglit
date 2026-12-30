// A single in-flight chunk per transfer bounds buffering. Never replay a request
// after reconnect, even when the answer was lost after the host accepted it.
export function requestPeerData(channel: RTCDataChannel | null, payload: Record<string, unknown>): Promise<string> {
  if (!channel || channel.readyState !== 'open') return Promise.reject(Error('Desktop disconnected'));
  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timeout);
      channel.removeEventListener('message', receive);
      channel.removeEventListener('close', fail);
    };
    const fail = () => {
      cleanup();
      reject(Error('Direct desktop request was not confirmed'));
    };
    const receive = (event: MessageEvent) => {
      if (typeof event.data !== 'string') return;
      let reply;
      try { reply = JSON.parse(event.data); } catch { return; }
      if (reply?.type !== 'desktopDataReply' || reply.requestId !== requestId) return;
      if (!reply.ok || typeof reply.text !== 'string') return fail();
      cleanup();
      resolve(reply.text);
    };
    const timeout = setTimeout(fail, payload.type === 'readDesktopClipboard' ? 3000 : 15000);
    channel.addEventListener('message', receive);
    channel.addEventListener('close', fail);
    try { channel.send(JSON.stringify({ type: 'desktopDataRequest', requestId, payload })); }
    catch { fail(); }
  });
}
