import type { RawData, WebSocket } from 'ws';

/** Completion for one diagnostic audio socket; never a native Voice UI policy. */
export function waitForVoiceAudioCompletion(
  ws: WebSocket,
  { timeoutMs = 120000, requireAudio = false }: { timeoutMs?: number; requireAudio?: boolean } = {}
): { completion: Promise<void>; cancel(): void } {
  let cancel = () => {};
  const completion = new Promise<void>((resolve, reject) => {
    let settled = false;
    let responseEnded = false;
    let assistantOutput = false;
    let audioEnded = false;
    let audioBytes = 0;
    const cleanup = () => {
      clearTimeout(timeout);
      ws.off('message', onMessage);
      ws.off('close', onClose);
      ws.off('error', onError);
    };
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) {
        ws.terminate();
        reject(error);
      } else resolve();
    };
    const checkCompletion = () => {
      if (responseEnded && assistantOutput && (!requireAudio || audioEnded && audioBytes > 0)) finish();
    };
    const onMessage = (data: RawData, isBinary: boolean) => {
      if (isBinary) {
        audioBytes += Array.isArray(data) ? data.reduce((sum, value) => sum + value.length, 0)
          : data instanceof ArrayBuffer ? data.byteLength : data.length;
        assistantOutput ||= audioBytes > 0;
        checkCompletion();
        return;
      }
      let message: { type?: string; text?: string; error?: unknown };
      try {
        const text = Array.isArray(data) ? Buffer.concat(data).toString('utf8')
          : Buffer.from(data as ArrayBuffer).toString('utf8');
        const value = JSON.parse(text);
        if (!value || typeof value !== 'object' || Array.isArray(value)) return;
        message = value;
      } catch { return; }
      if (message.type === 'error' || message.error) {
        finish(new Error('Voice pipeline reported an error before response completion.'));
        return;
      }
      if (message.type === 'llm_end' || message.type === 'response_complete') {
        responseEnded = true;
        assistantOutput ||= typeof message.text === 'string' && message.text.trim().length > 0;
      }
      if (message.type === 'tts_end') audioEnded = true;
      checkCompletion();
    };
    const onClose = () => finish(new Error('Voice WebSocket closed before response completion.'));
    const onError = () => finish(new Error('Voice WebSocket failed before response completion.'));
    const timeout = setTimeout(() => finish(new Error('Voice response timed out without completed assistant output.')), timeoutMs);
    ws.on('message', onMessage);
    ws.on('close', onClose);
    ws.on('error', onError);
    cancel = () => finish(new Error('Voice audio diagnostic cancelled before response completion.'));
  });
  // Connection and PCM streaming run before the caller awaits completion.
  // Observe early rejection without changing the original promise's failure.
  void completion.catch(() => {});
  return { completion, cancel };
}
