/** Claude's consumer voice wire protocol. Authentication belongs to the original
 * account's socket/fetch factory; no browser UI or speech-provider substitute. */
export type ClaudeVoiceSocket = {
  readyState: number;
  bufferedAmount: number;
  binaryType: string;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: any) => void): void;
};
export type ClaudeNativeVoiceOptions = {
  organizationId: string;
  conversationId: string;
  voice?: string;
  model?: string;
  language?: string;
  timezone?: string;
  signal?: AbortSignal;
  tools?: Record<string, unknown>[];
  openSocket(url: string): ClaudeVoiceSocket;
  onAudio(pcm: Uint8Array): void;
  onEvent?(event: Record<string, unknown>): void;
  onError?(error: Error): void;
  onClose?(): void;
};
const MAX_FRAME = 2 * 1024 * 1024;
const MAX_BUFFER = 4 * 1024 * 1024;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const option = (value: string, name: string) => {
  if (!value || value.length > 128 || /[\x00-\x1f\x7f]/.test(value)) throw Error('Invalid Claude voice ' + name);
  return value;
};
export function claudeNativeVoiceUrl(options: Pick<ClaudeNativeVoiceOptions,
  'organizationId' | 'conversationId' | 'voice' | 'model' | 'language' | 'timezone' | 'tools'>): string {
  if (!uuid.test(options.organizationId) || !uuid.test(options.conversationId))
    throw Error('Exact Claude organization and conversation UUIDs required');
  const url = new URL('wss://claude.ai/api/ws/voice/organizations/' + options.organizationId +
    '/chat_conversations/' + options.conversationId);
  url.search = new URLSearchParams({
    input_encoding: 'linear16', input_sample_rate: '16000', input_channels: '1',
    output_format: 'pcm_16000', language: option(options.language ?? 'en-US', 'language'),
    timezone: option(options.timezone ?? 'UTC', 'timezone'),
    tts_speed: '1.00', server_interrupt_enabled: 'true', client_aec: 'true',
    client_platform: 'aglit', entry_source: 'chat_button', connect_reason: 'initial',
    voice: option(options.voice ?? 'buttery', 'voice'),
    ...(options.model ? { model: option(options.model, 'model') } : {}),
    ...(options.tools?.length ? { capabilities: 'client_tools' } : {}),
  }).toString();
  return url.href;
}
export function createClaudeNativeVoiceClient(options: ClaudeNativeVoiceOptions) {
  if (options.signal?.aborted) throw Error('Claude voice cancelled');
  const socket = options.openSocket(claudeNativeVoiceUrl(options));
  socket.binaryType = 'arraybuffer';
  let initialized = false, closed = false, settled = false;
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  let resolveReady!: () => void, rejectReady!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  // Callers can install their ready handler after constructing the client.
  void ready.catch(() => {});
  const end = () => {
    if (closed) return;
    closed = true; clearTimeout(deadline); clearInterval(keepAlive);
    options.signal?.removeEventListener('abort', abort);
    if (!settled) { settled = true; rejectReady(Error('Claude voice closed before initialization')); }
    options.onClose?.();
  };
  const close = () => {
    if (closed) return;
    try { socket.close(1000, 'Voice client closed'); } finally { end(); }
  };
  const fail = (message: string) => {
    if (closed) return;
    try { options.onError?.(new Error(message)); } finally { close(); }
  };
  const abort = () => close();
  const send = (data: string | Uint8Array) => {
    if (closed || !initialized || socket.readyState !== 1) throw Error('Claude voice is not ready');
    if (socket.bufferedAmount + (typeof data === 'string' ? new TextEncoder().encode(data).length : data.byteLength) > MAX_BUFFER) {
      fail('Claude voice backpressure limit reached');
      throw Error('Claude voice backpressure limit reached');
    }
    socket.send(data);
  };
  const json = (event: unknown) => {
    const data = JSON.stringify(event);
    if (new TextEncoder().encode(data).length > MAX_FRAME) throw Error('Claude voice message too large');
    send(data);
  };
  const deadline = setTimeout(() => fail('Claude voice initialization timed out'), 10000);
  deadline.unref?.();
  options.signal?.addEventListener('abort', abort, { once: true });
  socket.addEventListener('close', end);
  socket.addEventListener('error', () => fail('Claude voice connection failed'));
  socket.addEventListener('message', event => {
    if (closed) return;
    if (event.data instanceof ArrayBuffer || ArrayBuffer.isView(event.data)) {
      const pcm = event.data instanceof ArrayBuffer ? new Uint8Array(event.data) :
        new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength);
      if (!initialized || pcm.byteLength > MAX_FRAME || pcm.byteLength % 2) {
        fail('Invalid Claude PCM frame'); return;
      }
      options.onAudio(pcm.slice());
      return;
    }
    if (typeof event.data !== 'string' || new TextEncoder().encode(event.data).length > MAX_FRAME) {
      fail('Invalid Claude voice message'); return;
    }
    let frame: Record<string, unknown>;
    try { frame = JSON.parse(event.data); } catch { fail('Invalid Claude voice JSON'); return; }
    if (!frame || typeof frame !== 'object' || Array.isArray(frame) || typeof frame.type !== 'string') {
      fail('Invalid Claude voice event'); return;
    }
    if (frame.type === 'session_server_initialized' && !initialized) {
      initialized = true; clearTimeout(deadline);
      try { json({ type: 'tools_register', data: { tools: options.tools ?? [] } }); }
      catch { fail('Claude voice registration failed'); return; }
      keepAlive = setInterval(() => {
        try { json({ type: 'keep_alive' }); } catch { fail('Claude voice keepalive failed'); }
      }, 4000);
      keepAlive.unref?.();
      settled = true; resolveReady();
    }
    options.onEvent?.(frame);
    // Never reflect provider error strings containing account material into logs.
    if (frame.type === 'error') fail('Claude rejected the native voice request');
  });
  return {
    ready, inputRate: 16000 as const, outputRate: 16000 as const,
    sendPcm(pcm: Uint8Array) {
      if (!pcm.byteLength || pcm.byteLength % 2 || pcm.byteLength > MAX_FRAME)
        throw Error('Invalid Claude input PCM frame');
      send(pcm.slice());
    },
    sendText(text: string, respond = true) {
      if (!text.trim()) throw Error('Claude voice text is empty');
      json({ type: 'user_message', data: { text, respond } });
    },
    selectVoice(voice: string) { json({ type: 'voice_select', data: { voice: option(voice, 'voice') } }); },
    close,
  };
}
